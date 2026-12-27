// 8 寸桌面整合中心 (Desk Hub) - 零依赖 Node.js 后端服务
// 功能：主机硬件监控、Tailscale 设备状态、媒体/副屏遥控、跨设备剪贴板、三合一实时通知中心

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');
const qr = require('./qr');
let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (_) {
  console.warn('[DeskHub] 当前 Node 版本不支持内置 node:sqlite（需 >= 22.5），已降级运行：仅跳过 Windows 通知库读取，其余监控/音乐/天气/Webhook 推送均正常可用。');
}

const PORT = parseInt(process.env.DESK_HUB_PORT || '8899', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const NOTES_FILE = path.join(DATA_DIR, 'notes.json');
const NOTIFY_FILE = path.join(DATA_DIR, 'notifications.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const WEATHER_CACHE_FILE = path.join(DATA_DIR, 'weather_cache.json');
const COVER_FILE = path.join(DATA_DIR, 'media_cover.bin');
const MEMORY_DIR = path.resolve(process.env.DESK_MEMORY_DIR || path.join(os.homedir(), 'Documents', 'DeskMemory'));
const MEDIA_WATCHER = path.join(__dirname, 'media-watcher.ps1');
const WPN_SRC = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db');
const WPN_CACHE = path.join(DATA_DIR, 'wpn_cache.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// 仅放行本机、常见私网与 Tailscale (100.64.0.0/10) 来源 IP
function isAllowedIP(rawIp) {
  if (!rawIp) return false;
  let ip = rawIp.replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  const parts = ip.split('.').map(Number);
  if (parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  }
  return false;
}

function runExec(cmd, args, timeoutMs = 4500) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: (stdout || '').toString('utf8'), stderr: (stderr || '').toString('utf8') });
    });
  });
}

// ==================== 通知聚合子系统 ====================
let notifyStore = loadNotifyStore();
let winNotifications = [];
let lastWpnMtime = 0;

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
  try {
    fs.writeFileSync(NOTIFY_FILE, JSON.stringify(notifyStore, null, 2), 'utf8');
  } catch (_) {}
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

// 仅在包含验证码上下文时提取 4-8 位验证码，避免误伤普通数字
function extractOtpCode(text) {
  const s = String(text || '');
  if (!/(验证码|校验码|动态码|确认码|安全码|口令|code|otp|verification|passcode)/i.test(s)) {
    return null;
  }
  // 优先匹配紧跟关键词后的 4-8 位数字/字母码
  const m1 = s.match(/(?:验证码|校验码|动态码|确认码|安全码|code|otp|passcode)[^0-9A-Za-z]{0,8}(\d{4,8})\b/i);
  if (m1) return m1[1];
  const m2 = s.match(/\b(\d{4,8})\b[^0-9]{0,12}(?:为您的|是您的|验证码|校验码|有效|minute|min)/i);
  if (m2) return m2[1];
  const m3 = s.match(/(?:^|[^\d])(\d{6})(?:[^\d]|$)/);
  if (m3) return m3[1];
  return null;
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
  // 去掉 GUID 或长包名后缀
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
  const title = texts[0] || '';
  const body = texts.slice(1).join(' · ');
  return { title, body };
}

function sampleWindowsNotifications() {
  if (!DatabaseSync || !WPN_SRC || !fs.existsSync(WPN_SRC)) return;
  try {
    let mtime = fs.statSync(WPN_SRC).mtimeMs;
    const walSrc = WPN_SRC + '-wal';
    if (fs.existsSync(walSrc)) {
      mtime = Math.max(mtime, fs.statSync(walSrc).mtimeMs);
    }
    if (mtime === lastWpnMtime && winNotifications.length > 0) return;

    fs.copyFileSync(WPN_SRC, WPN_CACHE);
    for (const suf of ['-wal', '-shm']) {
      const s = WPN_SRC + suf;
      const d = WPN_CACHE + suf;
      if (fs.existsSync(s)) {
        try { fs.copyFileSync(s, d); } catch (_) {}
      } else if (fs.existsSync(d)) {
        try { fs.unlinkSync(d); } catch (_) {}
      }
    }

    // 打开本地缓存副本（不用 readOnly 以允许 SQLite 读取拷贝过来的 WAL 日志）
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
        // 若首行标题与应用名重复，则把正文首段提为标题，避免界面重复显示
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
    } finally {
      db.close();
    }
  } catch (err) {
    console.error('[DeskHub] WPN read error:', err && err.message);
  }
}

function addCustomNotification(payload) {
  const source = String(payload.source || payload.app || payload.from || 'Webhook').trim().slice(0, 20);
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
  return item;
}

function getMergedNotifications() {
  const all = [...notifyStore.custom, ...winNotifications]
    .filter(n => n.ts > notifyStore.clearedBefore)
    .sort((a, b) => b.ts - a.ts);
  // 简单去重（同 source+title+body 5 秒内）
  const out = [];
  for (const n of all) {
    const dup = out.find(x => x.source === n.source && x.title === n.title && x.body === n.body && Math.abs(x.ts - n.ts) < 5000);
    if (!dup) out.push(n);
    if (out.length >= 30) break;
  }
  return out;
}

// ==================== 主机监控与服务状态 ====================
const SYSTEM_DRIVE = String(process.env.SystemDrive || 'C:').toUpperCase().replace(/\\+$/, '');
const DEFAULT_UI_CONFIG = {
  title: '桌面整合中心',
  lang: 'auto',
  theme: 'ocean',
  clock24h: true,
  showSeconds: true,
  showLunar: 'auto',
  primaryDrive: 'auto',
  highlightKeywords: ['Claude', 'AI', 'Bot', 'Antigravity'],
  ignorePeers: [],
  sunshinePort: 47990,
  diskWarnGB: 25,
  diskHotGB: 12,
  services: { tailscale: 'auto', spacedesk: 'auto', sunshine: 'auto', rdp: 'auto' },
  quickCities: ['北京', '上海', '广州', '深圳', '杭州', '成都'],
  customActions: []
};

function getAuthToken() {
  return String(process.env.DESK_HUB_TOKEN || '').trim();
}

function isRequestAuthorized(req, parsedUrl) {
  const token = getAuthToken();
  if (!token) return true;
  const h = String((req.headers && (req.headers['x-deskhub-token'] || req.headers['authorization'])) || '').replace(/^Bearer\s+/i, '').trim();
  const q = parsedUrl ? String(parsedUrl.searchParams.get('token') || '').trim() : '';
  return h === token || q === token;
}

const state = {
  appVersion: '3.7.0',
  authRequired: !!getAuthToken(),
  uiConfig: { ...DEFAULT_UI_CONFIG, services: { ...DEFAULT_UI_CONFIG.services }, customActions: [] },
  detected: {
    tailscale: false,
    spacedesk: false,
    sunshine: false,
    rdp: true,
    gpuNvidia: false
  },
  host: {
    hostname: os.hostname(),
    systemDrive: SYSTEM_DRIVE,
    cpuModel: (os.cpus()[0] && os.cpus()[0].model || 'CPU').trim(),
    cpuCores: os.cpus().length,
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

// ==================== 配置读写与天气定位采样子系统 ====================
function normalizeUiConfig(raw) {
  const u = raw && typeof raw === 'object' ? raw : {};
  const toList = (v, fb) => {
    if (Array.isArray(v)) return v.map(x => String(x || '').trim()).filter(Boolean).slice(0, 20);
    if (typeof v === 'string') return v.split(/[,，\s]+/).map(x => x.trim()).filter(Boolean).slice(0, 20);
    return fb.slice();
  };
  const port = parseInt(u.sunshinePort, 10);
  const warnGB = parseInt(u.diskWarnGB, 10);
  const hotGB = parseInt(u.diskHotGB, 10);
  const svc = u.services && typeof u.services === 'object' ? u.services : {};
  const normSvc = (v) => (v === true || v === false || v === 'auto') ? v : 'auto';
  const lang = ['auto', 'zh', 'en'].includes(u.lang) ? u.lang : 'auto';
  const theme = ['ocean', 'oled', 'amber', 'aurora', 'cyber'].includes(u.theme) ? u.theme : 'ocean';
  const showLunar = (u.showLunar === true || u.showLunar === false || u.showLunar === 'auto') ? u.showLunar : 'auto';
  const pDrive = (typeof u.primaryDrive === 'string' && /^[A-Z]:$/i.test(u.primaryDrive.trim()))
    ? u.primaryDrive.trim().toUpperCase()
    : 'auto';
  const customActions = Array.isArray(u.customActions)
    ? u.customActions.slice(0, 6).map((a, idx) => {
        if (!a || typeof a !== 'object') return null;
        const type = ['webhook', 'app', 'key', 'url', 'pc-url'].includes(a.type) ? a.type : 'webhook';
        const label = String(a.label || '').trim().slice(0, 18);
        const target = String(a.target || '').trim().slice(0, 320);
        if (!label || !target) return null;
        return {
          id: String(a.id || ('act-' + (idx + 1))).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || ('act-' + (idx + 1)),
          icon: String(a.icon || '⚡').trim().slice(0, 4) || '⚡',
          label,
          sub: String(a.sub || '').trim().slice(0, 24),
          type,
          target,
          method: String(a.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST',
          body: String(a.body || '').slice(0, 1024)
        };
      }).filter(Boolean)
    : [];
  return {
    title: String(u.title || DEFAULT_UI_CONFIG.title).trim().slice(0, 24) || DEFAULT_UI_CONFIG.title,
    lang,
    theme,
    clock24h: u.clock24h !== false,
    showSeconds: u.showSeconds !== false,
    showLunar,
    primaryDrive: pDrive,
    highlightKeywords: toList(u.highlightKeywords, DEFAULT_UI_CONFIG.highlightKeywords),
    ignorePeers: toList(u.ignorePeers, DEFAULT_UI_CONFIG.ignorePeers),
    sunshinePort: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_UI_CONFIG.sunshinePort,
    diskWarnGB: Number.isInteger(warnGB) && warnGB >= 1 && warnGB <= 5000 ? warnGB : DEFAULT_UI_CONFIG.diskWarnGB,
    diskHotGB: Number.isInteger(hotGB) && hotGB >= 1 && hotGB <= 5000 ? hotGB : DEFAULT_UI_CONFIG.diskHotGB,
    services: {
      tailscale: normSvc(svc.tailscale),
      spacedesk: normSvc(svc.spacedesk),
      sunshine: normSvc(svc.sunshine),
      rdp: normSvc(svc.rdp)
    },
    quickCities: toList(u.quickCities, DEFAULT_UI_CONFIG.quickCities),
    customActions
  };
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      return {
        weather: parsed.weather || { auto: true, city: '', lat: null, lon: null },
        ui: normalizeUiConfig(parsed.ui)
      };
    }
  } catch (_) {}
  return {
    weather: { auto: true, city: '', lat: null, lon: null },
    ui: normalizeUiConfig(null)
  };
}

function saveConfig(cfg) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  } catch (_) {}
}

let appConfig = loadConfig();
state.uiConfig = appConfig.ui;

// 启动时优先载入上次成功缓存的天气，避免重启瞬间出现 --°
try {
  if (fs.existsSync(WEATHER_CACHE_FILE)) {
    const cachedW = JSON.parse(fs.readFileSync(WEATHER_CACHE_FILE, 'utf8'));
    if (cachedW && typeof cachedW.tempC === 'number') state.weather = cachedW;
  }
} catch (_) {}

async function fetchJsonWithTimeout(url, timeoutMs = 10000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      signal: c.signal,
      headers: { 'User-Agent': 'DeskHub/2.0' }
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

function mapWmoWeather(code, isDay) {
  const c = Number(code);
  const night = isDay === 0;
  if (c === 0) return { text: night ? '晴夜' : '晴朗', icon: night ? '🌙' : '☀️' };
  if (c === 1) return { text: '大部晴朗', icon: night ? '🌙' : '🌤️' };
  if (c === 2) return { text: '多云', icon: night ? '☁️' : '⛅' };
  if (c === 3) return { text: '阴天', icon: '☁️' };
  if (c === 45 || c === 48) return { text: '有雾', icon: '🌫️' };
  if (c >= 51 && c <= 55) return { text: c === 51 ? '微雨' : '细雨', icon: '🌦️' };
  if (c === 56 || c === 57) return { text: '冻毛毛雨', icon: '🌧️' };
  if (c === 61) return { text: '小雨', icon: '🌧️' };
  if (c === 63) return { text: '中雨', icon: '🌧️' };
  if (c === 65) return { text: '大雨', icon: '⛈️' };
  if (c === 66 || c === 67) return { text: '冻雨', icon: '🌧️' };
  if (c >= 71 && c <= 77) return { text: c === 71 ? '小雪' : '降雪', icon: '❄️' };
  if (c >= 80 && c <= 82) return { text: '阵雨', icon: '🌦️' };
  if (c === 85 || c === 86) return { text: '阵雪', icon: '🌨️' };
  if (c >= 95) return { text: '雷阵雨', icon: '⛈️' };
  return { text: '多云', icon: '⛅' };
}

async function resolveAutoLocation() {
  try {
    const g = await fetchJsonWithTimeout('http://ip-api.com/json/?lang=zh-CN', 4500);
    if (g && g.status === 'success' && typeof g.lat === 'number' && typeof g.lon === 'number') {
      const city = String(g.city || g.regionName || '本地').replace(/市$/, '');
      return { city, lat: g.lat, lon: g.lon };
    }
  } catch (_) {}
  try {
    const g2 = await fetchJsonWithTimeout('https://ipwho.is/', 4500);
    if (g2 && g2.success && typeof g2.latitude === 'number') {
      return { city: g2.city || '本地', lat: g2.latitude, lon: g2.longitude };
    }
  } catch (_) {}
  return null;
}

async function geocodeCity(name) {
  const q = String(name || '').trim();
  if (!q) return null;
  const u = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=zh&format=json`;
  const data = await fetchJsonWithTimeout(u, 5500);
  if (data && Array.isArray(data.results) && data.results.length) {
    // 优先匹配中国城市
    const cn = data.results.find(r => r.country_code === 'CN') || data.results[0];
    return {
      city: String(cn.name || q).replace(/市$/, ''),
      lat: cn.latitude,
      lon: cn.longitude
    };
  }
  return null;
}

async function sampleWeather(forceGeo = false) {
  try {
    if (!appConfig.weather) appConfig.weather = { auto: true, city: '', lat: null, lon: null };
    const wCfg = appConfig.weather;

    if (wCfg.auto && (forceGeo || wCfg.lat == null || wCfg.lon == null)) {
      const loc = await resolveAutoLocation();
      if (loc) {
        wCfg.city = loc.city;
        wCfg.lat = loc.lat;
        wCfg.lon = loc.lon;
        saveConfig(appConfig);
      }
    }

    if (wCfg.lat == null || wCfg.lon == null) return;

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
      try { fs.writeFileSync(WEATHER_CACHE_FILE, JSON.stringify(state.weather), 'utf8'); } catch (_) {}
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

let prevCpuTimes = getCpuTotals();
function getCpuTotals() {
  const cpus = os.cpus();
  let idle = 0, total = 0;
  for (const c of cpus) {
    for (const k of Object.keys(c.times)) total += c.times[k];
    idle += c.times.idle;
  }
  return { idle, total };
}

function sampleCpuMem() {
  const now = getCpuTotals();
  const dTotal = now.total - prevCpuTimes.total;
  const dIdle = now.idle - prevCpuTimes.idle;
  prevCpuTimes = now;
  const pct = dTotal > 0 ? Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100))) : 0;
  state.host.cpuPercent = pct;
  state.host.cpuHistory.push(pct);
  if (state.host.cpuHistory.length > 24) state.host.cpuHistory.shift();

  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  state.host.memTotalGB = +(total / 1024 ** 3).toFixed(1);
  state.host.memUsedGB = +(used / 1024 ** 3).toFixed(1);
  state.host.memFreeGB = +(free / 1024 ** 3).toFixed(1);
  state.host.memPercent = Math.round((used / total) * 100);
  state.host.uptimeSec = Math.floor(os.uptime());
  state.updatedAt = Date.now();
}

function sampleDisks() {
  const list = [];
  for (let code = 65; code <= 90; code++) {
    const d = String.fromCharCode(code) + ':';
    try {
      const s = fs.statfsSync(d + '\\');
      const total = Number(s.blocks) * Number(s.bsize);
      const free = Number(s.bavail) * Number(s.bsize);
      if (total > 0) {
        const used = Math.max(0, total - free);
        list.push({
          drive: d,
          isSystem: d === SYSTEM_DRIVE,
          totalGB: +(total / 1024 ** 3).toFixed(1),
          freeGB: +(free / 1024 ** 3).toFixed(1),
          usedGB: +(used / 1024 ** 3).toFixed(1),
          percent: Math.round((used / total) * 100)
        });
      }
    } catch (_) {}
  }
  list.sort((a, b) => (b.isSystem - a.isSystem) || a.drive.localeCompare(b.drive));
  state.host.disks = list;
}

// 零依赖低开销实时网络收发速率采集（原生 netstat -e，处理 Windows 32 位计数器回绕）
let prevNetSample = null;
async function sampleNet() {
  const res = await runExec('netstat.exe', ['-e'], 2500);
  if (!res.ok || !res.stdout) return;
  const lines = res.stdout.split(/\r?\n/);
  let rx = null, tx = null;
  for (const line of lines) {
    const m = line.match(/(?:Bytes|字节)\s+(\d+)\s+(\d+)/i);
    if (m) { rx = Number(m[1]); tx = Number(m[2]); break; }
  }
  if (rx === null) {
    for (const line of lines) {
      const m = line.match(/^\S[^\d]*\s+(\d{4,})\s+(\d{4,})\s*$/);
      if (m) { rx = Number(m[1]); tx = Number(m[2]); break; }
    }
  }
  if (rx === null || tx === null || !Number.isFinite(rx) || !Number.isFinite(tx)) return;
  const now = Date.now();
  if (prevNetSample) {
    const dt = (now - prevNetSample.ts) / 1000;
    if (dt >= 0.5 && dt <= 30) {
      const dRx = rx >= prevNetSample.rx ? (rx - prevNetSample.rx) : (0x100000000 - prevNetSample.rx + rx);
      const dTx = tx >= prevNetSample.tx ? (tx - prevNetSample.tx) : (0x100000000 - prevNetSample.tx + tx);
      const rxBps = Math.max(0, Math.round(dRx / dt));
      const txBps = Math.max(0, Math.round(dTx / dt));
      state.host.net.rxBps = rxBps;
      state.host.net.txBps = txBps;
      state.host.net.history.push(rxBps + txBps);
      if (state.host.net.history.length > 24) state.host.net.history.shift();
    }
  }
  prevNetSample = { rx, tx, ts: now };
}

let nvidiaSmiState = null; // null: 未探测, true: 可用, false: 不可用
let fallbackGpuMeta = null;
let fallbackGpuChecked = false;
let fallbackGpuTick = 0;

async function detectFallbackGpuOnce() {
  if (fallbackGpuChecked) return;
  fallbackGpuChecked = true;
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$gpus = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -and $_.Name -notmatch 'spacedesk|Microsoft Basic|Virtual|Parsec|Oray|DisplayLink'
} | Select-Object Name, AdapterRAM, DriverVersion
$gpus | ConvertTo-Json -Compress
`;
  const res = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4500);
  if (!res.ok || !res.stdout.trim()) return;
  try {
    const raw = JSON.parse(res.stdout.trim());
    const arr = Array.isArray(raw) ? raw : [raw];
    // 优先独显 (AMD Radeon / NVIDIA / Intel Arc)，其次核显
    const pick = arr.find(g => /NVIDIA|RTX|GTX|Radeon\s+RX|Intel.*Arc/i.test(g.Name || '')) || arr[0];
    if (pick && pick.Name) {
      const ramBytes = Number(pick.AdapterRAM || 0);
      const vramGB = ramBytes > 0 ? +(ramBytes / 1024 ** 3).toFixed(1) : null;
      const vendor = /AMD|Radeon/i.test(pick.Name) ? 'AMD' : /Intel/i.test(pick.Name) ? 'Intel' : /NVIDIA/i.test(pick.Name) ? 'NVIDIA' : 'GPU';
      fallbackGpuMeta = { name: String(pick.Name).trim(), vendor, memTotalGB: vramGB };
    }
  } catch (_) {}
}

async function sampleGpu() {
  if (nvidiaSmiState !== false) {
    const res = await runExec('nvidia-smi', [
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

  // 非 NVIDIA 显卡（AMD / Intel 独显或核显）优雅降级：识别型号并每 ~9 秒采集一次 DirectX 3D 占用
  await detectFallbackGpuOnce();
  if (!fallbackGpuMeta) return;
  if (fallbackGpuTick > 0 && (fallbackGpuTick % 3 !== 0)) {
    fallbackGpuTick++;
    return;
  }
  fallbackGpuTick++;
  let utilPct = null;
  const rUtil = await runExec('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '$s=(Get-Counter "\\GPU Engine(*engtype_3D)\\Utilization Percentage" -ErrorAction SilentlyContinue).CounterSamples; if($s){ [Math]::Round(($s | Measure-Object CookedValue -Sum).Sum) }'
  ], 3500);
  if (rUtil.ok && rUtil.stdout.trim() !== '') {
    const n = parseInt(rUtil.stdout.trim(), 10);
    if (Number.isFinite(n)) utilPct = Math.max(0, Math.min(100, n));
  }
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
  const res = await runExec('tailscale', ['status', '--json'], 4000);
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
      os: data.Self.OS || 'windows',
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
  const ps = `
$s1 = [bool](Get-Process -Name sunshine,sunshinesvc -ErrorAction SilentlyContinue)
$sdSvc = Get-Service spacedeskService -ErrorAction SilentlyContinue
$s2 = ($sdSvc -and $sdSvc.Status -eq 'Running')
$rdpSvc = Get-Service TermService -ErrorAction SilentlyContinue
$s3 = ($rdpSvc -and $rdpSvc.Status -eq 'Running')
$d1 = [bool]($s1 -or (Get-Service SunshineService -ErrorAction SilentlyContinue) -or (Test-Path "$env:ProgramFiles\\Sunshine\\sunshine.exe"))
$d2 = [bool]$sdSvc
$d3 = [bool]$rdpSvc
Write-Output "$s1,$s2,$s3,$d1,$d2,$d3"
`;
  const res = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4000);
  if (res.ok && res.stdout.trim()) {
    const vals = res.stdout.trim().split(',').map(v => v.trim().toLowerCase() === 'true');
    state.services.sunshine = !!vals[0];
    state.services.spacedesk = !!vals[1];
    state.services.rdp = !!vals[2];
    state.detected.sunshine = !!vals[3];
    state.detected.spacedesk = !!vals[4];
    state.detected.rdp = !!vals[5];
  }
}

// ==================== 局域网 / Tailscale 地址发现与离线扫码页 ====================
function getNetworkUrls() {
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
  return combined.map(item => {
    let qrSvg = '';
    try { qrSvg = qr.toSvg(item.url, { quiet: 3 }); } catch (_) {}
    return { type: item.type, iface: item.iface, label: item.label, ip: item.ip, url: item.url, qrSvg };
  });
}

function renderQrConnectPage() {
  const urls = getNetworkUrls();
  const cards = urls.length ? urls.map(u => `
    <div class="card">
      <div class="badge ${u.type}">${u.type === 'tailscale' ? 'Tailscale 异地/内网' : '局域网 Wi-Fi / LAN'}</div>
      <div class="qr">${u.qrSvg}</div>
      <div class="iface">${u.iface}</div>
      <a class="url" href="${u.url}" target="_blank">${u.url}</a>
    </div>
  `).join('') : `<div class="empty">未检测到可用局域网 IPv4 地址，请检查网络连接。<br/>本机访问：<a class="url" href="http://127.0.0.1:${PORT}/">http://127.0.0.1:${PORT}/</a></div>`;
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
  <div class="grid">${cards}</div>
  <div class="tip">
    💡 <b>打不开页面？</b> 请右键以管理员身份运行项目目录中的 <code>allow-firewall.ps1</code>（或把 Windows 当前网络从「公用网络」改为「专用网络」）。<br/>
    ⚡ <b>零后端交互预览：</b> <a class="url" href="/?demo=1">打开内置演示模式 (?demo=1)</a> &nbsp;|&nbsp; <a class="url" href="/">直接在本机打开主界面</a>
  </div>
</body></html>`;
}

// ==================== 实时媒体播放与专辑封面采集 (Windows SMTC) ====================
let mediaChild = null;
function startMediaWatcher() {
  if (!fs.existsSync(MEDIA_WATCHER)) return;
  try {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', MEDIA_WATCHER,
      '-ParentPid', String(process.pid),
      '-CoverPath', COVER_FILE
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    mediaChild = child;

    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.startsWith('__MEDIA__:')) {
          try {
            const obj = JSON.parse(line.slice(10));
            state.media = obj;
          } catch (_) {}
        }
      }
    });

    child.on('exit', () => {
      if (mediaChild === child) {
        mediaChild = null;
        setTimeout(startMediaWatcher, 5000);
      }
    });
  } catch (_) {}
}

process.on('exit', () => {
  if (mediaChild) { try { mediaChild.kill(); } catch (_) {} }
});

// 启动采样任务
sampleCpuMem();
sampleDisks();
sampleNet();
sampleWindowsNotifications();
updateNotifyMeta();
sampleGpu();
sampleTailscale();
sampleServices();
sampleWeather().then(ok => {
  if (!ok) setTimeout(() => sampleWeather(false), 20000);
});
startMediaWatcher();

setInterval(sampleCpuMem, 2000);
setInterval(sampleNet, 3000);
setInterval(() => { sampleWindowsNotifications(); updateNotifyMeta(); }, 2500);
setInterval(sampleGpu, 3000);
setInterval(sampleServices, 6000);
setInterval(sampleTailscale, 8000);
setInterval(sampleDisks, 15000);
setInterval(() => sampleWeather(false), 15 * 60 * 1000);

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
  fs.writeFileSync(NOTES_FILE, JSON.stringify(obj, null, 2), 'utf8');
  return obj;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 64 * 1024) req.destroy();
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { return resolve(JSON.parse(raw)); }
      catch (_) {
        // 兼容 x-www-form-urlencoded 或纯文本推送
        const params = new URLSearchParams(raw);
        if (params.has('title') || params.has('content') || params.has('msg') || params.has('body') || params.has('text')) {
          const obj = {};
          for (const [k, v] of params.entries()) obj[k] = v;
          return resolve(obj);
        }
        return resolve({ body: raw });
      }
    });
    req.on('error', () => resolve({}));
  });
}

async function sendVirtualKey(vkHex) {
  const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class K { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'
[K]::keybd_event(${vkHex}, 0, 0, [UIntPtr]::Zero)
[K]::keybd_event(${vkHex}, 0, 2, [UIntPtr]::Zero)
`;
  return runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4000);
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
      await runExec('explorer.exe', ['ms-screenclip:'], 3000);
      return { ok: true, msg: '已唤起 Windows 截图工具' };
    }
    if (k === 'sound-settings') {
      await runExec('explorer.exe', ['ms-settings:sound'], 3000);
      return { ok: true, msg: '已打开 Windows 声音输出设置' };
    }
    if (k === 'calc') {
      await runExec('explorer.exe', ['calculator:'], 3000);
      return { ok: true, msg: '已打开计算器' };
    }
    if (k === 'taskmgr') {
      await runExec('explorer.exe', ['taskmgr.exe'], 3000);
      return { ok: true, msg: '已打开任务管理器' };
    }
    const vkMap = {
      'vol-mute': '0xAD', 'vol-down': '0xAE', 'vol-up': '0xAF',
      'media-next': '0xB0', 'media-prev': '0xB1', 'media-playpause': '0xB3'
    };
    if (vkMap[k]) {
      await sendVirtualKey(vkMap[k]);
      return { ok: true, msg: '已执行: ' + act.label };
    }
    return { ok: false, msg: '不支持的快捷指令: ' + act.target };
  }

  if (act.type === 'app') {
    const target = String(act.target || '').trim();
    if (!target || /[&|;<>`$\r\n]/.test(target)) {
      return { ok: false, msg: '路径包含非法字符，已拒绝执行' };
    }
    // 使用 explorer.exe 直接拉起应用路径或协议 URI，完全不经过 cmd shell 解析
    execFile('explorer.exe', [target], { windowsHide: true }, () => {});
    return { ok: true, msg: '已在主机启动: ' + act.label };
  }

  if (act.type === 'webhook') {
    let parsed;
    try { parsed = new URL(act.target); } catch (_) { return { ok: false, msg: 'Webhook URL 格式无效' }; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, msg: '仅支持 http/https Webhook' };
    }
    if (parsed.hostname === '169.254.169.254') {
      return { ok: false, msg: '已阻止访问保留地址' };
    }
    const c = new AbortController();
    const timer = setTimeout(() => c.abort(), 6000);
    try {
      const opts = { method: act.method === 'GET' ? 'GET' : 'POST', signal: c.signal, headers: {} };
      if (opts.method === 'POST' && act.body) {
        opts.body = act.body;
        opts.headers['Content-Type'] = act.body.trim().startsWith('{') ? 'application/json' : 'text/plain; charset=utf-8';
      }
      const r = await fetch(act.target, opts);
      return { ok: r.ok, msg: r.ok ? (`已触发 ${act.label} (HTTP ${r.status})`) : (`触发失败 (HTTP ${r.status})`) };
    } catch (e) {
      return { ok: false, msg: 'Webhook 请求失败: ' + (e && e.message || 'timeout') };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, msg: '未知操作类型' };
}

// ==================== 安全网页与白名单应用启动器（仅走 explorer.exe，防 Shell 注入） ====================
const SAFE_PC_APP_MAP = {
  // Windows 内置工具
  'calc': { target: 'calculator:', label: '计算器' },
  'calculator': { target: 'calculator:', label: '计算器' },
  '计算器': { target: 'calculator:', label: '计算器' },
  'snip': { target: 'ms-screenclip:', label: '截图工具' },
  'screenshot': { target: 'ms-screenclip:', label: '截图工具' },
  '截图': { target: 'ms-screenclip:', label: '截图工具' },
  '截图工具': { target: 'ms-screenclip:', label: '截图工具' },
  'taskmgr': { target: 'taskmgr.exe', label: '任务管理器' },
  '任务管理器': { target: 'taskmgr.exe', label: '任务管理器' },
  'sound': { target: 'ms-settings:sound', label: '声音设置' },
  '声音设置': { target: 'ms-settings:sound', label: '声音设置' },
  '音频设置': { target: 'ms-settings:sound', label: '声音设置' },
  'settings': { target: 'ms-settings:', label: '系统设置' },
  '系统设置': { target: 'ms-settings:', label: '系统设置' },
  '设置': { target: 'ms-settings:', label: '系统设置' },
  'notepad': { target: 'notepad.exe', label: '记事本' },
  '记事本': { target: 'notepad.exe', label: '记事本' },
  'explorer': { target: 'explorer.exe', label: '文件资源管理器' },
  '文件资源管理器': { target: 'explorer.exe', label: '文件资源管理器' },
  '资源管理器': { target: 'explorer.exe', label: '文件资源管理器' },
  '此电脑': { target: 'explorer.exe', label: '文件资源管理器' },
  // 常见桌面协议 / 浏览器
  'edge': { target: 'msedge.exe', label: 'Edge 浏览器' },
  '浏览器': { target: 'msedge.exe', label: 'Edge 浏览器' },
  'muse': { target: 'hatch:', label: 'Muse' },
  'steam': { target: 'steam://open/main', label: 'Steam' },
  'vscode': { target: 'vscode://', label: 'VS Code' },
  'code': { target: 'vscode://', label: 'VS Code' },
  // 常用安全网站快捷别名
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
  // 直接交由 explorer.exe 唤起默认浏览器，完全不经过 cmd/powershell 解释器
  execFile('explorer.exe', [parsed.toString()], { windowsHide: true }, () => {});
  return { ok: true, msg: label ? `已在电脑打开 ${label}` : `已在电脑浏览器打开 ${parsed.hostname}`, url: parsed.toString() };
}

async function launchPcApp(rawAlias) {
  const alias = String(rawAlias || '').trim();
  if (!alias || alias.length > 64 || /[&|;<>`$\r\n\0]/.test(alias)) {
    return { ok: false, msg: '应用别名包含非法字符，已拒绝执行' };
  }
  const low = alias.toLowerCase();

  // 1) 优先匹配用户自己在设置中配置好的自定义快捷宏（按 id 或名称）
  const customList = (appConfig.ui && Array.isArray(appConfig.ui.customActions)) ? appConfig.ui.customActions : [];
  const customHit = customList.find(a =>
    a && (String(a.id || '').toLowerCase() === low || String(a.label || '').trim().toLowerCase() === low)
  );
  if (customHit) {
    return await executeCustomAction(customHit.id);
  }

  // 2) 匹配内置安全白名单应用/系统工具
  const entry = SAFE_PC_APP_MAP[low] || SAFE_PC_APP_MAP[alias];
  if (!entry) {
    return { ok: false, msg: `未在安全白名单中找到「${alias}」，可在 Desk Hub 设置中添加自定义快捷按钮后调用` };
  }
  if (/^https?:\/\//i.test(entry.target)) {
    return openPcUrl(entry.target, entry.label);
  }
  execFile('explorer.exe', [entry.target], { windowsHide: true }, () => {});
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
      await sendVirtualKey('0xB3');
      return { ok: true, msg: '已切换播放/暂停' };
    case 'media-next':
      await sendVirtualKey('0xB0');
      return { ok: true, msg: '已切下一曲' };
    case 'media-prev':
      await sendVirtualKey('0xB1');
      return { ok: true, msg: '已切上一曲' };
    case 'vol-up':
      await sendVirtualKey('0xAF');
      await sendVirtualKey('0xAF');
      return { ok: true, msg: '音量已调大' };
    case 'vol-down':
      await sendVirtualKey('0xAE');
      await sendVirtualKey('0xAE');
      return { ok: true, msg: '音量已调小' };
    case 'vol-mute':
      await sendVirtualKey('0xAD');
      return { ok: true, msg: '已切换静音' };
    case 'spacedesk-toggle': {
      const targetStart = !state.services.spacedesk;
      const ps = targetStart ? 'Start-Service spacedeskService' : 'Stop-Service spacedeskService';
      const r = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 6000);
      await sampleServices();
      return {
        ok: r.ok,
        msg: r.ok ? (state.services.spacedesk ? 'Spacedesk 副屏服务已启动' : 'Spacedesk 副屏服务已停止') : ('操作失败: ' + r.stderr.trim())
      };
    }
    case 'display-off': {
      const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class D { [DllImport("user32.dll")] public static extern int SendMessage(int hWnd, int hMsg, int wParam, int lParam); }'
[D]::SendMessage(-1, 0x0112, 0xF170, 2) | Out-Null
`;
      await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4000);
      return { ok: true, msg: '已熄灭主力机显示器（动键鼠即亮）' };
    }
    case 'lock-pc': {
      await runExec('rundll32.exe', ['user32.dll,LockWorkStation'], 3000);
      return { ok: true, msg: '主力机已锁屏' };
    }
    case 'refresh-all': {
      sampleCpuMem();
      sampleDisks();
      sampleWindowsNotifications();
      updateNotifyMeta();
      await Promise.all([sampleGpu(), sampleTailscale(), sampleServices(), sampleWeather(false)]);
      return { ok: true, msg: '状态、天气与通知已立即刷新' };
    }
    default:
      return { ok: false, msg: '未知操作: ' + action };
  }
}

// ==================== 共享生活记忆目录 (DeskMemory，供 Muse / Desk Core 双向同步) ====================
const MEMORY_PRIORITY = { 'schedule.md': 1, 'profile.md': 2, 'memo.md': 3 };

function readDeskMemorySnapshot() {
  if (!fs.existsSync(MEMORY_DIR)) {
    state.memoryMeta = { exists: false, dir: MEMORY_DIR, version: '', fileCount: 0, updatedAt: 0 };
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

readDeskMemorySnapshot();
setInterval(() => { try { readDeskMemorySnapshot(); } catch (_) {} }, 10000);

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
  '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  const remoteIp = req.socket && req.socket.remoteAddress;
  if (!isAllowedIP(remoteIp)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden: Private LAN / Tailscale only');
    return;
  }

  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const urlPath = parsedUrl.pathname;

  if (urlPath === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, version: state.appVersion, uptimeSec: Math.floor(process.uptime()) });
  }

  if (urlPath === '/api/network' && req.method === 'GET') {
    const urls = getNetworkUrls();
    return sendJson(res, 200, {
      ok: true,
      port: PORT,
      primaryUrl: urls[0] ? urls[0].url : `http://127.0.0.1:${PORT}/`,
      urls
    });
  }

  if (urlPath === '/qr' && req.method === 'GET') {
    const html = Buffer.from(renderQrConnectPage(), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': html.length });
    res.end(html);
    return;
  }

  if (urlPath === '/api/status' && req.method === 'GET') {
    state.authRequired = !!getAuthToken();
    return sendJson(res, 200, state);
  }

  // 可选本地私有覆盖样式（未创建时返回空 CSS，避免控制台 404）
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

  // 界面与规则配置读写（持久化至本地 data/config.json）
  if (urlPath === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ui: appConfig.ui, authRequired: !!getAuthToken() });
  }
  if (urlPath === '/api/config' && req.method === 'POST') {
    if (!isRequestAuthorized(req, parsedUrl)) {
      return sendJson(res, 401, { ok: false, authError: true, msg: '访问口令无效，请在设置中填写 DESK_HUB_TOKEN' });
    }
    const body = await readJsonBody(req);
    appConfig.ui = normalizeUiConfig({ ...appConfig.ui, ...(body.ui || body) });
    state.uiConfig = appConfig.ui;
    saveConfig(appConfig);
    return sendJson(res, 200, { ok: true, msg: '个性化设置已保存', ui: appConfig.ui });
  }

  // 对所有写操作及剪贴板读取执行可选 DESK_HUB_TOKEN 校验
  const isProtectedApi =
    (urlPath.startsWith('/api/') && req.method === 'POST') ||
    (urlPath === '/api/notify') ||
    (urlPath === '/api/clipboard') ||
    (urlPath === '/api/memory');
  if (isProtectedApi && !isRequestAuthorized(req, parsedUrl)) {
    return sendJson(res, 401, { ok: false, authError: true, msg: '访问口令无效，请在设置中填写 DESK_HUB_TOKEN' });
  }

  // 天气城市设置（支持自动定位或手动输入城市名）
  if (urlPath === '/api/weather/city' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (body.auto) {
      appConfig.weather = { auto: true, city: '', lat: null, lon: null };
      saveConfig(appConfig);
      await sampleWeather(true);
      return sendJson(res, 200, { ok: true, msg: '已切换为自动定位：' + (state.weather ? state.weather.city : '本地'), weather: state.weather });
    }
    const cityName = String(body.city || '').trim();
    if (!cityName) return sendJson(res, 400, { ok: false, msg: '请输入城市名称' });
    try {
      const loc = await geocodeCity(cityName);
      if (!loc) return sendJson(res, 404, { ok: false, msg: '未找到城市：' + cityName });
      appConfig.weather = { auto: false, city: loc.city, lat: loc.lat, lon: loc.lon };
      saveConfig(appConfig);
      await sampleWeather(false);
      return sendJson(res, 200, { ok: true, msg: '天气城市已切换为 ' + loc.city, weather: state.weather });
    } catch (_) {
      return sendJson(res, 500, { ok: false, msg: '天气服务暂时不可用' });
    }
  }

  // 当前播放媒体专辑封面图
  if (urlPath === '/api/media/cover' && req.method === 'GET') {
    if (!state.media || !state.media.hasCover || !fs.existsSync(COVER_FILE)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('No cover');
      return;
    }
    try {
      const imgBuf = fs.readFileSync(COVER_FILE);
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

  // 统一通知列表
  if (urlPath === '/api/notifications' && req.method === 'GET') {
    sampleWindowsNotifications();
    updateNotifyMeta();
    return sendJson(res, 200, { ok: true, items: getMergedNotifications(), clearedBefore: notifyStore.clearedBefore });
  }

  // 清空当前通知流（仅隐藏旧通知，不删 Windows 系统通知记录）
  if (urlPath === '/api/notifications/clear' && req.method === 'POST') {
    notifyStore.clearedBefore = Date.now();
    notifyStore.custom = [];
    saveNotifyStore();
    updateNotifyMeta();
    return sendJson(res, 200, { ok: true, msg: '通知列表已清空' });
  }

  // 通用内网通知接收接口 (支持 POST JSON / 表单 / GET 参数，方便手机 SmsForwarder / MacroDroid / Claude Studio Webhook)
  if (urlPath === '/api/notify' && (req.method === 'POST' || req.method === 'GET')) {
    let payload = {};
    if (req.method === 'POST') {
      payload = await readJsonBody(req);
    } else {
      for (const [k, v] of parsedUrl.searchParams.entries()) payload[k] = v;
    }
    const item = addCustomNotification(payload);
    return sendJson(res, 200, { ok: true, item });
  }

  if (urlPath === '/api/clipboard' && req.method === 'GET') {
    const r = await runExec('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw -ErrorAction SilentlyContinue'
    ], 3500);
    return sendJson(res, 200, { ok: r.ok, text: r.stdout || '' });
  }

  if (urlPath === '/api/clipboard' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const text = String(body.text || '');
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    const ps = `$t=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')); Set-Clipboard -Value $t`;
    const r = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 3500);
    return sendJson(res, 200, { ok: r.ok, msg: r.ok ? '已写入主力机剪贴板' : '写入失败' });
  }

  if (urlPath === '/api/memory' && req.method === 'GET') {
    return sendJson(res, 200, readDeskMemorySnapshot());
  }

  if (urlPath === '/api/memory/append' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const result = appendDeskMemoryNote(body.text || body.content || '', body.file || 'memo.md');
    return sendJson(res, result.ok ? 200 : 400, result);
  }

  if (urlPath === '/api/notes' && req.method === 'GET') {
    return sendJson(res, 200, readNotes());
  }

  if (urlPath === '/api/notes' && req.method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, writeNotes(body.text || ''));
  }

  if (urlPath === '/api/action' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const result = await handleAction(body.action);
    return sendJson(res, result.ok ? 200 : 400, result);
  }

  if (urlPath === '/api/custom-action' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const result = await executeCustomAction(String(body.id || ''));
    return sendJson(res, result.ok ? 200 : 400, result);
  }

  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const full = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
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
});

server.listen(PORT, '0.0.0.0', () => {
  const urls = getNetworkUrls();
  console.log('');
  console.log(`  ╔══════════════════════════════════════════════════════╗`);
  console.log(`  ║  Desk Hub v${state.appVersion}  ·  Zero-Dependency Windows Dashboard  ║`);
  console.log(`  ╚══════════════════════════════════════════════════════╝`);
  console.log(`  Local     : http://127.0.0.1:${PORT}/`);
  for (const u of urls) {
    const tag = (u.type === 'tailscale' ? 'Tailscale' : 'LAN').padEnd(9, ' ');
    console.log(`  ${tag} : ${u.url}  (${u.iface})`);
  }
  console.log(`  QR Page   : http://127.0.0.1:${PORT}/qr`);
  console.log(`  Demo Mode : http://127.0.0.1:${PORT}/?demo=1`);
  if (getAuthToken()) console.log(`  Security  : DESK_HUB_TOKEN enabled`);
  if (urls[0]) {
    console.log('');
    console.log(`  📱 平板 / 手机扫码直连 (${urls[0].url}):`);
    try {
      console.log(qr.toTerminalString(urls[0].url));
    } catch (_) {}
  }
  console.log('');
});
