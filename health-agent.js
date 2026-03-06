const os = require('os');
const http = require('http');
const { exec } = require('child_process');
const util = require('util');

const execPromise = util.promisify(exec);

// ==========================================
// CONFIGURACION
// ==========================================
const CENTRAL_SERVER_IP = '192.168.60.117';
const CENTRAL_PORT = 4000;
const BRANCH_ID = 'ovalo';
const INTERVAL_MS = 60000;
// ==========================================

function toGb(bytes) {
  const parsed = Number(bytes);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Number((parsed / (1024 ** 3)).toFixed(2));
}

function toPct(used, total) {
  const u = Number(used);
  const t = Number(total);
  if (!Number.isFinite(u) || !Number.isFinite(t) || t <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((u / t) * 100)));
}

function sanitizeDeviceInfoText(value) {
  if (value == null) return null;
  const clean = String(value)
    .replace(/\uFFFD/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean ? clean.slice(0, 255) : null;
}

async function getWindowsCpuUsage() {
  const { stdout } = await execPromise(
    'powershell -NoProfile -Command "Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average | Select-Object -ExpandProperty Average"'
  );
  const match = stdout.match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
}

async function getWindowsDiskStats() {
  const { stdout } = await execPromise(
    "powershell -NoProfile -Command \"$disk = Get-CimInstance Win32_LogicalDisk -Filter \\\"DeviceID='C:'\\\" | Select-Object Size,FreeSpace | ConvertTo-Json -Compress; $disk\""
  );
  const parsed = JSON.parse(String(stdout || '').trim());
  const totalBytes = Number(parsed?.Size);
  const freeBytes = Number(parsed?.FreeSpace);
  if (!Number.isFinite(totalBytes) || !Number.isFinite(freeBytes) || totalBytes <= 0) {
    return { totalGb: null, usedGb: null, usagePct: null };
  }
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  return {
    totalGb: toGb(totalBytes),
    usedGb: toGb(usedBytes),
    usagePct: toPct(usedBytes, totalBytes),
  };
}

async function getUnixDiskStats() {
  const { stdout } = await execPromise("df -B1 / | awk 'NR==2 {print $2\" \"$3}'");
  const [totalRaw, usedRaw] = String(stdout || '').trim().split(/\s+/);
  const totalBytes = Number(totalRaw);
  const usedBytes = Number(usedRaw);
  if (!Number.isFinite(totalBytes) || !Number.isFinite(usedBytes) || totalBytes <= 0) {
    return { totalGb: null, usedGb: null, usagePct: null };
  }
  return {
    totalGb: toGb(totalBytes),
    usedGb: toGb(usedBytes),
    usagePct: toPct(usedBytes, totalBytes),
  };
}

function getCpuModel() {
  const firstCpu = Array.isArray(os.cpus()) && os.cpus().length > 0 ? os.cpus()[0] : null;
  return sanitizeDeviceInfoText(firstCpu?.model || null);
}

function getOsInfo() {
  const platform = os.platform();
  const release = os.release();
  const arch = os.arch();
  return sanitizeDeviceInfoText(`${platform} ${release} (${arch})`);
}

async function getGpuModel() {
  const isWin = process.platform === 'win32';
  try {
    if (isWin) {
      const { stdout } = await execPromise(
        'powershell -NoProfile -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"'
      );
      const rows = String(stdout || '')
        .split(/\r?\n/)
        .map((line) => sanitizeDeviceInfoText(line))
        .filter(Boolean);
      if (rows.length === 0) return null;
      return sanitizeDeviceInfoText([...new Set(rows)].join(' | '));
    }

    const { stdout } = await execPromise("lspci | grep -iE 'vga|3d|display'");
    const rows = String(stdout || '')
      .split(/\r?\n/)
      .map((line) => sanitizeDeviceInfoText(line.replace(/^[0-9a-fA-F:.]+\s+/, '')))
      .filter(Boolean);
    if (rows.length === 0) return null;
    return sanitizeDeviceInfoText(rows.join(' | '));
  } catch {
    return null;
  }
}

async function getMetrics() {
  const totalMemBytes = os.totalmem();
  const freeMemBytes = os.freemem();
  const usedMemBytes = Math.max(0, totalMemBytes - freeMemBytes);

  const ramTotalGb = toGb(totalMemBytes);
  const ramUsedGb = toGb(usedMemBytes);
  const ramUsage = toPct(usedMemBytes, totalMemBytes) ?? 0;

  let cpuUsage = null;
  let diskUsage = null;
  let diskTotalGb = null;
  let diskUsedGb = null;
  const cpuModel = getCpuModel();
  const osInfo = getOsInfo();
  const gpuModel = await getGpuModel();

  try {
    const isWin = process.platform === 'win32';
    if (isWin) {
      const cpu = await getWindowsCpuUsage();
      cpuUsage = cpu;
      const diskStats = await getWindowsDiskStats();
      diskUsage = diskStats.usagePct;
      diskTotalGb = diskStats.totalGb;
      diskUsedGb = diskStats.usedGb;
    } else {
      const cpuLoad = os.loadavg()[0];
      const cpuCores = os.cpus().length || 1;
      cpuUsage = Math.max(0, Math.min(100, Math.round((cpuLoad / cpuCores) * 100)));
      const diskStats = await getUnixDiskStats();
      diskUsage = diskStats.usagePct;
      diskTotalGb = diskStats.totalGb;
      diskUsedGb = diskStats.usedGb;
    }
  } catch (err) {
    console.error('Error obteniendo metricas extra:', err.message);
  }

  return {
    branchId: BRANCH_ID,
    cpu: cpuUsage,
    ram: ramUsage,
    disk: diskUsage,
    ramTotalGb,
    ramUsedGb,
    diskTotalGb,
    diskUsedGb,
    cpuModel,
    gpuModel,
    osInfo,
    timestamp: new Date().toISOString(),
  };
}

async function reportToCentral() {
  const metrics = await getMetrics();
  const payload = JSON.stringify(metrics);

  const options = {
    hostname: CENTRAL_SERVER_IP,
    port: CENTRAL_PORT,
    path: '/api/performance-update',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
    },
  };

  console.log(`[${new Date().toLocaleTimeString()}] Reportando a central...`);

  const req = http.request(options, (res) => {
    if (res.statusCode === 200) {
      console.log(
        `Metricas enviadas. CPU: ${metrics.cpu}% | RAM: ${metrics.ram}% (${metrics.ramUsedGb ?? '-'} / ${metrics.ramTotalGb ?? '-'} GB) | Disco: ${metrics.disk}% (${metrics.diskUsedGb ?? '-'} / ${metrics.diskTotalGb ?? '-'} GB)`
      );
    } else {
      console.error(`Error en servidor central: ${res.statusCode}`);
    }
  });

  req.on('error', (err) => {
    console.error(`Error de conexion: ${err.message}`);
    console.log('Reintentando en el proximo ciclo...');
  });

  req.write(payload);
  req.end();
}

console.log('-------------------------------------------');
console.log(`Agente de Salud iniciado para: ${BRANCH_ID}`);
console.log(`Enviando a: http://${CENTRAL_SERVER_IP}:${CENTRAL_PORT}`);
console.log('-------------------------------------------');

reportToCentral();
setInterval(reportToCentral, INTERVAL_MS);
