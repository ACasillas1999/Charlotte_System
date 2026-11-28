require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const mysql = require('mysql2/promise');
const ping = require('ping');
const dns = require('dns').promises;
const net = require('net');
const https = require('https');
const { execFile } = require('child_process');
const { promisify } = require('util');
const nodemailer = require('nodemailer');

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

const dbConfig = {
  host: 'localhost',
  user: 'root',
  password: '',
  database: 'pruebaredes',
};

let dbConnection;
let nodes = [];
let edges = [];
let logs = [];
const nodeLatencyById = new Map();
const nodePacketLossById = new Map();
const deletingNodeIds = new Set();
const DEFAULT_VIEW_ID = 'default';
const DEFAULT_VIEW_NAME = 'Vista Principal';

// ============================================================
// 🗺️  MAPA DE SUCURSALES — DATOS COMPLETOS (seed inicial)
// ============================================================
const SUCURSALES = [
  { id:'bod_aguila',       nombre:'BOD CALZ. AGUILA',    total:'187.188.154.167', huus:null,              gateway:'187.188.154.129', mascara:'255.255.255.192', ip_switch:'192.168.91.10',  ip_servidor:null,            proveedor_extra:null,          extra_ip:null },
  { id:'bod_espana',       nombre:'BOD ESPAÑA',           total:'187.188.154.155', huus:null,              gateway:'187.188.154.129', mascara:'255.255.255.192', ip_switch:'192.168.80.10',  ip_servidor:null,            proveedor_extra:null,          extra_ip:null },
  { id:'aiesa',            nombre:'AIESA',                total:'189.203.130.112', huus:'201.159.127.242', gateway:'189.203.130.97',  mascara:'255.255.255.224', ip_switch:'192.168.40.10',  ip_servidor:'192.168.40.1',  proveedor_extra:null,          extra_ip:null },
  { id:'deasa',            nombre:'DEASA',                total:'187.188.149.184', huus:'131.196.250.214', gateway:'187.188.149.129', mascara:'255.255.255.192', ip_switch:'192.168.20.10',  ip_servidor:'192.168.20.1',  proveedor_extra:null,          extra_ip:null },
  { id:'bod_constit',      nombre:'BOD CONSTITUYENTES',  total:'187.188.149.214', huus:null,              gateway:'187.188.149.193', mascara:'255.255.255.192', ip_switch:'192.168.90.10',  ip_servidor:null,            proveedor_extra:'COEFICIENTE', extra_ip:'192.141.125.211' },
  { id:'segsa',            nombre:'SEGSA',                total:'187.189.191.205', huus:'201.159.127.198', gateway:'187.189.191.193', mascara:'255.255.255.192', ip_switch:'192.168.30.10',  ip_servidor:'192.168.30.1',  proveedor_extra:null,          extra_ip:null },
  { id:'fesa',             nombre:'FESA',                 total:'187.189.191.229', huus:'201.159.127.234', gateway:'187.189.191.193', mascara:'255.255.255.192', ip_switch:'192.168.50.10',  ip_servidor:'192.168.50.1',  proveedor_extra:null,          extra_ip:null },
  { id:'tapatia',          nombre:'TAPATIA',              total:'187.188.154.186', huus:'201.159.127.134', gateway:'187.188.154.129', mascara:'255.255.255.192', ip_switch:'192.168.70.10',  ip_servidor:'192.168.70.1',  proveedor_extra:null,          extra_ip:null },
  { id:'dimegsa',          nombre:'DIMEGSA',              total:'189.203.130.156', huus:'131.196.250.207', gateway:'189.203.130.129', mascara:'255.255.255.224', ip_switch:'192.168.10.10',  ip_servidor:'192.168.10.1',  proveedor_extra:null,          extra_ip:null },
  { id:'gabsa',            nombre:'GABSA',                total:'189.203.75.216',  huus:'170.247.172.186', gateway:'189.203.75.193',  mascara:'255.255.255.224', ip_switch:'192.168.1.10',   ip_servidor:'192.168.1.1',   proveedor_extra:'MEGA LAN2LAN',extra_ip:'173.16.16.2' },
  { id:'vallarta',         nombre:'VALLARTA',             total:'187.190.97.145',  huus:null,              gateway:'187.190.97.129',  mascara:'255.255.255.224', ip_switch:'192.168.120.10', ip_servidor:'192.168.120.1', proveedor_extra:'MEGA LAN2LAN',extra_ip:'173.16.18.2' },
  { id:'corpo',            nombre:'CORPO',                total:'187.188.43.3',    huus:'192.141.125.111', gateway:'187.188.43.1',    mascara:'255.255.255.224', ip_switch:'192.168.100.10', ip_servidor:'192.168.100.20',proveedor_extra:null,          extra_ip:null },
  { id:'alemania',         nombre:'ALEMANIA 1234',        total:'187.188.154.172', huus:null,              gateway:'187.188.154.129', mascara:'255.255.255.192', ip_switch:'192.168.130.10', ip_servidor:null,            proveedor_extra:null,          extra_ip:null },
  { id:'bodega_red',       nombre:'BODEGA RED',           total:'187.188.148.204', huus:'201.159.127.246', gateway:'187.188.148.193', mascara:'255.255.255.192', ip_switch:'192.168.150.10', ip_servidor:'192.168.150.1', proveedor_extra:null,          extra_ip:null },
  { id:'queretaro',        nombre:'QUERETARO',            total:'148.230.185.107', huus:'138.186.200.226', gateway:'148.230.185.97',  mascara:'255.255.255.224', ip_switch:'192.168.140.10', ip_servidor:'192.168.140.1', proveedor_extra:'MEGA LAN2LAN',extra_ip:'173.16.17.2' },
  { id:'ovalo',            nombre:'OVALO',                total:'187.188.149.186', huus:'201.159.127.238', gateway:'187.188.149.129', mascara:'255.255.255.192', ip_switch:'192.168.60.10',  ip_servidor:'192.168.60.1',  proveedor_extra:null,          extra_ip:null },
  { id:'iluminacion',      nombre:'ILUMINACION',          total:'187.188.149.204', huus:'201.159.127.214', gateway:'187.188.149.193', mascara:'255.255.255.192', ip_switch:'192.168.2.10',   ip_servidor:'192.168.2.1',   proveedor_extra:null,          extra_ip:null },
  { id:'calzada_ejercito', nombre:'CALZADA DEL EJERCITO', total:'148.230.172.195', huus:null,              gateway:'148.230.172.193', mascara:'255.255.255.224', ip_switch:'192.168.111.10', ip_servidor:null,            proveedor_extra:null,          extra_ip:null },
  { id:'bodegas355',       nombre:'BODEGAS 355',          total:'148.230.169.26',  huus:null,              gateway:'148.230.169.1',   mascara:'255.255.255.224', ip_switch:'192.168.110.10', ip_servidor:null,            proveedor_extra:null,          extra_ip:null },
];

// Estado en memoria del monitor WAN
let wanStatus = SUCURSALES.map(s => ({
  ...s,
  total_status:   'unknown',
  huus_status:    s.huus          ? 'unknown' : null,
  gateway_status: s.gateway       ? 'unknown' : null,
  switch_status:  s.ip_switch     ? 'unknown' : null,
  servidor_status:s.ip_servidor   ? 'unknown' : null,
  db_status:      s.ip_servidor   ? 'unknown' : null,
  extra_status:   s.extra_ip      ? 'unknown' : null,
  total_latency: null, huus_latency: null, gateway_latency: null,
  switch_latency: null, servidor_latency: null, extra_latency: null,
  db_latency: null,
  last_checked: null,
}));


const HOSTNAME_CACHE_TTL_MS = 15 * 60 * 1000;
const HOSTNAME_CACHE_EMPTY_TTL_MS = 5 * 60 * 1000;
const HOSTNAME_LOOKUP_TIMEOUT_MS = 1500;
const TRACEROUTE_TIMEOUT_MS = 35 * 1000;
const LATENCY_CHANGE_THRESHOLD_MS = 2;
const PUBLIC_IP_REFRESH_MS = 5 * 60 * 1000;
const hostnameCache = new Map();
const execFileAsync = promisify(execFile);
let egressPublicIp = null;

// ============================================================
// 🔔 ALERTAS: WhatsApp Business API + Email diario
// ============================================================
const pendingOfflineAlert = new Map(); // nodeId → timestamp del momento en que se cayó
const alreadyAlerted = new Set();      // nodeId → guardado si ya se envió la alerta de caída para no hacer spam
let lastDailyReportDate = null;        // control para enviar reporte sólo 1 vez por día
let alertRecipients    = [];           // cache de destinatarios activos desde DB
let dailyReportHour    = parseInt(process.env.DAILY_REPORT_HOUR || '23'); // hora configurable dinámicamente

/** Recarga la lista de destinatarios desde la BD. */
async function refreshAlertRecipients() {
  try {
    const [rows] = await dbConnection.execute(
      'SELECT * FROM alerta_destinatarios WHERE activo = 1 ORDER BY tipo, nombre'
    );
    alertRecipients = rows;
    console.log(`[Alertas] ${rows.length} destinatario(s) activo(s) cargados.`);
  } catch (e) {
    console.error('[Alertas] Error cargando destinatarios:', e.message);
  }
}

/** Registra un intento de notificación en noc_alert_logs (fire-and-forget). */
function logAlertEvent(tipo, evento, estado, detalle = '') {
  dbConnection.execute(
    'INSERT INTO noc_alert_logs (tipo, evento, estado, detalle) VALUES (?, ?, ?, ?)',
    [tipo, String(evento).slice(0, 255), estado, String(detalle).slice(0, 1000)]
  ).catch(e => console.error('[Log] Error guardando log de alerta:', e.message));
}

/**
 * Envía alerta de WhatsApp via Meta Business API (Cloud API) a todos los
 * destinatarios WhatsApp activos configurados en la tabla alerta_destinatarios.
 * isDown=true → equipo caído | isDown=false → recuperado
 */
function sendWhatsAppAlert(nodeLabel, nodeIp, isDown) {
  const token         = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || '335894526282507';
  const templateName  = process.env.WHATSAPP_TEMPLATE_NOC   || 'noc_alerta';
  const templateLang  = process.env.WHATSAPP_TEMPLATE_LANG  || 'es_MX';

  if (!token) {
    console.warn('[WhatsApp] ⚠️  WHATSAPP_TOKEN no definido en .env');
    return;
  }

  const waRecipients = alertRecipients.filter(r => r.tipo === 'whatsapp');
  if (waRecipients.length === 0) {
    console.log('[WhatsApp] Sin destinatarios WhatsApp configurados.');
    return;
  }

  const hora        = new Date().toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'medium' });
  const estadoTexto = isDown ? '🔴 CAÍDO' : '🟢 RECUPERADO';

  waRecipients.forEach(recipient => {
    const bodyPayload = JSON.stringify({
      messaging_product: 'whatsapp',
      to: recipient.valor,
      type: 'template',
      template: {
        name: templateName,
        language: { code: templateLang },
        components: [{
          type: 'body',
          parameters: [
            { type: 'text', text: nodeLabel },
            { type: 'text', text: nodeIp },
            { type: 'text', text: estadoTexto },
            { type: 'text', text: hora },
          ],
        }],
      },
    });

    const opts = {
      hostname: 'graph.facebook.com',
      path: `/v19.0/${phoneNumberId}/messages`,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyPayload),
      },
    };

    const req = https.request(opts, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            console.log(`[WhatsApp] ✅ → ${recipient.nombre}: ${nodeLabel} ${estadoTexto}`);
            logAlertEvent('whatsapp', `${nodeLabel} ${estadoTexto}`, 'ok', `→ ${recipient.nombre} (${recipient.valor})`);
          } else {
            const errMsg2 = parsed?.error?.message || raw;
            console.error(`[WhatsApp] ❌ Error para ${recipient.nombre}:`, errMsg2);
            logAlertEvent('whatsapp', `Error enviando a ${recipient.nombre}`, 'error', errMsg2);
          }
        } catch { console.error('[WhatsApp] ❌ Respuesta inesperada:', raw); }
      });
    });
    req.on('error', (err) => {
      console.error(`[WhatsApp] ❌ Red (${recipient.nombre}):`, err.message);
      logAlertEvent('whatsapp', `Error de red a ${recipient.nombre}`, 'error', err.message);
    });
    req.write(bodyPayload);
    req.end();
  });
}

/**
 * Genera y envía el reporte diario por correo a todos los destinatarios
 * de tipo 'email' activos en la tabla alerta_destinatarios.
 */
async function sendDailyEmailReport(connection) {
  const smtpUser      = process.env.SMTP_USER;
  const smtpPass      = process.env.SMTP_PASS;
  const emailRecipients = alertRecipients.filter(r => r.tipo === 'email');

  if (!smtpUser || !smtpPass) {
    console.warn('[Email] ⚠️  SMTP_USER / SMTP_PASS no definidos en .env');
    return;
  }
  if (emailRecipients.length === 0) {
    console.log('[Email] Sin destinatarios de correo configurados.');
    return;
  }

  try {
    const now        = new Date();
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);

    // ── Consultas ──────────────────────────────────────────────
    const [eventosAsc]    = await connection.execute(
      `SELECT e.*, n.label, n.ip AS nodo_ip
       FROM eventos_log e LEFT JOIN nodos n ON e.nodo_id = n.id
       WHERE e.fecha_hora >= ? ORDER BY e.fecha_hora ASC LIMIT 500`,
      [startOfDay]
    );
    const [nodosActuales] = await connection.execute('SELECT * FROM nodos ORDER BY label ASC');

    const onlineCount  = nodosActuales.filter(n => n.status === 'online').length;
    const offlineCount = nodosActuales.filter(n => n.status === 'offline').length;
    const fecha = now.toLocaleDateString('es-MX', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

    // ── Calcular tiempo caído por nodo ─────────────────────────
    function fmtDuration(ms) {
      if (ms <= 0) return '< 1 min';
      const totalMin = Math.round(ms / 60000);
      if (totalMin < 60) return `${totalMin} min`;
      const h = Math.floor(totalMin / 60), m = totalMin % 60;
      return `${h}h ${m}min`;
    }

    const downtimeMap = {}; // nodeId → { label, ip, totalMs, failCount, pendingStart }
    for (const ev of eventosAsc) {
      const nodeId = String(ev.nodo_id);
      if (!downtimeMap[nodeId]) {
        downtimeMap[nodeId] = {
          label: ev.label || ev.nodo_ip || nodeId,
          ip: ev.nodo_ip || '',
          totalMs: 0, failCount: 0, pendingStart: null,
        };
      }
      const esCaida = /perdida|corte|caida/i.test(ev.evento);
      const esRecup  = /recuperado/i.test(ev.evento);
      const d = downtimeMap[nodeId];

      if (esCaida && !d.pendingStart) {
        d.pendingStart = new Date(ev.fecha_hora);
        d.failCount++;
      } else if (esRecup && d.pendingStart) {
        d.totalMs += new Date(ev.fecha_hora) - d.pendingStart;
        d.pendingStart = null;
      }
    }
    // Nodos que siguen caídos al momento del reporte
    for (const d of Object.values(downtimeMap)) {
      if (d.pendingStart) d.totalMs += now - d.pendingStart;
    }

    const nodesWithIssues = Object.values(downtimeMap)
      .filter(d => d.failCount > 0)
      .sort((a, b) => b.totalMs - a.totalMs);

    const top3 = [...nodesWithIssues].sort((a, b) => b.failCount - a.failCount).slice(0, 3);

    // ── HTML: Top 3 ────────────────────────────────────────────
    const top3Html = top3.length === 0
      ? '<tr><td colspan="3" style="padding:16px;text-align:center;color:#059669;background:#ecfdf5;font-weight:bold;border-radius:6px;">✅ ¡Excelente! Sin equipos con fallos recurrentes hoy.</td></tr>'
      : top3.map((d, i) => {
          const medal = ['🥇','🥈','🥉'][i] || '▪';
          return `<tr style="border-bottom:1px solid #f1f5f9;background:#fff;">
            <td style="padding:12px;font-size:14px;font-weight:600;color:#1e293b;">${medal} ${d.label}</td>
            <td style="padding:12px;font-size:12px;color:#64748b;font-family:monospace;">${d.ip}</td>
            <td style="padding:12px;font-size:13px;color:#ef4444;font-weight:bold;text-align:center;"><span style="background:#fee2e2;padding:4px 8px;border-radius:12px;">${d.failCount} caída${d.failCount !== 1 ? 's' : ''}</span></td>
          </tr>`;
        }).join('');

    // ── HTML: Tiempo caído por equipo ──────────────────────────
    const downtimeHtml = nodesWithIssues.length === 0
      ? '<tr><td colspan="3" style="padding:16px;text-align:center;color:#059669;background:#ecfdf5;font-weight:bold;border-radius:6px;">✅ Red 100% Estable hoy.</td></tr>'
      : nodesWithIssues.map(d => {
          const pct = Math.min(100, Math.round(d.totalMs / (24 * 3600000) * 100));
          const isCritical = pct > 20 || d.totalMs > 3600000; // más de 1 hora
          const barColor = isCritical ? '#ef4444' : pct > 5 ? '#f59e0b' : '#3b82f6';
          const bgColor = isCritical ? '#fef2f2' : '#fff';
          return `<tr style="border-bottom:1px solid #f1f5f9;background:${bgColor};">
            <td style="padding:10px 12px;font-size:13px;font-weight:600;color:#334155;">${d.label}</td>
            <td style="padding:10px 12px;font-size:12px;color:#64748b;font-family:monospace;">${d.ip}</td>
            <td style="padding:10px 12px;min-width:180px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                <span style="font-size:13px;color:${isCritical ? '#b91c1c' : '#475569'};font-weight:bold;">${fmtDuration(d.totalMs)}</span>
                <span style="font-size:11px;color:#64748b;font-weight:600;">${pct}% del día</span>
              </div>
              <div style="height:6px;background:#e2e8f0;border-radius:3px;overflow:hidden;">
                <div style="height:100%;width:${pct}%;background:${barColor};border-radius:3px;"></div>
              </div>
              <div style="font-size:11px;color:#64748b;margin-top:4px;font-weight:500;">🔔 ${d.failCount} evento${d.failCount !== 1 ? 's' : ''} registrados</div>
            </td>
          </tr>`;
        }).join('');

    // ── HTML: Eventos cronológicos ─────────────────────────────
    const eventosDesc = [...eventosAsc].reverse();
    const eventosHtml = eventosDesc.length === 0
      ? '<tr><td colspan="2" style="padding:16px;text-align:center;color:#059669;background:#ecfdf5;font-weight:bold;border-radius:6px;">✅ Sin incidentes registrados hoy.</td></tr>'
      : eventosDesc.map(ev => {
          const hora    = new Date(ev.fecha_hora).toLocaleTimeString('es-MX', {hour: '2-digit', minute:'2-digit', second:'2-digit'});
          const esCaida = /perdida|corte|caida/i.test(ev.evento);
          const icon = esCaida ? '🔴' : '🟢';
          const color = esCaida ? '#dc2626' : '#16a34a';
          const bg = esCaida ? '#fef2f2' : '#f0fdf4';
          return `<tr style="border-bottom:1px solid #f1f5f9;background:${bg};">
            <td style="padding:8px 12px;color:#64748b;font-size:12px;white-space:nowrap;font-family:monospace;border-right:1px solid #e2e8f0;width:80px;">${hora}</td>
            <td style="padding:8px 12px;color:${color};font-size:13px;font-weight:500;">${icon} ${ev.evento}</td>
          </tr>`;
        }).join('');

    // ── HTML: WAN ──────────────────────────────────────────────
    const wanResumen = wanStatus.map(s => {
      const totalOk = s.total_status === 'online';
      const huusOk  = !s.huus || s.huus_status === 'online';
      const ok      = totalOk && huusOk;
      
      const badgeOk = '<span style="background:#dcfce7;color:#166534;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:bold;">ONLINE</span>';
      const badgeFail = '<span style="background:#fee2e2;color:#991b1b;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:bold;">OFFLINE</span>';
      
      const statusBadge = ok 
        ? '<div style="display:inline-block;background:#22c55e;color:white;padding:4px 8px;border-radius:12px;font-size:11px;font-weight:bold;box-shadow:0 2px 4px rgba(34,197,94,0.3);">✅ SANO</div>'
        : '<div style="display:inline-block;background:#ef4444;color:white;padding:4px 8px;border-radius:12px;font-size:11px;font-weight:bold;box-shadow:0 2px 4px rgba(239,68,68,0.3);">❌ ALERTA</div>';

      return `<tr style="border-bottom:1px solid #f1f5f9;">
        <td style="padding:10px 12px;font-size:13px;font-weight:bold;color:#1e293b;">${s.nombre}</td>
        <td style="padding:10px 12px;text-align:center;">${statusBadge}</td>
        <td style="padding:10px 12px;">${totalOk ? badgeOk : badgeFail}</td>
        <td style="padding:10px 12px;">${s.huus ? (huusOk ? badgeOk : badgeFail) : '<span style="color:#94a3b8;font-size:11px;">N/A</span>'}</td>
      </tr>`;
    }).join('');

    // ── Ensamblar HTML ─────────────────────────────────────────
    const sectionStyle = 'padding:0 24px 24px;';
    const tableStyle   = 'width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1);border:1px solid #e2e8f0;';
    const thStyle      = 'padding:10px 12px;text-align:left;font-size:11px;font-weight:bold;color:#475569;background:#f8fafc;text-transform:uppercase;letter-spacing:0.5px;border-bottom:2px solid #e2e8f0;';
    const h2Style      = 'color:#0f172a;font-size:18px;margin:0 0 16px;font-weight:bold;display:flex;align-items:center;gap:8px;';

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:#f1f5f9;margin:0;padding:30px 10px;">
      <div style="max-width:760px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 10px 25px rgba(0,0,0,.05);border:1px solid #e2e8f0;">
        <div style="background:linear-gradient(135deg, #0f172a 0%, #1e293b 100%);padding:30px 24px;text-align:center;">
          <h1 style="color:#fff;margin:0;font-size:26px;font-weight:bold;letter-spacing:-0.5px;">📊 Resumen Operativo NOC</h1>
          <p style="color:#94a3b8;margin:6px 0 0;font-size:14px;">${fecha}</p>
        </div>
        <!-- KPIs -->
        <div style="display:flex;border-bottom:1px solid #e2e8f0;background:#f8fafc;">
          <div style="flex:1;padding:24px 12px;text-align:center;border-right:1px solid #e2e8f0;">
            <div style="font-size:42px;font-weight:900;color:#059669;line-height:1;">${onlineCount}</div>
            <div style="color:#64748b;font-size:12px;text-transform:uppercase;letter-spacing:1px;margin-top:8px;font-weight:bold;">Nodos Online</div>
          </div>
          <div style="flex:1;padding:24px 12px;text-align:center;border-right:1px solid #e2e8f0;">
            <div style="font-size:42px;font-weight:900;color:#ef4444;line-height:1;">${offlineCount}</div>
            <div style="color:#64748b;font-size:12px;text-transform:uppercase;letter-spacing:1px;margin-top:8px;font-weight:bold;">Nodos Offline</div>
          </div>
          <div style="flex:1;padding:24px 12px;text-align:center;border-right:1px solid #e2e8f0;">
            <div style="font-size:42px;font-weight:900;color:#f59e0b;line-height:1;">${nodesWithIssues.length}</div>
            <div style="color:#64748b;font-size:12px;text-transform:uppercase;letter-spacing:1px;margin-top:8px;font-weight:bold;">Equipos con Fallos</div>
          </div>
          <div style="flex:1;padding:24px 12px;text-align:center;">
            <div style="font-size:42px;font-weight:900;color:#3b82f6;line-height:1;">${eventosAsc.length}</div>
            <div style="color:#64748b;font-size:12px;text-transform:uppercase;letter-spacing:1px;margin-top:8px;font-weight:bold;">Total Eventos</div>
          </div>
        </div>
        <!-- Top 3 -->
        <div style="${sectionStyle}padding-top:20px;">
          <h2 style="${h2Style}">🚩 Top 3 Equipos con Más Fallos</h2>
          <table style="${tableStyle}">
            <thead><tr><th style="${thStyle}">EQUIPO</th><th style="${thStyle}">IP</th><th style="${thStyle};text-align:center;">CAÍDAS</th></tr></thead>
            <tbody>${top3Html}</tbody>
          </table>
        </div>
        <!-- Tiempo caído -->
        <div style="${sectionStyle}">
          <h2 style="${h2Style}">⏱️ Tiempo Caído por Equipo</h2>
          <table style="${tableStyle}">
            <thead><tr><th style="${thStyle}">EQUIPO</th><th style="${thStyle}">IP</th><th style="${thStyle}">TIEMPO FUERA / % DEL DÍA</th></tr></thead>
            <tbody>${downtimeHtml}</tbody>
          </table>
        </div>
        <!-- Eventos -->
        <div style="${sectionStyle}">
          <h2 style="${h2Style}">📋 Todos los Eventos del Día</h2>
          <table style="${tableStyle}">
            <thead><tr><th style="${thStyle}">HORA</th><th style="${thStyle}">EVENTO</th></tr></thead>
            <tbody>${eventosHtml}</tbody>
          </table>
        </div>
        <!-- WAN -->
        <div style="${sectionStyle}">
          <h2 style="${h2Style}">🌐 Estado WAN por Sucursal</h2>
          <table style="${tableStyle}">
            <thead><tr><th style="${thStyle}">SUCURSAL</th><th style="${thStyle}">ESTADO</th><th style="${thStyle}">TOTAL</th><th style="${thStyle}">HUUS</th></tr></thead>
            <tbody>${wanResumen}</tbody>
          </table>
        </div>
        <div style="background:#f8fafc;padding:16px;text-align:center;border-top:1px solid #e5e7eb;">
          <p style="color:#94a3b8;font-size:12px;margin:0;">Charlotte · Generado automáticamente · ${now.toLocaleString('es-MX')}</p>
        </div>
      </div>
    </body></html>`;

    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(process.env.SMTP_PORT || '587'),
      secure: false,
      auth: { user: smtpUser, pass: smtpPass },
    });

    const toList = emailRecipients.map(r => `${r.nombre} <${r.valor}>`).join(', ');
    await transport.sendMail({
      from: `"Charlotte NOC" <${smtpUser}>`,
      to: toList,
      subject: `📊 NOC ${fecha} | 🚩 ${nodesWithIssues.length} equipos con fallos | ✅ ${onlineCount} online`,
      html,
    });

    console.log(`[Email] ✅ Reporte enviado a: ${toList}`);
    logAlertEvent('email', 'Reporte diario enviado', 'ok', toList);
  } catch (err) {
    console.error('[Email] ❌ Error enviando reporte:', err.message);
    logAlertEvent('email', 'Error enviando reporte diario', 'error', err.message);
  }
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeHostname(hostname) {
  if (!hostname || typeof hostname !== 'string') return '';
  return hostname.replace(/\.$/, '').trim();
}

/**
 * Chequeo de puerto TCP genérico (para DBs, APIs, etc.)
 */


function toLatencyMs(pingResult) {
  if (!pingResult?.alive) return null;
  const parsed = Number(pingResult.time);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed);
}

function toPacketLossPct(pingResult) {
  const direct = Number(pingResult?.packetLoss);
  if (Number.isFinite(direct) && direct >= 0) {
    return Math.max(0, Math.min(100, Math.round(direct)));
  }

  const output = String(pingResult?.output || '');
  const match = output.match(/(\d+(?:\.\d+)?)\s*%/);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.max(0, Math.min(100, Math.round(parsed)));
    }
  }

  if (pingResult?.alive === true) return 0;
  if (pingResult?.alive === false) return 100;
  return null;
}

function toNullableNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function roundNullable(value) {
  const parsed = toNullableNumber(value);
  return parsed == null ? null : Math.round(parsed);
}

function roundNullableTo(value, decimals = 2) {
  const parsed = toNullableNumber(value);
  if (parsed == null) return null;
  const factor = 10 ** decimals;
  return Math.round(parsed * factor) / factor;
}

function normalizeTextNullable(value, maxLen = 255) {
  if (value == null) return null;
  const clean = String(value).trim();
  if (!clean) return null;
  return clean.slice(0, maxLen);
}

function mergeRuntimeMetrics(nodeList) {
  return nodeList.map((node) => ({
    ...node,
    latency_ms: nodeLatencyById.has(node.id) ? nodeLatencyById.get(node.id) : null,
    packet_loss_pct: nodePacketLossById.has(node.id) ? nodePacketLossById.get(node.id) : null,
  }));
}

function pruneRuntimeMetrics(nodeList) {
  const currentIds = new Set(nodeList.map((node) => node.id));
  for (const nodeId of nodeLatencyById.keys()) {
    if (!currentIds.has(nodeId)) {
      nodeLatencyById.delete(nodeId);
    }
  }
  for (const nodeId of nodePacketLossById.keys()) {
    if (!currentIds.has(nodeId)) {
      nodePacketLossById.delete(nodeId);
    }
  }
}

function attachPublicIpToEdges(edgeList) {
  return edgeList.map((edge) => ({
    ...edge,
    public_ip: egressPublicIp || null,
  }));
}

function normalizeViewId(viewId) {
  const clean = String(viewId || '').trim();
  return clean || DEFAULT_VIEW_ID;
}

function isNodeInView(node, viewId) {
  return normalizeViewId(node?.view_id) === normalizeViewId(viewId);
}

function isEdgeInView(edge, viewId) {
  return normalizeViewId(edge?.view_id) === normalizeViewId(viewId);
}

function buildSnapshotForView(viewId) {
  const finalViewId = normalizeViewId(viewId);
  const filteredNodes = nodes.filter((node) => isNodeInView(node, finalViewId));
  const filteredNodeIds = new Set(filteredNodes.map((node) => String(node.id)));
  const filteredEdges = edges.filter(
    (edge) =>
      isEdgeInView(edge, finalViewId) ||
      (filteredNodeIds.has(String(edge.source)) && filteredNodeIds.has(String(edge.target)))
  );
  const filteredLogs = logs.filter((log) => filteredNodeIds.has(String(log.nodo_id)));

  return {
    viewId: finalViewId,
    nodes: filteredNodes,
    edges: filteredEdges,
    logs: filteredLogs,
    publicIp: egressPublicIp,
  };
}

function fetchTextFromUrl(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        timeout: 5000,
        headers: {
          'user-agent': 'pruebaredes-monitor/1.0',
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(body.trim());
          } else {
            reject(new Error(`HTTP ${res.statusCode || 0}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
  });
}

function isValidIpAddress(ip) {
  return !!ip && net.isIP(String(ip).trim()) !== 0;
}

async function resolvePublicIp() {
  const providers = [
    {
      url: 'https://api.ipify.org?format=json',
      parse: (text) => {
        const parsed = JSON.parse(text);
        return String(parsed.ip || '').trim();
      },
    },
    {
      url: 'https://ifconfig.me/ip',
      parse: (text) => String(text || '').trim(),
    },
    {
      url: 'https://ipinfo.io/ip',
      parse: (text) => String(text || '').trim(),
    },
  ];

  for (const provider of providers) {
    try {
      const text = await fetchTextFromUrl(provider.url);
      const ip = provider.parse(text);
      if (isValidIpAddress(ip)) {
        return ip;
      }
    } catch {
      // Intentar siguiente proveedor
    }
  }

  return null;
}

async function refreshPublicIp() {
  const resolvedIp = await resolvePublicIp();
  if (!resolvedIp) return false;

  const changed = egressPublicIp !== resolvedIp;
  egressPublicIp = resolvedIp;
  return changed;
}

function isValidHostnameTarget(value) {
  if (!value || value.length > 253) return false;
  return /^[a-zA-Z0-9.-]+$/.test(value);
}

function isValidTracerouteTarget(target) {
  return net.isIP(target) !== 0 || isValidHostnameTarget(target);
}

function isValidIPv4(ip) {
  if (!ip || net.isIP(ip) !== 4) return false;
  const octets = ip.split('.').map((part) => Number(part));
  return octets.length === 4 && octets.every((value) => Number.isInteger(value) && value >= 0 && value <= 255);
}

function isPublicIPv4(ip) {
  if (!isValidIPv4(ip)) return false;

  const [a, b] = ip.split('.').map((part) => Number(part));
  if (a === 10) return false;
  if (a === 127) return false;
  if (a === 0) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a >= 224) return false;

  return true;
}

function parseTracerouteOutput(output) {
  const lines = String(output || '').split(/\r?\n/);
  const hops = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const hopMatch = trimmed.match(/^(\d+)\s+(.*)$/);
    if (!hopMatch) continue;

    const hop = Number(hopMatch[1]);
    const rest = hopMatch[2];
    const ipMatches = rest.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) || [];
    const ip = ipMatches.find((candidate) => isValidIPv4(candidate)) || null;

    const rttValues = [];
    for (const rttMatch of rest.matchAll(/([0-9]+(?:\.[0-9]+)?)\s*ms/gi)) {
      const value = Number(rttMatch[1]);
      if (Number.isFinite(value)) {
        rttValues.push(value);
      }
    }

    const averageRtt = rttValues.length
      ? Math.round(rttValues.reduce((acc, value) => acc + value, 0) / rttValues.length)
      : null;

    hops.push({
      hop,
      ip,
      rtt_avg_ms: averageRtt,
      timed_out: rest.includes('*') && !ip && averageRtt == null,
      raw: trimmed,
    });
  }

  return hops;
}

async function executeTraceroute(target) {
  const isWindows = process.platform === 'win32';
  const command = isWindows ? 'tracert' : 'traceroute';
  const args = isWindows ? ['-d', '-h', '20', '-w', '1500', target] : ['-n', '-m', '20', '-w', '1', target];

  let stdout = '';
  let stderr = '';
  let commandError = null;

  try {
    const result = await execFileAsync(command, args, {
      windowsHide: true,
      timeout: TRACEROUTE_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
    });
    stdout = String(result.stdout || '');
    stderr = String(result.stderr || '');
  } catch (error) {
    stdout = String(error.stdout || '');
    stderr = String(error.stderr || error.message || '');
    commandError = error;
  }

  const hops = parseTracerouteOutput(stdout);
  const firstPublicHop = hops.find((hopInfo) => hopInfo.ip && isPublicIPv4(hopInfo.ip)) || null;

  return {
    success: !commandError || hops.length > 0,
    target,
    command: `${command} ${args.join(' ')}`,
    first_public_ip: firstPublicHop ? firstPublicHop.ip : null,
    hops,
    raw_output: stdout,
    stderr: stderr || null,
  };
}

async function lookupReverseDns(ip) {
  try {
    const reversePromise = dns.reverse(ip).then((records) => {
      if (!Array.isArray(records) || records.length === 0) return '';
      return normalizeHostname(records[0]);
    });

    const timeoutPromise = new Promise((resolve) => {
      setTimeout(() => resolve(''), HOSTNAME_LOOKUP_TIMEOUT_MS);
    });

    return await Promise.race([reversePromise, timeoutPromise]);
  } catch {
    return '';
  }
}

async function lookupServiceDns(ip) {
  try {
    const servicePromise = dns.lookupService(ip, 0).then((result) => normalizeHostname(result.hostname || ''));
    const timeoutPromise = new Promise((resolve) => {
      setTimeout(() => resolve(''), HOSTNAME_LOOKUP_TIMEOUT_MS);
    });
    return await Promise.race([servicePromise, timeoutPromise]);
  } catch {
    return '';
  }
}

async function lookupByPing(ip) {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('ping', ['-a', '-n', '1', '-w', '1000', ip], {
        windowsHide: true,
        timeout: HOSTNAME_LOOKUP_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      });

      const output = String(stdout || '');
      const ipPattern = escapeRegExp(ip);
      const hostRegex = new RegExp(`([A-Za-z0-9._-]+)\\s*\\[${ipPattern}\\]`, 'i');
      const match = output.match(hostRegex);
      return match ? normalizeHostname(match[1]) : '';
    }

    const { stdout } = await execFileAsync('ping', ['-c', '1', '-W', '1', ip], {
      timeout: HOSTNAME_LOOKUP_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const output = String(stdout || '');
    const match = output.match(/^PING\s+([^\s(]+)\s+\(/im);
    return match ? normalizeHostname(match[1]) : '';
  } catch {
    return '';
  }
}

async function lookupByNbtstat(ip) {
  if (process.platform !== 'win32') return '';

  try {
    const { stdout } = await execFileAsync('nbtstat', ['-A', ip], {
      windowsHide: true,
      timeout: HOSTNAME_LOOKUP_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });

    const output = String(stdout || '');
    const match = output.match(/^\s*([A-Za-z0-9._-]+)\s+<00>\s+UNIQUE/im);
    return match ? normalizeHostname(match[1]) : '';
  } catch {
    return '';
  }
}

async function lookupHostname(ip) {
  const reverse = await lookupReverseDns(ip);
  if (reverse) return reverse;

  const service = await lookupServiceDns(ip);
  if (service && service !== ip) return service;

  const pingHost = await lookupByPing(ip);
  if (pingHost && pingHost !== ip) return pingHost;

  const nbtHost = await lookupByNbtstat(ip);
  if (nbtHost && nbtHost !== ip) return nbtHost;

  return '';
}

async function getHostnameCached(ip) {
  if (!ip) return '';

  const now = Date.now();
  const cached = hostnameCache.get(ip);
  if (cached && cached.expiresAt > now) {
    return cached.hostname;
  }

  const hostname = await lookupHostname(ip);
  hostnameCache.set(ip, {
    hostname,
    expiresAt: now + (hostname ? HOSTNAME_CACHE_TTL_MS : HOSTNAME_CACHE_EMPTY_TTL_MS),
  });

  return hostname;
}

async function attachHostnames(nodeList) {
  if (!Array.isArray(nodeList) || nodeList.length === 0) return [];

  return Promise.all(
    nodeList.map(async (node) => {
      const hostname = await getHostnameCached(node.ip);
      return { ...node, hostname };
    })
  );
}

async function ensureNodePositionColumns(connection) {
  const [existingColumns] = await connection.execute(
    `SELECT COLUMN_NAME
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ?
       AND TABLE_NAME = 'nodos'
       AND COLUMN_NAME IN ('pos_x', 'pos_y')`,
    [dbConfig.database]
  );

  const columnNames = new Set(existingColumns.map((row) => row.COLUMN_NAME));

  if (!columnNames.has('pos_x')) {
    await connection.execute('ALTER TABLE nodos ADD COLUMN pos_x DOUBLE NULL');
  }

  if (!columnNames.has('pos_y')) {
    await connection.execute('ALTER TABLE nodos ADD COLUMN pos_y DOUBLE NULL');
  }
}

app.post('/api/nodos', async (req, res) => {
  try {
    const { id, label, ip, type, subnet_mask, view_id } = req.body;
    const subnetMask = subnet_mask ? String(subnet_mask).trim() : null;
    const finalViewId = normalizeViewId(view_id);
    console.log(`Peticion web: Agregando equipo ${label}`);

    const hostname = await getHostnameCached(ip);

    await dbConnection.execute('INSERT INTO nodos (id, label, ip, type, status, subnet_mask, view_id) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      id,
      label,
      ip,
      type,
      'online',
      subnetMask,
      finalViewId,
    ]);

    nodes.push({ id, label, ip, type, status: 'online', hostname, latency_ms: null, packet_loss_pct: null, subnet_mask: subnetMask, view_id: finalViewId });
    nodeLatencyById.set(id, null);
    nodePacketLossById.set(id, null);
    io.emit('network-update', { nodes, edges, logs });

    res.status(201).json({ success: true, message: 'Equipo anadido' });
  } catch (error) {
    console.error('Error al crear nodo:', error);
    res.status(500).json({ success: false, error: 'Database error' });
  }
});

app.post('/api/enlaces', async (req, res) => {
  try {
    const { id, source, target, view_id } = req.body;
    let finalViewId = normalizeViewId(view_id);
    console.log(`Peticion web: Conectando ${source} -> ${target}`);

    if (!view_id) {
      const sourceNode = nodes.find((node) => String(node.id) === String(source));
      if (sourceNode?.view_id) {
        finalViewId = normalizeViewId(sourceNode.view_id);
      }
    }

    await dbConnection.execute('INSERT INTO enlaces (id, source, target, status, view_id) VALUES (?, ?, ?, ?, ?)', [
      id,
      source,
      target,
      'up',
      finalViewId,
    ]);

    edges.push({ id, source, target, status: 'up', public_ip: egressPublicIp || null, view_id: finalViewId });
    io.emit('network-update', { nodes, edges, logs });

    res.status(201).json({ success: true, message: 'Enlace anadido' });
  } catch (error) {
    console.error('Error al enlazar:', error);
    res.status(500).json({ success: false, error: 'Database error' });
  }
});

app.delete('/api/nodos/:id', async (req, res) => {
  let txStarted = false;
  try {
    const idNodoEliminar = req.params.id;
    console.log(`Peticion web: Borrando equipo ${idNodoEliminar}`);

    if (!idNodoEliminar) {
      return res.status(400).json({ success: false, error: 'Id de nodo requerido' });
    }
    if (deletingNodeIds.has(idNodoEliminar)) {
      return res.status(409).json({ success: false, error: 'Este nodo ya se esta eliminando' });
    }

    deletingNodeIds.add(idNodoEliminar);

    await dbConnection.beginTransaction();
    txStarted = true;

    const [nodoRows] = await dbConnection.execute('SELECT id FROM nodos WHERE id = ? FOR UPDATE', [idNodoEliminar]);
    if (nodoRows.length === 0) {
      await dbConnection.rollback();
      txStarted = false;
      deletingNodeIds.delete(idNodoEliminar);
      return res.status(404).json({ success: false, error: 'Nodo no encontrado' });
    }

    await dbConnection.execute('DELETE FROM enlaces WHERE source = ? OR target = ?', [idNodoEliminar, idNodoEliminar]);
    await dbConnection.execute('DELETE FROM eventos_log WHERE nodo_id = ?', [idNodoEliminar]);

    const [deleteResult] = await dbConnection.execute('DELETE FROM nodos WHERE id = ?', [idNodoEliminar]);
    if (!deleteResult?.affectedRows) {
      throw new Error('No se pudo eliminar el nodo');
    }

    await dbConnection.commit();
    txStarted = false;

    nodes = nodes.filter((n) => n.id !== idNodoEliminar);
    edges = edges.filter((e) => e.source !== idNodoEliminar && e.target !== idNodoEliminar);
    logs = logs.filter((l) => String(l.nodo_id) !== String(idNodoEliminar));
    pendingOfflineAlert.delete(idNodoEliminar);
    alreadyAlerted.delete(idNodoEliminar);
    nodeLatencyById.delete(idNodoEliminar);
    nodePacketLossById.delete(idNodoEliminar);
    deletingNodeIds.delete(idNodoEliminar);

    io.emit('network-update', { nodes, edges, logs });

    res.status(200).json({ success: true, message: 'Equipo eliminado' });
  } catch (error) {
    if (txStarted) {
      try { await dbConnection.rollback(); } catch (_) {}
    }
    if (req?.params?.id) {
      deletingNodeIds.delete(req.params.id);
    }
    console.error('Error al eliminar nodo:', error);
    res.status(500).json({ success: false, error: error?.message || 'Delete error' });
  }
});

app.post('/api/nodos/:id/position', async (req, res) => {
  try {
    const nodeId = req.params.id;
    const x = Number(req.body?.x);
    const y = Number(req.body?.y);

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return res.status(400).json({ success: false, error: 'Invalid position values' });
    }

    const [result] = await dbConnection.execute('UPDATE nodos SET pos_x = ?, pos_y = ? WHERE id = ?', [x, y, nodeId]);

    if (!result?.affectedRows) {
      return res.status(404).json({ success: false, error: 'Node not found' });
    }

    nodes = nodes.map((node) => (node.id === nodeId ? { ...node, pos_x: x, pos_y: y } : node));
    io.emit('network-update', { nodes, edges, logs });

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('Error al guardar posicion de nodo:', error);
    return res.status(500).json({ success: false, error: 'Position update failed' });
  }
});

app.post('/api/nodos/positions', async (req, res) => {
  try {
    const positions = Array.isArray(req.body?.positions) ? req.body.positions : [];

    if (positions.length === 0) {
      return res.status(400).json({ success: false, error: 'Positions list is required' });
    }

    const validated = [];
    for (let i = 0; i < positions.length; i += 1) {
      const item = positions[i];
      const id = String(item?.id || '').trim();
      const x = Number(item?.x);
      const y = Number(item?.y);

      if (!id || !Number.isFinite(x) || !Number.isFinite(y)) {
        return res.status(400).json({ success: false, error: `Invalid position at index ${i}` });
      }

      validated.push({ id, x, y });
    }

    await Promise.all(
      validated.map((item) =>
        dbConnection.execute('UPDATE nodos SET pos_x = ?, pos_y = ? WHERE id = ?', [item.x, item.y, item.id])
      )
    );

    const posMap = new Map(validated.map((item) => [item.id, item]));
    nodes = nodes.map((node) => {
      const p = posMap.get(node.id);
      return p ? { ...node, pos_x: p.x, pos_y: p.y } : node;
    });

    io.emit('network-update', { nodes, edges, logs });
    return res.status(200).json({ success: true, updated: validated.length });
  } catch (error) {
    console.error('Error al guardar posiciones masivas:', error);
    return res.status(500).json({ success: false, error: 'Bulk position update failed' });
  }
});

app.get('/api/views', async (_req, res) => {
  try {
    const [rows] = await dbConnection.execute('SELECT id, nombre, creado_en FROM network_views ORDER BY creado_en ASC');
    return res.status(200).json({ success: true, views: rows });
  } catch (error) {
    console.error('Error al listar vistas:', error);
    return res.status(500).json({ success: false, error: 'No se pudieron cargar las vistas' });
  }
});

app.post('/api/views', async (req, res) => {
  try {
    const nombre = String(req.body?.nombre || '').trim();
    if (!nombre) {
      return res.status(400).json({ success: false, error: 'Nombre de vista requerido' });
    }

    const id = `view_${Date.now()}`;
    await dbConnection.execute('INSERT INTO network_views (id, nombre) VALUES (?, ?)', [id, nombre]);
    const [rows] = await dbConnection.execute('SELECT id, nombre, creado_en FROM network_views ORDER BY creado_en ASC');
    return res.status(201).json({ success: true, id, views: rows });
  } catch (error) {
    console.error('Error al crear vista:', error);
    return res.status(500).json({ success: false, error: 'No se pudo crear la vista' });
  }
});

app.put('/api/views/:id', async (req, res) => {
  try {
    const viewId = normalizeViewId(req.params.id);
    const nombre = String(req.body?.nombre || '').trim();
    if (!nombre) {
      return res.status(400).json({ success: false, error: 'Nombre de vista requerido' });
    }

    const [result] = await dbConnection.execute('UPDATE network_views SET nombre = ? WHERE id = ?', [nombre, viewId]);
    if (!result?.affectedRows) {
      return res.status(404).json({ success: false, error: 'Vista no encontrada' });
    }
    const [rows] = await dbConnection.execute('SELECT id, nombre, creado_en FROM network_views ORDER BY creado_en ASC');
    return res.status(200).json({ success: true, views: rows });
  } catch (error) {
    console.error('Error al renombrar vista:', error);
    return res.status(500).json({ success: false, error: 'No se pudo renombrar la vista' });
  }
});

app.delete('/api/views/:id', async (req, res) => {
  let txStarted = false;
  try {
    const viewId = normalizeViewId(req.params.id);
    if (viewId === DEFAULT_VIEW_ID) {
      return res.status(400).json({ success: false, error: 'La vista principal no se puede eliminar' });
    }

    const [existing] = await dbConnection.execute('SELECT id FROM network_views WHERE id = ?', [viewId]);
    if (!existing.length) {
      return res.status(404).json({ success: false, error: 'Vista no encontrada' });
    }

    await dbConnection.beginTransaction();
    txStarted = true;

    const [viewNodeRows] = await dbConnection.execute('SELECT id FROM nodos WHERE view_id = ?', [viewId]);
    const nodeIds = viewNodeRows.map((row) => row.id);

    if (nodeIds.length > 0) {
      const placeholders = nodeIds.map(() => '?').join(',');
      await dbConnection.execute(`DELETE FROM eventos_log WHERE nodo_id IN (${placeholders})`, nodeIds);
      await dbConnection.execute(`DELETE FROM enlaces WHERE source IN (${placeholders}) OR target IN (${placeholders})`, [...nodeIds, ...nodeIds]);
    }

    await dbConnection.execute('DELETE FROM enlaces WHERE view_id = ?', [viewId]);
    await dbConnection.execute('DELETE FROM nodos WHERE view_id = ?', [viewId]);
    await dbConnection.execute('DELETE FROM network_views WHERE id = ?', [viewId]);

    await dbConnection.commit();
    txStarted = false;

    const nodeIdSet = new Set(nodeIds.map((id) => String(id)));
    nodes = nodes.filter((node) => normalizeViewId(node.view_id) !== viewId);
    edges = edges.filter((edge) => normalizeViewId(edge.view_id) !== viewId);
    logs = logs.filter((log) => !nodeIdSet.has(String(log.nodo_id)));
    for (const nodeId of nodeIdSet) {
      nodeLatencyById.delete(nodeId);
      nodePacketLossById.delete(nodeId);
      pendingOfflineAlert.delete(nodeId);
      alreadyAlerted.delete(nodeId);
      deletingNodeIds.delete(nodeId);
    }

    const [rows] = await dbConnection.execute('SELECT id, nombre, creado_en FROM network_views ORDER BY creado_en ASC');
    io.emit('network-update', { nodes, edges, logs, publicIp: egressPublicIp });
    return res.status(200).json({ success: true, views: rows });
  } catch (error) {
    if (txStarted) {
      try { await dbConnection.rollback(); } catch (_) {}
    }
    console.error('Error al eliminar vista:', error);
    return res.status(500).json({ success: false, error: 'No se pudo eliminar la vista' });
  }
});

app.get('/api/network-snapshot', async (req, res) => {
  try {
    const viewId = normalizeViewId(req.query?.viewId);
    const snapshot = buildSnapshotForView(viewId);
    const [viewLogs] = await dbConnection.execute(
      `SELECT e.*
       FROM eventos_log e
       INNER JOIN nodos n ON n.id = e.nodo_id
       WHERE n.view_id = ?
       ORDER BY e.fecha_hora DESC
       LIMIT 50`,
      [viewId]
    );
    snapshot.logs = viewLogs;
    return res.status(200).json({ success: true, ...snapshot });
  } catch (error) {
    console.error('Error al construir snapshot por vista:', error);
    return res.status(500).json({ success: false, error: 'No se pudo cargar la vista solicitada' });
  }
});

app.get('/api/traceroute', async (req, res) => {
  try {
    const target = String(req.query?.target || '8.8.8.8').trim();

    if (!isValidTracerouteTarget(target)) {
      return res.status(400).json({ success: false, error: 'Invalid target for traceroute' });
    }

    const traceroute = await executeTraceroute(target);
    if (!traceroute.success) {
      return res.status(500).json({
        success: false,
        error: 'Traceroute command failed',
        ...traceroute,
      });
    }

    return res.status(200).json({
      success: true,
      generated_at: new Date().toISOString(),
      ...traceroute,
    });
  } catch (error) {
    console.error('Error ejecutando traceroute:', error);
    return res.status(500).json({ success: false, error: 'Traceroute execution failed' });
  }
});

app.post('/api/scan', async (req, res) => {
  try {
    const { baseIp, baseName, type, padreId, mascara, viewId } = req.body;
    const finalViewId = normalizeViewId(viewId);
    
    // Calcular limite según máscara simple
    let limit = 254;
    const m = String(mascara || '255.255.255.0').trim() || '255.255.255.0';
    if (m === '255.255.255.252') limit = 2;
    else if (m === '255.255.255.248') limit = 6;
    else if (m === '255.255.255.240') limit = 14;
    else if (m === '255.255.255.224') limit = 30;
    else if (m === '255.255.255.192') limit = 62;
    else if (m === '255.255.255.128') limit = 126;

    console.log(`Iniciando barrido automatico en la subred: ${baseIp}.x con máscara ${m} (límite: ${limit})...`);

    res.status(202).json({ success: true, message: 'Escaneo iniciado' });

    const scanPromises = [];
    const gateways = wanStatus.map(s => s.gateway).filter(Boolean);

    for (let i = 1; i <= limit; i += 1) {
      const currentIp = `${baseIp}.${i}`;

      if (nodes.some((n) => n.ip === currentIp && normalizeViewId(n.view_id) === finalViewId)) {
        continue;
      }

      scanPromises.push(
        ping.promise
          .probe(currentIp, { timeout: 1 })
          .then(async (result) => {
            if (!result.alive) return;

            const hostname = await getHostnameCached(currentIp);
            const safeViewId = finalViewId.replace(/[^a-zA-Z0-9_-]/g, '_');
            const nuevoId = `auto_${safeViewId}_${currentIp.replace(/\./g, '_')}`;
            
            // Si la IP coincide con algún Gateway registrado en el monitor WAN, forzar tipo router
            const isGatewayIP = gateways.includes(currentIp);
            const finalType = isGatewayIP ? 'router' : type;
            const finalName = isGatewayIP ? `Router ${currentIp.split('.').slice(-1)}` : (hostname ? hostname.split('.')[0] : `${baseName} .${i}`);

            await dbConnection.execute('INSERT INTO nodos (id, label, ip, type, status, subnet_mask, view_id) VALUES (?, ?, ?, ?, ?, ?, ?)', [
              nuevoId,
              finalName,
              currentIp,
              finalType,
              'online',
              m,
              finalViewId,
            ]);

            nodes.push({
              id: nuevoId,
              label: finalName,
              ip: currentIp,
              type: finalType,
              status: 'online',
              hostname,
              latency_ms: toLatencyMs(result),
              packet_loss_pct: toPacketLossPct(result),
              subnet_mask: m,
              view_id: finalViewId,
            });
            nodeLatencyById.set(nuevoId, toLatencyMs(result));
            nodePacketLossById.set(nuevoId, toPacketLossPct(result));

            if (padreId) {
              const linkId = `link_${nuevoId}`;
              await dbConnection.execute('INSERT INTO enlaces (id, source, target, status, view_id) VALUES (?, ?, ?, ?, ?)', [
                linkId,
                padreId,
                nuevoId,
                'up',
                finalViewId,
              ]);
              edges.push({ id: linkId, source: padreId, target: nuevoId, status: 'up', public_ip: egressPublicIp || null, view_id: finalViewId });
            }

            io.emit('network-update', { nodes, edges, logs });
          })
          .catch(() => {})
      );
    }

    await Promise.allSettled(scanPromises);
    console.log(`Barrido de la subred ${baseIp}.x finalizado (Límite: ${limit}).`);
  } catch (error) {
    console.error('Error en barrido de red:', error);
  }
});

async function ensureNodeMonitoringColumns(connection) {
  const newCols = [
    ['cpu_usage', 'INT NULL'],
    ['ram_usage', 'INT NULL'],
    ['disk_usage', 'INT NULL'],
    ['ram_total_gb', 'DECIMAL(10,2) NULL'],
    ['ram_used_gb', 'DECIMAL(10,2) NULL'],
    ['disk_total_gb', 'DECIMAL(10,2) NULL'],
    ['disk_used_gb', 'DECIMAL(10,2) NULL'],
    ['cpu_model', 'VARCHAR(255) NULL'],
    ['gpu_model', 'VARCHAR(255) NULL'],
    ['os_info', 'VARCHAR(255) NULL'],
    ['subnet_mask', 'VARCHAR(48) NULL'],
  ];
  const [cols] = await connection.execute('SHOW COLUMNS FROM nodos');
  const existingCols = cols.map(c => c.Field);
  for (const [col, def] of newCols) {
    if (!existingCols.includes(col)) {
      await connection.execute(`ALTER TABLE nodos ADD COLUMN ${col} ${def}`);
      console.log(`✅ Columna '${col}' agregada a tabla nodos`);
    }
  }
}

async function ensureNetworkViewsTable(connection) {
  await connection.execute(`
    CREATE TABLE IF NOT EXISTS network_views (
      id VARCHAR(64) PRIMARY KEY,
      nombre VARCHAR(128) NOT NULL,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await connection.execute(
    'INSERT IGNORE INTO network_views (id, nombre) VALUES (?, ?)',
    [DEFAULT_VIEW_ID, DEFAULT_VIEW_NAME]
  );
}

async function ensureViewColumns(connection) {
  const [nodeCols] = await connection.execute('SHOW COLUMNS FROM nodos');
  const nodeColNames = new Set(nodeCols.map((c) => c.Field));
  if (!nodeColNames.has('view_id')) {
    await connection.execute(`ALTER TABLE nodos ADD COLUMN view_id VARCHAR(64) NOT NULL DEFAULT '${DEFAULT_VIEW_ID}'`);
    await connection.execute('CREATE INDEX idx_nodos_view_id ON nodos(view_id)');
  }
  await connection.execute('UPDATE nodos SET view_id = ? WHERE view_id IS NULL OR view_id = ""', [DEFAULT_VIEW_ID]);

  const [edgeCols] = await connection.execute('SHOW COLUMNS FROM enlaces');
  const edgeColNames = new Set(edgeCols.map((c) => c.Field));
  if (!edgeColNames.has('view_id')) {
    await connection.execute(`ALTER TABLE enlaces ADD COLUMN view_id VARCHAR(64) NOT NULL DEFAULT '${DEFAULT_VIEW_ID}'`);
    await connection.execute('CREATE INDEX idx_enlaces_view_id ON enlaces(view_id)');
  }
  await connection.execute('UPDATE enlaces SET view_id = ? WHERE view_id IS NULL OR view_id = ""', [DEFAULT_VIEW_ID]);
}


// ============================================================
// 🗂️  TABLA sucursales_wan — CRUD para gestión desde UI
// ============================================================

// ============================================================
// 🔔 TABLA alerta_destinatarios — destinatarios de notificaciones
// ============================================================
async function ensureAlertaDestinatariosTable(connection) {
  await connection.execute(`
    CREATE TABLE IF NOT EXISTS alerta_destinatarios (
      id INT AUTO_INCREMENT PRIMARY KEY,
      tipo ENUM('whatsapp','email') NOT NULL,
      nombre VARCHAR(128) NOT NULL,
      valor VARCHAR(256) NOT NULL,
      activo TINYINT(1) DEFAULT 1,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('✅ Tabla alerta_destinatarios verificada.');
}

async function ensureAlertLogsTable(connection) {
  await connection.execute(`
    CREATE TABLE IF NOT EXISTS noc_alert_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      tipo ENUM('whatsapp','email') NOT NULL,
      evento VARCHAR(255) NOT NULL,
      estado ENUM('ok','error') NOT NULL,
      detalle TEXT,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('✅ Tabla noc_alert_logs verificada.');
}

// ============================================================
// ⚙️  TABLA noc_config — configuración general persistente
// ============================================================
async function ensureNocConfigTable(connection) {
  await connection.execute(`
    CREATE TABLE IF NOT EXISTS noc_config (
      clave VARCHAR(64) NOT NULL PRIMARY KEY,
      valor VARCHAR(256) NOT NULL
    )
  `);
  console.log('✅ Tabla noc_config verificada.');
}

async function loadNocConfig(connection) {
  try {
    const [rows] = await connection.execute('SELECT clave, valor FROM noc_config');
    const map = Object.fromEntries(rows.map(r => [r.clave, r.valor]));
    if (map.daily_report_hour !== undefined) {
      const h = parseInt(map.daily_report_hour);
      if (Number.isInteger(h) && h >= 0 && h <= 23) {
        dailyReportHour = h;
        console.log(`[Config] ⏰ Hora del reporte cargada desde BD: ${String(h).padStart(2,'0')}:00`);
      }
    }
  } catch (e) {
    console.error('[Config] Error cargando noc_config:', e.message);
  }
}

async function ensureSucursalesTable(connection) {
  // Crear la tabla si no existe
  await connection.execute(`
    CREATE TABLE IF NOT EXISTS sucursales_wan (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      nombre VARCHAR(128) NOT NULL,
      total_ip VARCHAR(48) NULL,
      huus_ip VARCHAR(48) NULL,
      gateway VARCHAR(48) NULL,
      mascara VARCHAR(48) NULL,
      ip_switch VARCHAR(48) NULL,
      ip_servidor VARCHAR(48) NULL,
      proveedor_extra VARCHAR(32) NULL,
      extra_ip VARCHAR(48) NULL,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Agregar columnas nuevas si la tabla ya existia con el esquema viejo
  const newCols = [
    ['gateway', 'VARCHAR(48) NULL'],
    ['mascara', 'VARCHAR(48) NULL'],
    ['ip_switch', 'VARCHAR(48) NULL'],
    ['ip_servidor', 'VARCHAR(48) NULL'],
    ['proveedor_extra', 'VARCHAR(32) NULL'],
    ['extra_ip', 'VARCHAR(48) NULL'],
  ];
  const [cols] = await connection.execute('SHOW COLUMNS FROM sucursales_wan');
  const existingCols = cols.map(c => c.Field);
  for (const [col, def] of newCols) {
    if (!existingCols.includes(col)) {
      await connection.execute(`ALTER TABLE sucursales_wan ADD COLUMN ${col} ${def}`);
      console.log(`✅ Columna '${col}' agregada a sucursales_wan`);
    }
  }

  // Si la tabla está vacía → sembrar datos completos desde el array SUCURSALES
  const [rows] = await connection.execute('SELECT COUNT(*) AS total FROM sucursales_wan');
  if (rows[0].total === 0) {
    console.log('🌱 Sembrando sucursales iniciales con datos completos...');
    for (const s of SUCURSALES) {
      await connection.execute(
        `INSERT IGNORE INTO sucursales_wan
          (id, nombre, total_ip, huus_ip, gateway, mascara, ip_switch, ip_servidor, proveedor_extra, extra_ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [s.id, s.nombre, s.total||null, s.huus||null, s.gateway||null, s.mascara||null,
         s.ip_switch||null, s.ip_servidor||null, s.proveedor_extra||null, s.extra_ip||null]
      );
    }
  } else {
    // Actualizar filas existentes con los datos del seed en caso de que tengan columnas vacías
    console.log('🔄 Actualizando datos de sucursales con campos completos del seed...');
    for (const s of SUCURSALES) {
      await connection.execute(
        `UPDATE sucursales_wan SET gateway=COALESCE(gateway,?), mascara=COALESCE(mascara,?),
          ip_switch=COALESCE(ip_switch,?), ip_servidor=COALESCE(ip_servidor,?),
          proveedor_extra=COALESCE(proveedor_extra,?), extra_ip=COALESCE(extra_ip,?)
         WHERE id=?`,
        [s.gateway||null, s.mascara||null, s.ip_switch||null, s.ip_servidor||null,
         s.proveedor_extra||null, s.extra_ip||null, s.id]
      );
    }
  }
}

async function reloadWanStatus(connection) {
  const [rows] = await connection.execute('SELECT * FROM sucursales_wan ORDER BY nombre');
  wanStatus = rows.map(r => ({
    id: r.id,
    nombre: r.nombre,
    total: r.total_ip,
    huus: r.huus_ip,
    gateway: r.gateway,
    mascara: r.mascara,
    ip_switch: r.ip_switch,
    servidor_status: r.ip_servidor  ? 'unknown' : null,
    extra_status:    r.extra_ip     ? 'unknown' : null,
    total_latency: null, huus_latency: null, gateway_latency: null,
    switch_latency: null, servidor_latency: null, extra_latency: null,
    last_checked: null,
  }));
}

// GET — Lista todas las sucursales WAN
app.get('/api/wan-branches', async (req, res) => {
  try {
    const [rows] = await dbConnection.execute('SELECT * FROM sucursales_wan ORDER BY nombre');
    res.status(200).json(rows);
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST — Crear nueva sucursal WAN
app.post('/api/wan-branches', async (req, res) => {
  try {
    const { nombre, total_ip, huus_ip, gateway, mascara, ip_switch, ip_servidor, proveedor_extra, extra_ip } = req.body;
    if (!nombre || !nombre.trim()) return res.status(400).json({ success: false, error: 'Nombre requerido' });

    const id = 'wan_' + Date.now();
    await dbConnection.execute(
      `INSERT INTO sucursales_wan (id, nombre, total_ip, huus_ip, gateway, mascara, ip_switch, ip_servidor, proveedor_extra, extra_ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, nombre.trim(), total_ip||null, huus_ip||null, gateway||null, mascara||null,
       ip_switch||null, ip_servidor||null, proveedor_extra||null, extra_ip||null]
    );
    await reloadWanStatus(dbConnection);
    io.emit('wan-update', wanStatus);
    res.status(201).json({ success: true, id });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// DELETE — Eliminar sucursal WAN
app.delete('/api/wan-branches/:id', async (req, res) => {
  try {
    await dbConnection.execute('DELETE FROM sucursales_wan WHERE id = ?', [req.params.id]);
    await reloadWanStatus(dbConnection);
    io.emit('wan-update', wanStatus);
    res.status(200).json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// PUT — Editar sucursal WAN existente
app.put('/api/wan-branches/:id', async (req, res) => {
  try {
    const { nombre, total_ip, huus_ip, gateway, mascara, ip_switch, ip_servidor, proveedor_extra, extra_ip } = req.body;
    await dbConnection.execute(
      `UPDATE sucursales_wan SET nombre=?, total_ip=?, huus_ip=?, gateway=?, mascara=?,
        ip_switch=?, ip_servidor=?, proveedor_extra=?, extra_ip=? WHERE id=?`,
      [nombre, total_ip||null, huus_ip||null, gateway||null, mascara||null,
       ip_switch||null, ip_servidor||null, proveedor_extra||null, extra_ip||null, req.params.id]
    );
    await reloadWanStatus(dbConnection);
    io.emit('wan-update', wanStatus);
    res.status(200).json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// POST — Recibir métricas de rendimiento desde agentes externos
app.post('/api/performance-update', (req, res) => {
  try {
    const {
      branchId,
      cpu,
      ram,
      disk,
      ramTotalGb,
      ramUsedGb,
      diskTotalGb,
      diskUsedGb,
      cpuModel,
      gpuModel,
      osInfo,
    } = req.body;
    if (!branchId) return res.status(400).json({ success: false, error: 'branchId is required' });

    const cpuUsage = roundNullable(cpu);
    const ramUsage = roundNullable(ram);
    const diskUsage = roundNullable(disk);
    const ramTotalGbValue = roundNullableTo(ramTotalGb, 2);
    const ramUsedGbValue = roundNullableTo(ramUsedGb, 2);
    const diskTotalGbValue = roundNullableTo(diskTotalGb, 2);
    const diskUsedGbValue = roundNullableTo(diskUsedGb, 2);
    const cpuModelValue = normalizeTextNullable(cpuModel, 255);
    const gpuModelValue = normalizeTextNullable(gpuModel, 255);
    const osInfoValue = normalizeTextNullable(osInfo, 255);

    // Actualizar en WAN si existe
    wanStatus = wanStatus.map(s => {
      if (s.id === branchId) {
        return { 
          ...s, 
          cpu_usage: cpuUsage != null ? cpuUsage : s.cpu_usage,
          ram_usage: ramUsage != null ? ramUsage : s.ram_usage,
          disk_usage: diskUsage != null ? diskUsage : s.disk_usage,
          ram_total_gb: ramTotalGbValue != null ? ramTotalGbValue : s.ram_total_gb,
          ram_used_gb: ramUsedGbValue != null ? ramUsedGbValue : s.ram_used_gb,
          disk_total_gb: diskTotalGbValue != null ? diskTotalGbValue : s.disk_total_gb,
          disk_used_gb: diskUsedGbValue != null ? diskUsedGbValue : s.disk_used_gb,
          cpu_model: cpuModelValue || s.cpu_model,
          gpu_model: gpuModelValue || s.gpu_model,
          os_info: osInfoValue || s.os_info,
        };
      }
      return s;
    });

    let updatedNetwork = false;
    let targetIp = null;

    const targetBranch = wanStatus.find(s => s.id === branchId);
    if (targetBranch && targetBranch.ip_servidor) {
      targetIp = targetBranch.ip_servidor;
    } else {
      // Si no es un branchId de WAN, tal vez branchId es directamente la IP o label del nodo
      const directNode = nodes.find(n => n.ip === branchId || n.label === branchId);
      if (directNode) targetIp = directNode.ip;
    }

    if (targetIp) {
      dbConnection.execute(
        `UPDATE nodos
         SET cpu_usage = COALESCE(?, cpu_usage),
             ram_usage = COALESCE(?, ram_usage),
             disk_usage = COALESCE(?, disk_usage),
             ram_total_gb = COALESCE(?, ram_total_gb),
             ram_used_gb = COALESCE(?, ram_used_gb),
             disk_total_gb = COALESCE(?, disk_total_gb),
             disk_used_gb = COALESCE(?, disk_used_gb),
             cpu_model = COALESCE(?, cpu_model),
             gpu_model = COALESCE(?, gpu_model),
             os_info = COALESCE(?, os_info)
         WHERE ip = ?`,
        [
          cpuUsage,
          ramUsage,
          diskUsage,
          ramTotalGbValue,
          ramUsedGbValue,
          diskTotalGbValue,
          diskUsedGbValue,
          cpuModelValue,
          gpuModelValue,
          osInfoValue,
          targetIp,
        ]
      );
      
      // Update in-memory nodes cache for immediate ReactFlow re-render via Socket
      nodes = nodes.map(n => {
        if (n.ip === targetIp) {
          updatedNetwork = true;
          return {
            ...n,
            cpu_usage: cpuUsage != null ? cpuUsage : n.cpu_usage,
            ram_usage: ramUsage != null ? ramUsage : n.ram_usage,
            disk_usage: diskUsage != null ? diskUsage : n.disk_usage,
            ram_total_gb: ramTotalGbValue != null ? ramTotalGbValue : n.ram_total_gb,
            ram_used_gb: ramUsedGbValue != null ? ramUsedGbValue : n.ram_used_gb,
            disk_total_gb: diskTotalGbValue != null ? diskTotalGbValue : n.disk_total_gb,
            disk_used_gb: diskUsedGbValue != null ? diskUsedGbValue : n.disk_used_gb,
            cpu_model: cpuModelValue || n.cpu_model,
            gpu_model: gpuModelValue || n.gpu_model,
            os_info: osInfoValue || n.os_info,
          };
        }
        return n;
      });

      if (updatedNetwork) {
        io.emit('network-update', { nodes, edges, logs });
      }
    }

    io.emit('wan-update', wanStatus);
    res.status(200).json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});


async function initNetworkMonitor() {
  try {
    console.log('Conectando a Base de Datos MySQL...');
    dbConnection = await mysql.createConnection(dbConfig);
    const connection = dbConnection;
    await ensureNetworkViewsTable(connection);
    await ensureNodeMonitoringColumns(connection);
    await ensureViewColumns(connection);
    await ensureNodePositionColumns(connection);
    await ensureSucursalesTable(connection);
    await ensureAlertaDestinatariosTable(connection);
    await ensureAlertLogsTable(connection);
    await ensureNocConfigTable(connection);
    await reloadWanStatus(connection); // Cargar sucursales desde BD (no desde array hardcodeado)
    await refreshAlertRecipients();    // Cargar destinatarios de alertas
    await loadNocConfig(connection);   // Cargar configuración general (hora del reporte, etc.)
    await refreshPublicIp();
    console.log('Conectado a MySQL exitosamente.');

    async function fetchInfrastructure() {
      const [nodosDB] = await connection.execute('SELECT * FROM nodos');
      const [enlacesDB] = await connection.execute('SELECT * FROM enlaces');
      const [logsDB] = await connection.execute('SELECT * FROM eventos_log ORDER BY fecha_hora DESC LIMIT 200');

      nodes = mergeRuntimeMetrics(await attachHostnames(nodosDB));
      edges = attachPublicIpToEdges(enlacesDB);
      logs = logsDB;
      pruneRuntimeMetrics(nodes);
    }

    async function insertLog(nodoId, eventoStr) {
      if (deletingNodeIds.has(String(nodoId))) return;
      await connection.execute('INSERT INTO eventos_log (nodo_id, evento) VALUES (?, ?)', [nodoId, eventoStr]);
      logs.unshift({
        id: Date.now(),
        nodo_id: nodoId,
        evento: eventoStr,
        fecha_hora: new Date(),
      });
      if (logs.length > 200) logs.pop();
    }

    await fetchInfrastructure();

    io.on('connection', (socket) => {
      console.log('Nuevo cliente Dashboard conectado');
      socket.emit('network-sync', { nodes, edges, logs });
    });

    setInterval(async () => {
      const [nodosDB] = await connection.execute('SELECT * FROM nodos');
      const [enlacesDB] = await connection.execute('SELECT * FROM enlaces');
      nodes = mergeRuntimeMetrics(await attachHostnames(nodosDB));
      edges = attachPublicIpToEdges(enlacesDB);
      pruneRuntimeMetrics(nodes);

      let cambios = false;

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (deletingNodeIds.has(String(node.id))) {
          continue;
        }
        const pingResult = await ping.promise.probe(node.ip, { timeout: 2 });
        const currentStatus = pingResult.alive ? 'online' : 'offline';
        const currentLatency = toLatencyMs(pingResult);
        const currentPacketLoss = toPacketLossPct(pingResult);
        const previousLatency = nodeLatencyById.has(node.id) ? nodeLatencyById.get(node.id) : null;
        const previousPacketLoss = nodePacketLossById.has(node.id) ? nodePacketLossById.get(node.id) : null;
        const latencyChanged =
          (previousLatency == null && currentLatency != null) ||
          (previousLatency != null && currentLatency == null) ||
          (previousLatency != null &&
            currentLatency != null &&
            Math.abs(previousLatency - currentLatency) >= LATENCY_CHANGE_THRESHOLD_MS);
        const packetLossChanged = previousPacketLoss !== currentPacketLoss;

        node.latency_ms = currentLatency;
        node.packet_loss_pct = currentPacketLoss;
        nodeLatencyById.set(node.id, currentLatency);
        nodePacketLossById.set(node.id, currentPacketLoss);

        if (latencyChanged) {
          cambios = true;
        }
        if (packetLossChanged) {
          cambios = true;
        }

        if (node.status !== currentStatus) {
          console.log(`CAMBIO DE ESTADO: ${node.label} (${node.ip}) ahora esta ${currentStatus.toUpperCase()}`);
          cambios = true;

          node.status = currentStatus;
          await connection.execute('UPDATE nodos SET status = ? WHERE id = ?', [currentStatus, node.id]);

          if (currentStatus === 'offline') {
            await insertLog(node.id, `Perdida de Paquetes en ${node.ip}`);
            // Anotamos la hora exacta en la que se cayó por primera vez
            if (!pendingOfflineAlert.has(node.id)) {
              pendingOfflineAlert.set(node.id, Date.now());
            }
          } else {
            await insertLog(node.id, `Equipo Recuperado (${node.ip})`);
            // Nodo se recuperó → limpiar timers y avisar si ya se había mandado alerta de caída
            pendingOfflineAlert.delete(node.id);
            if (alreadyAlerted.has(node.id)) {
              sendWhatsAppAlert(node.label, node.ip, false);
              alreadyAlerted.delete(node.id);
            }
          }
        } else if (currentStatus === 'offline' && pendingOfflineAlert.has(node.id) && !alreadyAlerted.has(node.id)) {
          // Si sigue caído, verificamos si ya pasaron 30 segundos (30,000 milisegundos)
          const dropTime = pendingOfflineAlert.get(node.id);
          if (Date.now() - dropTime >= 30000) {
            sendWhatsAppAlert(node.label, node.ip, true);
            alreadyAlerted.add(node.id); // Marcamos para no volver a hacer spam en los sig. ciclos
          }
        }
      }

      for (let j = 0; j < edges.length; j += 1) {
        const edge = edges[j];
        const sourceNode = nodes.find((n) => n.id === edge.source);
        const targetNode = nodes.find((n) => n.id === edge.target);

        const linkStatus = sourceNode && sourceNode.status === 'online' && targetNode && targetNode.status === 'online' ? 'up' : 'down';

        if (edge.status !== linkStatus) {
          cambios = true;
          edge.status = linkStatus;
          await connection.execute('UPDATE enlaces SET status = ? WHERE id = ?', [linkStatus, edge.id]);

          if (linkStatus === 'down') {
            await insertLog(edge.target, `Corte de enlace detectado desde ${sourceNode ? sourceNode.ip : '?'}`);
          }
        }
      }

      if (cambios) {
        console.log('Emitiendo actualizaciones a los frontends...');
        io.emit('network-update', { nodes, edges, logs, publicIp: egressPublicIp });
      }
    }, 5000);

    setInterval(async () => {
      try {
        const changed = await refreshPublicIp();
        if (changed) {
          edges = attachPublicIpToEdges(edges);
          console.log(`IP pública actualizada: ${egressPublicIp}`);
          io.emit('network-update', { nodes, edges, logs, publicIp: egressPublicIp });
        }
      } catch (error) {
        console.error('Error actualizando IP publica:', error);
      }
    }, PUBLIC_IP_REFRESH_MS);

    // ============================================================
    // 📡 CICLO WAN: Ping a IPs públicas de todas las sucursales
    // ============================================================
    async function runWanScan() {
      const promises = wanStatus.map(async (sucursal) => {
        // Ping a IP TOTAL
        if (sucursal.total) {
          const resTotal = await ping.promise.probe(sucursal.total, { timeout: 3 });
          sucursal.total_status = resTotal.alive ? 'online' : 'offline';
          sucursal.total_latency = resTotal.alive ? Math.round(Number(resTotal.time) || 0) : null;
        }

        // Ping a IP HUUS
        if (sucursal.huus) {
          const resHuus = await ping.promise.probe(sucursal.huus, { timeout: 3 });
          sucursal.huus_status = resHuus.alive ? 'online' : 'offline';
          sucursal.huus_latency = resHuus.alive ? Math.round(Number(resHuus.time) || 0) : null;
        }

        // Ping a Gateway
        if (sucursal.gateway) {
          const resGtw = await ping.promise.probe(sucursal.gateway, { timeout: 2 });
          sucursal.gateway_status = resGtw.alive ? 'online' : 'offline';
          sucursal.gateway_latency = resGtw.alive ? Math.round(Number(resGtw.time) || 0) : null;
        }

        // Ping a Switch
        if (sucursal.ip_switch) {
          const resSw = await ping.promise.probe(sucursal.ip_switch, { timeout: 2 });
          sucursal.switch_status = resSw.alive ? 'online' : 'offline';
          sucursal.switch_latency = resSw.alive ? Math.round(Number(resSw.time) || 0) : null;
        }

        // Ping a Servidor
        if (sucursal.ip_servidor) {
          const resSrv = await ping.promise.probe(sucursal.ip_servidor, { timeout: 2 });
          sucursal.servidor_status = resSrv.alive ? 'online' : 'offline';
          sucursal.servidor_latency = resSrv.alive ? Math.round(Number(resSrv.time) || 0) : null;
        }

        // Ping a IP Extra (MEGA / COEFICIENTE)
        if (sucursal.extra_ip) {
          const resExt = await ping.promise.probe(sucursal.extra_ip, { timeout: 2 });
          sucursal.extra_status = resExt.alive ? 'online' : 'offline';
          sucursal.extra_latency = resExt.alive ? Math.round(Number(resExt.time) || 0) : null;
        }

        sucursal.last_checked = new Date().toISOString();
      });

      await Promise.allSettled(promises);
      console.log(`📡 [WAN] Ciclo de barrido completado — ${new Date().toLocaleTimeString()}`);
      io.emit('wan-update', wanStatus);
    }

    // Correr de inmediato al arrancar y luego cada 30 segundos
    runWanScan();
    setInterval(runWanScan, 30000);

    // ============================================================
    // 📧 REPORTE DIARIO POR CORREO (cada minuto verifica la hora)
    // ============================================================
    setInterval(() => {
      const now        = new Date();
      const today      = now.toDateString();
      const targetHour = dailyReportHour;
      if (now.getHours() === targetHour && now.getMinutes() === 0 && lastDailyReportDate !== today) {
        lastDailyReportDate = today;
        console.log('[Email] 📧 Generando reporte diario...');
        sendDailyEmailReport(connection);
      }
    }, 60 * 1000);

  } catch (error) {
    console.error('Error fatal en el motor:', error);
  }
}

// ============================================================
// 🔔 CRUD — Destinatarios de Alertas
// ============================================================
app.get('/api/alertas/destinatarios', async (req, res) => {
  try {
    const [rows] = await dbConnection.execute(
      'SELECT * FROM alerta_destinatarios ORDER BY tipo, nombre'
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/alertas/destinatarios', async (req, res) => {
  try {
    const { tipo, nombre, valor } = req.body || {};
    if (!tipo || !nombre || !valor) return res.status(400).json({ error: 'tipo, nombre y valor son requeridos' });
    if (!['whatsapp', 'email'].includes(tipo)) return res.status(400).json({ error: 'tipo debe ser "whatsapp" o "email"' });
    const [result] = await dbConnection.execute(
      'INSERT INTO alerta_destinatarios (tipo, nombre, valor) VALUES (?, ?, ?)',
      [tipo, String(nombre).trim(), String(valor).trim()]
    );
    await refreshAlertRecipients();
    res.status(201).json({ success: true, id: result.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/alertas/destinatarios/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { activo, nombre, valor } = req.body || {};
    if (activo !== undefined) {
      await dbConnection.execute('UPDATE alerta_destinatarios SET activo = ? WHERE id = ?', [activo ? 1 : 0, id]);
    }
    if (nombre !== undefined) {
      await dbConnection.execute('UPDATE alerta_destinatarios SET nombre = ? WHERE id = ?', [String(nombre).trim(), id]);
    }
    if (valor !== undefined) {
      await dbConnection.execute('UPDATE alerta_destinatarios SET valor = ? WHERE id = ?', [String(valor).trim(), id]);
    }
    await refreshAlertRecipients();
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/alertas/destinatarios/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    await dbConnection.execute('DELETE FROM alerta_destinatarios WHERE id = ?', [id]);
    await refreshAlertRecipients();
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/alertas/logs — ústimos registros de notificaciones
app.get('/api/alertas/logs', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '80'), 200);
    const [rows] = await dbConnection.execute(
      'SELECT * FROM noc_alert_logs ORDER BY fecha DESC LIMIT ?',
      [limit]
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/alertas/logs — limpiar historial
app.delete('/api/alertas/logs', async (req, res) => {
  try {
    await dbConnection.execute('DELETE FROM noc_alert_logs');
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/alertas/config — devuelve configuración actual
app.get('/api/alertas/config', (req, res) => {
  res.json({ daily_report_hour: dailyReportHour });
});

// PUT /api/alertas/config — actualiza hora del reporte y la persiste en BD
app.put('/api/alertas/config', async (req, res) => {
  const hour = parseInt(req.body?.daily_report_hour ?? -1);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return res.status(400).json({ error: 'daily_report_hour debe ser un número entre 0 y 23' });
  }
  try {
    // Actualizar memoria
    dailyReportHour = hour;
    lastDailyReportDate = null; // reset para que pueda enviarse hoy si corresponde
    // Persistir en BD (INSERT OR UPDATE)
    await dbConnection.execute(
      'INSERT INTO noc_config (clave, valor) VALUES (?, ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)',
      ['daily_report_hour', String(hour)]
    );
    console.log(`[Email] ⏰ Hora del reporte actualizada a ${String(hour).padStart(2,'0')}:00 y guardada en BD`);
    return res.json({ success: true, daily_report_hour: dailyReportHour });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// Endpoint REST para pedir el estado WAN actual (carga inicial del cliente)
app.get('/api/wan-status', (req, res) => {
  res.status(200).json(wanStatus);
});

initNetworkMonitor();

const PORT = 4000;
server.listen(PORT, () => {
  console.log(`Motor de Monitoreo Real corriendo en http://localhost:${PORT}`);
});
