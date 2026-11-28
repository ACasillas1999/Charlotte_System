import { useEffect, useState, useCallback } from 'react';
import {
  ReactFlow,
  useNodesState,
  useEdgesState,
  MarkerType,
  Background,
  Controls,
  MiniMap,
  Panel,
  Handle,
  Position,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { io } from 'socket.io-client';
import dagre from 'dagre';
import Swal from 'sweetalert2';
import './App.css';

const API_BASE = 'http://192.168.60.117:4000';
const socket = io(API_BASE);
const VIEW_STORAGE_KEY = 'charlotte_selected_view';

// Mapa de IPs públicas conocidas por proveedor en OVALO
// Agrega aquí las IPs de TOTAL y HUUS según tu tabla
const KNOWN_ISP = [
  { name: 'TOTAL',      color: '#e74c3c', ips: ['187.188.149.186'] },
  { name: 'HUUS',       color: '#3498db', ips: ['201.159.127.238'] },
];

function detectIsp(ip) {
  if (!ip) return null;
  for (const isp of KNOWN_ISP) {
    if (isp.ips.includes(ip)) return isp;
  }
  return null;
}

function parseIPv4ToInt(ip) {
  const octets = String(ip || '').trim().split('.').map((part) => Number(part));
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return null;
  }
  return (((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3]) >>> 0;
}

function isValidSubnetMask(mask) {
  const maskInt = parseIPv4ToInt(mask);
  if (maskInt == null) return false;
  if (maskInt === 0 || maskInt === 0xffffffff) return false;
  const inverted = (~maskInt) >>> 0;
  return ((inverted + 1) & inverted) === 0;
}

function isSameSubnet(ipA, ipB, mask) {
  const a = parseIPv4ToInt(ipA);
  const b = parseIPv4ToInt(ipB);
  const m = parseIPv4ToInt(mask);
  if (a == null || b == null || m == null) return false;
  return (a & m) === (b & m);
}

function getSubnetMaskFromWan(ip, wanData) {
  if (!Array.isArray(wanData) || wanData.length === 0) return '';
  const cleanIp = String(ip || '').trim();
  if (!cleanIp) return '';

  for (const branch of wanData) {
    const mask = String(branch?.mascara || '').trim();
    if (!isValidSubnetMask(mask)) continue;

    const directCandidates = [branch.gateway, branch.ip_switch, branch.ip_servidor];
    if (directCandidates.some((candidate) => String(candidate || '').trim() === cleanIp)) {
      return mask;
    }

    const networkCandidates = [branch.gateway, branch.ip_switch, branch.ip_servidor];
    if (networkCandidates.some((candidate) => isSameSubnet(cleanIp, candidate, mask))) {
      return mask;
    }
  }

  return '';
}

function inferSubnetMask(ip) {
  const safeIp = String(ip || '').trim();
  const octets = safeIp.split('.').map((part) => Number(part));
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return '';
  }

  if (octets[0] === 10) return '255.0.0.0';
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return '255.240.0.0';
  if (octets[0] === 192 && octets[1] === 168) return '255.255.255.0';
  return '';
}

function sanitizeDeviceInfoText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\uFFFD/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function MonoIcon({ children, size = 14, className = 'topbar-icon', style }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      style={style}
    >
      {children}
    </svg>
  );
}

async function confirmDanger({ title, text, confirmText = 'Si, eliminar' }) {
  const result = await Swal.fire({
    title,
    text,
    icon: 'warning',
    showCancelButton: true,
    confirmButtonText: confirmText,
    cancelButtonText: 'Cancelar',
    confirmButtonColor: '#dc2626',
    cancelButtonColor: '#6b7280',
    reverseButtons: true,
    focusCancel: true,
  });
  return result.isConfirmed;
}

const dagreGraph = new dagre.graphlib.Graph();
dagreGraph.setDefaultEdgeLabel(() => ({}));

const nodeWidth = 180;
const nodeHeight = 80;

const getLayoutedElements = (nodes, edges, direction = 'TB') => {
  dagreGraph.setGraph({ rankdir: direction });

  nodes.forEach((node) => {
    dagreGraph.setNode(node.id, { width: nodeWidth, height: nodeHeight });
  });

  edges.forEach((edge) => {
    dagreGraph.setEdge(edge.source, edge.target);
  });

  dagre.layout(dagreGraph);

  const newNodes = nodes.map((node) => {
    const nodeWithPosition = dagreGraph.node(node.id);
    return {
      ...node,
      targetPosition: 'top',
      sourcePosition: 'bottom',
      position: {
        x: nodeWithPosition.x - nodeWidth / 2,
        y: nodeWithPosition.y - nodeHeight / 2,
      },
    };
  });

  return { nodes: newNodes, edges };
};

// ============================================================
// ?? COMPONENTE: WAN Monitor View (con CRUD de sucursales)
// ============================================================
// Modal compartido de Agregar / Editar sucursal WAN
function IspBadge({ status, latency, color }) {
  if (status === 'unknown') return <span style={{ background: '#374151', color: 'white', padding: '3px 10px', borderRadius: '12px', fontSize: '12px' }}>...</span>;
  if (status === 'online') {
    return (
      <span style={{ background: color, color: 'white', padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
        <MonoIcon size={12}>
          <path d="M20 6L9 17l-5-5" />
        </MonoIcon>
        UP {latency != null ? `${latency}ms` : ''}
      </span>
    );
  }
  return (
    <span style={{ background: '#dc2626', color: 'white', padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
      <MonoIcon size={12}>
        <path d="M18 6L6 18" />
        <path d="M6 6l12 12" />
      </MonoIcon>
      DOWN
    </span>
  );
}

function WanBranchModal({ mode, initial, onSave, onClose, saving, errMsg, theme = 'dark' }) {
  const [form, setForm] = useState(initial || {
    nombre: '', total_ip: '', huus_ip: '',
    gateway: '', mascara: '255.255.255.0',
    ip_switch: '', ip_servidor: '',
    proveedor_extra: '', extra_ip: ''
  });
  const isAdd = mode === 'add';
  const isDark = theme === 'dark';
  const inp = {
    width: '100%',
    background: isDark ? '#1e293b' : '#ffffff',
    color: isDark ? '#ffffff' : '#111827',
    border: `1px solid ${isDark ? '#334155' : '#cbd5e1'}`,
    borderRadius: '8px',
    padding: '10px 12px',
    fontSize: '14px',
    outline: 'none',
    boxSizing: 'border-box',
  };
  const lbl = {
    display: 'block',
    color: isDark ? '#94a3b8' : '#6b7280',
    fontSize: '12px',
    marginBottom: '5px',
    fontWeight: '600',
    letterSpacing: '0.03em',
  };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: isDark ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: '20px' }}>
      <div onClick={e => e.stopPropagation()} style={{ width: 'min(600px, 96vw)', maxHeight: '90vh', overflowY: 'auto', background: isDark ? '#0f172a' : '#ffffff', border: `1px solid ${isDark ? '#1e293b' : '#e5e7eb'}`, borderRadius: '12px', boxShadow: '0 25px 60px rgba(0,0,0,0.35)', overflow: 'hidden' }}>
        {/* Header */}
        <div style={{ background: isAdd ? '#16a34a' : '#2563eb', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ color: 'white', fontWeight: 'bold', fontSize: '16px', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            {isAdd ? (
              <>
                <MonoIcon size={15}>
                  <path d="M12 5v14" />
                  <path d="M5 12h14" />
                </MonoIcon>
                Nueva Sucursal WAN
              </>
            ) : (
              <>
                <MonoIcon size={15}>
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
                </MonoIcon>
                Editar Sucursal
              </>
            )}
          </span>
          <button onClick={onClose} style={{ background: 'rgba(255,255,255,0.2)', color: 'white', border: 'none', borderRadius: '6px', padding: '4px 10px', cursor: 'pointer', fontWeight: 'bold', fontSize: '16px' }}>X</button>
        </div>

        {/* Body */}
        <div style={{ padding: '20px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
          <div style={{ gridColumn: 'span 2' }}>
            <label style={lbl}>NOMBRE DE SUCURSAL *</label>
            <input style={inp} value={form.nombre} onChange={e => setForm(f => ({ ...f, nombre: e.target.value }))} placeholder="Ej: SUCURSAL NORTE" autoFocus />
          </div>

          <div>
            <label style={{ ...lbl, color: '#f87171' }}>IP PÚBLICA - TOTAL</label>
            <input style={inp} value={form.total_ip} onChange={e => setForm(f => ({ ...f, total_ip: e.target.value }))} placeholder="187.x.x.x" />
          </div>
          <div>
            <label style={{ ...lbl, color: '#60a5fa' }}>IP PÚBLICA - HUUS</label>
            <input style={inp} value={form.huus_ip} onChange={e => setForm(f => ({ ...f, huus_ip: e.target.value }))} placeholder="201.x.x.x" />
          </div>

          <div>
            <label style={lbl}>PUERTA DE ENLACE (GATEWAY)</label>
            <input style={inp} value={form.gateway} onChange={e => setForm(f => ({ ...f, gateway: e.target.value }))} placeholder="192.168.x.1" />
          </div>
          <div>
            <label style={lbl}>MÁSCARA DE SUBRED</label>
            <input style={inp} value={form.mascara} onChange={e => setForm(f => ({ ...f, mascara: e.target.value }))} placeholder="255.255.255.0" />
          </div>

          <div>
            <label style={lbl}>IP SWITCH</label>
            <input style={inp} value={form.ip_switch} onChange={e => setForm(f => ({ ...f, ip_switch: e.target.value }))} placeholder="192.168.x.10" />
          </div>
          <div>
            <label style={lbl}>IP SERVIDOR</label>
            <input style={inp} value={form.ip_servidor} onChange={e => setForm(f => ({ ...f, ip_servidor: e.target.value }))} placeholder="192.168.x.20" />
          </div>

          <div>
            <label style={lbl}>PROVEEDOR EXTRA (Ej: MEGA)</label>
            <input style={inp} value={form.proveedor_extra} onChange={e => setForm(f => ({ ...f, proveedor_extra: e.target.value }))} placeholder="Nombre del proveedor" />
          </div>
          <div>
            <label style={lbl}>IP PROVEEDOR EXTRA</label>
            <input style={inp} value={form.extra_ip} onChange={e => setForm(f => ({ ...f, extra_ip: e.target.value }))} placeholder="173.x.x.x" />
          </div>

          {errMsg && <p style={{ color: '#f87171', margin: 0, fontSize: '13px', gridColumn: 'span 2' }}>{errMsg}</p>}
        </div>

        {/* Footer */}
        <div style={{ padding: '14px 20px', borderTop: `1px solid ${isDark ? '#1e293b' : '#e5e7eb'}`, display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
          <button onClick={onClose} style={{ background: isDark ? '#374151' : '#e5e7eb', color: isDark ? 'white' : '#111827', border: 'none', borderRadius: '8px', padding: '9px 18px', fontWeight: 'bold', cursor: 'pointer' }}>Cancelar</button>
          <button onClick={() => onSave(form)} disabled={saving} style={{ background: isAdd ? '#16a34a' : '#2563eb', color: 'white', border: 'none', borderRadius: '8px', padding: '9px 18px', fontWeight: 'bold', cursor: 'pointer', opacity: saving ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            {saving ? 'Guardando...' : (
              <>
                {isAdd ? (
                  <MonoIcon size={14}>
                    <path d="M12 5v14" />
                    <path d="M5 12h14" />
                  </MonoIcon>
                ) : (
                  <MonoIcon size={14}>
                    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                    <path d="M17 21v-8H7v8" />
                    <path d="M7 3v5h8" />
                  </MonoIcon>
                )}
                {isAdd ? 'Agregar' : 'Guardar cambios'}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// ?? COMPONENTE: Fila de destinatario (WhatsApp o Email)
// ============================================================
function RecipientRow({ r, textPrimary, textMuted, borderColor, onToggle, onDelete }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0', borderBottom: `1px solid ${borderColor}` }}>
      <div>
        <div style={{ fontSize: '13px', fontWeight: '600', color: r.activo ? textPrimary : textMuted, textDecoration: r.activo ? 'none' : 'line-through' }}>{r.nombre}</div>
        <div style={{ fontSize: '11px', color: textMuted, fontFamily: 'monospace', marginTop: '2px' }}>{r.valor}</div>
      </div>
      <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexShrink: 0 }}>
        <button
          onClick={() => onToggle(r.id, r.activo)}
          title={r.activo ? 'Desactivar temporalmente' : 'Activar'}
          style={{ background: r.activo ? '#16a34a' : '#374151', color: 'white', border: 'none', borderRadius: '6px', padding: '4px 10px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
        >
          {r.activo ? (
            <>
              <MonoIcon size={12}>
                <path d="M20 6L9 17l-5-5" />
              </MonoIcon>
              Activo
            </>
          ) : (
            <>
              <MonoIcon size={12}>
                <path d="M10 4v16" />
                <path d="M14 4v16" />
              </MonoIcon>
              Inactivo
            </>
          )}
        </button>
        <button
          onClick={() => onDelete(r.id, r.nombre)}
          style={{ background: '#dc2626', color: 'white', border: 'none', borderRadius: '6px', padding: '4px 10px', cursor: 'pointer', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
        >
          <MonoIcon size={12}>
            <path d="M3 6h18" />
            <path d="M8 6V4h8v2" />
            <path d="M6 6l1 14h10l1-14" />
            <path d="M10 10v6" />
            <path d="M14 10v6" />
          </MonoIcon>
          Eliminar
        </button>
      </div>
    </div>
  );
}

// ============================================================
// ?? COMPONENTE: Vista de configuración de alertas
// ============================================================
function AlertsConfigView({ apiBase, theme = 'dark' }) {
  const [recipients, setRecipients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({ tipo: 'whatsapp', nombre: '', valor: '' });
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const [reportHour, setReportHour] = useState(23);
  const [savingHour, setSavingHour] = useState(false);
  const [hourSaved, setHourSaved] = useState(false);

  const isDark     = theme === 'dark';
  const pageBg     = isDark ? '#0f172a' : '#f0f4f8';
  const panelBg    = isDark ? '#111827' : '#ffffff';
  const textPrimary = isDark ? '#ffffff' : '#111827';
  const textMuted  = isDark ? '#94a3b8' : '#6b7280';
  const borderColor = isDark ? '#1e293b' : '#e5e7eb';
  const inp = {
    background: isDark ? '#1e293b' : '#fff',
    color: isDark ? '#fff' : '#111827',
    border: `1px solid ${isDark ? '#334155' : '#cbd5e1'}`,
    borderRadius: '8px',
    padding: '10px 12px',
    fontSize: '14px',
    outline: 'none',
    boxSizing: 'border-box',
    width: '100%',
  };
  const lbl = { display: 'block', fontSize: '12px', color: textMuted, marginBottom: '5px', fontWeight: '600', letterSpacing: '0.04em' };

  async function loadRecipients() {
    setLoading(true);
    try {
      const r = await fetch(`${apiBase}/api/alertas/destinatarios`);
      setRecipients(await r.json());
    } catch (e) { console.error(e); }
    setLoading(false);
  }

  async function loadConfig() {
    try {
      const r = await fetch(`${apiBase}/api/alertas/config`);
      const data = await r.json();
      setReportHour(data.daily_report_hour ?? 23);
    } catch (e) { console.error(e); }
  }

  async function saveConfig() {
    setSavingHour(true); setHourSaved(false);
    try {
      await fetch(`${apiBase}/api/alertas/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ daily_report_hour: reportHour }),
      });
      setHourSaved(true);
      setTimeout(() => setHourSaved(false), 3000);
    } catch (e) { console.error(e); }
    setSavingHour(false);
  }

  useEffect(() => { loadRecipients(); loadConfig(); }, []);

  // -- Logs de notificaciones ------------------------------
  const [alertLogs, setAlertLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);

  async function loadLogs() {
    setLogsLoading(true);
    try {
      const r = await fetch(`${apiBase}/api/alertas/logs?limit=80`);
      setAlertLogs(await r.json());
    } catch (e) { console.error(e); }
    setLogsLoading(false);
  }

  async function clearLogs() {
    const ok = await confirmDanger({
      title: 'Limpiar historial',
      text: 'Se eliminaran todas las notificaciones registradas.',
      confirmText: 'Si, limpiar',
    });
    if (!ok) return;
    await fetch(`${apiBase}/api/alertas/logs`, { method: 'DELETE' });
    setAlertLogs([]);
  }

  useEffect(() => {
    loadLogs();
    const interval = setInterval(loadLogs, 30000); // auto-refresh cada 30 seg
    return () => clearInterval(interval);
  }, []);

  async function handleAdd(e) {
    e.preventDefault();
    if (!form.nombre.trim() || !form.valor.trim()) return setErrMsg('Todos los campos son requeridos');
    setSaving(true); setErrMsg('');
    try {
      const r = await fetch(`${apiBase}/api/alertas/destinatarios`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      if (!r.ok) throw new Error((await r.json()).error || 'Error');
      setForm(f => ({ ...f, nombre: '', valor: '' }));
      await loadRecipients();
    } catch (e) { setErrMsg(e.message); }
    setSaving(false);
  }

  async function handleToggle(id, currentActive) {
    await fetch(`${apiBase}/api/alertas/destinatarios/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activo: !currentActive }),
    });
    await loadRecipients();
  }

  async function handleDelete(id, nombre) {
    const ok = await confirmDanger({
      title: 'Eliminar destinatario',
      text: `Se eliminara a "${nombre}" de la lista de alertas.`,
    });
    if (!ok) return;
    await fetch(`${apiBase}/api/alertas/destinatarios/${id}`, { method: 'DELETE' });
    await loadRecipients();
  }

  const waRecipients    = recipients.filter(r => r.tipo === 'whatsapp');
  const emailRecipients = recipients.filter(r => r.tipo === 'email');

  return (
    <div style={{ padding: '24px', height: '100%', overflowY: 'auto', background: pageBg, color: textPrimary }}>
      {/* Header */}
      <div style={{ marginBottom: '24px' }}>
        <h2 style={{ margin: 0, fontSize: '22px', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <MonoIcon size={18}>
            <path d="M15 17h5l-1.4-1.4a2 2 0 0 1-.6-1.4V11a6 6 0 1 0-12 0v3.2a2 2 0 0 1-.6 1.4L4 17h5" />
            <path d="M10 17a2 2 0 0 0 4 0" />
          </MonoIcon>
          Configuración de Alertas
        </h2>
        <p style={{ color: textMuted, margin: '4px 0 0', fontSize: '13px' }}>
          Administra quién recibe las alertas de <strong>WhatsApp</strong> (caída/recuperación de equipos)
          y los <strong>reportes diarios</strong> por correo electrónico.
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px,340px) 1fr', gap: '20px', alignItems: 'start' }}>

        {/* Panel izquierdo: Formulario */}
        <div style={{ background: panelBg, borderRadius: '12px', padding: '20px', border: `1px solid ${borderColor}` }}>
          <h3 style={{ margin: '0 0 16px', fontSize: '15px', color: textPrimary, display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <MonoIcon size={15}>
              <path d="M12 5v14" />
              <path d="M5 12h14" />
            </MonoIcon>
            Agregar Destinatario
          </h3>
          <form onSubmit={handleAdd}>
            <div style={{ marginBottom: '12px' }}>
              <label style={lbl}>TIPO DE ALERTA</label>
              <select
                value={form.tipo}
                onChange={e => setForm(f => ({ ...f, tipo: e.target.value, valor: '' }))}
                style={inp}
              >
                <option value="whatsapp">WhatsApp (alerta inmediata)</option>
                <option value="email">Correo Electrónico (reporte diario)</option>
              </select>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label style={lbl}>NOMBRE / CONTACTO</label>
              <input style={inp} placeholder="Ej: Ing. Juan Pérez" value={form.nombre}
                onChange={e => setForm(f => ({ ...f, nombre: e.target.value }))} />
            </div>
            <div style={{ marginBottom: '16px' }}>
              <label style={lbl}>
                {form.tipo === 'whatsapp' ? 'NÚMERO (código país + número, sin +)' : 'CORREO ELECTRÓNICO'}
              </label>
              <input
                style={inp}
                placeholder={form.tipo === 'whatsapp' ? 'Ej: 5213312345678' : 'Ej: soporte@empresa.com'}
                value={form.valor}
                onChange={e => setForm(f => ({ ...f, valor: e.target.value }))}
              />
            </div>
            {errMsg && <p style={{ color: '#f87171', fontSize: '13px', margin: '0 0 10px' }}>{errMsg}</p>}
            <button type="submit" disabled={saving}
              style={{ width: '100%', padding: '10px', background: '#2563eb', color: 'white', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '14px', opacity: saving ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
            >
              {saving ? 'Guardando...' : (
                <>
                  <MonoIcon size={14}>
                    <path d="M12 5v14" />
                    <path d="M5 12h14" />
                  </MonoIcon>
                  Agregar a la lista
                </>
              )}
            </button>
          </form>

          {/* Info box */}
          <div style={{ marginTop: '16px', background: isDark ? '#1e293b' : '#eff6ff', borderRadius: '8px', padding: '12px', fontSize: '12px', color: textMuted, lineHeight: 1.6 }}>
            {form.tipo === 'whatsapp' ? (
              <><strong style={{ color: '#60a5fa' }}>WhatsApp Business API</strong><br />
              Se usa la plantilla <code style={{ background: isDark ? '#334155' : '#dbeafe', padding: '1px 5px', borderRadius: '4px' }}>noc_alerta</code> de Meta.
              El número debe ser +52 para México, ej: <code>5213312345678</code></>
            ) : (
              <><strong style={{ color: '#34d399' }}>Correo Diario</strong><br />
              El reporte HTML se envía automáticamente cada día a las 11:00 PM con el
              resumen de incidentes y estado de sucursales.</>
            )}
          </div>
        </div>

        {/* Panel derecho: Listas de destinatarios */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>

          {/* WhatsApp */}
          <div style={{ background: panelBg, borderRadius: '12px', padding: '20px', border: `1px solid ${borderColor}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
              <MonoIcon size={16}>
                <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" />
              </MonoIcon>
              <h3 style={{ margin: 0, fontSize: '15px', color: textPrimary }}>WhatsApp - Alertas Inmediatas</h3>
              <span style={{ background: '#2563eb', color: 'white', borderRadius: '12px', padding: '2px 8px', fontSize: '11px', fontWeight: 'bold', marginLeft: 'auto' }}>{waRecipients.length}</span>
            </div>
            {loading ? <p style={{ color: textMuted, fontSize: '13px' }}>Cargando...</p>
              : waRecipients.length === 0
                ? <p style={{ color: textMuted, fontSize: '13px', margin: 0, fontStyle: 'italic' }}>Sin destinatarios WhatsApp. Agrega uno usando el formulario.</p>
                : waRecipients.map(r => (
                    <RecipientRow key={r.id} r={r} textPrimary={textPrimary} textMuted={textMuted} borderColor={borderColor} onToggle={handleToggle} onDelete={handleDelete} />
                  ))
            }
          </div>

          {/* Email */}
          <div style={{ background: panelBg, borderRadius: '12px', padding: '20px', border: `1px solid ${borderColor}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
              <MonoIcon size={16}>
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="M3 7l9 6 9-6" />
              </MonoIcon>
              <h3 style={{ margin: 0, fontSize: '15px', color: textPrimary }}>Correo Electrónico - Reporte Diario</h3>
              <span style={{ background: '#2563eb', color: 'white', borderRadius: '12px', padding: '2px 8px', fontSize: '11px', fontWeight: 'bold', marginLeft: 'auto' }}>{emailRecipients.length}</span>
            </div>
            {loading ? <p style={{ color: textMuted, fontSize: '13px' }}>Cargando...</p>
              : emailRecipients.length === 0
                ? <p style={{ color: textMuted, fontSize: '13px', margin: 0, fontStyle: 'italic' }}>Sin destinatarios de correo. Agrega uno usando el formulario.</p>
                : emailRecipients.map(r => (
                    <RecipientRow key={r.id} r={r} textPrimary={textPrimary} textMuted={textMuted} borderColor={borderColor} onToggle={handleToggle} onDelete={handleDelete} />
                  ))
            }
          </div>

          {/* ?? Horario del reporte diario */}
          <div style={{ background: panelBg, borderRadius: '12px', padding: '20px', border: `1px solid ${borderColor}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '14px' }}>
              <MonoIcon size={16}>
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v6l4 2" />
              </MonoIcon>
              <h3 style={{ margin: 0, fontSize: '15px', color: textPrimary }}>Horario del Reporte Diario</h3>
            </div>
            <p style={{ color: textMuted, fontSize: '12px', margin: '0 0 14px', lineHeight: 1.5 }}>
              El reporte por correo se envía automáticamente cada día a la hora que configures aquí.
              El cambio aplica de inmediato, sin reiniciar el servidor.
            </p>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <select
                value={reportHour}
                onChange={e => setReportHour(Number(e.target.value))}
                style={{ ...inp, width: 'auto', minWidth: '140px', flexShrink: 0 }}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00 {h < 12 ? 'AM' : h === 12 ? 'PM (mediodía)' : 'PM'}
                  </option>
                ))}
              </select>
              <button
                onClick={saveConfig}
                disabled={savingHour}
                style={{ padding: '10px 20px', background: hourSaved ? '#16a34a' : '#7c3aed', color: 'white', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '14px', opacity: savingHour ? 0.7 : 1, whiteSpace: 'nowrap', transition: 'background 0.3s', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                {hourSaved ? (
                  <>
                    <MonoIcon size={14}>
                      <path d="M20 6L9 17l-5-5" />
                    </MonoIcon>
                    Guardado
                  </>
                ) : savingHour ? 'Guardando...' : (
                  <>
                    <MonoIcon size={14}>
                      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                      <path d="M17 21v-8H7v8" />
                      <path d="M7 3v5h8" />
                    </MonoIcon>
                    Guardar hora
                  </>
                )}
              </button>
            </div>
            <p style={{ color: textMuted, fontSize: '11px', margin: '10px 0 0' }}>
              Configurado actualmente: <strong style={{ color: textPrimary }}>{String(reportHour).padStart(2, '0')}:00 hrs</strong>
            </p>
          </div>

          {/* Resumen */}
          <div style={{ background: isDark ? '#111827' : '#f8fafc', borderRadius: '12px', padding: '16px', border: `1px solid ${borderColor}`, fontSize: '13px', color: textMuted, lineHeight: 1.6 }}>
            <strong style={{ color: textPrimary }}>Cómo funcionan las alertas:</strong>
            <ul style={{ margin: '8px 0 0', paddingLeft: '20px' }}>
              <li><strong>WhatsApp:</strong> Se dispara si el equipo permanece caído por al menos 30 segundos para evitar falsos positivos. También notifica cuando el equipo se recupera.</li>
              <li><strong>Correo:</strong> Se envía automáticamente a las <strong>{String(reportHour).padStart(2,'0')}:00 hrs</strong> con todos los eventos del día y el estado de sucursales WAN.</li>
            </ul>
          </div>
        </div>
      </div>

      {/* ?? Historial de Notificaciones - ancho completo */}
      <div style={{ marginTop: '20px', background: panelBg, borderRadius: '12px', border: `1px solid ${borderColor}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '16px 20px', borderBottom: `1px solid ${borderColor}` }}>
          <MonoIcon size={17}>
            <rect x="5" y="3" width="14" height="18" rx="2" />
            <path d="M9 8h6" />
            <path d="M9 12h6" />
            <path d="M9 16h4" />
          </MonoIcon>
          <h3 style={{ margin: 0, fontSize: '15px', color: textPrimary }}>Historial de Notificaciones</h3>
          <span style={{ color: textMuted, fontSize: '12px' }}>Actualiza cada 30 seg</span>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: '8px' }}>
            <button onClick={loadLogs} title="Actualizar ahora"
              style={{ padding: '5px 12px', background: '#2563eb', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
            >
              <MonoIcon size={12}>
                <path d="M3 12a9 9 0 0 1 15-6" />
                <path d="M18 3v4h-4" />
                <path d="M21 12a9 9 0 0 1-15 6" />
                <path d="M6 21v-4h4" />
              </MonoIcon>
              Actualizar
            </button>
            <button onClick={clearLogs}
              style={{ padding: '5px 12px', background: '#dc2626', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
            >
              <MonoIcon size={12}>
                <path d="M3 6h18" />
                <path d="M8 6V4h8v2" />
                <path d="M6 6l1 14h10l1-14" />
                <path d="M10 10v6" />
                <path d="M14 10v6" />
              </MonoIcon>
              Limpiar
            </button>
          </div>
        </div>
        <div style={{ maxHeight: '340px', overflowY: 'auto' }}>
          {logsLoading && alertLogs.length === 0
            ? <p style={{ padding: '20px', color: textMuted, textAlign: 'center', fontSize: '13px' }}>Cargando logs...</p>
            : alertLogs.length === 0
              ? <p style={{ padding: '20px', color: textMuted, textAlign: 'center', fontSize: '13px', fontStyle: 'italic' }}>
                  Sin registros todavía. Los logs aparecerán aquí cuando se envíen notificaciones.
                </p>
              : alertLogs.map((log, idx) => {
                  const isOk    = log.estado === 'ok';
                  const isWa    = log.tipo   === 'whatsapp';
                  const bgRow   = idx % 2 === 0
                    ? (isDark ? 'rgba(255,255,255,.02)' : 'rgba(0,0,0,.01)')
                    : 'transparent';
                  const fecha   = new Date(log.fecha).toLocaleString('es-MX', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
                  return (
                    <div key={log.id} style={{ display: 'grid', gridTemplateColumns: '28px 90px 1fr auto', gap: '8px', alignItems: 'center', padding: '8px 16px', background: bgRow, borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.04)'}` }}>
                      <span style={{ textAlign: 'center', display: 'inline-flex', justifyContent: 'center' }}>
                        {isWa ? (
                          <MonoIcon size={14}>
                            <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" />
                          </MonoIcon>
                        ) : (
                          <MonoIcon size={14}>
                            <rect x="3" y="5" width="18" height="14" rx="2" />
                            <path d="M3 7l9 6 9-6" />
                          </MonoIcon>
                        )}
                      </span>
                      <span style={{
                        fontSize: '11px', fontWeight: 'bold', padding: '2px 7px', borderRadius: '10px', textAlign: 'center',
                        background: isOk ? 'rgba(22,163,74,.15)' : 'rgba(220,38,38,.15)',
                        color: isOk ? '#4ade80' : '#f87171',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                      }}>
                        {isOk ? (
                          <MonoIcon size={11}>
                            <path d="M20 6L9 17l-5-5" />
                          </MonoIcon>
                        ) : (
                          <MonoIcon size={11}>
                            <path d="M18 6L6 18" />
                            <path d="M6 6l12 12" />
                          </MonoIcon>
                        )}
                        {isOk ? 'OK' : 'ERROR'}
                      </span>
                      <div style={{ overflow: 'hidden' }}>
                        <div style={{ fontSize: '13px', color: textPrimary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{log.evento}</div>
                        {log.detalle && <div style={{ fontSize: '11px', color: textMuted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: '1px' }}>{log.detalle}</div>}
                      </div>
                      <span style={{ fontSize: '11px', color: textMuted, whiteSpace: 'nowrap', textAlign: 'right' }}>{fecha}</span>
                    </div>
                  );
                })
          }
        </div>
      </div>
    </div>
  );
}

function WanMonitorView({ wanData, apiBase, onUpdated, theme = 'dark' }) {
  const [modal, setModal] = useState(null); // null | { mode: 'add' } | { mode: 'edit', sucursal }
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const isDark = theme === 'dark';
  const pageBg = isDark ? '#0f172a' : '#f0f4f8';
  const panelBg = isDark ? '#111827' : '#ffffff';
  const textPrimary = isDark ? '#ffffff' : '#111827';
  const textMuted = isDark ? '#94a3b8' : '#6b7280';
  const rowBorder = isDark ? '#1e293b' : '#e5e7eb';
  const headerBg = isDark ? '#1e293b' : '#f1f5f9';

  async function refreshFromApi() {
    const r = await fetch(`${apiBase}/api/wan-branches`);
    const data = await r.json();
    onUpdated(data.map(row => ({
      id: row.id,
      nombre: row.nombre,
      total: row.total_ip,
      huus: row.huus_ip,
      gateway: row.gateway,
      mascara: row.mascara,
      ip_switch: row.ip_switch,
      ip_servidor: row.ip_servidor,
      proveedor_extra: row.proveedor_extra,
      extra_ip: row.extra_ip,
      total_status:    'unknown',
      huus_status:     row.huus_ip      ? 'unknown' : null,
      gateway_status:  row.gateway      ? 'unknown' : null,
      switch_status:   row.ip_switch    ? 'unknown' : null,
      servidor_status: row.ip_servidor  ? 'unknown' : null,
      db_status:       row.ip_servidor  ? 'unknown' : null,
      extra_status:    row.extra_ip     ? 'unknown' : null,
      cpu_usage:       row.cpu_usage || null,
      ram_usage:       row.ram_usage || null,
      disk_usage:      row.disk_usage || null,
      total_latency: null, huus_latency: null, gateway_latency: null,
      switch_latency: null, servidor_latency: null, extra_latency: null,
      db_latency: null,
      last_checked: null,
    })));
  }

  async function handleSave(form) {
    if (!form.nombre.trim()) return setErrMsg('El nombre es obligatorio');
    setSaving(true); setErrMsg('');
    try {
      if (modal.mode === 'add') {
        const r = await fetch(`${apiBase}/api/wan-branches`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(form),
        });
        if (!r.ok) throw new Error((await r.json()).error || 'Error al agregar');
      } else {
        const r = await fetch(`${apiBase}/api/wan-branches/${modal.sucursal.id}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(form),
        });
        if (!r.ok) throw new Error((await r.json()).error || 'Error al editar');
      }
      setModal(null);
      await refreshFromApi();
    } catch (err) { setErrMsg(err.message); }
    setSaving(false);
  }

  async function handleDelete(id, nombre) {
    const ok = await confirmDanger({
      title: 'Eliminar sucursal',
      text: `Se eliminara la sucursal "${nombre}".`,
    });
    if (!ok) return;
    await fetch(`${apiBase}/api/wan-branches/${id}`, { method: 'DELETE' });
    await refreshFromApi();
  }

  function openAdd() { setErrMsg(''); setModal({ mode: 'add' }); }
  function openEdit(s) {
    setErrMsg('');
    setModal({
      mode: 'edit',
      sucursal: {
        id: s.id,
        nombre: s.nombre,
        total_ip: s.total || '',
        huus_ip: s.huus || '',
        gateway: s.gateway || '',
        mascara: s.mascara || '255.255.255.0',
        ip_switch: s.ip_switch || '',
        ip_servidor: s.ip_servidor || '',
        proveedor_extra: s.proveedor_extra || '',
        extra_ip: s.extra_ip || ''
      }
    });
  }

  return (
    <div style={{ padding: '20px', height: '100%', overflowY: 'auto', background: pageBg, color: textPrimary }}>
      {/* Modal */}
      {modal && (
        <WanBranchModal
          mode={modal.mode}
          initial={modal.mode === 'edit' ? modal.sucursal : undefined}
          onSave={handleSave}
          onClose={() => setModal(null)}
          saving={saving}
          errMsg={errMsg}
          theme={theme}
        />
      )}

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <h2 style={{ color: textPrimary, margin: 0, display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <MonoIcon size={18}>
              <circle cx="12" cy="12" r="9" />
              <path d="M3 12h18" />
              <path d="M12 3a14 14 0 0 1 0 18" />
              <path d="M12 3a14 14 0 0 0 0 18" />
            </MonoIcon>
            Monitor WAN - Estado por Sucursal
          </h2>
          <p style={{ color: textMuted, margin: '4px 0 0', fontSize: '13px' }}>Monitoreo completo de salud: WAN, Gateway, Switch y Servidor.</p>
        </div>
        <button onClick={openAdd} style={{ background: '#16a34a', color: 'white', border: 'none', borderRadius: '8px', padding: '10px 18px', fontWeight: 'bold', cursor: 'pointer', fontSize: '14px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <MonoIcon size={14}>
            <path d="M12 5v14" />
            <path d="M5 12h14" />
          </MonoIcon>
          Nueva Sucursal
        </button>
      </div>

      {/* Tabla */}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '1100px', background: panelBg }}>
          <thead>
            <tr style={{ background: headerBg, color: textMuted, textAlign: 'left' }}>
              <th style={{ padding: '10px 14px', fontWeight: '600' }}>Sucursal</th>
              <th style={{ padding: '10px 14px', fontWeight: '600' }}>TOTAL</th>
              <th style={{ padding: '10px 14px', fontWeight: '600' }}>HUUS</th>
              <th style={{ padding: '10px 14px', fontWeight: '600' }}>EXTRA</th>
              <th style={{ padding: '10px 14px', fontWeight: '600' }}>Gateway</th>
              <th style={{ padding: '10px 14px', fontWeight: '600' }}>Switch</th>
              <th style={{ padding: '10px 14px', fontWeight: '600' }}>Check</th>
              <th style={{ padding: '10px 14px', fontWeight: '600' }}>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {wanData.length === 0
              ? <tr><td colSpan={8} style={{ padding: '24px', color: textMuted, textAlign: 'center' }}>Sin sucursales. Usa "Nueva Sucursal" para agregar.</td></tr>
              : wanData.map(s => {
                  const bothDown = s.total_status === 'offline' && (s.huus_status === null || s.huus_status === 'offline');
                  return (
                    <tr key={s.id} style={{ borderBottom: `1px solid ${rowBorder}`, background: bothDown ? 'rgba(239,68,68,0.08)' : 'transparent' }}>
                      <td style={{ padding: '10px 14px', color: textPrimary, fontWeight: 600 }}>
                        {s.nombre}
                        <div style={{ fontSize: '10px', color: textMuted, fontWeight: 400 }}>{s.mascara || '/24'}</div>
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {s.total ? <IspBadge status={s.total_status} latency={s.total_latency} color="#15803d" /> : <span style={{ color: '#444' }}>-</span>}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {s.huus ? <IspBadge status={s.huus_status} latency={s.huus_latency} color="#1d4ed8" /> : <span style={{ color: '#444' }}>-</span>}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {s.extra_ip ? (
                          <div title={s.proveedor_extra}>
                            <IspBadge status={s.extra_status} latency={s.extra_latency} color="#7c3aed" />
                            <div style={{ fontSize: '9px', color: textMuted, marginTop: '2px' }}>{s.proveedor_extra}</div>
                          </div>
                        ) : <span style={{ color: '#444' }}>-</span>}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {s.gateway ? <IspBadge status={s.gateway_status} latency={s.gateway_latency} color="#b45309" /> : <span style={{ color: '#444' }}>-</span>}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        {s.ip_switch ? <IspBadge status={s.switch_status} latency={s.switch_latency} color="#0891b2" /> : <span style={{ color: '#444' }}>-</span>}
                      </td>
                      <td style={{ padding: '10px 14px', color: textMuted, fontSize: '11px' }}>
                        {s.last_checked ? new Date(s.last_checked).toLocaleTimeString() : '-'}
                      </td>
                      <td style={{ padding: '10px 14px' }}>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button onClick={() => openEdit(s)} title="Editar" style={{ background: '#2563eb', color: 'white', border: 'none', borderRadius: '6px', padding: '5px 12px', cursor: 'pointer', fontSize: '13px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                            <MonoIcon size={13}>
                              <path d="M12 20h9" />
                              <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
                            </MonoIcon>
                          </button>
                          <button onClick={() => handleDelete(s.id, s.nombre)} title="Eliminar" style={{ background: '#dc2626', color: 'white', border: 'none', borderRadius: '6px', padding: '5px 12px', cursor: 'pointer', fontSize: '13px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                            <MonoIcon size={13}>
                              <path d="M3 6h18" />
                              <path d="M8 6V4h8v2" />
                              <path d="M6 6l1 14h10l1-14" />
                              <path d="M10 10v6" />
                              <path d="M14 10v6" />
                            </MonoIcon>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ============================================================
// ???  NODO PERSONALIZADO CON IMAGEN POR TIPO DE EQUIPO
// ============================================================
const DEVICE_ICONS = {
  switch:    '/switch.png',
  servidor:  '/servidor.png',
  // tipos sin imagen propia ? emoji como fallback
};

const DEVICE_EMOJI = {
  router: '??',
  firewall: '???',
  antena: '??',
  pc: '??',
  camara: '??',
  impresora: '???',
};

function DeviceNode({ data }) {
  const type = String(data.rawType || '').toLowerCase();
  const online = data.rawStatus === 'online';
  const borderColor = online ? '#2ecc71' : '#e74c3c';
  const imgSrc = DEVICE_ICONS[type];
  const emoji = DEVICE_EMOJI[type];

  return (
    <div style={{
      background: online ? '#1a2e1a' : '#2e1a1a',
      border: `2px solid ${borderColor}`,
      borderRadius: '10px',
      padding: '10px 14px',
      minWidth: '120px',
      textAlign: 'center',
      color: 'white',
      position: 'relative',
      boxShadow: `0 0 10px ${borderColor}44`,
    }}>
      {/* Botón eliminar */}
      <button
        onClick={async (e) => {
          e.stopPropagation();
          if (typeof data.onDeleteNode === 'function') {
            await data.onDeleteNode(data.rawId, data.rawLabel);
          }
        }}
        style={{ position: 'absolute', top: '-10px', right: '-10px', background: '#c0392b', color: 'white', border: 'none', borderRadius: '50%', width: '22px', height: '22px', cursor: 'pointer', fontSize: '10px', lineHeight: '22px', padding: 0 }}
      >X</button>

      {/* Imagen o emoji */}
      {imgSrc ? (
        <img src={imgSrc} alt={type} style={{ width: '48px', height: '48px', objectFit: 'contain', marginBottom: '4px', filter: online ? 'none' : 'grayscale(0.6) brightness(0.7)' }} />
      ) : (
        <div style={{ fontSize: '36px', lineHeight: 1, marginBottom: '4px' }}>{emoji || '??'}</div>
      )}

      {/* Info */}
      <div style={{ fontWeight: 'bold', fontSize: '12px', marginBottom: '2px' }}>{data.rawLabel}</div>
      <div style={{ fontSize: '10px', color: '#94a3b8', display: 'flex', justifyContent: 'center', gap: '4px', alignItems: 'center' }}>
        {String(data.rawType || '').toUpperCase()}
      </div>
      <div style={{ fontSize: '10px', color: '#64748b', fontFamily: 'monospace' }}>{data.rawIp}</div>
      
      {/* Rendimiento (CPU / RAM / Disco) */}
      {(data.rawCpu != null || data.rawRam != null || data.rawDisk != null) && (
        <div style={{ marginTop: '6px', width: '100%' }}>
          {data.rawCpu != null && (
            <div style={{ height: '3px', background: '#334155', borderRadius: '2px', marginBottom: '3px', position: 'relative' }} title={`CPU: ${data.rawCpu}%`}>
              <div style={{ height: '100%', width: `${data.rawCpu}%`, background: data.rawCpu > 80 ? '#ef4444' : '#10b981', transition: 'width 0.5s' }} />
            </div>
          )}
          {data.rawRam != null && (
            <div style={{ height: '3px', background: '#334155', borderRadius: '2px', marginBottom: data.rawDisk != null ? '3px' : 0, position: 'relative' }} title={`RAM: ${data.rawRam}%`}>
              <div style={{ height: '100%', width: `${data.rawRam}%`, background: data.rawRam > 85 ? '#ef4444' : '#3b82f6', transition: 'width 0.5s' }} />
            </div>
          )}
          {data.rawDisk != null && (
            <div style={{ height: '3px', background: '#334155', borderRadius: '2px', position: 'relative' }} title={`Disco: ${data.rawDisk}%`}>
              <div style={{ height: '100%', width: `${data.rawDisk}%`, background: data.rawDisk > 90 ? '#ef4444' : '#f59e0b', transition: 'width 0.5s' }} />
            </div>
          )}
        </div>
      )}

      {data.rawLatencyMs != null && (
        <div style={{ fontSize: '10px', color: online ? '#4ade80' : '#f87171', marginTop: '2px' }}>{data.rawLatencyMs} ms</div>
      )}
      {data.rawPacketLossPct != null && (
        <div style={{ fontSize: '10px', color: data.rawPacketLossPct > 0 ? '#fbbf24' : '#86efac', marginTop: '2px' }}>
          Loss: {data.rawPacketLossPct}%
        </div>
      )}
      {data.rawHostname ? (
        <div style={{ fontSize: '9px', color: '#fde68a', marginTop: '2px' }}>{data.rawHostname}</div>
      ) : null}

      {/* Handles para cables */}
      <Handle type="target" position={Position.Top} style={{ background: borderColor }} />
      <Handle type="source" position={Position.Bottom} style={{ background: borderColor }} />
    </div>
  );
}

const NODE_TYPES = { deviceNode: DeviceNode };

// ============================================================
// ?? PANTALLA DE LOGIN
// ============================================================
function LoginScreen({ onLogin }) {
  const [pwd, setPwd]           = useState('');
  const [showPwd, setShowPwd]   = useState(false);
  const [error, setError]       = useState('');
  const [shaking, setShaking]   = useState(false);
  const [loading, setLoading]   = useState(false);
  const [isEntering, setIsEntering] = useState(false);

  const PASSWD = '302630';

  function handleSubmit(e) {
    e.preventDefault();
    setLoading(true);
    setTimeout(() => {
      if (pwd === PASSWD) {
        setIsEntering(true);
        // Esperamos a que la animación épica termine y luego mostramos el dashboard real
        setTimeout(() => {
          sessionStorage.setItem('noc_auth', '1');
          onLogin();
        }, 2200); 
      } else {
        setError('Contraseña incorrecta. Inténtalo de nuevo.');
        setShaking(true);
        setPwd('');
        setTimeout(() => setShaking(false), 500);
        setLoading(false);
      }
    }, 400);
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, 
      background: 'linear-gradient(135deg, #09090b 0%, #1e1b4b 50%, #020617 100%)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999,
      transition: 'background 1.5s ease',
      filter: isEntering ? 'brightness(1.5)' : 'none'
    }}>
      {/* Fondo decorativo pulsante */}
      <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
        {[...Array(6)].map((_, i) => (
          <div key={i} style={{
            position: 'absolute',
            borderRadius: '50%',
            background: 'rgba(99, 102, 241, 0.05)',
            width: `${180 + i * 80}px`, height: `${180 + i * 80}px`,
            top: `${10 + i * 10}%`, left: `${5 + i * 12}%`,
            transition: 'all 2s cubic-bezier(0.4, 0, 0.2, 1)',
            transform: isEntering ? `scale(${3 + i})` : 'scale(1)',
            opacity: isEntering ? 0 : 1,
            animation: !isEntering ? `pulse ${3 + i * 0.5}s ease-in-out infinite alternate` : 'none',
          }} />
        ))}
      </div>

      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap');
        @keyframes pulse { from { transform: scale(1); opacity: .4; } to { transform: scale(1.1); opacity: .07; } }
        @keyframes shake { 0%,100%{transform:translateX(0)} 20%{transform:translateX(-8px)} 40%{transform:translateX(8px)} 60%{transform:translateX(-6px)} 80%{transform:translateX(6px)} }
        @keyframes fadeUp { from { opacity: 0; transform: translateY(30px) scale(0.95); } to { opacity: 1; transform: translateY(0) scale(1); } }
        @keyframes fadeOutBox { 0% { opacity: 1; transform: scale(1); filter: blur(0); } 100% { opacity: 0; transform: scale(2.5) translateY(-20px); filter: blur(10px); pointer-events: none; } }
        
        @keyframes drawLine { from { stroke-dashoffset: 2000; } to { stroke-dashoffset: 0; } }
        @keyframes webContainerExpand { 
          0% { transform: scale(0.2); opacity: 0; } 
          30% { opacity: 1; }
          100% { transform: scale(4); opacity: 0; } 
        }
      `}</style>

      {/* Tela de araña suave y cinemática */}
      {isEntering && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 10000,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          pointerEvents: 'none',
          animation: 'webContainerExpand 2.2s cubic-bezier(0.2, 0.8, 0.2, 1) forwards'
        }}>
          <svg viewBox="0 0 400 400" style={{ width: '100vw', height: '100vh', opacity: 0.8 }}>
            <g stroke="rgba(167, 139, 250, 0.7)" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" style={{
              strokeDasharray: 2000,
              strokeDashoffset: 2000,
              animation: 'drawLine 1.5s cubic-bezier(0.25, 1, 0.5, 1) forwards'
            }}>
              {/* Ejes principales */}
              <path d="M200 200 L200 0 M200 200 L400 100 M200 200 L400 300 M200 200 L200 400 M200 200 L0 300 M200 200 L0 100" />
              <path d="M200 200 L341 341 M200 200 L341 58 M200 200 L58 58 M200 200 L58 341" />
              {/* Espirales telaraña orgánicas */}
              <path d="M200 160 Q240 180 230 200 Q240 220 200 240 Q160 220 170 200 Q160 180 200 160" />
              <path d="M200 120 Q280 160 260 200 Q280 240 200 280 Q120 240 140 200 Q120 160 200 120" />
              <path d="M200 80 Q320 140 290 200 Q320 260 200 320 Q80 260 110 200 Q80 140 200 80" />
              <path d="M200 40 Q360 120 320 200 Q360 280 200 360 Q40 280 80 200 Q40 120 200 40" />
            </g>
          </svg>
        </div>
      )}

      {/* Contenedor del form que hace zoom-out */}
      <div style={{
        position: 'relative', zIndex: 1,
        background: 'rgba(15, 23, 42, 0.7)',
        backdropFilter: 'blur(30px)',
        border: '1px solid rgba(139, 92, 246, 0.3)',
        borderRadius: '24px',
        padding: '48px 40px',
        width: '100%', maxWidth: '420px',
        boxShadow: '0 30px 60px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.1)',
        fontFamily: "'Inter', sans-serif",
        animation: isEntering ? 'fadeOutBox 1.2s cubic-bezier(0.5, 0, 0, 1) forwards' : (shaking ? 'shake 0.5s ease' : 'fadeUp 0.8s cubic-bezier(0.16, 1, 0.3, 1)'),
      }}>
        {/* Icono */}
        <div style={{ textAlign: 'center', marginBottom: '24px' }}>
          <img
            src="/Charlotte.png"
            alt="Charlotte"
            style={{
              width: '240px', height: '240px', margin: '0 auto 16px',
              objectFit: 'contain', display: 'block',
              filter: 'drop-shadow(0 8px 24px rgba(37,99,235,0.4))',
            }}
          />
          <h1 style={{ margin: 0, fontSize: '26px', fontWeight: '800', color: '#ffffff', letterSpacing: '-0.5px' }}>Charlotte</h1>
          <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#94a3b8' }}>Ingresa tu contraseña para acceder</p>
        </div>

        <form onSubmit={handleSubmit}>
          <div style={{ position: 'relative', marginBottom: '16px' }}>
            <input
              autoFocus
              type={showPwd ? 'text' : 'password'}
              value={pwd}
              onChange={e => { setPwd(e.target.value); setError(''); }}
              placeholder="Contraseña"
              style={{
                width: '100%', boxSizing: 'border-box',
                padding: '13px 44px 13px 16px',
                background: 'rgba(255,255,255,0.06)',
                border: `1.5px solid ${error ? '#dc2626' : 'rgba(255,255,255,0.12)'}`,
                borderRadius: '10px', fontSize: '15px', color: '#fff',
                outline: 'none', letterSpacing: '0.12em',
                transition: 'border-color .2s',
              }}
              onFocus={e => e.target.style.borderColor = '#2563eb'}
              onBlur={e => e.target.style.borderColor = error ? '#dc2626' : 'rgba(255,255,255,0.12)'}
            />
            <button type="button" onClick={() => setShowPwd(v => !v)}
              style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', fontSize: '18px', color: '#94a3b8', padding: '4px' }}
            >{showPwd ? 'ocultar' : 'ver'}</button>
          </div>

          {error && (
            <div style={{ background: 'rgba(220,38,38,0.12)', border: '1px solid rgba(220,38,38,0.3)', borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: '#f87171', marginBottom: '14px' }}>
              {error}
            </div>
          )}

          <button type="submit" disabled={loading || !pwd}
            style={{
              width: '100%', padding: '13px',
              background: loading ? '#1d4ed8' : 'linear-gradient(135deg, #2563eb, #7c3aed)',
              color: 'white', border: 'none', borderRadius: '10px',
              fontSize: '15px', fontWeight: '700', cursor: loading || !pwd ? 'not-allowed' : 'pointer',
              opacity: !pwd ? 0.6 : 1,
              boxShadow: '0 4px 16px rgba(37,99,235,0.35)',
              transition: 'opacity .2s, transform .1s',
              letterSpacing: '0.02em',
            }}
            onMouseDown={e => e.currentTarget.style.transform = 'scale(0.98)'}
            onMouseUp={e => e.currentTarget.style.transform = 'scale(1)'}
          >
            {loading ? 'Verificando...' : 'Ingresar al Sistema'}
          </button>
        </form>

        <p style={{ textAlign: 'center', fontSize: '11px', color: '#334155', marginTop: '20px', marginBottom: 0 }}>
          Charlotte - Acceso Restringido
        </p>
      </div>
    </div>
  );
}

function App() {
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [logs, setLogs] = useState([]);
  const [lastUpdate, setLastUpdate] = useState(new Date().toLocaleTimeString());
  const [isLoggedIn, setIsLoggedIn] = useState(() => sessionStorage.getItem('noc_auth') === '1');
  const [theme, setTheme] = useState(() => {
    if (typeof window === 'undefined') return 'dark';
    const saved = window.localStorage.getItem('pruebaredes_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [viewMode, setViewMode] = useState('map');
  const [publicIp, setPublicIp] = useState(null);
  const [wanData, setWanData] = useState([]);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [tracerouteLoading, setTracerouteLoading] = useState(false);
  const [tracerouteResult, setTracerouteResult] = useState(null);
  const [tracerouteError, setTracerouteError] = useState('');
  const [tracerouteTitle, setTracerouteTitle] = useState('');
  const [isHistoryCollapsed, setIsHistoryCollapsed] = useState(true);
  const [isToolsPanelCollapsed, setIsToolsPanelCollapsed] = useState(true);
  const [tableToolsModal, setTableToolsModal] = useState(null); // null | 'add-node' | 'scan'
  const [views, setViews] = useState([]);
  const [selectedViewId, setSelectedViewId] = useState(() => {
    if (typeof window === 'undefined') return 'default';
    const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
    return stored || 'default';
  });
  const [isViewsSidebarCollapsed, setIsViewsSidebarCollapsed] = useState(true);

  const deleteNodeById = useCallback(async (nodeId, nodeLabel = '') => {
    const nodeIdText = String(nodeId || '').trim();
    if (!nodeIdText) return false;

    const ok = await confirmDanger({
      title: 'Eliminar equipo',
      text: `Se eliminara el equipo: ${nodeLabel || nodeIdText}.`,
    });
    if (!ok) return false;

    try {
      const response = await fetch(`${API_BASE}/api/nodos/${encodeURIComponent(nodeIdText)}`, { method: 'DELETE' });
      const payload = await response.json().catch(() => null);

      if (!response.ok || payload?.success === false) {
        throw new Error(payload?.error || payload?.message || 'No se pudo eliminar el equipo');
      }

      // Actualiza la vista de inmediato sin esperar al próximo broadcast del socket.
      setNodes((current) => current.filter((node) => String(node.id) !== nodeIdText));
      setEdges((current) => current.filter((edge) => String(edge.source) !== nodeIdText && String(edge.target) !== nodeIdText));
      setSelectedNodeId((current) => (String(current) === nodeIdText ? null : current));
      return true;
    } catch (error) {
      await Swal.fire({
        icon: 'error',
        title: 'No se pudo eliminar',
        text: error?.message || 'Ocurrio un error al eliminar el equipo.',
        confirmButtonColor: '#dc2626',
      });
      return false;
    }
  }, [setNodes, setEdges]);

  const loadViews = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE}/api/views`);
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) return;

      const incomingViews = Array.isArray(payload.views) ? payload.views : [];
      setViews(incomingViews);
      if (incomingViews.length === 0) return;

      const exists = incomingViews.some((view) => view.id === selectedViewId);
      if (!exists) {
        const fallback = incomingViews.find((view) => view.id === 'default') || incomingViews[0];
        if (fallback?.id) {
          setSelectedViewId(fallback.id);
        }
      }
    } catch {
      // No-op para no romper la UI si falla la carga de vistas.
    }
  }, [selectedViewId]);

  const handleCreateView = useCallback(async () => {
    const result = await Swal.fire({
      title: 'Nueva vista de red',
      input: 'text',
      inputLabel: 'Nombre de la vista',
      inputPlaceholder: 'Ejemplo: Red Sucursal Norte',
      showCancelButton: true,
      confirmButtonText: 'Crear',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#2563eb',
      cancelButtonColor: '#6b7280',
      inputValidator: (value) => (!String(value || '').trim() ? 'Escribe un nombre de vista' : undefined),
    });
    if (!result.isConfirmed) return;

    try {
      const response = await fetch(`${API_BASE}/api/views`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre: String(result.value).trim() }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        throw new Error(payload?.error || 'No se pudo crear la vista');
      }
      setViews(Array.isArray(payload.views) ? payload.views : []);
      if (payload.id) {
        setSelectedViewId(payload.id);
      }
    } catch (error) {
      await Swal.fire({
        icon: 'error',
        title: 'Error al crear vista',
        text: error?.message || 'No se pudo crear la vista',
        confirmButtonColor: '#dc2626',
      });
    }
  }, []);

  const handleRenameView = useCallback(async () => {
    const currentView = views.find((view) => view.id === selectedViewId);
    if (!currentView) return;

    const result = await Swal.fire({
      title: 'Renombrar vista',
      input: 'text',
      inputValue: currentView.nombre || '',
      inputLabel: 'Nuevo nombre',
      showCancelButton: true,
      confirmButtonText: 'Guardar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#2563eb',
      cancelButtonColor: '#6b7280',
      inputValidator: (value) => (!String(value || '').trim() ? 'Escribe un nombre válido' : undefined),
    });
    if (!result.isConfirmed) return;

    try {
      const response = await fetch(`${API_BASE}/api/views/${encodeURIComponent(selectedViewId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre: String(result.value).trim() }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        throw new Error(payload?.error || 'No se pudo renombrar la vista');
      }
      setViews(Array.isArray(payload.views) ? payload.views : []);
    } catch (error) {
      await Swal.fire({
        icon: 'error',
        title: 'Error al renombrar',
        text: error?.message || 'No se pudo renombrar la vista',
        confirmButtonColor: '#dc2626',
      });
    }
  }, [views, selectedViewId]);

  const handleDeleteView = useCallback(async () => {
    const currentView = views.find((view) => view.id === selectedViewId);
    if (!currentView) return;
    if (selectedViewId === 'default') {
      await Swal.fire({
        icon: 'info',
        title: 'Vista protegida',
        text: 'La Vista Principal no se puede eliminar.',
        confirmButtonColor: '#2563eb',
      });
      return;
    }

    const ok = await confirmDanger({
      title: 'Eliminar vista',
      text: `Se eliminará la vista "${currentView.nombre}" con todos sus nodos y enlaces.`,
      confirmText: 'Sí, eliminar vista',
    });
    if (!ok) return;

    try {
      const response = await fetch(`${API_BASE}/api/views/${encodeURIComponent(selectedViewId)}`, { method: 'DELETE' });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        throw new Error(payload?.error || 'No se pudo eliminar la vista');
      }

      const nextViews = Array.isArray(payload.views) ? payload.views : [];
      setViews(nextViews);
      const fallback = nextViews.find((view) => view.id === 'default') || nextViews[0];
      if (fallback?.id) {
        setSelectedViewId(fallback.id);
      }
    } catch (error) {
      await Swal.fire({
        icon: 'error',
        title: 'Error al eliminar vista',
        text: error?.message || 'No se pudo eliminar la vista',
        confirmButtonColor: '#dc2626',
      });
    }
  }, [views, selectedViewId]);

  const processNetworkData = useCallback(
    (data) => {
      const currentViewId = String(selectedViewId || 'default');
      const sourceNodes = Array.isArray(data?.nodes) ? data.nodes : [];
      const scopedNodes = sourceNodes.filter((node) => String(node?.view_id || 'default') === currentViewId);
      const scopedNodeIds = new Set(scopedNodes.map((node) => String(node.id)));
      const sourceEdges = Array.isArray(data?.edges) ? data.edges : [];
      const scopedEdges = sourceEdges.filter((edge) => {
        const edgeViewId = String(edge?.view_id || 'default');
        if (edgeViewId === currentViewId) return true;
        return scopedNodeIds.has(String(edge?.source)) && scopedNodeIds.has(String(edge?.target));
      });

      setNodes((currentNodes) => {
        const reactNodes = scopedNodes.map((node) => {
          const existingNode = currentNodes.find((cn) => cn.id === node.id);
          const hasStoredPosition = Number.isFinite(Number(node.pos_x)) && Number.isFinite(Number(node.pos_y));
          const preferredPosition = hasStoredPosition
            ? { x: Number(node.pos_x), y: Number(node.pos_y) }
            : existingNode
              ? existingNode.position
              : { x: 0, y: 0 };
          const storedSubnetMask = typeof node.subnet_mask === 'string' ? node.subnet_mask.trim() : '';
          const wanSubnetMask = storedSubnetMask ? '' : getSubnetMaskFromWan(node.ip, wanData);
          const inferredSubnetMask = storedSubnetMask || wanSubnetMask ? '' : inferSubnetMask(node.ip);

          return {
            id: node.id,
            type: 'deviceNode',
            position: preferredPosition,
            data: {
              rawId: node.id,
              rawLabel: node.label,
              rawIp: node.ip,
              rawType: node.type,
              rawStatus: node.status,
              rawHostname: node.hostname || '',
              rawLatencyMs: Number.isFinite(Number(node.latency_ms)) ? Number(node.latency_ms) : null,
              rawPacketLossPct: Number.isFinite(Number(node.packet_loss_pct)) ? Number(node.packet_loss_pct) : null,
              rawSubnetMask: storedSubnetMask || wanSubnetMask || inferredSubnetMask || '',
              rawSubnetMaskCalculated: !storedSubnetMask && Boolean(wanSubnetMask),
              rawSubnetMaskEstimated: !storedSubnetMask && !wanSubnetMask && Boolean(inferredSubnetMask),
              rawHasStoredPosition: hasStoredPosition,
              // Monitoreo nativo del Nodo
              rawCpu: Number.isFinite(Number(node.cpu_usage)) ? Number(node.cpu_usage) : null,
              rawRam: Number.isFinite(Number(node.ram_usage)) ? Number(node.ram_usage) : null,
              rawDisk: Number.isFinite(Number(node.disk_usage)) ? Number(node.disk_usage) : null,
              rawRamTotalGb: Number.isFinite(Number(node.ram_total_gb)) ? Number(node.ram_total_gb) : null,
              rawRamUsedGb: Number.isFinite(Number(node.ram_used_gb)) ? Number(node.ram_used_gb) : null,
              rawDiskTotalGb: Number.isFinite(Number(node.disk_total_gb)) ? Number(node.disk_total_gb) : null,
              rawDiskUsedGb: Number.isFinite(Number(node.disk_used_gb)) ? Number(node.disk_used_gb) : null,
              rawCpuModel: sanitizeDeviceInfoText(node.cpu_model),
              rawGpuModel: sanitizeDeviceInfoText(node.gpu_model),
              rawOsInfo: sanitizeDeviceInfoText(node.os_info),
              onDeleteNode: deleteNodeById,
            },
          };
        });

        const reactEdges = scopedEdges.map((edge) => {
          const isDown = edge.status === 'down';
          const edgePublicIp = edge.public_ip || '';
          const edgeLabel = edgePublicIp ? `${isDown ? 'CAIDA | ' : ''}${edgePublicIp}` : isDown ? 'CAIDA' : 'Activo';
          return {
            id: edge.id,
            source: edge.source,
            target: edge.target,
            rawStatus: edge.status,
            rawPublicIp: edgePublicIp,
            animated: !isDown,
            style: { stroke: isDown ? '#e74c3c' : '#3498db', strokeWidth: isDown ? 4 : 2 },
            label: edgeLabel,
            labelStyle: { fill: isDown ? '#e74c3c' : '#333', fontWeight: 'bold' },
            markerEnd: { type: MarkerType.ArrowClosed, color: isDown ? '#e74c3c' : '#3498db' },
          };
        });

        setEdges(reactEdges);

        const shouldAutoLayout = reactNodes.some((reactNode) => {
          const existedBefore = currentNodes.some((cn) => cn.id === reactNode.id);
          return !existedBefore && !reactNode.data.rawHasStoredPosition;
        });

        if (shouldAutoLayout) {
          const { nodes: layoutedNodes, edges: layoutedEdges } = getLayoutedElements(reactNodes, reactEdges);
          setEdges(layoutedEdges);
          return layoutedNodes;
        }

        return reactNodes;
      });

      if (data.logs) {
        const sourceLogs = Array.isArray(data.logs) ? data.logs : [];
        setLogs(sourceLogs.filter((log) => scopedNodeIds.has(String(log.nodo_id))));
      }
      setLastUpdate(new Date().toLocaleTimeString());
    },
    [setEdges, setNodes, wanData, deleteNodeById, selectedViewId]
  );

  const persistNodePosition = useCallback(async (node) => {
    if (!node?.id || !node?.position) return;

    try {
      await fetch(`${API_BASE}/api/nodos/${node.id}/position`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          x: node.position.x,
          y: node.position.y,
        }),
      });
    } catch (error) {
      console.error('No se pudo guardar la posicion del nodo', error);
    }
  }, []);

  const persistNodesPositions = useCallback(async (nodesToPersist) => {
    if (!Array.isArray(nodesToPersist) || nodesToPersist.length === 0) return;

    try {
      await fetch(`${API_BASE}/api/nodos/positions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          positions: nodesToPersist.map((node) => ({
            id: node.id,
            x: node.position?.x,
            y: node.position?.y,
          })),
        }),
      });
    } catch (error) {
      console.error('No se pudieron guardar las posiciones de nodos', error);
    }
  }, []);

  const handleNodeDragStop = useCallback(
    (_event, node) => {
      persistNodePosition(node);
    },
    [persistNodePosition]
  );

  const handleNodeClick = useCallback((_event, node) => {
    setSelectedNodeId(node.id);
    setTracerouteResult(null);
    setTracerouteError('');
    setTracerouteTitle('');
  }, []);

  const closeNodeModal = useCallback(() => {
    setSelectedNodeId(null);
    setTracerouteResult(null);
    setTracerouteError('');
    setTracerouteTitle('');
  }, []);

  const runTraceroute = useCallback(async (target, title) => {
    setTracerouteLoading(true);
    setTracerouteResult(null);
    setTracerouteError('');
    setTracerouteTitle(title);

    try {
      const response = await fetch(`${API_BASE}/api/traceroute?target=${encodeURIComponent(target)}`);
      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data?.error || 'No se pudo ejecutar traceroute');
      }

      setTracerouteResult(data);
    } catch (error) {
      setTracerouteError(error?.message || 'Error ejecutando traceroute');
    } finally {
      setTracerouteLoading(false);
    }
  }, []);

  useEffect(() => {
    socket.on('network-sync', (data) => {
      processNetworkData(data);
      if (data.publicIp) setPublicIp(data.publicIp);
    });

    socket.on('network-update', (data) => {
      processNetworkData(data);
      if (data.publicIp) setPublicIp(data.publicIp);
    });

    socket.on('wan-update', (data) => {
      setWanData(data);
    });

    // Carga inicial del estado WAN por REST (por si el WebSocket llegó tarde)
    // Carga inicial movida a otro useEffect para evitar un loop de re-renders infinito

    return () => {
      socket.off('network-sync');
      socket.off('network-update');
      socket.off('wan-update');
    };
  }, [processNetworkData]);

  // Carga inicial del estado WAN por REST movido aca para evitar loop de renders
  useEffect(() => {
    fetch(`${API_BASE}/api/wan-status`).then(r => r.json()).then(setWanData).catch(() => {});
  }, []);

  useEffect(() => {
    loadViews();
  }, [loadViews]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(VIEW_STORAGE_KEY, selectedViewId);
    }
  }, [selectedViewId]);

  useEffect(() => {
    const loadSnapshotByView = async () => {
      try {
        const response = await fetch(`${API_BASE}/api/network-snapshot?viewId=${encodeURIComponent(selectedViewId)}`);
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.success) return;
        processNetworkData(payload);
        if (payload.publicIp) {
          setPublicIp(payload.publicIp);
        }
      } catch {
        // Ignorar para no interrumpir la app.
      }
    };

    loadSnapshotByView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedViewId]);


  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('pruebaredes_theme', theme);
    }
    if (typeof document !== 'undefined') {
      document.documentElement.style.colorScheme = theme;
    }
  }, [theme]);

  const autoLayout = useCallback(() => {
    const { nodes: laidNodes, edges: laidEdges } = getLayoutedElements(nodes, edges);
    setNodes(laidNodes);
    setEdges(laidEdges);
    persistNodesPositions(laidNodes);
  }, [nodes, edges, setNodes, setEdges, persistNodesPositions]);

  const confirmAutoLayout = useCallback(async () => {
    const result = await Swal.fire({
      title: 'Reacomodar nodos en Árbol',
      text: 'Si seleccionas esta opción, la vista se reacomodará automáticamente.',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Sí, reacomodar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#7c3aed',
      cancelButtonColor: '#6b7280',
      reverseButtons: true,
      focusCancel: true,
    });

    if (!result.isConfirmed) return;
    autoLayout();
  }, [autoLayout]);

  const linkCountByNode = edges.reduce((acc, edge) => {
    acc[edge.source] = (acc[edge.source] || 0) + 1;
    acc[edge.target] = (acc[edge.target] || 0) + 1;
    return acc;
  }, {});

  const selectedNode = selectedNodeId ? nodes.find((node) => node.id === selectedNodeId) || null : null;
  const selectedNodeLinks = selectedNode
    ? edges.filter((edge) => edge.source === selectedNode.id || edge.target === selectedNode.id)
    : [];
  const selectedNodeEvents = selectedNode
    ? logs.filter((log) => String(log.nodo_id) === String(selectedNode.id)).slice(0, 8)
    : [];
  const selectedNodeRamHasGb = selectedNode
    ? hasPositiveMetric(selectedNode.data.rawRamUsedGb) || hasPositiveMetric(selectedNode.data.rawRamTotalGb)
    : false;
  const selectedNodeDiskHasGb = selectedNode
    ? hasPositiveMetric(selectedNode.data.rawDiskUsedGb) || hasPositiveMetric(selectedNode.data.rawDiskTotalGb)
    : false;
  const selectedNodeRamHasPct = selectedNode
    ? hasMetricNumber(selectedNode.data.rawRam) && (Number(selectedNode.data.rawRam) > 0 || selectedNodeRamHasGb)
    : false;
  const selectedNodeDiskHasPct = selectedNode
    ? hasMetricNumber(selectedNode.data.rawDisk) && (Number(selectedNode.data.rawDisk) > 0 || selectedNodeDiskHasGb)
    : false;
  const selectedNodeCpuHasData = selectedNode
    ? hasMetricNumber(selectedNode.data.rawCpu) && (Number(selectedNode.data.rawCpu) > 0 || selectedNodeRamHasGb || selectedNodeDiskHasGb)
    : false;
  const selectedNodeHasPerformanceData = selectedNodeCpuHasData || selectedNodeRamHasPct || selectedNodeDiskHasPct || selectedNodeRamHasGb || selectedNodeDiskHasGb;
  const selectedView = views.find((view) => view.id === selectedViewId) || null;

  const isDark = theme === 'dark';
  const appBg = isDark ? '#0b1220' : '#f0f2f5';
  const loginGradient = 'linear-gradient(135deg, #09090b 0%, #1e1b4b 50%, #020617 100%)';
  const headerBg = loginGradient;
  const headerText = '#ffffff';
  const topbarMuted = '#94a3b8';
  const surfaceBg = isDark ? '#111827' : '#ffffff';
  const textPrimary = isDark ? '#e5e7eb' : '#111827';
  const textMuted = isDark ? '#94a3b8' : '#6b7280';
  const tableHeaderBg = isDark ? '#1e293b' : '#f6f8fa';
  const modalOverlay = isDark ? 'rgba(2, 6, 23, 0.78)' : 'rgba(0, 0, 0, 0.45)';
  const gridColor = isDark ? '#334155' : '#cccccc';
  const sidePanelBg = isDark ? '#111827' : '#f8fafc';
  const sidePanelText = isDark ? '#e5e7eb' : '#111827';
  const borderColor = isDark ? '#334155' : '#e5e7eb';
  const inputBg = isDark ? '#0f172a' : '#ffffff';
  const inputBorder = isDark ? '#334155' : '#cbd5e1';
  const cardShadow = isDark ? '0 2px 10px rgba(0,0,0,0.35)' : '0 2px 10px rgba(0,0,0,0.08)';
  const logPanelBg = isDark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)';
  const logPanelText = isDark ? '#86efac' : '#166534';
  const topbarBtnBase = {
    padding: '7px 12px',
    color: 'white',
    border: '1px solid transparent',
    borderRadius: '7px',
    cursor: 'pointer',
    fontWeight: '700',
    fontSize: '12px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    letterSpacing: '0.01em',
  };
  function hasMetricNumber(value) {
    return Number.isFinite(Number(value));
  }
  function hasPositiveMetric(value) {
    return hasMetricNumber(value) && Number(value) > 0;
  }
  function formatUsageGb(used, total) {
    const hasUsed = Number.isFinite(Number(used));
    const hasTotal = Number.isFinite(Number(total));
    if (!hasUsed && !hasTotal) return 'N/A';
    if (hasUsed && hasTotal) return `${Number(used).toFixed(2)} / ${Number(total).toFixed(2)} GB`;
    if (hasUsed) return `${Number(used).toFixed(2)} GB usados`;
    return `${Number(total).toFixed(2)} GB totales`;
  }
  function renderMetricBar(percent, warningThreshold = 75, dangerThreshold = 90) {
    if (!hasMetricNumber(percent)) return null;
    const value = Math.max(0, Math.min(100, Number(percent)));
    const fillColor = value >= dangerThreshold ? '#ef4444' : value >= warningThreshold ? '#f59e0b' : '#22c55e';
    return (
      <div style={{ width: '100%', minWidth: '90px', marginTop: '4px', height: '6px', background: isDark ? '#334155' : '#cbd5e1', borderRadius: '4px', overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${value}%`, background: fillColor }} />
      </div>
    );
  }
  function usagePercentFromGb(used, total) {
    if (!hasMetricNumber(used) || !hasMetricNumber(total)) return null;
    const u = Number(used);
    const t = Number(total);
    if (t <= 0) return null;
    return Math.max(0, Math.min(100, Math.round((u / t) * 100)));
  }

  if (!isLoggedIn) return <LoginScreen onLogin={() => setIsLoggedIn(true)} />;

  return (
    <div style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'column', background: appBg, color: textPrimary }}>
      <header
        className="topbar-shell"
        style={{
          background: headerBg,
          color: headerText,
          borderBottom: '1px solid rgba(99, 102, 241, 0.35)',
        }}
      >
        <div className="topbar-row">
          <div className="topbar-brand">
            <img
              src="/Charlotte.png"
              alt="Charlotte"
              className="topbar-brand-logo"
            />
            <div>
              <h1 style={{ margin: 0, fontSize: '36px', fontWeight: 800 }}>Charlotte</h1>
              <p style={{ margin: '4px 0 0', fontSize: '12px', color: topbarMuted }}>NOC · Monitor de Infraestructura Activa</p>
            </div>
          </div>
          <div className="topbar-actions">
            <button
              className="topbar-btn"
              onClick={() => setIsViewsSidebarCollapsed((prev) => !prev)}
              title={isViewsSidebarCollapsed ? 'Mostrar menú de vistas' : 'Ocultar menú de vistas'}
              style={{
                ...topbarBtnBase,
                background: '#1f2937',
                borderColor: '#4b5563',
              }}
            >
              <MonoIcon>
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16" />
                <path d="M12 9h6" />
                <path d="M12 13h6" />
              </MonoIcon>
              Vistas
            </button>

            <button
              className="topbar-btn"
              onClick={confirmAutoLayout}
              disabled={viewMode !== 'map'}
              title="Ordenar en Árbol"
              style={{
                ...topbarBtnBase,
                background: viewMode === 'map' ? '#7c3aed' : (isDark ? '#374151' : '#64748b'),
                borderColor: viewMode === 'map' ? '#a78bfa' : (isDark ? '#4b5563' : '#94a3b8'),
                cursor: viewMode === 'map' ? 'pointer' : 'not-allowed',
              }}
            >
              <MonoIcon>
                <circle cx="6" cy="18" r="2" />
                <circle cx="18" cy="18" r="2" />
                <circle cx="12" cy="6" r="2" />
                <path d="M12 8v4" />
                <path d="M8 14h8" />
                <path d="M6 16v-2" />
                <path d="M18 16v-2" />
              </MonoIcon>
              Árbol
            </button>

            <button
              className="topbar-btn"
              onClick={() => setViewMode('map')}
              title="Vista Mapa"
              style={{
                ...topbarBtnBase,
                background: viewMode === 'map' ? '#0ea5e9' : (isDark ? '#374151' : '#64748b'),
                borderColor: viewMode === 'map' ? '#7dd3fc' : (isDark ? '#4b5563' : '#94a3b8'),
              }}
            >
              <MonoIcon>
                <path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z" />
                <path d="M9 3v15" />
                <path d="M15 6v15" />
              </MonoIcon>
              Mapa
            </button>

            <button
              className="topbar-btn"
              onClick={() => setViewMode('table')}
              title="Vista Tabla"
              style={{
                ...topbarBtnBase,
                background: viewMode === 'table' ? '#0ea5e9' : (isDark ? '#374151' : '#64748b'),
                borderColor: viewMode === 'table' ? '#7dd3fc' : (isDark ? '#4b5563' : '#94a3b8'),
              }}
            >
              <MonoIcon>
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M3 10h18" />
                <path d="M9 4v16" />
                <path d="M15 4v16" />
              </MonoIcon>
              Tabla
            </button>

            <button
              className="topbar-btn"
              onClick={() => setViewMode('wan')}
              title="Monitor WAN"
              style={{
                ...topbarBtnBase,
                background: viewMode === 'wan' ? '#16a34a' : (isDark ? '#374151' : '#64748b'),
                borderColor: viewMode === 'wan' ? '#4ade80' : (isDark ? '#4b5563' : '#94a3b8'),
              }}
            >
              <MonoIcon>
                <circle cx="12" cy="12" r="9" />
                <path d="M3 12h18" />
                <path d="M12 3a14 14 0 0 1 0 18" />
                <path d="M12 3a14 14 0 0 0 0 18" />
              </MonoIcon>
              WAN
            </button>

            <button
              className="topbar-btn"
              onClick={() => setViewMode('alerts')}
              title="Alertas"
              style={{
                ...topbarBtnBase,
                background: viewMode === 'alerts' ? '#7c3aed' : (isDark ? '#374151' : '#64748b'),
                borderColor: viewMode === 'alerts' ? '#c4b5fd' : (isDark ? '#4b5563' : '#94a3b8'),
              }}
            >
              <MonoIcon>
                <path d="M15 17h5l-1.4-1.4a2 2 0 0 1-.6-1.4V11a6 6 0 1 0-12 0v3.2a2 2 0 0 1-.6 1.4L4 17h5" />
                <path d="M10 17a2 2 0 0 0 4 0" />
              </MonoIcon>
              Alertas
            </button>

            <button
              className="topbar-btn"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              title="Cambiar tema"
              style={{
                ...topbarBtnBase,
                background: theme === 'dark' ? '#16a34a' : '#0ea5e9',
                borderColor: theme === 'dark' ? '#4ade80' : '#7dd3fc',
              }}
            >
              {theme === 'dark' ? (
                <MonoIcon>
                  <path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" />
                </MonoIcon>
              ) : (
                <MonoIcon>
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2" />
                  <path d="M12 20v2" />
                  <path d="M4.9 4.9l1.4 1.4" />
                  <path d="M17.7 17.7l1.4 1.4" />
                  <path d="M2 12h2" />
                  <path d="M20 12h2" />
                  <path d="M4.9 19.1l1.4-1.4" />
                  <path d="M17.7 6.3l1.4-1.4" />
                </MonoIcon>
              )}
              Tema
            </button>

            <button
              className="topbar-btn"
              onClick={() => {
                sessionStorage.removeItem('noc_auth');
                setIsLoggedIn(false);
              }}
              title="Cerrar sesión"
              style={{
                ...topbarBtnBase,
                background: isDark ? '#1f2937' : '#64748b',
                borderColor: isDark ? '#4b5563' : '#94a3b8',
                color: isDark ? '#d1d5db' : '#f8fafc',
              }}
            >
              <MonoIcon>
                <path d="M12 2v10" />
                <path d="M6.2 5.2a8 8 0 1 0 11.6 0" />
              </MonoIcon>
              Salir
            </button>
          </div>
        </div>

        <div className="topbar-meta">
          <span>
            Último escaneo: <strong>{lastUpdate}</strong>
          </span>
          {(() => {
            const isp = detectIsp(publicIp);
            return (
              <span
                className="topbar-ip-chip"
                style={{
                  background: isp ? isp.color : '#374151',
                }}
              >
                <MonoIcon>
                  <circle cx="12" cy="12" r="9" />
                  <path d="M3 12h18" />
                  <path d="M12 3a14 14 0 0 1 0 18" />
                  <path d="M12 3a14 14 0 0 0 0 18" />
                </MonoIcon>
                {isp ? isp.name : 'Internet'}: {publicIp || 'Detectando...'}
              </span>
            );
          })()}
        </div>
      </header>

      <div className="app-main-shell" style={{ flex: 1, backgroundColor: appBg }}>
        <aside
          className={`views-sidebar${isViewsSidebarCollapsed ? ' is-collapsed' : ''}`}
          style={{
            background: sidePanelBg,
            color: sidePanelText,
            '--views-border-color': borderColor,
            '--views-icon-bg': isDark ? '#1f2937' : '#e2e8f0',
            '--views-icon-border': isDark ? '#475569' : '#cbd5e1',
            '--views-icon-text': isDark ? '#e5e7eb' : '#1f2937',
            '--views-btn-bg': isDark ? '#1e293b' : '#f8fafc',
            '--views-btn-border': isDark ? '#334155' : '#cbd5e1',
            '--views-btn-text': isDark ? '#e5e7eb' : '#0f172a',
            '--views-empty-text': isDark ? '#94a3b8' : '#64748b',
            '--views-item-bg': isDark ? '#0f172a' : '#ffffff',
            '--views-item-border': isDark ? '#334155' : '#cbd5e1',
            '--views-item-text': isDark ? '#cbd5e1' : '#0f172a',
            '--views-item-hover-border': isDark ? '#64748b' : '#94a3b8',
            '--views-item-hover-text': isDark ? '#ffffff' : '#0b1728',
            '--views-item-active-bg': isDark ? '#082f49' : '#e0f2fe',
            '--views-item-active-border': isDark ? '#38bdf8' : '#0284c7',
            '--views-item-active-text': isDark ? '#e0f2fe' : '#0c4a6e',
            '--views-dot': isDark ? '#64748b' : '#94a3b8',
            '--views-dot-active': isDark ? '#38bdf8' : '#0284c7',
          }}
        >
          <div className="views-sidebar-head">
            <div>
              {!isViewsSidebarCollapsed ? (
                <>
                  <h3 style={{ margin: 0, fontSize: '14px', color: sidePanelText }}>Vistas de Red</h3>
                  <p style={{ margin: '4px 0 0', fontSize: '11px', color: textMuted }}>
                    {selectedView?.nombre || 'Selecciona una vista'}
                  </p>
                </>
              ) : (
                <strong style={{ fontSize: '12px' }}>VR</strong>
              )}
            </div>

            <button
              onClick={handleCreateView}
              className="views-sidebar-icon-btn"
              title="Agregar vista"
              aria-label="Agregar vista"
            >
              <MonoIcon size={14}>
                <path d="M12 5v14" />
                <path d="M5 12h14" />
              </MonoIcon>
            </button>
          </div>

          <div className="views-sidebar-actions">
            <button
              onClick={handleRenameView}
              disabled={!selectedView}
              className="views-sidebar-action-btn"
              title="Editar nombre de vista"
            >
              <MonoIcon size={14}>
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
              </MonoIcon>
              <span className="views-sidebar-btn-label">Editar</span>
            </button>

            <button
              onClick={handleDeleteView}
              disabled={!selectedView || selectedViewId === 'default'}
              className="views-sidebar-action-btn danger"
              title={selectedViewId === 'default' ? 'La vista principal no se puede eliminar' : 'Eliminar vista'}
            >
              <MonoIcon size={14}>
                <path d="M3 6h18" />
                <path d="M8 6V4h8v2" />
                <path d="M6 6l1 14h10l1-14" />
              </MonoIcon>
              <span className="views-sidebar-btn-label">Eliminar</span>
            </button>
          </div>

          <div className="views-sidebar-list">
            {views.length === 0 ? (
              <p className="views-sidebar-empty">No hay vistas registradas</p>
            ) : (
              views.map((view) => (
                <button
                  key={`view-sidebar-${view.id}`}
                  className={`views-sidebar-item${view.id === selectedViewId ? ' active' : ''}`}
                  onClick={() => setSelectedViewId(view.id)}
                  title={view.nombre}
                >
                  <span className="views-sidebar-item-dot" />
                  <span className="views-sidebar-item-label">{view.nombre}</span>
                </button>
              ))
            )}
          </div>
        </aside>

        <button
          className={`views-sidebar-drawer-btn ${isViewsSidebarCollapsed ? 'is-collapsed' : 'is-expanded'}`}
          onClick={() => setIsViewsSidebarCollapsed((prev) => !prev)}
          title={isViewsSidebarCollapsed ? 'Mostrar menu de vistas' : 'Ocultar menu de vistas'}
          aria-label={isViewsSidebarCollapsed ? 'Mostrar menu de vistas' : 'Ocultar menu de vistas'}
          style={{
            background: isDark ? '#0f172a' : '#ffffff',
            color: isDark ? '#e5e7eb' : '#0f172a',
            borderColor: borderColor,
          }}
        >
          {isViewsSidebarCollapsed ? (
            <MonoIcon size={15}>
              <path d="M9 6l6 6-6 6" />
              <path d="M4 4v16" />
            </MonoIcon>
          ) : (
            <MonoIcon size={15}>
              <path d="M15 6l-6 6 6 6" />
              <path d="M20 4v16" />
            </MonoIcon>
          )}
        </button>

        <div className="app-main-content" style={{ backgroundColor: appBg }}>
        {viewMode === 'map' ? (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={handleNodeClick}
            onPaneClick={closeNodeModal}
            nodeTypes={NODE_TYPES}
            onNodeDragStop={handleNodeDragStop}
            fitView
            attributionPosition="bottom-right"
          >
            <Background color={gridColor} gap={16} />
            <Controls />
            <MiniMap nodeStrokeColor={() => (isDark ? '#0f172a' : '#94a3b8')} nodeColor={(node) => node.style?.background || '#64748b'} />

            <Panel
              position="bottom-left"
              style={{
                background: logPanelBg,
                color: logPanelText,
                padding: '10px',
                borderRadius: '5px',
                fontFamily: 'monospace',
                width: '350px',
                maxHeight: isHistoryCollapsed ? 'auto' : '200px',
                overflowY: isHistoryCollapsed ? 'hidden' : 'auto',
                pointerEvents: 'all',
                border: `1px solid ${borderColor}`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: isHistoryCollapsed ? 0 : '10px' }}>
                <h3 style={{ margin: 0, color: sidePanelText, fontSize: '14px' }}>Historial Reciente</h3>
                <button
                  onClick={() => setIsHistoryCollapsed((prev) => !prev)}
                  style={{
                    background: isDark ? '#374151' : '#e5e7eb',
                    color: isDark ? '#e5e7eb' : '#111827',
                    border: `1px solid ${borderColor}`,
                    borderRadius: '4px',
                    padding: '3px 8px',
                    fontSize: '11px',
                    cursor: 'pointer',
                    fontWeight: 'bold',
                  }}
                >
                  {isHistoryCollapsed ? 'Maximizar' : 'Minimizar'}
                </button>
              </div>
              {!isHistoryCollapsed && (
                <>
                  {logs.length === 0 ? <p style={{ margin: 0, opacity: 0.75, color: textMuted }}>No hay eventos registrados</p> : null}
                  {logs.map((log) => (
                    <div
                      key={log.id}
                      style={{ marginBottom: '5px', fontSize: '11px', borderBottom: `1px solid ${borderColor}`, paddingBottom: '3px' }}
                    >
                      <span style={{ color: textMuted }}>[{new Date(log.fecha_hora).toLocaleTimeString()}]</span> {log.evento}
                    </div>
                  ))}
                </>
              )}
            </Panel>

            <Panel position="top-right" style={{ pointerEvents: 'all' }}>
              <div
                style={{
                  background: sidePanelBg,
                  padding: '15px',
                  borderRadius: '8px',
                  color: sidePanelText,
                  width: '300px',
                  boxShadow: cardShadow,
                  maxHeight: isToolsPanelCollapsed ? 'auto' : '90vh',
                  overflowY: isToolsPanelCollapsed ? 'hidden' : 'auto',
                  border: `1px solid ${borderColor}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: isToolsPanelCollapsed ? 0 : '15px' }}>
                  <h3 style={{ margin: 0, fontSize: '16px' }}>Herramientas</h3>
                  <button
                    onClick={() => setIsToolsPanelCollapsed((prev) => !prev)}
                    style={{
                      background: isDark ? '#374151' : '#e5e7eb',
                      color: isDark ? '#e5e7eb' : '#111827',
                      border: `1px solid ${borderColor}`,
                      borderRadius: '4px',
                      padding: '3px 8px',
                      fontSize: '11px',
                      cursor: 'pointer',
                      fontWeight: 'bold',
                    }}
                  >
                    {isToolsPanelCollapsed ? 'Maximizar' : 'Minimizar'}
                  </button>
                </div>
                {!isToolsPanelCollapsed && (
                  <>
                <h3 style={{ margin: '0 0 15px 0', fontSize: '16px' }}>Anadir Nodo Individual</h3>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const formData = new FormData(e.target);
                    const nuevoId = `nodo_${Date.now()}`;

                    await fetch(`${API_BASE}/api/nodos`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        id: nuevoId,
                        label: formData.get('label'),
                        ip: formData.get('ip'),
                        type: formData.get('type'),
                        view_id: selectedViewId,
                      }),
                    });

                    const padreId = formData.get('padre');
                    if (padreId) {
                      await fetch(`${API_BASE}/api/enlaces`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          id: `link_${Date.now()}`,
                          source: padreId,
                          target: nuevoId,
                          view_id: selectedViewId,
                        }),
                      });
                    }

                    e.target.reset();
                  }}
                >
                  <input
                    required
                    name="label"
                    placeholder="Nombre (Ej: OLT Calle 5)"
                    style={{ width: '100%', marginBottom: '10px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}
                  />
                  <input
                    required
                    name="ip"
                    placeholder="Direccion IP"
                    style={{ width: '100%', marginBottom: '10px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}
                  />
                  <select name="type" style={{ width: '100%', marginBottom: '10px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}>
                    <option value="router">Router</option>
                    <option value="switch">Switch</option>
                    <option value="servidor">Servidor</option>
                    <option value="olt">OLT</option>
                    <option value="camara">Camara / NVR</option>
                    <option value="impresora">Impresora</option>
                    <option value="antena">Antena / Radio</option>
                    <option value="firewall">Firewall</option>
                  </select>
                  <select
                    name="padre"
                    style={{ width: '100%', marginBottom: '10px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}
                  >
                    <option value="">(Nodo Raiz / Desconectado)</option>
                    {nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        Conectar a: {n.data.rawLabel}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    style={{
                      width: '100%',
                      padding: '8px',
                      background: '#3498db',
                      color: 'white',
                      border: 'none',
                      cursor: 'pointer',
                      borderRadius: '4px',
                    }}
                  >
                    Guardar Instante
                  </button>
                </form>

                <hr style={{ borderColor: borderColor, margin: '20px 0' }} />

                <h3 style={{ margin: '0 0 5px 0', fontSize: '14px', color: '#f39c12' }}>Rastreador Automatico</h3>
                <p style={{ margin: '0 0 15px 0', fontSize: '11px', color: textMuted, lineHeight: 1.2 }}>
                  Escanea 254 IPs y agrega al mapa las que respondan Ping.
                </p>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const formData = new FormData(e.target);

                    await fetch(`${API_BASE}/api/scan`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        baseIp: formData.get('baseIp'),
                        baseName: formData.get('baseName'),
                        mascara: formData.get('mascara'),
                        type: formData.get('type'),
                        padreId: formData.get('padre'),
                        viewId: selectedViewId,
                      }),
                    });

                    e.target.reset();
                  }}
                >
                  <input
                    required
                    name="baseIp"
                    placeholder="Red Base (Ej: 192.168.1)"
                    pattern="^([0-9]{1,3}\.){2}[0-9]{1,3}$"
                    title="Solo los primeros 3 bloques, ej: 192.168.1"
                    style={{ width: '100%', marginBottom: '10px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}
                  />
                  <input
                    required
                    name="mascara"
                    defaultValue="255.255.255.0"
                    placeholder="Mascara (Ej: 255.255.255.0)"
                    style={{ width: '100%', marginBottom: '10px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}
                  />
                  <input
                    required
                    name="baseName"
                    placeholder="Prefijo Nombre (Ej: Oficina)"
                    style={{ width: '100%', marginBottom: '10px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}
                  />

                  <select name="type" style={{ width: '100%', marginBottom: '10px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}>
                    <option value="computadora">PC de Usuario / Laptop</option>
                    <option value="camara">Camaras IP CCTV</option>
                    <option value="impresora">Impresora Red</option>
                    <option value="voip">Telefono IP</option>
                    <option value="servidor">Servidores Genericos</option>
                  </select>
                  <select
                    name="padre"
                    style={{ width: '100%', marginBottom: '15px', padding: '5px', boxSizing: 'border-box', background: inputBg, color: sidePanelText, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}
                  >
                    <option value="">Vincular todos a: (Raiz)</option>
                    {nodes.map((n) => (
                      <option key={`auto-${n.id}`} value={n.id}>
                        Vincular todos a: {n.data.rawLabel}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    style={{
                      width: '100%',
                      padding: '8px',
                      background: '#f39c12',
                      color: 'white',
                      border: 'none',
                      cursor: 'pointer',
                      borderRadius: '4px',
                      fontWeight: 'bold',
                    }}
                  >
                    INICIAR BARRIDO
                  </button>
                </form>
                  </>
                )}
              </div>
            </Panel>
          </ReactFlow>
        ) : viewMode === 'wan' ? (
          <WanMonitorView
            wanData={wanData}
            apiBase={API_BASE}
            onUpdated={(fresh) => setWanData(fresh)}
            theme={theme}
          />
        ) : viewMode === 'alerts' ? (
          <AlertsConfigView apiBase={API_BASE} theme={theme} />
        ) : (
          <div style={{ padding: '20px', height: '100%', overflowY: 'auto', color: textPrimary }}>
            <div
              style={{
                background: surfaceBg,
                borderRadius: '8px',
                padding: '14px',
                marginBottom: '16px',
                boxShadow: cardShadow,
                border: `1px solid ${borderColor}`,
              }}
            >
              <h3 style={{ marginTop: 0, marginBottom: '8px' }}>Herramientas de Red</h3>
              <p style={{ margin: '0 0 12px 0', color: textMuted, fontSize: '12px' }}>
                Abre un modal para añadir nodos o ejecutar barridos sin saturar la vista tabla.
              </p>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  onClick={() => setTableToolsModal('add-node')}
                  style={{ background: '#3498db', color: 'white', border: 'none', borderRadius: '6px', padding: '8px 12px', cursor: 'pointer', fontWeight: 'bold' }}
                >
                  Añadir Nodo Individual
                </button>
                <button
                  onClick={() => setTableToolsModal('scan')}
                  style={{ background: '#f39c12', color: 'white', border: 'none', borderRadius: '6px', padding: '8px 12px', cursor: 'pointer', fontWeight: 'bold' }}
                >
                  Rastreador Automático
                </button>
              </div>
            </div>

            {tableToolsModal ? (
              <div
                onClick={() => setTableToolsModal(null)}
                style={{
                  position: 'fixed',
                  inset: 0,
                  background: modalOverlay,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  zIndex: 10001,
                  padding: '20px',
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: 'min(520px, 96vw)',
                    maxHeight: '90vh',
                    overflowY: 'auto',
                    background: surfaceBg,
                    color: textPrimary,
                    borderRadius: '10px',
                    boxShadow: '0 20px 50px rgba(0,0,0,0.3)',
                    padding: '16px',
                    border: `1px solid ${borderColor}`,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <h3 style={{ margin: 0 }}>
                      {tableToolsModal === 'add-node' ? 'Añadir Nodo Individual' : 'Rastreador Automático'}
                    </h3>
                    <button
                      onClick={() => setTableToolsModal(null)}
                      style={{ background: '#ef4444', color: '#fff', border: 'none', borderRadius: '6px', padding: '6px 10px', cursor: 'pointer', fontWeight: 'bold' }}
                    >
                      Cerrar
                    </button>
                  </div>

                  {tableToolsModal === 'add-node' ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const formData = new FormData(e.target);
                        const nuevoId = `nodo_${Date.now()}`;

                        await fetch(`${API_BASE}/api/nodos`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            id: nuevoId,
                            label: formData.get('label'),
                            ip: formData.get('ip'),
                            type: formData.get('type'),
                            view_id: selectedViewId,
                          }),
                        });

                        const padreId = formData.get('padre');
                        if (padreId) {
                          await fetch(`${API_BASE}/api/enlaces`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              id: `link_${Date.now()}`,
                              source: padreId,
                              target: nuevoId,
                              view_id: selectedViewId,
                            }),
                          });
                        }

                        e.target.reset();
                        setTableToolsModal(null);
                      }}
                    >
                      <input required name="label" placeholder="Nombre (Ej: OLT Calle 5)" style={{ width: '100%', marginBottom: '10px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }} />
                      <input required name="ip" placeholder="Direccion IP" style={{ width: '100%', marginBottom: '10px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }} />
                      <select name="type" style={{ width: '100%', marginBottom: '10px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}>
                        <option value="router">Router</option>
                        <option value="switch">Switch</option>
                        <option value="servidor">Servidor</option>
                        <option value="olt">OLT</option>
                        <option value="camara">Camara / NVR</option>
                        <option value="impresora">Impresora</option>
                        <option value="antena">Antena / Radio</option>
                        <option value="firewall">Firewall</option>
                      </select>
                      <select name="padre" style={{ width: '100%', marginBottom: '12px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}>
                        <option value="">(Nodo Raiz / Desconectado)</option>
                        {nodes.map((n) => (
                          <option key={`table-modal-manual-${n.id}`} value={n.id}>
                            Conectar a: {n.data.rawLabel}
                          </option>
                        ))}
                      </select>
                      <button type="submit" style={{ width: '100%', padding: '8px', background: '#3498db', color: 'white', border: 'none', cursor: 'pointer', borderRadius: '4px', fontWeight: 'bold' }}>
                        Guardar Instante
                      </button>
                    </form>
                  ) : (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const formData = new FormData(e.target);

                        await fetch(`${API_BASE}/api/scan`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            baseIp: formData.get('baseIp'),
                            baseName: formData.get('baseName'),
                            mascara: formData.get('mascara'),
                            type: formData.get('type'),
                            padreId: formData.get('padre'),
                            viewId: selectedViewId,
                          }),
                        });

                        e.target.reset();
                        setTableToolsModal(null);
                      }}
                    >
                      <p style={{ margin: '0 0 12px 0', fontSize: '12px', color: textMuted, lineHeight: 1.2 }}>
                        Escanea 254 IPs y agrega al mapa las que respondan Ping.
                      </p>
                      <input required name="baseIp" placeholder="Red Base (Ej: 192.168.1)" pattern="^([0-9]{1,3}\\.){2}[0-9]{1,3}$" title="Solo los primeros 3 bloques, ej: 192.168.1" style={{ width: '100%', marginBottom: '10px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }} />
                      <input required name="mascara" defaultValue="255.255.255.0" placeholder="Mascara (Ej: 255.255.255.0)" style={{ width: '100%', marginBottom: '10px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }} />
                      <input required name="baseName" placeholder="Prefijo Nombre (Ej: Oficina)" style={{ width: '100%', marginBottom: '10px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }} />
                      <select name="type" style={{ width: '100%', marginBottom: '10px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}>
                        <option value="computadora">PC de Usuario / Laptop</option>
                        <option value="camara">Camaras IP CCTV</option>
                        <option value="impresora">Impresora Red</option>
                        <option value="voip">Telefono IP</option>
                        <option value="servidor">Servidores Genericos</option>
                      </select>
                      <select name="padre" style={{ width: '100%', marginBottom: '12px', padding: '7px', boxSizing: 'border-box', background: inputBg, color: textPrimary, border: `1px solid ${inputBorder}`, borderRadius: '4px' }}>
                        <option value="">Vincular todos a: (Raiz)</option>
                        {nodes.map((n) => (
                          <option key={`table-modal-scan-${n.id}`} value={n.id}>
                            Vincular todos a: {n.data.rawLabel}
                          </option>
                        ))}
                      </select>
                      <button type="submit" style={{ width: '100%', padding: '8px', background: '#f39c12', color: 'white', border: 'none', cursor: 'pointer', borderRadius: '4px', fontWeight: 'bold' }}>
                        INICIAR BARRIDO
                      </button>
                    </form>
                  )}
                </div>
              </div>
            ) : null}

            <div
              style={{
                background: surfaceBg,
                borderRadius: '8px',
                padding: '14px',
                marginBottom: '16px',
                boxShadow: cardShadow,
                border: `1px solid ${borderColor}`,
              }}
            >
              <h3 style={{ marginTop: 0, marginBottom: '12px' }}>Equipos</h3>
              <div style={{ overflowX: 'auto' }}>
                <table className="equipos-table" style={{ width: '100%', borderCollapse: 'collapse', minWidth: '980px', color: textPrimary }}>
                  <thead>
                    <tr style={{ background: tableHeaderBg, textAlign: 'left' }}>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Nombre</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>IP</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Latencia</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Perdida</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>CPU</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>RAM (GB)</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Almacenamiento (GB)</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Hostname</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Tipo</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Estado</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Enlaces</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nodes.length === 0 ? (
                      <tr>
                        <td colSpan={12} style={{ border: `1px solid ${borderColor}`, padding: '10px', color: textMuted }}>
                          Sin equipos registrados
                        </td>
                      </tr>
                    ) : (
                      nodes.map((node) => {
                        const isOnline = node.data.rawStatus === 'online';
                        const ramHasGb = hasPositiveMetric(node.data.rawRamUsedGb) || hasPositiveMetric(node.data.rawRamTotalGb);
                        const diskHasGb = hasPositiveMetric(node.data.rawDiskUsedGb) || hasPositiveMetric(node.data.rawDiskTotalGb);
                        const ramHasPct = hasMetricNumber(node.data.rawRam) && (Number(node.data.rawRam) > 0 || ramHasGb);
                        const diskHasPct = hasMetricNumber(node.data.rawDisk) && (Number(node.data.rawDisk) > 0 || diskHasGb);
                        const cpuHasData = hasMetricNumber(node.data.rawCpu) && (Number(node.data.rawCpu) > 0 || ramHasGb || diskHasGb);
                        const ramBarPercent = ramHasPct ? Number(node.data.rawRam) : usagePercentFromGb(node.data.rawRamUsedGb, node.data.rawRamTotalGb);
                        const diskBarPercent = diskHasPct ? Number(node.data.rawDisk) : usagePercentFromGb(node.data.rawDiskUsedGb, node.data.rawDiskTotalGb);
                        return (
                          <tr key={`tbl-node-${node.id}`}>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{node.data.rawLabel}</td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{node.data.rawIp}</td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>
                              {node.data.rawLatencyMs == null ? '-' : `${node.data.rawLatencyMs} ms`}
                            </td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px', color: (node.data.rawPacketLossPct || 0) > 0 ? '#f59e0b' : textPrimary, fontWeight: (node.data.rawPacketLossPct || 0) > 0 ? 'bold' : 'normal' }}>
                              {node.data.rawPacketLossPct == null ? '-' : `${node.data.rawPacketLossPct}%`}
                            </td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px', color: cpuHasData && Number(node.data.rawCpu) > 80 ? '#ef4444' : textPrimary, fontWeight: cpuHasData && Number(node.data.rawCpu) > 80 ? 'bold' : 'normal' }}>
                              {cpuHasData ? (
                                <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'stretch' }}>
                                  <div>{`${node.data.rawCpu}%`}</div>
                                  {renderMetricBar(node.data.rawCpu, 70, 85)}
                                </div>
                              ) : 'N/A'}
                            </td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px', color: ramHasPct && Number(node.data.rawRam) > 85 ? '#ef4444' : textPrimary, fontWeight: ramHasPct && Number(node.data.rawRam) > 85 ? 'bold' : 'normal' }}>
                              {!ramHasGb && !ramHasPct ? (
                                <div>N/A</div>
                              ) : (
                                <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'stretch' }}>
                                  {ramHasGb ? <div>{formatUsageGb(node.data.rawRamUsedGb, node.data.rawRamTotalGb)}</div> : null}
                                  {ramHasPct ? <div style={{ fontSize: '11px', opacity: 0.85 }}>{`${Math.max(0, Math.min(100, Math.round(Number(ramBarPercent ?? 0))))}%`}</div> : null}
                                  {renderMetricBar(ramBarPercent, 75, 90)}
                                </div>
                              )}
                            </td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px', color: diskHasPct && Number(node.data.rawDisk) > 90 ? '#ef4444' : textPrimary, fontWeight: diskHasPct && Number(node.data.rawDisk) > 90 ? 'bold' : 'normal' }}>
                              {!diskHasGb && !diskHasPct ? (
                                <div>N/A</div>
                              ) : (
                                <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'stretch' }}>
                                  {diskHasGb ? <div>{formatUsageGb(node.data.rawDiskUsedGb, node.data.rawDiskTotalGb)}</div> : null}
                                  {diskHasPct ? <div style={{ fontSize: '11px', opacity: 0.85 }}>{`${Math.max(0, Math.min(100, Math.round(Number(diskBarPercent ?? 0))))}%`}</div> : null}
                                  {renderMetricBar(diskBarPercent, 80, 92)}
                                </div>
                              )}
                            </td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>
                              {node.data.rawHostname || '-'}
                            </td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>
                              {String(node.data.rawType || '').toUpperCase()}
                            </td>
                            <td
                              style={{
                                border: `1px solid ${borderColor}`,
                                padding: '8px',
                                color: isOnline ? '#16a34a' : '#dc2626',
                                fontWeight: 'bold',
                              }}
                            >
                              {isOnline ? 'ONLINE' : 'OFFLINE'}
                            </td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{linkCountByNode[node.id] || 0}</td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>
                              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                <button
                                  onClick={() => setSelectedNodeId(node.id)}
                                  style={{ background: '#2563eb', color: 'white', border: 'none', borderRadius: '4px', padding: '5px 8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px' }}
                                >
                                  Detalle
                                </button>
                                <button
                                  onClick={async () => {
                                    await deleteNodeById(node.id, node.data.rawLabel);
                                  }}
                                  style={{ background: '#dc2626', color: 'white', border: 'none', borderRadius: '4px', padding: '5px 8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px' }}
                                >
                                  Eliminar
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div
              style={{
                background: surfaceBg,
                borderRadius: '8px',
                padding: '14px',
                marginBottom: '16px',
                boxShadow: cardShadow,
                border: `1px solid ${borderColor}`,
              }}
            >
              <h3 style={{ marginTop: 0, marginBottom: '12px' }}>Enlaces</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '640px', color: textPrimary }}>
                  <thead>
                    <tr style={{ background: tableHeaderBg, textAlign: 'left' }}>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>ID</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Origen</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Destino</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>IP Publica</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {edges.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ border: `1px solid ${borderColor}`, padding: '10px', color: textMuted }}>
                          Sin enlaces registrados
                        </td>
                      </tr>
                    ) : (
                      edges.map((edge) => {
                        const isUp = edge.rawStatus !== 'down';
                        return (
                          <tr key={`tbl-edge-${edge.id}`}>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{edge.id}</td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{edge.source}</td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{edge.target}</td>
                            <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{edge.rawPublicIp || '-'}</td>
                            <td
                              style={{
                                border: `1px solid ${borderColor}`,
                                padding: '8px',
                                color: isUp ? '#16a34a' : '#dc2626',
                                fontWeight: 'bold',
                              }}
                            >
                              {isUp ? 'UP' : 'DOWN'}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div
              style={{
                background: surfaceBg,
                borderRadius: '8px',
                padding: '14px',
                boxShadow: cardShadow,
                border: `1px solid ${borderColor}`,
              }}
            >
              <h3 style={{ marginTop: 0, marginBottom: '12px' }}>Eventos Recientes</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '640px', color: textPrimary }}>
                  <thead>
                    <tr style={{ background: tableHeaderBg, textAlign: 'left' }}>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Hora</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Nodo</th>
                      <th style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>Evento</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.length === 0 ? (
                      <tr>
                        <td colSpan={3} style={{ border: `1px solid ${borderColor}`, padding: '10px', color: textMuted }}>
                          Sin eventos
                        </td>
                      </tr>
                    ) : (
                      logs.map((log) => (
                        <tr key={`tbl-log-${log.id}`}>
                          <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{new Date(log.fecha_hora).toLocaleString()}</td>
                          <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{log.nodo_id}</td>
                          <td style={{ border: `1px solid ${borderColor}`, padding: '8px' }}>{log.evento}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
        </div>
      </div>
      {selectedNode ? (
        <div
          onClick={closeNodeModal}
          style={{
            position: 'fixed',
            inset: 0,
            background: modalOverlay,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '20px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(700px, 96vw)',
              maxHeight: '90vh',
              overflowY: 'auto',
              background: surfaceBg,
              color: textPrimary,
              borderRadius: '10px',
              boxShadow: '0 20px 50px rgba(0,0,0,0.3)',
              padding: '18px',
              border: `1px solid ${borderColor}`,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ margin: 0 }}>Detalle del nodo</h3>
              <button
                onClick={closeNodeModal}
                style={{
                  background: '#ef4444',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '6px 10px',
                  cursor: 'pointer',
                  fontWeight: 'bold',
                }}
              >
                Cerrar
              </button>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '10px',
                marginBottom: '14px',
              }}
            >
              <div><strong>ID:</strong> {selectedNode.id}</div>
              <div><strong>Nombre:</strong> {selectedNode.data.rawLabel}</div>
              <div><strong>IP:</strong> {selectedNode.data.rawIp}</div>
              <div>
                <strong>Mascara:</strong>{' '}
                {selectedNode.data.rawSubnetMask || 'No registrada'}
                {selectedNode.data.rawSubnetMaskCalculated ? ' (calculada)' : ''}
                {selectedNode.data.rawSubnetMaskEstimated ? ' (estimada)' : ''}
              </div>
              <div><strong>Tipo:</strong> {String(selectedNode.data.rawType || '').toUpperCase()}</div>
              <div>
                <strong>Estado:</strong>{' '}
                <span style={{ color: selectedNode.data.rawStatus === 'online' ? '#16a34a' : '#dc2626', fontWeight: 'bold' }}>
                  {String(selectedNode.data.rawStatus || '').toUpperCase()}
                </span>
              </div>
              <div>
                <strong>Latencia:</strong>{' '}
                {selectedNode.data.rawLatencyMs == null ? 'Sin ping' : `${selectedNode.data.rawLatencyMs} ms`}
              </div>
              <div>
                <strong>Perdida:</strong>{' '}
                {selectedNode.data.rawPacketLossPct == null ? 'N/D' : `${selectedNode.data.rawPacketLossPct}%`}
              </div>
              <div>
                <strong>RAM:</strong>{' '}
                {formatUsageGb(selectedNode.data.rawRamUsedGb, selectedNode.data.rawRamTotalGb)}
              </div>
              <div>
                <strong>Disco:</strong>{' '}
                {formatUsageGb(selectedNode.data.rawDiskUsedGb, selectedNode.data.rawDiskTotalGb)}
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <strong>Procesador:</strong> {selectedNode.data.rawCpuModel || 'N/A'}
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <strong>GPU:</strong> {selectedNode.data.rawGpuModel || 'N/A'}
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <strong>Sistema:</strong> {selectedNode.data.rawOsInfo || 'N/A'}
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <strong>Hostname:</strong> {selectedNode.data.rawHostname || '-'}
              </div>
              
              {selectedNodeHasPerformanceData && (
                <div style={{ gridColumn: '1 / -1', marginTop: '5px', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.2)' }}>
                  <h4 style={{ margin: '0 0 10px 0', fontSize: '13px' }}>Rendimiento del Sistema</h4>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '20px' }}>
                    {selectedNodeCpuHasData ? (
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px' }}>
                          <span>Carga CPU</span> <span>{selectedNode.data.rawCpu}%</span>
                        </div>
                        <div style={{ height: '6px', background: '#374151', borderRadius: '3px', overflow: 'hidden' }}>
                          <div style={{ height: '100%', width: `${selectedNode.data.rawCpu}%`, background: selectedNode.data.rawCpu > 80 ? '#ef4444' : '#10b981' }} />
                        </div>
                      </div>
                    ) : null}
                    {selectedNodeRamHasPct ? (
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px' }}>
                          <span>Uso RAM</span> <span>{selectedNode.data.rawRam}%</span>
                        </div>
                        <div style={{ height: '6px', background: '#374151', borderRadius: '3px', overflow: 'hidden' }}>
                          <div style={{ height: '100%', width: `${selectedNode.data.rawRam}%`, background: selectedNode.data.rawRam > 85 ? '#ef4444' : '#3b82f6' }} />
                        </div>
                        <div style={{ fontSize: '11px', color: textMuted, marginTop: '5px' }}>
                          {formatUsageGb(selectedNode.data.rawRamUsedGb, selectedNode.data.rawRamTotalGb)}
                        </div>
                      </div>
                    ) : null}
                    {selectedNodeDiskHasPct ? (
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px' }}>
                          <span>Uso Almacenamiento</span> <span>{selectedNode.data.rawDisk}%</span>
                        </div>
                        <div style={{ height: '6px', background: '#374151', borderRadius: '3px', overflow: 'hidden' }}>
                          <div style={{ height: '100%', width: `${selectedNode.data.rawDisk}%`, background: selectedNode.data.rawDisk > 90 ? '#ef4444' : '#f59e0b' }} />
                        </div>
                        <div style={{ fontSize: '11px', color: textMuted, marginTop: '5px' }}>
                          {formatUsageGb(selectedNode.data.rawDiskUsedGb, selectedNode.data.rawDiskTotalGb)}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              )}
            </div>

            <div style={{ marginBottom: '14px' }}>
              <h4 style={{ margin: '0 0 8px 0' }}>Traceroute</h4>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
                <button
                  onClick={() => runTraceroute(selectedNode.data.rawIp, `Traceroute al nodo ${selectedNode.data.rawIp}`)}
                  style={{
                    background: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '7px 10px',
                    cursor: 'pointer',
                    fontWeight: 'bold',
                  }}
                >
                  Ejecutar al Nodo
                </button>
                <button
                  onClick={() => runTraceroute('8.8.8.8', 'Traceroute a Internet (8.8.8.8)')}
                  style={{
                    background: '#4f46e5',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '7px 10px',
                    cursor: 'pointer',
                    fontWeight: 'bold',
                  }}
                >
                  Ejecutar a Internet
                </button>
              </div>

              {tracerouteLoading ? <p style={{ margin: 0, color: textMuted }}>Ejecutando traceroute...</p> : null}
              {tracerouteError ? <p style={{ margin: 0, color: '#dc2626' }}>{tracerouteError}</p> : null}

              {tracerouteResult ? (
                <div style={{ border: `1px solid ${borderColor}`, borderRadius: '8px', padding: '10px' }}>
                  <div style={{ marginBottom: '8px', fontSize: '13px' }}>
                    <div><strong>Consulta:</strong> {tracerouteTitle || tracerouteResult.target}</div>
                    <div><strong>Primer salto publico detectado:</strong> {tracerouteResult.first_public_ip || 'No detectado'}</div>
                    <div><strong>Comando:</strong> <code>{tracerouteResult.command}</code></div>
                  </div>

                  <div style={{ maxHeight: '200px', overflowY: 'auto', border: `1px solid ${borderColor}`, borderRadius: '6px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: tableHeaderBg, textAlign: 'left' }}>
                          <th style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>Hop</th>
                          <th style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>IP</th>
                          <th style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>RTT Promedio</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.isArray(tracerouteResult.hops) && tracerouteResult.hops.length > 0 ? (
                          tracerouteResult.hops.map((hop) => (
                            <tr key={`trace-hop-${hop.hop}-${hop.ip || 'timeout'}`}>
                              <td style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>{hop.hop}</td>
                              <td style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>{hop.ip || '*'}</td>
                              <td style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>
                                {hop.rtt_avg_ms == null ? '-' : `${hop.rtt_avg_ms} ms`}
                              </td>
                            </tr>
                          ))
                        ) : (
                          <tr>
                            <td colSpan={3} style={{ border: `1px solid ${borderColor}`, padding: '6px', color: textMuted }}>
                              Sin hops detectados
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </div>

            <div style={{ marginBottom: '14px' }}>
              <h4 style={{ margin: '0 0 8px 0' }}>Enlaces conectados ({selectedNodeLinks.length})</h4>
              {selectedNodeLinks.length === 0 ? (
                <p style={{ margin: 0, color: textMuted }}>Sin enlaces asociados.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                      <tr style={{ background: tableHeaderBg, textAlign: 'left' }}>
                        <th style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>ID</th>
                        <th style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>Origen</th>
                        <th style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>Destino</th>
                        <th style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>IP Publica</th>
                        <th style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>Estado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedNodeLinks.map((edge) => (
                        <tr key={`modal-edge-${edge.id}`}>
                          <td style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>{edge.id}</td>
                          <td style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>{edge.source}</td>
                          <td style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>{edge.target}</td>
                          <td style={{ border: `1px solid ${borderColor}`, padding: '6px' }}>{edge.rawPublicIp || '-'}</td>
                          <td style={{ border: `1px solid ${borderColor}`, padding: '6px', fontWeight: 'bold', color: edge.rawStatus === 'down' ? '#dc2626' : '#16a34a' }}>
                            {edge.rawStatus === 'down' ? 'DOWN' : 'UP'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px 0' }}>Eventos del nodo</h4>
              {selectedNodeEvents.length === 0 ? (
                <p style={{ margin: 0, color: textMuted }}>No hay eventos recientes para este nodo.</p>
              ) : (
                <div style={{ display: 'grid', gap: '6px' }}>
                  {selectedNodeEvents.map((event) => (
                    <div key={`modal-log-${event.id}`} style={{ border: `1px solid ${borderColor}`, borderRadius: '6px', padding: '8px', background: isDark ? '#0f172a' : '#ffffff' }}>
                      <div style={{ fontSize: '12px', color: textMuted }}>{new Date(event.fecha_hora).toLocaleString()}</div>
                      <div>{event.evento}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default App;



