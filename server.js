// =========================================================================
// 桌面整合中心 · Desk Hub v4.2.0 — 零依赖跨平台桌面副屏中控台与无线算力坞底座
// 模块分层：
//   - src/security.js      : 私网/Tailscale IP 白名单、常量时间 Token 校验、SSRF 防护、原子 JSON 写入
//   - src/config-schema.js : UI 配置、快捷宏与自定义 JSON 数据小组件规范化
//   - src/otp.js           : 安全 Toast XML 解码与高精度验证码提取
//   - src/weather.js       : 抗代理漂移智能地理位置解析与 Open-Meteo 气象映射
//   - src/widgets.js       : 自定义 JSON 数据卡片代理拉取、点路径提取与内存缓存
//   - src/platform.js      : Windows 单进程常驻 host-agent.ps1 (<5ms 控制) + macOS / Linux 跨平台适配
// =========================================================================

'use strict';

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const qr = require('./qr');

const {
  isLoopbackIP,
  isAllowedIP,
  createAuthTokenManager,
  isSafeLoopbackBypass,
  isLoopbackTokenRequired,
  isRequestAuthorized,
  buildPairingUrl,
  validateExternalHttpUrl,
  isSafeAppTarget,
  guardCustomActionsWrite,
  writeJsonAtomicSync,
  readBodyOrReject
} = require('./src/security');
const {
  DEFAULT_UI_CONFIG,
  normalizeUiConfig,
  normalizeExtensions
} = require('./src/config-schema');
const {
  decodeXmlEntities,
  extractOtpCode
} = require('./src/otp');
const {
  mapWmoWeather,
  resolveAutoLocation,
  geocodeCity
} = require('./src/weather');
const {
  createWidgetFetcher
} = require('./src/widgets');
const { pinnedFetch } = require('./src/outbound-fetch');
const {
  createHostPlatform
} = require('./src/platform');
const {
  createHealthBridge
} = require('./src/health-bridge');

let DatabaseSync = null;
if (process.platform === 'win32') {
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (_) {
    console.warn('[DeskHub] 当前 Node 版本未启用内置 node:sqlite（需 >= 22.5），已优雅降级：仅跳过 Windows 系统通知库读取，其余功能均正常可用。');
  }
}

const APP_VERSION = '4.2.0';
const PORT = parseInt(process.env.DESK_HUB_PORT || '8899', 10);
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const PUBLIC_PREFIX = PUBLIC_DIR + path.sep;
const DATA_DIR = path.resolve(process.env.DESK_HUB_DATA_DIR || path.join(__dirname, 'data'));
const NOTES_FILE = path.join(DATA_DIR, 'notes.json');
const NOTIFY_FILE = path.join(DATA_DIR, 'notifications.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const WEATHER_CACHE_FILE = path.join(DATA_DIR, 'weather_cache.json');
const COVER_FILE = path.join(DATA_DIR, 'media_cover.bin');
const MEMORY_DIR = path.resolve(process.env.DESK_MEMORY_DIR || path.join(os.homedir(), 'Documents', 'DeskMemory'));
const HOST_AGENT_SCRIPT = path.join(__dirname, 'host-agent.ps1');
const WPN_SRC = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db')
  : '';
const WPN_CACHE = path.join(DATA_DIR, 'wpn_cache.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const isFreshInstall = !fs.existsSync(CONFIG_FILE);
const authTokenManager = createAuthTokenManager({
  dataDir: DATA_DIR,
  configFile: CONFIG_FILE,
  envKeys: ['DESK_HUB_TOKEN']
});
const initialAuthState = authTokenManager.init({ isFreshInstall });

function getAuthState() {
  return authTokenManager.resolveState();
}

function getAuthToken() {
  return getAuthState().token;
}

function isReqAuthorizedForHub(req, parsedUrl, remoteIp, expectedTok, authState) {
  const allowLoopbackBypass = !isLoopbackTokenRequired(['DESK_REQUIRE_LOOPBACK_TOKEN', 'DESK_HUB_REQUIRE_LOOPBACK_TOKEN']);
  const allowUnauthenticated = !!(authState && !authState.failClosed && !expectedTok && (authState.disabled || authState.source === 'legacy-open'));
  return isRequestAuthorized(req, parsedUrl, expectedTok, {
    remoteIp,
    allowLoopbackBypass,
    allowQueryToken: false,
    allowUnauthenticated,
    failClosed: !!(authState && authState.failClosed)
  });
}

// 声明式最小公开 API 白名单（其余全部 /api/* 默认拒绝并要求通过口令或合法本机回环鉴权）
const HUB_PUBLIC_API_ROUTES = new Set([
  'GET /api/health',
  'GET /api/network',
  'POST /api/auth/enable'
]);
const MAX_SSE_CLIENTS = 32;

// ==================== 实时 SSE 事件总线 (/api/stream) ====================
const sseClients = new Map(); // res -> cleanup

function broadcastSse(eventName, payloadObj) {
  if (!sseClients.size) return;
  const msg = `event: ${eventName}\ndata: ${JSON.stringify(payloadObj)}\n\n`;
  for (const [res, cleanup] of Array.from(sseClients.entries())) {
    try {
      res.write(msg);
    } catch (_) {
      if (typeof cleanup === 'function') cleanup();
      else sseClients.delete(res);
    }
  }
}

function closeAllSseClients() {
  let closedCount = 0;
  for (const [clientRes, cleanup] of Array.from(sseClients.entries())) {
    closedCount += 1;
    try {
      if (typeof cleanup === 'function') {
        cleanup();
      } else {
        sseClients.delete(clientRes);
        if (!clientRes.writableEnded) clientRes.end();
      }
    } catch (_) {}
  }
  return closedCount;
}

// ==================== 通知聚合子系统（异步非阻塞 WPN 读取） ====================
let notifyStore = loadNotifyStore();
let winNotifications = [];
let lastWpnMtime = 0;
let wpnSampling = false;

function loadNotifyStore() {
  try {
    if (fs.existsSync(NOTIFY_FILE)) {
      const obj = JSON.parse(fs.readFileSync(NOTIFY_FILE, 'utf8'));
      return {
        clearedBefore: Number(obj.clearedBefore || 0),
        custom: Array.isArray(obj.custom) ? obj.custom.slice(0, 40) : []
      };
    }
  } catch (_) {}
  return { clearedBefore: 0, custom: [] };
}

function saveNotifyStore() {
  writeJsonAtomicSync(NOTIFY_FILE, notifyStore);
}

function mapWinAppName(primaryId) {
  const id = String(primaryId || '');
  const low = id.toLowerCase();
  if (low.includes('antigravity')) return { app: 'Antigravity', tag: 'ai' };
  if (low.includes('facebook.muse') || low.includes('.muse')) return { app: 'Muse', tag: 'app' };
  if (low.includes('yourphone') || low.includes('phonelink')) return { app: '手机连接', tag: 'phone' };
  if (low.includes('wechat') || low.includes('weixin')) return { app: '微信', tag: 'phone' };
  if (low.includes('qq')) return { app: 'QQ', tag: 'app' };
  if (low.includes('msedge') || low.includes('edge')) return { app: 'Edge', tag: 'app' };
  if (low.includes('chrome')) return { app: 'Chrome', tag: 'app' };
  if (low.includes('telegram')) return { app: 'Telegram', tag: 'phone' };
  if (low.includes('mail') || low.includes('outlook')) return { app: '邮件', tag: 'app' };
  if (low.includes('windows.systemtoast') || low.includes('security') || low.includes('defender')) {
    return { app: 'Windows', tag: 'sys' };
  }
  if (/^\{[0-9a-f-]+\}$/i.test(id)) return { app: '桌面应用', tag: 'app' };
  const short = id.split('!')[0].split('.').pop() || 'Windows';
  return { app: short.slice(0, 14), tag: 'sys' };
}

function filetimeToUnixMs(ftStr) {
  try {
    const ft = BigInt(ftStr);
    const ms = Number(ft / 10000n - 11644473600000n);
    if (ms > 1577836800000 && ms < 4102444800000) return ms;
  } catch (_) {}
  return Date.now();
}

function parseToastPayload(payloadBuf) {
  let xml = '';
  if (payloadBuf instanceof Uint8Array || Buffer.isBuffer(payloadBuf)) {
    xml = Buffer.from(payloadBuf).toString('utf8');
  } else {
    xml = String(payloadBuf || '');
  }
  const texts = [];
  const re = /<text\b[^>]*>([\s\S]*?)<\/text>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const clean = decodeXmlEntities(m[1]).replace(/\s+/g, ' ').trim();
    if (clean) texts.push(clean);
  }
  return { title: texts[0] || '', body: texts.slice(1).join(' · ') };
}

async function sampleWindowsNotifications() {
  if (!DatabaseSync || !WPN_SRC || wpnSampling) return;
  wpnSampling = true;
  try {
    if (!fs.existsSync(WPN_SRC)) return;
    const stMain = await fsp.stat(WPN_SRC);
    let mtime = stMain.mtimeMs;
    const walSrc = WPN_SRC + '-wal';
    try {
      const stWal = await fsp.stat(walSrc);
      mtime = Math.max(mtime, stWal.mtimeMs);
    } catch (_) {}

    if (mtime === lastWpnMtime && winNotifications.length > 0) return;

    await fsp.copyFile(WPN_SRC, WPN_CACHE);
    for (const suf of ['-wal', '-shm']) {
      const s = WPN_SRC + suf;
      const d = WPN_CACHE + suf;
      if (fs.existsSync(s)) {
        try { await fsp.copyFile(s, d); } catch (_) {}
      } else if (fs.existsSync(d)) {
        try { await fsp.unlink(d); } catch (_) {}
      }
    }

    const prevLatestId = state.notifyMeta.latestId;
    const db = new DatabaseSync(WPN_CACHE);
    try {
      const stmt = db.prepare(`
        SELECT n.Id AS id, CAST(n.ArrivalTime AS TEXT) AS arrival, h.PrimaryId AS appId, n.Payload AS payload
        FROM Notification n
        LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId
        WHERE n.Type = 'toast'
        ORDER BY n.ArrivalTime DESC
        LIMIT 25
      `);
      const rows = stmt.all();
      const parsed = [];
      for (const r of rows) {
        let { title, body } = parseToastPayload(r.payload);
        if (!title && !body) continue;
        const info = mapWinAppName(r.appId);
        if (body && title.toLowerCase() === info.app.toLowerCase()) {
          const parts = body.split(' · ');
          title = parts[0] || title;
          body = parts.slice(1).join(' · ');
        }
        const fullText = title + ' ' + body;
        parsed.push({
          id: 'win-' + r.id,
          source: info.app,
          tag: info.tag,
          channel: 'Windows',
          title: title || info.app,
          body: body || '',
          otp: extractOtpCode(fullText),
          ts: filetimeToUnixMs(r.arrival)
        });
      }
      winNotifications = parsed;
      lastWpnMtime = mtime;
      updateNotifyMeta();
      if (prevLatestId && state.notifyMeta.latestId && state.notifyMeta.latestId !== prevLatestId) {
        broadcastSse('notify', state.notifyMeta);
      }
    } finally {
      db.close();
    }
  } catch (err) {
    console.error('[DeskHub] WPN read error:', err && err.message);
  } finally {
    wpnSampling = false;
  }
}

function addCustomNotification(payload) {
  const source = String(payload.source || payload.app || payload.from || 'Webhook').trim().slice(0, 20) || 'Webhook';
  const title = String(payload.title || payload.subject || source || '新通知').trim().slice(0, 120);
  const body = String(payload.body || payload.content || payload.message || payload.msg || payload.text || '').trim().slice(0, 600);
  const lowSrc = (source + ' ' + title).toLowerCase();
  let tag = 'hook';
  if (lowSrc.includes('antigravity') || lowSrc.includes('claude') || lowSrc.includes('muse') || lowSrc.includes('ai')) tag = 'ai';
  else if (lowSrc.includes('手机') || lowSrc.includes('短信') || lowSrc.includes('sms') || lowSrc.includes('微信') || lowSrc.includes('phone')) tag = 'phone';

  const item = {
    id: 'push-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    source,
    tag,
    channel: 'Push',
    title,
    body,
    otp: extractOtpCode(title + ' ' + body),
    ts: Date.now()
  };
  notifyStore.custom.unshift(item);
  if (notifyStore.custom.length > 40) notifyStore.custom.length = 40;
  saveNotifyStore();
  updateNotifyMeta();
  broadcastSse('notify', state.notifyMeta);
  return item;
}

function getMergedNotifications() {
  const all = [...notifyStore.custom, ...winNotifications]
    .filter(n => n && n.ts > notifyStore.clearedBefore)
    .sort((a, b) => b.ts - a.ts);
  const out = [];
  for (const n of all) {
    const dup = out.find(x => x.source === n.source && x.title === n.title && x.body === n.body && Math.abs(x.ts - n.ts) < 5000);
    if (!dup) out.push(n);
    if (out.length >= 30) break;
  }
  return out;
}

// ==================== 主机状态与配置管理 ====================
const SYSTEM_DRIVE = process.platform === 'win32'
  ? String(process.env.SystemDrive || 'C:').toUpperCase().replace(/\\+$/, '')
  : '/';

const state = {
  appVersion: APP_VERSION,
  platform: process.platform,
  authRequired: !!getAuthToken(),
  uiConfig: normalizeUiConfig(null),
  extensions: normalizeExtensions(null),
  detected: {
    tailscale: false,
    spacedesk: false,
    sunshine: false,
    rdp: process.platform === 'win32',
    gpuNvidia: false
  },
  host: {
    hostname: os.hostname(),
    systemDrive: SYSTEM_DRIVE,
    cpuModel: ((os.cpus() || [])[0] && os.cpus()[0].model || 'CPU').trim(),
    cpuCores: (os.cpus() || []).length || 1,
    cpuPercent: 0,
    cpuHistory: [],
    memTotalGB: +(os.totalmem() / 1024 ** 3).toFixed(1),
    memUsedGB: 0,
    memFreeGB: 0,
    memPercent: 0,
    uptimeSec: 0,
    gpu: null,
    net: { rxBps: 0, txBps: 0, history: [] },
    disks: []
  },
  services: {
    sunshine: false,
    spacedesk: false,
    rdp: false,
    tailscale: false
  },
  tailscale: {
    self: null,
    peers: [],
    updatedAt: 0
  },
  notifyMeta: {
    count: 0,
    latestId: '',
    latest: null
  },
  memoryMeta: {
    exists: false,
    dir: MEMORY_DIR,
    version: '',
    fileCount: 0,
    updatedAt: 0
  },
  miHealth: {
    available: false,
    connected: false,
    hasData: false,
    syncing: false,
    updatedAt: 0
  },
  widgets: [],
  weather: null,
  media: {
    active: false,
    playing: false,
    status: 'Closed',
    app: '',
    title: '',
    artist: '',
    album: '',
    hasCover: false,
    coverMime: 'image/png',
    coverVer: 0,
    posSec: 0,
    endSec: 0,
    sampledAt: 0
  },
  updatedAt: 0
};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      return {
        weather: parsed.weather || { auto: true, city: '', lat: null, lon: null },
        ui: normalizeUiConfig(parsed.ui),
        extensions: normalizeExtensions(parsed.extensions)
      };
    }
  } catch (_) {}
  return {
    weather: { auto: true, city: '', lat: null, lon: null },
    ui: normalizeUiConfig(null),
    extensions: normalizeExtensions(null)
  };
}

function saveConfig(cfg) {
  writeJsonAtomicSync(CONFIG_FILE, cfg);
}

let appConfig = loadConfig();
state.uiConfig = appConfig.ui;
state.extensions = normalizeExtensions(appConfig.extensions);

try {
  if (fs.existsSync(WEATHER_CACHE_FILE)) {
    const cachedW = JSON.parse(fs.readFileSync(WEATHER_CACHE_FILE, 'utf8'));
    if (cachedW && typeof cachedW.tempC === 'number') state.weather = cachedW;
  }
} catch (_) {}

const allowHubWidgetLoopback = process.env.DESK_ALLOW_WEBHOOK_LOOPBACK === '1';
const widgetFetcher = createWidgetFetcher({
  selfPort: PORT,
  allowLocalhost: allowHubWidgetLoopback,
  allowPrivateLan: true,
  fetchFn: (url, opts) => pinnedFetch(url, {
    ...opts,
    timeoutMs: 5000,
    selfPort: PORT,
    allowLocalhost: allowHubWidgetLoopback,
    allowPrivateLan: true,
    maxBytes: 256 * 1024
  })
});

async function refreshWidgets(force = false) {
  const list = (appConfig.ui && appConfig.ui.customWidgets) || [];
  if (!list.length) {
    state.widgets = [];
    return [];
  }
  const vals = await widgetFetcher.evaluateWidgets(list, force);
  state.widgets = vals;
  return vals;
}

const hostPlatform = createHostPlatform({
  agentScriptPath: HOST_AGENT_SCRIPT,
  coverFilePath: COVER_FILE,
  onMediaUpdate: (mediaObj) => {
    const prevKey = `${state.media.playing}|${state.media.title}|${state.media.coverVer}`;
    state.media = mediaObj;
    const nextKey = `${mediaObj.playing}|${mediaObj.title}|${mediaObj.coverVer}`;
    if (prevKey !== nextKey) {
      broadcastSse('media', mediaObj);
    }
  }
});

async function fetchJsonWithTimeout(url, timeoutMs = 10000) {
  const r = await pinnedFetch(url, {
    method: 'GET',
    timeoutMs,
    selfPort: PORT,
    allowLocalhost: false,
    allowPrivateLan: false,
    maxBytes: 2 * 1024 * 1024,
    headers: { 'User-Agent': `DeskHub/${APP_VERSION}` }
  });
  if (!r.ok) {
    if (typeof r.destroy === 'function') r.destroy();
    throw new Error('HTTP ' + r.status);
  }
  return await r.json();
}

async function sampleWeather(forceGeo = false) {
  try {
    if (!appConfig.weather) appConfig.weather = { auto: true, city: '', lat: null, lon: null };
    const wCfg = appConfig.weather;

    if (wCfg.auto && (forceGeo || wCfg.lat == null || wCfg.lon == null)) {
      const loc = await resolveAutoLocation(fetchJsonWithTimeout);
      if (loc) {
        wCfg.city = loc.city;
        wCfg.lat = loc.lat;
        wCfg.lon = loc.lon;
        saveConfig(appConfig);
      }
    }
    if (wCfg.lat == null || wCfg.lon == null) return false;

    const u = `https://api.open-meteo.com/v1/forecast?latitude=${wCfg.lat}&longitude=${wCfg.lon}`
      + `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day`
      + `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max`
      + `&timezone=auto&forecast_days=1`;
    const data = await fetchJsonWithTimeout(u, 10000);
    if (data && data.current) {
      const cur = data.current;
      const daily = data.daily || {};
      const desc = mapWmoWeather(cur.weather_code, cur.is_day);
      state.weather = {
        city: wCfg.city || '本地',
        auto: !!wCfg.auto,
        tempC: Math.round(Number(cur.temperature_2m)),
        feelsC: Math.round(Number(cur.apparent_temperature)),
        humidity: Math.round(Number(cur.relative_humidity_2m)),
        windKmh: Math.round(Number(cur.wind_speed_10m)),
        highC: Array.isArray(daily.temperature_2m_max) ? Math.round(Number(daily.temperature_2m_max[0])) : null,
        lowC: Array.isArray(daily.temperature_2m_min) ? Math.round(Number(daily.temperature_2m_min[0])) : null,
        rainProb: Array.isArray(daily.precipitation_probability_max) ? Math.round(Number(daily.precipitation_probability_max[0])) : null,
        text: desc.text,
        icon: desc.icon,
        isDay: cur.is_day !== 0,
        updatedAt: Date.now()
      };
      writeJsonAtomicSync(WEATHER_CACHE_FILE, state.weather);
      return true;
    }
  } catch (err) {
    console.error('[DeskHub] Weather error:', err && err.message);
  }
  return false;
}

function updateNotifyMeta() {
  const list = getMergedNotifications();
  state.notifyMeta = {
    count: list.length,
    latestId: list[0] ? list[0].id : '',
    latest: list[0] || null
  };
}

function getCpuTotals() {
  const cpus = os.cpus() || [];
  let idle = 0, total = 0;
  for (const c of cpus) {
    for (const k of Object.keys(c.times)) total += c.times[k];
    idle += c.times.idle;
  }
  return { idle, total };
}

let prevCpuTimes = getCpuTotals();
function sampleCpuMem() {
  const now = getCpuTotals();
  const dTotal = now.total - prevCpuTimes.total;
  const dIdle = now.idle - prevCpuTimes.idle;
  prevCpuTimes = now;
  const pct = dTotal > 0 ? Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100))) : 0;
  state.host.cpuPercent = pct;
  state.host.cpuHistory.push(pct);
  if (state.host.cpuHistory.length > 24) state.host.cpuHistory.shift();

  const total = os.totalmem() || 1;
  const free = os.freemem();
  const used = Math.max(0, total - free);
  state.host.memTotalGB = +(total / 1024 ** 3).toFixed(1);
  state.host.memUsedGB = +(used / 1024 ** 3).toFixed(1);
  state.host.memFreeGB = +(free / 1024 ** 3).toFixed(1);
  state.host.memPercent = Math.round((used / total) * 100);
  state.host.uptimeSec = Math.floor(os.uptime());
  state.updatedAt = Date.now();
}

function sampleDisks() {
  state.host.disks = hostPlatform.sampleDisks(SYSTEM_DRIVE);
}

let prevNetSample = null;
async function sampleNet() {
  const cur = await hostPlatform.readNetByteTotals();
  if (!cur) return;
  const now = Date.now();
  if (prevNetSample) {
    const dt = (now - prevNetSample.ts) / 1000;
    if (dt >= 0.5 && dt <= 30) {
      let dRx = cur.rx - prevNetSample.rx;
      let dTx = cur.tx - prevNetSample.tx;
      if (dRx < 0) dRx = cur.wrap32 ? (0x100000000 - prevNetSample.rx + cur.rx) : 0;
      if (dTx < 0) dTx = cur.wrap32 ? (0x100000000 - prevNetSample.tx + cur.tx) : 0;
      const rxBps = Math.max(0, Math.round(dRx / dt));
      const txBps = Math.max(0, Math.round(dTx / dt));
      state.host.net.rxBps = rxBps;
      state.host.net.txBps = txBps;
      state.host.net.history.push(rxBps + txBps);
      if (state.host.net.history.length > 24) state.host.net.history.shift();
    }
  }
  prevNetSample = { rx: cur.rx, tx: cur.tx, ts: now };
}

let nvidiaSmiState = null;
let fallbackGpuMeta = null;
let fallbackGpuChecked = false;
let fallbackGpuTick = 0;

async function detectFallbackGpuOnce() {
  if (fallbackGpuChecked) return;
  fallbackGpuChecked = true;
  if (hostPlatform.isWin) {
    const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$gpus = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -and $_.Name -notmatch 'spacedesk|Microsoft Basic|Virtual|Parsec|Oray|DisplayLink'
} | Select-Object Name, AdapterRAM, DriverVersion
$gpus | ConvertTo-Json -Compress
`;
    const res = await hostPlatform.runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4500);
    if (!res.ok || !res.stdout.trim()) return;
    try {
      const raw = JSON.parse(res.stdout.trim());
      const arr = Array.isArray(raw) ? raw : [raw];
      const pick = arr.find(g => /NVIDIA|RTX|GTX|Radeon\s+RX|Intel.*Arc/i.test(g.Name || '')) || arr[0];
      if (pick && pick.Name) {
        const ramBytes = Number(pick.AdapterRAM || 0);
        const vramGB = ramBytes > 0 ? +(ramBytes / 1024 ** 3).toFixed(1) : null;
        const vendor = /AMD|Radeon/i.test(pick.Name) ? 'AMD' : /Intel/i.test(pick.Name) ? 'Intel' : /NVIDIA/i.test(pick.Name) ? 'NVIDIA' : 'GPU';
        fallbackGpuMeta = { name: String(pick.Name).trim(), vendor, memTotalGB: vramGB };
      }
    } catch (_) {}
  } else if (hostPlatform.isMac) {
    const res = await hostPlatform.runExec('system_profiler', ['SPDisplaysDataType', '-json'], 4500);
    if (res.ok && res.stdout.trim()) {
      try {
        const j = JSON.parse(res.stdout);
        const g = (j.SPDisplaysDataType || [])[0];
        if (g && g.sppci_model) {
          fallbackGpuMeta = { name: String(g.sppci_model).trim(), vendor: 'Apple', memTotalGB: null };
        }
      } catch (_) {}
    }
  }
}

async function sampleGpu() {
  if (nvidiaSmiState !== false) {
    const res = await hostPlatform.runExec('nvidia-smi', [
      '--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw',
      '--format=csv,noheader,nounits'
    ], 3000);
    if (res.ok && res.stdout.trim()) {
      nvidiaSmiState = true;
      state.detected.gpuNvidia = true;
      const line = res.stdout.trim().split(/\r?\n/)[0];
      const parts = line.split(',').map(s => s.trim());
      if (parts.length >= 6) {
        const memUsed = parseFloat(parts[3]) || 0;
        const memTotal = parseFloat(parts[4]) || 1;
        state.host.gpu = {
          name: parts[0].replace(/^NVIDIA GeForce\s+/i, ''),
          vendor: 'NVIDIA',
          fallback: false,
          tempC: Math.round(parseFloat(parts[1]) || 0),
          utilPercent: Math.round(parseFloat(parts[2]) || 0),
          memUsedGB: +(memUsed / 1024).toFixed(1),
          memTotalGB: +(memTotal / 1024).toFixed(1),
          memPercent: Math.round((memUsed / memTotal) * 100),
          powerW: Math.round(parseFloat(parts[5]) || 0)
        };
        return;
      }
    } else if (nvidiaSmiState === null) {
      nvidiaSmiState = false;
      state.detected.gpuNvidia = false;
    }
  }

  await detectFallbackGpuOnce();
  if (!fallbackGpuMeta) return;
  if (fallbackGpuTick > 0 && (fallbackGpuTick % 3 !== 0)) {
    fallbackGpuTick++;
    return;
  }
  fallbackGpuTick++;
  const utilPct = await hostPlatform.sampleWinFallbackGpuUtil();
  state.host.gpu = {
    name: fallbackGpuMeta.name,
    vendor: fallbackGpuMeta.vendor,
    fallback: true,
    tempC: null,
    utilPercent: utilPct,
    memUsedGB: null,
    memTotalGB: fallbackGpuMeta.memTotalGB,
    memPercent: null,
    powerW: null
  };
}

let tailscaleMissCount = 0;
async function sampleTailscale() {
  if (tailscaleMissCount >= 2 && (tailscaleMissCount % 8 !== 0)) {
    tailscaleMissCount++;
    return;
  }
  const res = await hostPlatform.runExec('tailscale', ['status', '--json'], 4000);
  if (!res.ok || !res.stdout.trim()) {
    tailscaleMissCount++;
    state.services.tailscale = false;
    state.detected.tailscale = false;
    return;
  }
  tailscaleMissCount = 0;
  try {
    const data = JSON.parse(res.stdout);
    state.detected.tailscale = true;
    state.services.tailscale = data.BackendState === 'Running';
    const self = data.Self ? {
      name: data.Self.HostName,
      ip: (data.Self.TailscaleIPs && data.Self.TailscaleIPs[0]) || '',
      os: data.Self.OS || process.platform,
      online: true,
      mode: '本机'
    } : null;
    const peers = [];
    if (data.Peer) {
      for (const k of Object.keys(data.Peer)) {
        const p = data.Peer[k];
        if (!p || !p.HostName) continue;
        let mode = '离线';
        if (p.Online) {
          if (p.CurAddr) mode = '直连';
          else if (p.Relay) mode = '中转 ' + p.Relay;
          else mode = '在线';
        }
        peers.push({
          name: p.HostName,
          ip: (p.TailscaleIPs && p.TailscaleIPs[0]) || '',
          os: p.OS || 'device',
          online: !!p.Online,
          direct: !!p.CurAddr,
          active: !!p.Active,
          mode,
          lastSeen: p.LastSeen || ''
        });
      }
    }
    peers.sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
    state.tailscale = { self, peers, updatedAt: Date.now() };
  } catch (_) {}
}

async function sampleServices() {
  const r = await hostPlatform.sampleServices();
  if (r) {
    state.services.sunshine = !!r.services.sunshine;
    state.services.spacedesk = !!r.services.spacedesk;
    state.services.rdp = !!r.services.rdp;
    state.detected.sunshine = !!r.detected.sunshine;
    state.detected.spacedesk = !!r.detected.spacedesk;
    state.detected.rdp = !!r.detected.rdp;
  }
}

// ==================== 局域网 / Tailscale 地址发现与扫码页 ====================
function getNetworkUrls({ embedToken = '' } = {}) {
  const ifaces = os.networkInterfaces();
  const lanList = [];
  const tsList = [];
  const seen = new Set();

  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!Array.isArray(addrs)) continue;
    const isVirtual = /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Loopback|Docker|Bluetooth|Npcap/i.test(name);
    for (const a of addrs) {
      if (!a || a.family !== 'IPv4' || a.internal) continue;
      const ip = a.address;
      if (seen.has(ip) || ip.startsWith('169.254.')) continue;
      seen.add(ip);
      const parts = ip.split('.').map(Number);
      const isTs = parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
      const isLan = ip.startsWith('192.168.') || ip.startsWith('10.') || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31);
      if (isTs) {
        tsList.push({ type: 'tailscale', iface: name, label: 'Tailscale', ip, url: `http://${ip}:${PORT}/`, priority: 10 });
      } else if (isLan) {
        lanList.push({
          type: 'lan',
          iface: name,
          label: isVirtual ? `${name}` : `LAN (${name})`,
          ip,
          url: `http://${ip}:${PORT}/`,
          priority: isVirtual ? 50 : (ip.startsWith('192.168.') ? 1 : 5)
        });
      }
    }
  }

  lanList.sort((a, b) => a.priority - b.priority || a.ip.localeCompare(b.ip));
  const combined = [...lanList, ...tsList];
  const tok = String(embedToken || '').trim();
  return combined.map(item => {
    const qrPayload = tok ? buildPairingUrl(item.url, tok) : item.url;
    let qrSvg = '';
    try { qrSvg = qr.toSvg(qrPayload, { quiet: 3 }); } catch (_) {}
    return { type: item.type, iface: item.iface, label: item.label, ip: item.ip, url: item.url, qrSvg, tokenEmbedded: !!tok };
  });
}

function escapeHtml(raw) {
  return String(raw == null ? '' : raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderQrConnectPage({ embedToken = '', authRequired = false } = {}) {
  const tok = String(embedToken || '').trim();
  const urls = getNetworkUrls({ embedToken: tok });
  const tokenBanner = tok
    ? `<div class="tip" style="border-color:rgba(52,211,153,.35);color:#a7f3d0">🔐 <b>已自动内嵌访问口令</b>：平板扫码打开后会自动完成口令配对并清除地址栏参数，无需手动输入。</div>`
    : (authRequired
      ? `<div class="tip" style="border-color:rgba(245,158,11,.35);color:#fde68a">🔒 <b>已启用口令保护</b>：为防止局域网未授权获取口令，请在本机打开 <code>http://127.0.0.1:${PORT}/qr</code> 扫码自动配对，或在平板设置中手动填写 <code>DESK_HUB_TOKEN</code>。</div>`
      : '');
  const cards = urls.length ? urls.map(u => {
    const safeType = u.type === 'tailscale' ? 'tailscale' : 'lan';
    const safeIface = escapeHtml(u.iface);
    const safeUrl = escapeHtml(u.url);
    return `
    <div class="card">
      <div class="badge ${safeType}">${safeType === 'tailscale' ? 'Tailscale 异地/内网' : '局域网 Wi-Fi / LAN'}</div>
      <div class="qr">${u.qrSvg}</div>
      <div class="iface">${safeIface}</div>
      <a class="url" href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a>
    </div>
  `;
  }).join('') : `<div class="empty">未检测到可用局域网 IPv4 地址，请检查网络连接。<br/>本机访问：<a class="url" href="http://127.0.0.1:${PORT}/">http://127.0.0.1:${PORT}/</a></div>`;
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Desk Hub · 平板扫码连接 / QR Connect</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{min-height:100vh;background:radial-gradient(60% 60% at 50% 20%,rgba(56,189,248,.16),transparent 70%),#070c17;color:#e2edf9;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:28px 18px;gap:20px}
  h1{font-size:24px;font-weight:800;letter-spacing:.3px}
  .sub{font-size:14px;color:#93a8c3;text-align:center;max-width:640px;line-height:1.6}
  .grid{display:flex;flex-wrap:wrap;justify-content:center;gap:18px;max-width:980px;width:100%}
  .card{background:linear-gradient(160deg,rgba(28,41,69,.88),rgba(12,19,36,.95));border:1px solid rgba(148,163,184,.24);border-radius:20px;padding:18px;width:270px;display:flex;flex-direction:column;align-items:center;gap:10px;box-shadow:0 18px 40px rgba(0,0,0,.55)}
  .badge{font-size:12px;font-weight:700;padding:3px 11px;border-radius:999px;background:rgba(56,189,248,.18);color:#7dd3fc;border:1px solid rgba(56,189,248,.35)}
  .badge.tailscale{background:rgba(129,140,248,.2);color:#c7d2fe;border-color:rgba(129,140,248,.4)}
  .qr{width:200px;height:200px;border-radius:14px;overflow:hidden;background:#fff;padding:6px;box-shadow:0 8px 20px rgba(0,0,0,.4)}
  .qr svg{width:100%;height:100%;display:block}
  .iface{font-size:12px;color:#94a3b8}
  .url{font-size:14px;font-weight:700;color:#7dd3fc;text-decoration:none;word-break:break-all;text-align:center}
  .url:hover{text-decoration:underline}
  .tip{font-size:12.5px;color:#8ea3bd;background:rgba(15,23,42,.75);border:1px solid rgba(148,163,184,.18);border-radius:12px;padding:12px 16px;max-width:680px;line-height:1.65}
  .tip code{background:rgba(56,189,248,.14);color:#bae6fd;padding:1px 6px;border-radius:6px}
  .empty{text-align:center;color:#94a3b8;line-height:1.8}
</style></head><body>
  <h1>📱 Desk Hub · 扫码连接平板 / QR Connect</h1>
  <p class="sub">使用平板或手机相机扫码即可直接打开桌面中控台（请确保平板与本机在同一 Wi-Fi 或同一 Tailscale 网络，并已放行端口 <b>${PORT}</b>）。</p>
  ${tokenBanner}
  <div class="grid">${cards}</div>
  <div class="tip">
    💡 <b>打不开页面？</b> 请右键以管理员身份运行项目目录中的 <code>allow-firewall.bat</code>（或把 Windows 当前网络从「公用网络」改为「专用网络」）。<br/>
    ⚡ <b>零后端交互预览：</b> <a class="url" href="/?demo=1">打开内置演示模式 (?demo=1)</a> &nbsp;|&nbsp; <a class="url" href="/">直接在本机打开主界面</a>
  </div>
</body></html>`;
}

// 读写备忘录
function readNotes() {
  try {
    if (fs.existsSync(NOTES_FILE)) {
      return JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8'));
    }
  } catch (_) {}
  return { text: '', updatedAt: 0 };
}

function writeNotes(text) {
  const obj = { text: String(text || '').slice(0, 8000), updatedAt: Date.now() };
  writeJsonAtomicSync(NOTES_FILE, obj);
  return obj;
}

// ==================== 安全网页、白名单应用与自定义宏执行器 ====================
const SAFE_PC_APP_MAP = {
  'calc': { target: hostPlatform.isMac ? '/System/Applications/Calculator.app' : 'calculator:', label: '计算器' },
  'calculator': { target: hostPlatform.isMac ? '/System/Applications/Calculator.app' : 'calculator:', label: '计算器' },
  '计算器': { target: hostPlatform.isMac ? '/System/Applications/Calculator.app' : 'calculator:', label: '计算器' },
  'snip': { target: 'ms-screenclip:', label: '截图工具' },
  'screenshot': { target: 'ms-screenclip:', label: '截图工具' },
  '截图': { target: 'ms-screenclip:', label: '截图工具' },
  '截图工具': { target: 'ms-screenclip:', label: '截图工具' },
  'taskmgr': { target: hostPlatform.isMac ? '/System/Applications/Utilities/Activity Monitor.app' : 'taskmgr.exe', label: '任务管理器' },
  '任务管理器': { target: hostPlatform.isMac ? '/System/Applications/Utilities/Activity Monitor.app' : 'taskmgr.exe', label: '任务管理器' },
  'sound': { target: 'ms-settings:sound', label: '声音设置' },
  '声音设置': { target: 'ms-settings:sound', label: '声音设置' },
  '音频设置': { target: 'ms-settings:sound', label: '声音设置' },
  'settings': { target: 'ms-settings:', label: '系统设置' },
  '系统设置': { target: 'ms-settings:', label: '系统设置' },
  '设置': { target: 'ms-settings:', label: '系统设置' },
  'notepad': { target: hostPlatform.isMac ? '/System/Applications/Notes.app' : 'notepad.exe', label: '记事本' },
  '记事本': { target: hostPlatform.isMac ? '/System/Applications/Notes.app' : 'notepad.exe', label: '记事本' },
  'explorer': { target: hostPlatform.isMac ? os.homedir() : 'explorer.exe', label: '文件资源管理器' },
  '文件资源管理器': { target: hostPlatform.isMac ? os.homedir() : 'explorer.exe', label: '文件资源管理器' },
  '资源管理器': { target: hostPlatform.isMac ? os.homedir() : 'explorer.exe', label: '文件资源管理器' },
  '此电脑': { target: hostPlatform.isMac ? os.homedir() : 'explorer.exe', label: '文件资源管理器' },
  'edge': { target: 'msedge.exe', label: 'Edge 浏览器' },
  '浏览器': { target: hostPlatform.isMac ? 'https://www.bing.com' : 'msedge.exe', label: '浏览器' },
  'muse': { target: 'hatch:', label: 'Muse' },
  'steam': { target: 'steam://open/main', label: 'Steam' },
  'vscode': { target: 'vscode://', label: 'VS Code' },
  'code': { target: 'vscode://', label: 'VS Code' },
  'bilibili': { target: 'https://www.bilibili.com', label: 'B 站' },
  'b站': { target: 'https://www.bilibili.com', label: 'B 站' },
  '哔哩哔哩': { target: 'https://www.bilibili.com', label: 'B 站' },
  'youtube': { target: 'https://www.youtube.com', label: 'YouTube' },
  '油管': { target: 'https://www.youtube.com', label: 'YouTube' },
  'github': { target: 'https://github.com', label: 'GitHub' },
  'zhihu': { target: 'https://www.zhihu.com', label: '知乎' },
  '知乎': { target: 'https://www.zhihu.com', label: '知乎' },
  'douyin': { target: 'https://www.douyin.com', label: '抖音' },
  '抖音': { target: 'https://www.douyin.com', label: '抖音' },
  'weibo': { target: 'https://weibo.com', label: '微博' },
  '微博': { target: 'https://weibo.com', label: '微博' },
  'music': { target: 'https://music.163.com', label: '网易云音乐' },
  'cloudmusic': { target: 'https://music.163.com', label: '网易云音乐' },
  '网易云': { target: 'https://music.163.com', label: '网易云音乐' },
  '网易云音乐': { target: 'https://music.163.com', label: '网易云音乐' },
  'deepseek': { target: 'https://chat.deepseek.com', label: 'DeepSeek' },
  'baidu': { target: 'https://www.baidu.com', label: '百度' },
  '百度': { target: 'https://www.baidu.com', label: '百度' },
  'google': { target: 'https://www.google.com', label: 'Google' },
  '谷歌': { target: 'https://www.google.com', label: 'Google' }
};

function openPcUrl(rawUrl, label = '') {
  const s = String(rawUrl || '').trim();
  if (!s || s.length > 600 || /[\r\n\0]/.test(s)) {
    return { ok: false, msg: '网址格式无效，已拒绝打开' };
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch (_) {
    return { ok: false, msg: '网址解析失败，仅支持完整的 http/https 链接' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, msg: '安全限制：仅允许在电脑浏览器打开 http/https 网址' };
  }
  hostPlatform.openExternalTarget(parsed.toString());
  return { ok: true, msg: label ? `已在电脑打开 ${label}` : `已在电脑浏览器打开 ${parsed.hostname}`, url: parsed.toString() };
}

async function executeCustomAction(actionId) {
  const list = (appConfig.ui && Array.isArray(appConfig.ui.customActions)) ? appConfig.ui.customActions : [];
  const act = list.find(a => a.id === actionId);
  if (!act) return { ok: false, msg: '未找到该自定义操作' };

  if (act.type === 'url') {
    return { ok: true, msg: '已打开链接: ' + act.label, openUrl: act.target };
  }

  if (act.type === 'pc-url') {
    return openPcUrl(act.target, act.label);
  }

  if (act.type === 'key') {
    const k = act.target.toLowerCase();
    if (k === 'snip') {
      hostPlatform.openExternalTarget('ms-screenclip:');
      return { ok: true, msg: '已唤起截图工具' };
    }
    if (k === 'sound-settings') {
      hostPlatform.openExternalTarget('ms-settings:sound');
      return { ok: true, msg: '已打开声音输出设置' };
    }
    if (k === 'calc') {
      hostPlatform.openExternalTarget(SAFE_PC_APP_MAP.calc.target);
      return { ok: true, msg: '已打开计算器' };
    }
    if (k === 'taskmgr') {
      hostPlatform.openExternalTarget(SAFE_PC_APP_MAP.taskmgr.target);
      return { ok: true, msg: '已打开任务管理器' };
    }
    if (['vol-mute', 'vol-down', 'vol-up', 'media-next', 'media-prev', 'media-playpause'].includes(k)) {
      await hostPlatform.sendMediaOrVolumeKey(k);
      return { ok: true, msg: '已执行: ' + act.label };
    }
    return { ok: false, msg: '不支持的快捷指令: ' + act.target };
  }

  if (act.type === 'app') {
    if (!isSafeAppTarget(act.target)) {
      return { ok: false, msg: '安全限制：应用路径包含非法字符或远程 UNC 共享，已拒绝执行' };
    }
    hostPlatform.openExternalTarget(act.target);
    return { ok: true, msg: '已在主机启动: ' + act.label };
  }

  if (act.type === 'webhook') {
    const allowLoopback = process.env.DESK_ALLOW_WEBHOOK_LOOPBACK === '1';
    const urlCheck = validateExternalHttpUrl(act.target, { selfPort: PORT, allowLocalhost: allowLoopback, allowPrivateLan: true });
    if (!urlCheck.ok) return { ok: false, msg: urlCheck.msg };

    try {
      const opts = {
        method: act.method === 'GET' ? 'GET' : 'POST',
        timeoutMs: 6000,
        selfPort: PORT,
        allowLocalhost: allowLoopback,
        allowPrivateLan: true,
        maxBytes: 128 * 1024,
        headers: {}
      };
      if (opts.method === 'POST' && act.body) {
        opts.body = act.body;
        opts.headers['Content-Type'] = act.body.trim().startsWith('{') ? 'application/json' : 'text/plain; charset=utf-8';
      }
      const r = await pinnedFetch(urlCheck.url, opts);
      const ok = r.ok;
      const status = r.status;
      if (typeof r.destroy === 'function') r.destroy();
      return { ok, msg: ok ? (`已触发 ${act.label} (HTTP ${status})`) : (`触发失败 (HTTP ${status})`) };
    } catch (e) {
      return { ok: false, msg: 'Webhook 请求失败: ' + (e && e.message || 'timeout') };
    }
  }
  return { ok: false, msg: '未知操作类型' };
}

async function launchPcApp(rawAlias) {
  const alias = String(rawAlias || '').trim();
  if (!alias || alias.length > 64 || /[&|;<>`$\r\n\0]/.test(alias)) {
    return { ok: false, msg: '应用别名包含非法字符，已拒绝执行' };
  }
  const low = alias.toLowerCase();

  const customList = (appConfig.ui && Array.isArray(appConfig.ui.customActions)) ? appConfig.ui.customActions : [];
  const customHit = customList.find(a =>
    a && (String(a.id || '').toLowerCase() === low || String(a.label || '').trim().toLowerCase() === low)
  );
  if (customHit) {
    return await executeCustomAction(customHit.id);
  }

  const entry = SAFE_PC_APP_MAP[low] || SAFE_PC_APP_MAP[alias];
  if (!entry) {
    return { ok: false, msg: `未在安全白名单中找到「${alias}」，可在 Desk Hub 设置中添加自定义快捷按钮后调用` };
  }
  if (/^https?:\/\//i.test(entry.target)) {
    return openPcUrl(entry.target, entry.label);
  }
  hostPlatform.openExternalTarget(entry.target);
  return { ok: true, msg: `已在电脑打开 ${entry.label}` };
}

async function handleAction(action) {
  const actStr = String(action || '').trim();
  if (actStr.startsWith('open-url:')) {
    return openPcUrl(actStr.slice(9));
  }
  if (actStr.startsWith('launch-app:')) {
    return await launchPcApp(actStr.slice(11));
  }
  switch (actStr) {
    case 'media-playpause':
      await hostPlatform.sendMediaOrVolumeKey('media-playpause');
      return { ok: true, msg: '已切换播放/暂停' };
    case 'media-next':
      await hostPlatform.sendMediaOrVolumeKey('media-next');
      return { ok: true, msg: '已切下一曲' };
    case 'media-prev':
      await hostPlatform.sendMediaOrVolumeKey('media-prev');
      return { ok: true, msg: '已切上一曲' };
    case 'vol-up':
      await hostPlatform.sendMediaOrVolumeKey('vol-up');
      return { ok: true, msg: '音量已调大' };
    case 'vol-down':
      await hostPlatform.sendMediaOrVolumeKey('vol-down');
      return { ok: true, msg: '音量已调小' };
    case 'vol-mute':
      await hostPlatform.sendMediaOrVolumeKey('vol-mute');
      return { ok: true, msg: '已切换静音' };
    case 'spacedesk-toggle': {
      if (!hostPlatform.isWin) return { ok: false, msg: 'Spacedesk 仅支持 Windows 主机' };
      const targetStart = !state.services.spacedesk;
      const ps = targetStart ? 'Start-Service spacedeskService' : 'Stop-Service spacedeskService';
      const r = await hostPlatform.runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 6000);
      await sampleServices();
      return {
        ok: r.ok,
        msg: r.ok ? (state.services.spacedesk ? 'Spacedesk 副屏服务已启动' : 'Spacedesk 副屏服务已停止') : ('操作失败: ' + r.stderr.trim())
      };
    }
    case 'display-off':
      return await hostPlatform.sleepDisplay();
    case 'lock-pc':
      return await hostPlatform.lockWorkstation();
    case 'refresh-all': {
      sampleCpuMem();
      sampleDisks();
      await Promise.all([
        sampleWindowsNotifications(),
        sampleGpu(),
        sampleTailscale(),
        sampleServices(),
        sampleWeather(false),
        refreshWidgets(true)
      ]);
      updateNotifyMeta();
      return { ok: true, msg: '状态、天气、小组件与通知已立即刷新' };
    }
    default:
      return { ok: false, msg: '未知操作: ' + action };
  }
}

// ==================== 共享生活记忆目录 (DeskMemory，供 Muse / Desk Core 双向同步) ====================
const MEMORY_PRIORITY = { 'schedule.md': 1, 'profile.md': 2, 'memo.md': 3, 'health.md': 4 };

const healthBridge = createHealthBridge({
  memoryDir: MEMORY_DIR,
  onMemoryUpdated: () => {
    try { readDeskMemorySnapshot(); } catch (_) {}
  }
});

async function sampleMiHealth() {
  if (appConfig.extensions && appConfig.extensions.miHealth === false) {
    state.miHealth = { ...state.miHealth, available: false, disabled: true, syncing: false };
    return state.miHealth;
  }
  try {
    const snap = await healthBridge.syncNow();
    state.miHealth = { ...snap, disabled: false };
    return state.miHealth;
  } catch (_) {
    return state.miHealth;
  }
}

function readDeskMemorySnapshot() {
  if (appConfig.extensions && appConfig.extensions.lifeMemory === false) {
    state.memoryMeta = { exists: false, disabled: true, dir: MEMORY_DIR, version: '', fileCount: 0, updatedAt: 0 };
    return { ok: true, disabled: true, exists: false, dir: MEMORY_DIR, version: '', updatedAt: 0, files: [] };
  }
  if (!fs.existsSync(MEMORY_DIR)) {
    state.memoryMeta = { exists: false, disabled: false, dir: MEMORY_DIR, version: '', fileCount: 0, updatedAt: 0 };
    return { ok: true, exists: false, dir: MEMORY_DIR, version: '', updatedAt: 0, files: [] };
  }
  try {
    const entries = fs.readdirSync(MEMORY_DIR, { withFileTypes: true })
      .filter(e => e.isFile() && /\.(md|txt)$/i.test(e.name) && !e.name.startsWith('.'))
      .sort((a, b) => {
        const pa = MEMORY_PRIORITY[a.name.toLowerCase()] || 99;
        const pb = MEMORY_PRIORITY[b.name.toLowerCase()] || 99;
        return pa - pb || a.name.localeCompare(b.name);
      })
      .slice(0, 10);

    const files = [];
    const sigParts = [];
    let latestMtime = 0;
    let totalChars = 0;
    for (const ent of entries) {
      const full = path.join(MEMORY_DIR, ent.name);
      const st = fs.statSync(full);
      const mtimeMs = Math.round(st.mtimeMs || 0);
      if (mtimeMs > latestMtime) latestMtime = mtimeMs;
      sigParts.push(`${ent.name}:${mtimeMs}:${st.size}`);
      let content = '';
      try {
        content = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n').trim();
      } catch (_) {}
      if (content.length > 6000) content = content.slice(0, 6000) + '\n…(已截断)';
      if (totalChars + content.length > 20000) {
        const remain = Math.max(0, 20000 - totalChars);
        content = remain > 80 ? (content.slice(0, remain) + '\n…') : '';
      }
      totalChars += content.length;
      if (content) {
        files.push({ name: ent.name, content, mtimeMs, size: st.size });
      }
    }
    const version = sigParts.join('|');
    state.memoryMeta = { exists: true, dir: MEMORY_DIR, version, fileCount: files.length, updatedAt: latestMtime };
    return { ok: true, exists: true, dir: MEMORY_DIR, version, updatedAt: latestMtime, files };
  } catch (err) {
    return { ok: false, exists: false, dir: MEMORY_DIR, version: '', updatedAt: 0, files: [], msg: err && err.message };
  }
}

function appendDeskMemoryNote(rawText, rawFile = 'memo.md') {
  const cleanText = String(rawText || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300);
  if (!cleanText) return { ok: false, msg: '备忘内容为空' };
  const fileName = String(rawFile || 'memo.md').trim();
  if (!/^[a-zA-Z0-9_\-\u4e00-\u9fa5]{1,32}\.(md|txt)$/.test(fileName)) {
    return { ok: false, msg: '非法记忆文件名' };
  }
  const full = path.normalize(path.join(MEMORY_DIR, fileName));
  if (!full.startsWith(MEMORY_DIR + path.sep)) {
    return { ok: false, msg: '路径越界，已拒绝写入' };
  }
  try {
    if (!fs.existsSync(MEMORY_DIR)) fs.mkdirSync(MEMORY_DIR, { recursive: true });
    if (!fs.existsSync(full)) {
      fs.writeFileSync(full, `# 近期事项与双向备忘 (Muse ⇄ Desk Core)\n\n`, 'utf8');
    }
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const prev = fs.readFileSync(full, 'utf8');
    const sep = prev.length > 0 && !prev.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(full, `${sep}- [${stamp}] ${cleanText}\n`, 'utf8');
    const snap = readDeskMemorySnapshot();
    return { ok: true, file: fileName, version: snap.version, updatedAt: snap.updatedAt, msg: `已同步写入共享记忆 ${fileName}` };
  } catch (err) {
    return { ok: false, msg: '写入共享记忆失败：' + (err && err.message) };
  }
}

function sendJson(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length
  });
  res.end(buf);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function readBody(req, res, opts) {
  return readBodyOrReject(req, res, { sendJson, ...opts });
}

function createDeskHubServer() {
  return http.createServer(async (req, res) => {
    try {
      const remoteIp = req.socket && req.socket.remoteAddress;
      if (!isAllowedIP(remoteIp)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden: Private LAN / Tailscale only');
        return;
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(req.url || '/', 'http://localhost');
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }
      const urlPath = parsedUrl.pathname;
    const authSt = getAuthState();
    const expectedTok = authSt.token;

    if (urlPath === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        version: state.appVersion,
        platform: process.platform,
        agentReady: hostPlatform.isAgentReady(),
        authRequired: !!expectedTok || !!authSt.failClosed,
        authStatus: authSt.source,
        authError: !!authSt.failClosed,
        uptimeSec: Math.floor(process.uptime())
      });
    }

    if (urlPath === '/api/network' && req.method === 'GET') {
      const canEmbedTok = !authSt.failClosed && !!expectedTok && isReqAuthorizedForHub(req, parsedUrl, remoteIp, expectedTok, authSt);
      const urls = getNetworkUrls({ embedToken: canEmbedTok ? expectedTok : '' });
      return sendJson(res, 200, {
        ok: true,
        port: PORT,
        authRequired: !!expectedTok || !!authSt.failClosed,
        tokenEmbedded: canEmbedTok,
        primaryUrl: urls[0] ? urls[0].url : `http://127.0.0.1:${PORT}/`,
        urls
      });
    }

    if (urlPath === '/qr' && req.method === 'GET') {
      const canEmbedTok = !authSt.failClosed && !!expectedTok && isReqAuthorizedForHub(req, parsedUrl, remoteIp, expectedTok, authSt);
      const html = Buffer.from(renderQrConnectPage({ embedToken: canEmbedTok ? expectedTok : '', authRequired: !!expectedTok || !!authSt.failClosed }), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': html.length });
      res.end(html);
      return;
    }

    if (urlPath === '/api/auth/enable' && req.method === 'POST') {
      const safeLocal = isSafeLoopbackBypass(req, remoteIp);
      const hasActiveToken = !!(expectedTok && !authSt.failClosed);
      const authed = hasActiveToken ? isReqAuthorizedForHub(req, parsedUrl, remoteIp, expectedTok, authSt) : false;
      // 零字节前置快拒：无论是否带 rotate，未满足最低权限门槛的请求直接 403，绝不先消费请求体
      if (!(hasActiveToken ? authed : safeLocal)) {
        return sendJson(res, 403, {
          ok: false,
          authError: true,
          msg: '仅允许本机安全请求或已认证设备启用访问口令'
        });
      }
      const body = await readBody(req, res, { maxBytes: 4096, timeoutMs: 5000 });
      if (!body) return;
      const wantsRotate = !!(body && body.rotate);
      // 轮换全局口令 (rotate: true) 严格限定仅本机安全回环可操作（已有口令时同时需通过常规认证，防止远程配对设备踢掉全网设备）
      if (wantsRotate && !safeLocal) {
        return sendJson(res, 403, {
          ok: false,
          authError: true,
          msg: '出于安全考虑，仅允许本机安全请求轮换全局访问口令'
        });
      }
      const enabled = authTokenManager.enableGeneratedToken({ rotate: wantsRotate });
      if (!enabled.ok) {
        return sendJson(res, 400, { ok: false, msg: enabled.msg });
      }
      state.authRequired = true;
      // 轮换口令或首次由无口令切换为有口令保护时，立即踢掉存量 SSE 连接（口令无变化时静默，不发多余广播）
      const kickedSseClients = (wantsRotate || (!hasActiveToken && !enabled.alreadyEnabled))
        ? closeAllSseClients()
        : 0;
      return sendJson(res, 200, {
        ok: true,
        token: enabled.token,
        authRequired: true,
        alreadyEnabled: !!enabled.alreadyEnabled,
        rotated: wantsRotate,
        kickedSseClients,
        msg: wantsRotate
          ? '已轮换全局访问口令（局域网设备需重新扫码配对）'
          : '已生成并启用随机访问口令（本机免填，局域网设备请扫码配对）'
      });
    }

    if (urlPath === '/local-theme.css' && req.method === 'GET') {
      const localCssPath = path.join(PUBLIC_DIR, 'local-theme.css');
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
      if (fs.existsSync(localCssPath)) {
        fs.createReadStream(localCssPath).pipe(res);
      } else {
        res.end('/* optional local theme override (gitignored) */\n');
      }
      return;
    }

    // 声明式默认拒绝守卫：除显式白名单 HUB_PUBLIC_API_ROUTES 外，全部 /api/*（含所有敏感 GET 读接口）默认校验口令
    const routeKey = `${req.method} ${urlPath}`;
    if (urlPath.startsWith('/api/') && !HUB_PUBLIC_API_ROUTES.has(routeKey)) {
      if (authSt.failClosed) {
        return sendJson(res, 503, {
          ok: false,
          authError: true,
          failClosed: true,
          msg: '访问口令文件异常不可读，服务已进入 Fail-Closed 保护模式，请检查 data/auth-token'
        });
      }
      if (!isReqAuthorizedForHub(req, parsedUrl, remoteIp, expectedTok, authSt)) {
        return sendJson(res, 401, { ok: false, authError: true, msg: '访问口令无效，请在设置中填写 DESK_HUB_TOKEN' });
      }
    }

    if (urlPath === '/api/status' && req.method === 'GET') {
      state.authRequired = !!expectedTok;
      return sendJson(res, 200, state);
    }

    // 毫秒级 SSE 实时推送通道（含上限控制与完整异常清理，防句柄与定时器泄露）
    if (urlPath === '/api/stream' && req.method === 'GET') {
      if (sseClients.size >= MAX_SSE_CLIENTS) {
        res.setHeader('Retry-After', '5');
        return sendJson(res, 503, { ok: false, msg: '实时推送通道连接数已达上限，请稍后重试' });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      let closed = false;
      let keepAlive = null;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (keepAlive) clearInterval(keepAlive);
        keepAlive = null;
        sseClients.delete(res);
        try { if (!res.writableEnded) res.end(); } catch (_) {}
      };
      sseClients.set(res, cleanup);
      try {
        res.write(`event: hello\ndata: ${JSON.stringify({ version: state.appVersion, ts: Date.now() })}\n\n`);
      } catch (_) {
        cleanup();
        return;
      }
      keepAlive = setInterval(() => {
        if (closed || res.writableEnded || res.destroyed) return cleanup();
        try { res.write(': ping\n\n'); } catch (_) { cleanup(); }
      }, 15000);
      if (typeof keepAlive.unref === 'function') keepAlive.unref();
      req.on('close', cleanup);
      req.on('aborted', cleanup);
      res.on('error', cleanup);
      res.on('close', cleanup);
      return;
    }

    if (urlPath === '/api/widgets' && req.method === 'GET') {
      const force = parsedUrl.searchParams.get('refresh') === '1';
      const items = await refreshWidgets(force);
      return sendJson(res, 200, { ok: true, items });
    }

    if (urlPath === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, ui: appConfig.ui, authRequired: !!expectedTok });
    }
    if (urlPath === '/api/config' && req.method === 'POST') {
      const body = await readBody(req, res, { tooLargeMsg: '配置请求体超出大小限制' });
      if (!body) return;
      const candidateUi = normalizeUiConfig({ ...appConfig.ui, ...(body.ui || body) });
      const guarded = guardCustomActionsWrite(candidateUi.customActions, appConfig.ui.customActions, {
        isLoopback: isSafeLoopbackBypass(req, remoteIp),
        tokenConfigured: !!expectedTok
      });
      candidateUi.customActions = guarded.actions;
      appConfig.ui = candidateUi;
      state.uiConfig = appConfig.ui;
      saveConfig(appConfig);
      refreshWidgets(true).catch(() => {});
      broadcastSse('config', { uiConfig: appConfig.ui });
      const msg = guarded.blockedAppWrite
        ? '设置已保存（安全提示：未配置 DESK_HUB_TOKEN 时仅允许在本机新增“启动主机应用”类快捷宏）'
        : '个性化设置已保存';
      return sendJson(res, 200, { ok: true, msg, ui: appConfig.ui, blockedAppWrite: guarded.blockedAppWrite });
    }

    if (urlPath === '/api/weather/city' && req.method === 'POST') {
      const body = await readBody(req, res);
      if (!body) return;
      if (body.auto) {
        appConfig.weather = { auto: true, city: '', lat: null, lon: null };
        saveConfig(appConfig);
        await sampleWeather(true);
        return sendJson(res, 200, { ok: true, msg: '已切换为自动定位：' + (state.weather ? state.weather.city : '本地'), weather: state.weather });
      }
      const cityName = String(body.city || '').trim();
      if (!cityName) return sendJson(res, 400, { ok: false, msg: '请输入城市名称' });
      try {
        const loc = await geocodeCity(cityName, fetchJsonWithTimeout);
        if (!loc) return sendJson(res, 404, { ok: false, msg: '未找到城市：' + cityName });
        appConfig.weather = { auto: false, city: loc.city, lat: loc.lat, lon: loc.lon };
        saveConfig(appConfig);
        await sampleWeather(false);
        return sendJson(res, 200, { ok: true, msg: '天气城市已切换为 ' + loc.city, weather: state.weather });
      } catch (_) {
        return sendJson(res, 500, { ok: false, msg: '天气服务暂时不可用' });
      }
    }

    if (urlPath === '/api/media/cover' && req.method === 'GET') {
      if (!state.media || !state.media.hasCover || !fs.existsSync(COVER_FILE)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('No cover');
        return;
      }
      try {
        const imgBuf = await fsp.readFile(COVER_FILE);
        res.writeHead(200, {
          'Content-Type': state.media.coverMime || 'image/png',
          'Cache-Control': 'public, max-age=3600',
          'Content-Length': imgBuf.length
        });
        res.end(imgBuf);
      } catch (_) {
        res.writeHead(404);
        res.end();
      }
      return;
    }

    if (urlPath === '/api/notifications' && req.method === 'GET') {
      await sampleWindowsNotifications();
      updateNotifyMeta();
      return sendJson(res, 200, { ok: true, items: getMergedNotifications(), clearedBefore: notifyStore.clearedBefore });
    }

    if (urlPath === '/api/notifications/clear' && req.method === 'POST') {
      notifyStore.clearedBefore = Date.now();
      notifyStore.custom = [];
      saveNotifyStore();
      updateNotifyMeta();
      broadcastSse('notify', state.notifyMeta);
      return sendJson(res, 200, { ok: true, msg: '通知列表已清空' });
    }

    if (urlPath === '/api/notify' && req.method === 'GET') {
      res.setHeader('Allow', 'POST');
      return sendJson(res, 405, { ok: false, msg: '已禁用 GET /api/notify 写副作用，请使用 POST /api/notify 发送 JSON' });
    }
    if (urlPath === '/api/notify' && req.method === 'POST') {
      const payload = await readBody(req, res, { tooLargeMsg: '通知内容超出上限' });
      if (!payload) return;
      const item = addCustomNotification(payload);
      return sendJson(res, 200, { ok: true, item });
    }

    if (urlPath === '/api/clipboard' && req.method === 'GET') {
      const r = await hostPlatform.getClipboard();
      return sendJson(res, 200, { ok: r.ok, text: r.text || '' });
    }

    if (urlPath === '/api/clipboard' && req.method === 'POST') {
      const body = await readBody(req, res, { maxBytes: 256 * 1024, tooLargeMsg: '剪贴板文本超出 256KB 上限' });
      if (!body) return;
      const r = await hostPlatform.setClipboard(body.text || '');
      return sendJson(res, 200, { ok: r.ok, msg: r.msg });
    }

    if (urlPath === '/api/extensions' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, extensions: normalizeExtensions(appConfig.extensions) });
    }

    if (urlPath === '/api/extensions' && req.method === 'POST') {
      const body = await readBody(req, res);
      if (!body) return;
      const patch = body.extensions && typeof body.extensions === 'object' ? body.extensions : body;
      appConfig.extensions = normalizeExtensions({ ...appConfig.extensions, ...patch });
      state.extensions = appConfig.extensions;
      saveConfig(appConfig);
      if (appConfig.extensions.miHealth) sampleMiHealth().catch(() => {});
      else state.miHealth = { ...state.miHealth, available: false, disabled: true, syncing: false };
      readDeskMemorySnapshot();
      broadcastSse('config', { uiConfig: appConfig.ui, ui: appConfig.ui, extensions: appConfig.extensions });
      return sendJson(res, 200, { ok: true, extensions: appConfig.extensions, msg: '拓展模块状态已更新' });
    }

    if (urlPath === '/api/memory' && req.method === 'GET') {
      return sendJson(res, 200, readDeskMemorySnapshot());
    }

    if (urlPath === '/api/memory/append' && req.method === 'POST') {
      if (appConfig.extensions && appConfig.extensions.lifeMemory === false) {
        return sendJson(res, 503, { ok: false, disabled: true, msg: '共享生活记忆拓展已关闭' });
      }
      const body = await readBody(req, res);
      if (!body) return;
      const result = appendDeskMemoryNote(body.text || body.content || '', body.file || 'memo.md');
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (urlPath === '/api/mi-health' && req.method === 'GET') {
      if (appConfig.extensions && appConfig.extensions.miHealth === false) {
        return sendJson(res, 200, { ok: true, ...state.miHealth, available: false, disabled: true });
      }
      return sendJson(res, 200, { ok: true, ...healthBridge.getSnapshot(), disabled: false });
    }

    if (urlPath === '/api/mi-health/sync' && req.method === 'POST') {
      if (appConfig.extensions && appConfig.extensions.miHealth === false) {
        return sendJson(res, 503, { ok: false, disabled: true, msg: '小米手环健康拓展已关闭' });
      }
      const snap = await sampleMiHealth();
      return sendJson(res, 200, { ok: true, ...snap });
    }

    if (urlPath === '/api/notes' && req.method === 'GET') {
      return sendJson(res, 200, readNotes());
    }

    if (urlPath === '/api/notes' && req.method === 'POST') {
      const body = await readBody(req, res, { maxBytes: 128 * 1024, tooLargeMsg: '便签内容超出上限' });
      if (!body) return;
      return sendJson(res, 200, writeNotes(body.text || ''));
    }

    if (urlPath === '/api/action' && req.method === 'POST') {
      const body = await readBody(req, res);
      if (!body) return;
      const result = await handleAction(body.action);
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    if (urlPath === '/api/custom-action' && req.method === 'POST') {
      const body = await readBody(req, res);
      if (!body) return;
      const result = await executeCustomAction(String(body.id || ''));
      return sendJson(res, result.ok ? 200 : 400, result);
    }

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(urlPath);
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    if (decodedPath.includes('\0')) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
    const full = path.resolve(PUBLIC_DIR, rel);
    if (!full.startsWith(PUBLIC_PREFIX) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(full).pipe(res);
    } catch (err) {
      console.error('[DeskHub] Unhandled request error:', err && err.message);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, msg: '服务器内部错误' });
      } else {
        try { res.end(); } catch (_) {}
      }
    }
  });
}

const server = createDeskHubServer();

function startBackgroundSamplers() {
  process.on('exit', () => hostPlatform.stopAgent());
  sampleCpuMem();
  sampleDisks();
  sampleNet();
  sampleWindowsNotifications().then(() => updateNotifyMeta());
  sampleGpu();
  sampleTailscale();
  sampleServices();
  readDeskMemorySnapshot();
  sampleMiHealth().catch(() => {});
  refreshWidgets(false).catch(() => {});
  sampleWeather().then(ok => {
    if (!ok) setTimeout(() => sampleWeather(false), 20000);
  });
  hostPlatform.startAgent();

  setInterval(sampleCpuMem, 2000);
  setInterval(sampleNet, 3000);
  setInterval(() => { sampleWindowsNotifications(); }, 2500);
  setInterval(sampleGpu, 3000);
  setInterval(sampleServices, 6000);
  setInterval(sampleTailscale, 8000);
  setInterval(() => { try { readDeskMemorySnapshot(); } catch (_) {} }, 10000);
  setInterval(() => { sampleMiHealth().catch(() => {}); }, 60000);
  setInterval(sampleDisks, 15000);
  setInterval(() => { refreshWidgets(false).catch(() => {}); }, 30000);
  setInterval(() => sampleWeather(false), 15 * 60 * 1000);
}

if (require.main === module) {
  startBackgroundSamplers();
  server.listen(PORT, '0.0.0.0', () => {
    const authSt = authTokenManager.resolveState();
    const tok = authSt.token;
    const urls = getNetworkUrls({ embedToken: tok });
    const primary = urls[0] ? urls[0].url : `http://127.0.0.1:${PORT}/`;
    const qrTarget = tok ? buildPairingUrl(primary, tok) : primary;
    console.log('');
    console.log(`  ====================================================`);
    console.log(`   🖥️  Desk Hub v${APP_VERSION} 已启动 (${process.platform})`);
    console.log(`  ====================================================`);
    console.log(`   本机访问 : http://127.0.0.1:${PORT}/`);
    for (const u of urls) {
      const tag = u.type === 'tailscale' ? 'Tailscale' : '局域网   ';
      console.log(`   ${tag} : ${u.url}  (${u.iface})`);
    }
    console.log(`   扫码直连 : http://127.0.0.1:${PORT}/qr`);
    console.log(`   在线演示 : http://127.0.0.1:${PORT}/?demo=1`);
    if (tok) {
      const srcNote = authSt.source === 'env' ? '环境变量' : (initialAuthState.generated ? '首次自动生成 -> data/auth-token' : 'data/auth-token');
      console.log(`   口令保护 : 已启用 (${srcNote}，本机免填，局域网扫码自动配对)`);
    }
    console.log(`  ----------------------------------------------------`);
    if (urls.length) {
      try {
        console.log(`   📱 平板或手机扫码打开 (${primary}):\n`);
        console.log(qr.toTerminal(qrTarget, { indent: '      ', quiet: 1 }));
      } catch (_) {}
    }
    console.log('');
  });
}

module.exports = {
  APP_VERSION,
  createDeskHubServer,
  authTokenManager,
  state,
  hostPlatform
};
