// =========================================================================
// Desk Hub & Desk Core 统一 UI 配置与扩展组件 Schema 规范化模块 (src/config-schema.js)
// =========================================================================

'use strict';

const { isSafeAppTarget } = require('./security');

const DEFAULT_UI_CONFIG = {
  title: '桌面整合中心',
  lang: 'auto',
  theme: 'ocean',
  clockFace: 'minimal',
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
  customActions: [],
  customWidgets: []
};

const DEFAULT_EXTENSIONS = {
  voice: true,
  esp32: true,
  miHealth: true,
  lifeMemory: true
};

function normalizeExtensions(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const readFlag = (v, fb = true) => {
    if (v === undefined || v === null) return fb;
    if (typeof v === 'object') return v.enabled !== false;
    return v !== false;
  };
  return {
    voice: readFlag(src.voice, DEFAULT_EXTENSIONS.voice),
    esp32: readFlag(src.esp32, DEFAULT_EXTENSIONS.esp32),
    miHealth: readFlag(src.miHealth, DEFAULT_EXTENSIONS.miHealth),
    lifeMemory: readFlag(src.lifeMemory, DEFAULT_EXTENSIONS.lifeMemory)
  };
}

/**
 * 统一兼容布尔值 (true/false) 与字符串 ('show'/'hide'/'auto')，与前端 resolveServiceVisible 严格一致
 */
function normalizeServiceMode(v) {
  if (v === true || v === 'show') return true;
  if (v === false || v === 'hide') return false;
  return 'auto';
}

/**
 * 规范化自定义快捷宏（最多 6 个，完整保留 sub / method / body，校验 app 路径安全性）
 */
function normalizeCustomActions(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const validTypes = new Set(['webhook', 'app', 'key', 'url', 'pc-url']);
  for (let idx = 0; idx < arr.length; idx++) {
    const a = arr[idx];
    if (!a || typeof a !== 'object') continue;
    const type = validTypes.has(a.type) ? a.type : 'webhook';
    const label = String(a.label || '').trim().slice(0, 20);
    const target = String(a.target || '').trim().slice(0, 320);
    if (!label || !target) continue;
    if (type === 'app' && !isSafeAppTarget(target)) continue;
    if ((type === 'url' || type === 'pc-url' || type === 'webhook') && !/^https?:\/\//i.test(target)) continue;

    const cleanId = String(a.id || ('act-' + (idx + 1))).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || ('act-' + (idx + 1));
    const icon = String(a.icon || '⚡').trim().slice(0, 4) || '⚡';
    const sub = String(a.sub || '').trim().slice(0, 24);
    const method = String(a.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
    const body = String(a.body || '').slice(0, 1024);

    out.push({ id: cleanId, icon, label, sub, type, target, method, body });
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * 规范化自定义数据小组件槽位（最多 4 个，支持 HTTP JSON 接口 + 点路径取值）
 */
function normalizeCustomWidgets(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (let idx = 0; idx < arr.length; idx++) {
    const w = arr[idx];
    if (!w || typeof w !== 'object') continue;
    const label = String(w.label || '').trim().slice(0, 20);
    const url = String(w.url || '').trim().slice(0, 500);
    if (!label || !url || !/^https?:\/\//i.test(url)) continue;
    const id = String(w.id || ('wgt-' + (idx + 1))).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || ('wgt-' + (idx + 1));
    const icon = String(w.icon || '📊').trim().slice(0, 4) || '📊';
    const jsonPath = String(w.jsonPath || '').trim().slice(0, 120);
    const unit = String(w.unit || '').trim().slice(0, 12);
    const rawSec = parseInt(w.refreshSec, 10);
    const refreshSec = Number.isFinite(rawSec) ? Math.max(10, Math.min(3600, rawSec)) : 60;
    out.push({ id, icon, label, url, jsonPath, unit, refreshSec });
    if (out.length >= 4) break;
  }
  return out;
}

function normalizeLunarMode(v) {
  if (v === true || v === 'show') return true;
  if (v === false || v === 'hide') return false;
  return 'auto';
}

function normalizeUiConfig(raw, defaultTitle = DEFAULT_UI_CONFIG.title) {
  const u = raw && typeof raw === 'object' ? raw : {};
  const toList = (v, fb, splitSpaces = false) => {
    if (Array.isArray(v)) return v.map(x => String(x || '').trim()).filter(Boolean).slice(0, 24);
    if (typeof v === 'string') {
      const re = splitSpaces ? /[,，\s\n]+/ : /[,，\n]+/;
      return v.split(re).map(x => x.trim()).filter(Boolean).slice(0, 24);
    }
    return fb.slice();
  };

  const port = parseInt(u.sunshinePort, 10);
  const warnGB = parseInt(u.diskWarnGB, 10);
  const hotGB = parseInt(u.diskHotGB, 10);
  const svc = u.services && typeof u.services === 'object' ? u.services : {};
  const lang = ['auto', 'zh', 'en'].includes(u.lang) ? u.lang : 'auto';
  const theme = ['ocean', 'oled', 'amber', 'aurora', 'cyber'].includes(u.theme) ? u.theme : 'ocean';
  const clockFace = ['minimal', 'flip', 'analog'].includes(u.clockFace) ? u.clockFace : 'minimal';
  const pDrive = (typeof u.primaryDrive === 'string' && /^[A-Z]:$/i.test(u.primaryDrive.trim()))
    ? u.primaryDrive.trim().toUpperCase()
    : 'auto';

  return {
    title: String(u.title || defaultTitle).trim().slice(0, 32) || defaultTitle,
    lang,
    theme,
    clockFace,
    clock24h: u.clock24h !== false,
    showSeconds: u.showSeconds !== false,
    showLunar: normalizeLunarMode(u.showLunar),
    primaryDrive: pDrive,
    highlightKeywords: toList(u.highlightKeywords, DEFAULT_UI_CONFIG.highlightKeywords, false),
    ignorePeers: toList(u.ignorePeers, DEFAULT_UI_CONFIG.ignorePeers, true),
    sunshinePort: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_UI_CONFIG.sunshinePort,
    diskWarnGB: Number.isInteger(warnGB) && warnGB >= 1 && warnGB <= 5000 ? warnGB : DEFAULT_UI_CONFIG.diskWarnGB,
    diskHotGB: Number.isInteger(hotGB) && hotGB >= 1 && hotGB <= 5000 ? hotGB : DEFAULT_UI_CONFIG.diskHotGB,
    services: {
      tailscale: normalizeServiceMode(svc.tailscale),
      spacedesk: normalizeServiceMode(svc.spacedesk),
      sunshine: normalizeServiceMode(svc.sunshine),
      rdp: normalizeServiceMode(svc.rdp)
    },
    quickCities: toList(u.quickCities, DEFAULT_UI_CONFIG.quickCities, true),
    customActions: normalizeCustomActions(u.customActions),
    customWidgets: normalizeCustomWidgets(u.customWidgets)
  };
}

module.exports = {
  DEFAULT_UI_CONFIG,
  DEFAULT_EXTENSIONS,
  normalizeServiceMode,
  normalizeLunarMode,
  normalizeCustomActions,
  normalizeCustomWidgets,
  normalizeUiConfig,
  normalizeExtensions
};
