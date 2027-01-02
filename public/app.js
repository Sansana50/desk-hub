// 桌面整合中心 · Desk Hub 前端主脚本 (public/app.js · 零依赖原生 ES)
// 涵盖：全画面等比例缩放引擎、中英双语国际化、智能可选模块感知、?demo=1 免后端交互演示模式

'use strict';

const FALLBACK_DEMO_VERSION = '4.2.0';
let loadedServerVersion = null;
const $ = id => document.getElementById(id);

function uiIcon(name, cls) {
  return `<svg class="ui-ico${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" aria-hidden="true"><use href="#ico-${name}" xlink:href="#ico-${name}"></use></svg>`;
}

// 纯 GPU 合成器进度条更新（避免每秒修改 width 触发 Layout + Paint）
function setBarProgress(elOrId, pct) {
  const node = typeof elOrId === 'string' ? $(elOrId) : elOrId;
  if (!node) return;
  const clamped = Math.min(100, Math.max(0, Number(pct) || 0));
  const nextTf = `scaleX(${(clamped / 100).toFixed(4)})`;
  if (node.dataset.barTf !== nextTf) {
    node.dataset.barTf = nextTf;
    node.style.transform = nextTf;
    node.style.opacity = clamped <= 0.15 ? '0' : '1';
  }
}
window.setBarProgress = setBarProgress;

// 24×24 离屏微缩色彩柔光生成器：切歌时一次性烘焙低频色彩纹理，彻底消灭大面积 CSS filter:blur() 显存开销
let ambientCanvasTiny = null;
let ambientCanvasOut = null;
const ambientCoverCache = new Map();

function buildAmbientCoverWash(coverUrl, onDone) {
  if (!coverUrl) return onDone('');
  if (ambientCoverCache.has(coverUrl)) return onDone(ambientCoverCache.get(coverUrl));
  try {
    if (!ambientCanvasTiny) {
      ambientCanvasTiny = document.createElement('canvas');
      ambientCanvasTiny.width = 8;
      ambientCanvasTiny.height = 8;
      ambientCanvasOut = document.createElement('canvas');
      ambientCanvasOut.width = 24;
      ambientCanvasOut.height = 24;
    }
    const img = new Image();
    if (/^https?:/i.test(coverUrl)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const ctx8 = ambientCanvasTiny.getContext('2d');
        const ctx24 = ambientCanvasOut.getContext('2d', { willReadFrequently: true });
        ctx8.clearRect(0, 0, 8, 8);
        ctx8.drawImage(img, 0, 0, 8, 8);
        ctx24.imageSmoothingEnabled = true;
        ctx24.clearRect(0, 0, 24, 24);
        ctx24.drawImage(ambientCanvasTiny, 0, 0, 24, 24);

        // 对 24×24 (576 像素) 做一次 3×3 柔化与饱和度/明度烘焙（耗时 <0.08ms，仅切歌触发一次）
        const imgData = ctx24.getImageData(0, 0, 24, 24);
        const src = new Uint8ClampedArray(imgData.data);
        const dst = imgData.data;
        const W = 24, H = 24;
        for (let y = 0; y < H; y++) {
          const y0 = Math.max(0, y - 1), y2 = Math.min(H - 1, y + 1);
          for (let x = 0; x < W; x++) {
            const x0 = Math.max(0, x - 1), x2 = Math.min(W - 1, x + 1);
            let r = 0, g = 0, b = 0;
            const coords = [
              (y0 * W + x0) * 4, (y0 * W + x) * 4, (y0 * W + x2) * 4,
              (y * W + x0) * 4,  (y * W + x) * 4,  (y * W + x2) * 4,
              (y2 * W + x0) * 4, (y2 * W + x) * 4, (y2 * W + x2) * 4
            ];
            for (let k = 0; k < 9; k++) {
              const idx = coords[k];
              r += src[idx]; g += src[idx + 1]; b += src[idx + 2];
            }
            r /= 9; g /= 9; b /= 9;
            // 提饱和 1.68x + 保留丰盈色彩明度 0.86x，彻底告别死灰背景
            const luma = 0.299 * r + 0.587 * g + 0.114 * b;
            r = (luma + (r - luma) * 1.68) * 0.86;
            g = (luma + (g - luma) * 1.68) * 0.86;
            b = (luma + (b - luma) * 1.68) * 0.86;
            const outIdx = (y * W + x) * 4;
            dst[outIdx] = r;
            dst[outIdx + 1] = g;
            dst[outIdx + 2] = b;
            dst[outIdx + 3] = 255;
          }
        }
        ctx24.putImageData(imgData, 0, 0);
        const dataUrl = ambientCanvasOut.toDataURL('image/png');
        if (ambientCoverCache.size > 18) {
          const oldest = ambientCoverCache.keys().next().value;
          ambientCoverCache.delete(oldest);
        }
        ambientCoverCache.set(coverUrl, dataUrl);
        onDone(dataUrl);
      } catch (_) {
        onDone('');
      }
    };
    img.onerror = () => onDone('');
    img.src = coverUrl;
  } catch (_) {
    onDone('');
  }
}

// 检测是否进入免后端演示模式 (?demo=1 / file:// / GitHub Pages 静态托管)
const IS_DEMO = /[?&]demo=(1|true)/i.test(location.search)
  || location.protocol === 'file:'
  || /\.github\.io$/i.test(location.hostname);

// ==================== 全画面等比例缩放引擎 ====================
let uiScaleMul = parseFloat(localStorage.getItem('deskHub_uiScaleMul') || '1');
if (!Number.isFinite(uiScaleMul) || uiScaleMul < 0.8 || uiScaleMul > 1.25) uiScaleMul = 1;

let scaleRaf = 0;
function applyProportionalScale() {
  const vw = window.innerWidth || 960;
  const vh = window.innerHeight || 600;
  const portrait = (vw / Math.max(1, vh)) < 1.05;
  document.body.classList.toggle('is-portrait', portrait);
  const raw = portrait ? Math.min(vw / 430, vh / 760) : Math.min(vw / 960, vh / 600);
  const clamped = portrait ? Math.max(0.55, Math.min(2.8, raw)) : Math.max(0.45, Math.min(3.6, raw));
  const finalScale = clamped * uiScaleMul;
  document.documentElement.style.fontSize = (16 * finalScale).toFixed(3) + 'px';
  document.documentElement.style.setProperty('--ui-scale', finalScale.toFixed(4));
}
function scheduleScale() {
  if (scaleRaf) return;
  scaleRaf = requestAnimationFrame(() => { scaleRaf = 0; applyProportionalScale(); });
}
applyProportionalScale();
window.addEventListener('resize', scheduleScale, { passive: true });
window.addEventListener('orientationchange', scheduleScale, { passive: true });


// ==================== 全局状态与配置 ====================
let toastTimer = null;
let lastStatusData = null;
let lastMedia = null;
let loadedCoverVer = -1;
let drawerOpen = false;
let activeDrawerTab = 'notify';
let consecutivePollFails = 0;

const URL_THEME = ((location.search.match(/[?&]theme=(ocean|oled|amber|aurora|cyber)/i) || [])[1] || '').toLowerCase();
const URL_FACE = ((location.search.match(/[?&]face=(minimal|flip|analog)/i) || [])[1] || '').toLowerCase();
let uiCfg = {
  title: '桌面整合中心',
  lang: localStorage.getItem('deskHub_lang') || 'auto',
  theme: URL_THEME || localStorage.getItem('deskHub_theme') || 'ocean',
  clockFace: URL_FACE || localStorage.getItem('deskHub_clockFace') || 'minimal',
  clock24h: localStorage.getItem('deskHub_clock24h') !== '0',
  showSeconds: localStorage.getItem('deskHub_showSec') !== '0',
  showLunar: localStorage.getItem('deskHub_showLunar') || 'auto',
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
activeLang = resolveLang(uiCfg.lang);
let lastUiCfgHash = '';
let localAuthToken = localStorage.getItem('deskHub_token') || '';
let pairedByQrToken = false;

(function consumePairingTokenFromUrl() {
  try {
    let extracted = '';
    const rawHash = String(location.hash || '').replace(/^#/, '');
    if (rawHash) {
      const hashParams = new URLSearchParams(rawHash);
      if (hashParams.has('token')) {
        extracted = String(hashParams.get('token') || '').trim();
        hashParams.delete('token');
        const nextHash = hashParams.toString();
        const cleanUrl = location.pathname + location.search + (nextHash ? '#' + nextHash : '');
        try { history.replaceState(null, '', cleanUrl); } catch (_) {}
      }
    }
    if (!extracted && location.search) {
      const qParams = new URLSearchParams(location.search);
      if (qParams.has('token')) {
        extracted = String(qParams.get('token') || '').trim();
        qParams.delete('token');
        const nextQs = qParams.toString();
        const cleanUrl = location.pathname + (nextQs ? '?' + nextQs : '') + location.hash;
        try { history.replaceState(null, '', cleanUrl); } catch (_) {}
      }
    }
    if (extracted) {
      localAuthToken = extracted;
      localStorage.setItem('deskHub_token', extracted);
      pairedByQrToken = true;
    }
  } catch (_) {}
})();

if (pairedByQrToken) {
  setTimeout(() => {
    try {
      showToast(activeLang === 'en' ? '🔐 Paired via QR access token' : '🔐 已通过扫码自动完成口令配对');
    } catch (_) {}
  }, 500);
}

let lastAuthToastAt = 0;
let lastFailClosedToastAt = 0;
let authTokenRevision = 0;
const COVER_RETRY_COOLDOWN_MS = 6000;
const coverBlobState = { key: '', objectUrl: '', inFlightKey: '', callbacks: [], failedKey: '', failedAt: 0 };

function revokeCoverBlob() {
  if (coverBlobState.objectUrl) {
    try { URL.revokeObjectURL(coverBlobState.objectUrl); } catch (_) {}
  }
  coverBlobState.key = '';
  coverBlobState.objectUrl = '';
  coverBlobState.inFlightKey = '';
  coverBlobState.callbacks = [];
  coverBlobState.failedKey = '';
  coverBlobState.failedAt = 0;
}

const SAFE_COVER_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

function isSafeCoverDataUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  if (IS_DEMO && /^data:image\/svg\+xml;charset=utf-8,/i.test(s) && !/["'()<>]/.test(s)) return true;
  return SAFE_COVER_DATA_URL_RE.test(s);
}

/**
 * 通过带 X-DeskHub-Token 请求头的 apiFetch 拉取专辑封面并转为同源 Blob URL，
 * 避免将长期持久化口令拼入 <img> URL Query 或 CSS background-image。
 */
function resolveMediaCoverUrl(m, onReady) {
  if (!m) return onReady('', '');
  if (m.coverDataUrl && isSafeCoverDataUrl(m.coverDataUrl)) {
    const key = 'data:' + (m.coverVer != null ? m.coverVer : m.coverDataUrl.length);
    return onReady(m.coverDataUrl, key);
  }
  if (!m.hasCover || !m.coverVer) return onReady('', '');
  const key = `${m.coverVer}|${authTokenRevision}`;
  if (coverBlobState.key === key && coverBlobState.objectUrl) {
    return onReady(coverBlobState.objectUrl, key);
  }
  if (coverBlobState.failedKey === key && (Date.now() - coverBlobState.failedAt) < COVER_RETRY_COOLDOWN_MS) {
    return onReady('', key);
  }
  if (coverBlobState.inFlightKey === key) {
    coverBlobState.callbacks.push(onReady);
    return;
  }
  coverBlobState.inFlightKey = key;
  coverBlobState.callbacks = [onReady];
  const reqVer = m.coverVer;
  apiFetch('./api/media/cover?v=' + encodeURIComponent(reqVer))
    .then(res => (res && res.ok ? res.blob() : null))
    .then(blob => {
      if (coverBlobState.inFlightKey !== key) return;
      const cbs = coverBlobState.callbacks.slice();
      coverBlobState.inFlightKey = '';
      coverBlobState.callbacks = [];
      if (!blob) {
        coverBlobState.failedKey = key;
        coverBlobState.failedAt = Date.now();
        cbs.forEach(fn => { try { fn('', key); } catch (_) {} });
        return;
      }
      const nextObjUrl = URL.createObjectURL(blob);
      const prevObjUrl = coverBlobState.objectUrl;
      coverBlobState.key = key;
      coverBlobState.objectUrl = nextObjUrl;
      coverBlobState.failedKey = '';
      coverBlobState.failedAt = 0;
      if (prevObjUrl && prevObjUrl !== nextObjUrl) {
        try { URL.revokeObjectURL(prevObjUrl); } catch (_) {}
      }
      cbs.forEach(fn => { try { fn(nextObjUrl, key); } catch (_) {} });
    })
    .catch(() => {
      if (coverBlobState.inFlightKey !== key) return;
      const cbs = coverBlobState.callbacks.slice();
      coverBlobState.inFlightKey = '';
      coverBlobState.callbacks = [];
      coverBlobState.failedKey = key;
      coverBlobState.failedAt = Date.now();
      cbs.forEach(fn => { try { fn('', key); } catch (_) {} });
    });
}

function handleAuthTokenUpdated() {
  authTokenRevision += 1;
  loadedCoverVer = -1;
  revokeCoverBlob();
  if (typeof startHubSse === 'function') startHubSse();
  if (typeof window.onAuthTokenChanged === 'function') window.onAuthTokenChanged(localAuthToken);
  if (typeof pollStatus === 'function') pollStatus();
  if (typeof loadNote === 'function') loadNote();
  if (typeof fetchNotifications === 'function') fetchNotifications();
}

async function apiFetch(url, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (localAuthToken) headers['X-DeskHub-Token'] = localAuthToken;
  const res = await fetch(url, Object.assign({ cache: 'no-store' }, opts, { headers }));
  if (res.status === 401) {
    const now = Date.now();
    if (now - lastAuthToastAt > 15000) {
      lastAuthToastAt = now;
      showToast(activeLang === 'en' ? '🔐 Online · Access token required. Scan QR or set token in Settings.' : '🔐 服务在线但需口令配对，请扫码或在「⚙️ 设置 → 通知安全」填写口令');
    }
  }
  return res;
}

function shortGpuName(raw, compact) {
  const s = String(raw || '').trim();
  if (!s) return 'GPU';
  const m = s.match(/(RTX|GTX|RX|Arc)\s*[0-9A-Za-z-]+(?:\s*(?:Ti|SUPER|XT|XTX))?/i);
  if (m) {
    if (compact) {
      const num = m[0].match(/\d{3,4}[A-Za-z]*/);
      if (num && m[0].length >= 7) return num[0];
    }
    return m[0].replace(/\s+/g, ' ').trim();
  }
  return s.replace(/^(NVIDIA\s+GeForce|AMD\s+Radeon|Intel\(R\)|Intel)\s+/i, '').slice(0, compact ? 7 : 16) || 'GPU';
}

function isHighlightNotif(n) {
  const kws = uiCfg.highlightKeywords || [];
  if (!kws.length || !n) return false;
  const hay = ((n.source || '') + ' ' + (n.title || '')).toLowerCase();
  return kws.some(k => k && hay.includes(k.toLowerCase()));
}

function resolveServiceVisible(key) {
  const pref = uiCfg.services ? uiCfg.services[key] : 'auto';
  if (pref === true) return true;
  if (pref === false) return false;
  // 'auto' 模式：主机检测到安装或正在运行时才展示，避免普通用户看到一排灰灯
  const det = lastStatusData && lastStatusData.detected;
  const svc = lastStatusData && lastStatusData.services;
  if (det && typeof det[key] === 'boolean') return det[key] || !!(svc && svc[key]);
  return !!(svc && svc[key]);
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2300);
}

function openModal(id) {
  resetIdleTimer();
  $(id).classList.add('open');
}
function closeModal(id) {
  $(id).classList.remove('open');
}
function closeModalOnBg(evt, id) {
  if (evt.target === $(id)) closeModal(id);
}

function openSettingsModal(tab) {
  openModal('modalSettings');
  populateSettingsForm();
  switchSettingsTab(tab || 'weather');
}

function switchSettingsTab(tab) {
  const map = {
    weather: ['setTabWeather', 'setPaneWeather'],
    ui: ['setTabUi', 'setPaneUi'],
    rule: ['setTabRule', 'setPaneRule'],
    extensions: ['setTabExtensions', 'setPaneExtensions'],
    connect: ['setTabConnect', 'setPaneConnect']
  };
  for (const [k, [tb, pn]] of Object.entries(map)) {
    if ($(tb)) $(tb).classList.toggle('active', k === tab);
    if ($(pn)) $(pn).classList.toggle('active', k === tab);
  }
  if (tab === 'connect') loadNetworkQr();
  if (tab === 'extensions') {
    if (typeof closeExtensionPanel === 'function') closeExtensionPanel();
    if (typeof window.onExtensionsTabOpen === 'function') window.onExtensionsTabOpen();
  }
}


// ==================== 二级抽屉（通知 / 控台 / 剪贴板）与未读标识 ====================
let lastReadNotifyTs = Number(localStorage.getItem('deskHub_lastReadNotifyTs') || 0);
let unreadCount = 0;

function refreshUnreadUI() {
  unreadCount = cachedNotifies.filter(n => Number(n.ts || 0) > lastReadNotifyTs).length;
  const btn = $('btnNotifyDrawer');
  const badge = $('unreadBadge');
  btn.classList.toggle('has-unread', unreadCount > 0);
  badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
  if (standbyActive) updateStandbyPill();
}

function markAllNotifiesRead() {
  const maxTs = cachedNotifies.reduce((mx, n) => Math.max(mx, Number(n.ts || 0)), Date.now());
  lastReadNotifyTs = maxTs;
  localStorage.setItem('deskHub_lastReadNotifyTs', String(lastReadNotifyTs));
  refreshUnreadUI();
}

function openDrawer(tab) {
  resetIdleTimer();
  drawerOpen = true;
  switchTab(tab || 'notify');
  $('drawerBackdrop').classList.add('open');
  $('hubDrawer').classList.add('open');
}

function closeDrawer() {
  drawerOpen = false;
  $('drawerBackdrop').classList.remove('open');
  $('hubDrawer').classList.remove('open');
}

let bannerSwipedTs = 0;
function dismissBannerBtn(evt) {
  if (evt) evt.stopPropagation();
  hideBanner();
}

function onBannerClick() {
  if (Date.now() - bannerSwipedTs < 380) return;
  hideBanner();
  if (standbyActive) exitStandby();
  openDrawer('notify');
}

(function initBannerSwipe() {
  const el = $('hudBanner');
  let startY = null;
  let swiping = false;
  el.addEventListener('touchstart', (e) => {
    if (!e.touches || !e.touches.length) return;
    startY = e.touches[0].clientY;
    swiping = false;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (startY === null || !e.touches || !e.touches.length) return;
    const dy = e.touches[0].clientY - startY;
    if (dy < -12) {
      swiping = true;
      el.style.transform = `translateX(-50%) translateY(${Math.max(-90, dy)}px)`;
    }
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (startY === null) return;
    const endY = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientY : startY;
    const dy = endY - startY;
    startY = null;
    el.style.transform = '';
    if (swiping && dy < -26) {
      bannerSwipedTs = Date.now();
      hideBanner();
    }
  }, { passive: true });
})();

// ==================== 实时时钟 + 农历 + 极低刷模式 + 定时夜间护眼 ====================
const WEEK_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEK_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LUNAR_DAYS = ['', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];
let lunarFmt = null;
try { lunarFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' }); } catch (_) {}
let cachedLunarDayKey = '';
let cachedLunarStr = '';
let lastNightCheckMin = -1;
let lastRenderedClockKey = '';
let lastRenderedHm = '';
let lastFlipH = '';
let lastFlipM = '';
let lastFlipS = '';
var nightInitDone = false;

function triggerFlipAnim(unitId) {
  const u = $(unitId);
  if (!u) return;
  u.classList.remove('flipping');
  void u.offsetWidth;
  u.classList.add('flipping');
}

function getLunarText(now) {
  const pref = uiCfg.showLunar;
  const want = pref === true || (pref !== false && activeLang === 'zh');
  if (!want || !lunarFmt) return '';
  const dayKey = now.getFullYear() + '-' + now.getMonth() + '-' + now.getDate();
  if (dayKey === cachedLunarDayKey) return cachedLunarStr;
  try {
    const parts = lunarFmt.formatToParts(now);
    const mPart = parts.find(p => p.type === 'month');
    const dPart = parts.find(p => p.type === 'day');
    let mStr = (mPart && mPart.value) || '';
    mStr = mStr.replace(/^十一月$/, '冬月').replace(/^十二月$/, '腊月').replace(/^一月$/, '正月');
    const dNum = parseInt((dPart && dPart.value) || '', 10);
    const dStr = (dNum >= 1 && dNum <= 30) ? LUNAR_DAYS[dNum] : ((dPart && dPart.value) || '');
    cachedLunarStr = (mStr && dStr) ? `· 农历${mStr}${dStr}` : '';
    cachedLunarDayKey = dayKey;
    return cachedLunarStr;
  } catch (_) {
    return '';
  }
}

function formatDateText(now) {
  if (activeLang === 'en') {
    return `${WEEK_EN[now.getDay()]}, ${MONTH_EN[now.getMonth()]} ${now.getDate()}`;
  }
  return `${now.getMonth() + 1}月${now.getDate()}日 ${WEEK_ZH[now.getDay()]}`;
}

function updateClock(force) {
  const now = new Date();
  const rawHr = now.getHours();
  const is12h = uiCfg.clock24h === false;
  const dispHr = is12h ? ((rawHr % 12) || 12) : rawHr;
  const ampm = is12h ? (rawHr >= 12 ? 'PM' : 'AM') : '';
  const hm = String(dispHr).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const s = String(now.getSeconds()).padStart(2, '0');
  const showSec = uiCfg.showSeconds !== false && !standbyActive;

  // 隐藏秒数或处于屏保时同一分钟内跳过 DOM 写入，进一步降低待机帧率至 ~0.02 FPS
  const activeFace = uiCfg.clockFace || 'minimal';
  const clockKey = `${hm}|${ampm}|${showSec ? s : ''}|${activeLang}|${uiCfg.showLunar}|${standbyActive ? 1 : 0}|${activeFace}`;
  if (force || clockKey !== lastRenderedClockKey) {
    lastRenderedClockKey = clockKey;
    const dateStr = formatDateText(now);
    const lunarTxt = getLunarText(now);
    const greetStr = rawHr < 6 ? t('greetNight') : rawHr < 11 ? t('greetMorning') : rawHr < 14 ? t('greetNoon') : rawHr < 18 ? t('greetAfternoon') : t('greetEvening');
    const [hhPart, mmPart] = hm.split(':');

    if (force || hm !== lastRenderedHm) {
      const animateMin = !!lastRenderedHm && hm !== lastRenderedHm;
      lastRenderedHm = hm;
      const hmHtml = `<span class="clk-h">${hhPart}</span><span class="clock-colon">:</span><span class="clk-m${animateMin ? ' clk-tick-pop' : ''}">${mmPart}</span>`;
      $('clockHM').innerHTML = hmHtml;
      if ($('clockHMShadow')) $('clockHMShadow').innerHTML = `<span class="clk-h">${hhPart}</span><span class="clock-colon">:</span><span class="clk-m">${mmPart}</span>`;
      $('sbHM').innerHTML = `<span class="clk-h">${hhPart}</span><span class="clock-colon">:</span><span class="clk-m">${mmPart}</span>`;
    }

    // 表盘 2：3D 机械翻页时钟（仅当数值变更时触发单次 GPU 3D 翻页动画）
    if (activeFace === 'flip' || force) {
      if ($('flipHour') && (force || hhPart !== lastFlipH)) {
        const shouldAnim = !!lastFlipH && hhPart !== lastFlipH;
        lastFlipH = hhPart;
        $('flipHour').textContent = hhPart;
        if (shouldAnim) triggerFlipAnim('flipHourUnit');
      }
      if ($('flipMin') && (force || mmPart !== lastFlipM)) {
        const shouldAnim = !!lastFlipM && mmPart !== lastFlipM;
        lastFlipM = mmPart;
        $('flipMin').textContent = mmPart;
        if (shouldAnim) triggerFlipAnim('flipMinUnit');
      }
      if (showSec && $('flipSec') && (force || s !== lastFlipS)) {
        const shouldAnim = !!lastFlipS && s !== lastFlipS;
        lastFlipS = s;
        $('flipSec').textContent = s;
        if (shouldAnim) triggerFlipAnim('flipSecUnit');
      }
    }

    // 表盘 3：Braun / Apple StandBy 极简模拟表盘（纯 GPU transform: rotate）
    if (activeFace === 'analog' || force) {
      const secNum = now.getSeconds();
      const minNum = now.getMinutes();
      const hrDeg = ((rawHr % 12) + minNum / 60) * 30;
      const minDeg = (minNum + (showSec ? secNum / 60 : 0)) * 6;
      if ($('handHour')) $('handHour').style.transform = `rotate(${hrDeg.toFixed(2)}deg)`;
      if ($('handMin')) $('handMin').style.transform = `rotate(${minDeg.toFixed(2)}deg)`;
      if (showSec && $('handSec')) $('handSec').style.transform = `rotate(${(secNum * 6).toFixed(1)}deg)`;
      if ($('analogDate')) {
        $('analogDate').textContent = activeLang === 'en'
          ? `${MONTH_EN[now.getMonth()]} ${now.getDate()}`
          : `${now.getMonth() + 1}月${now.getDate()}日`;
      }
      if ($('analogSub')) {
        const wk = activeLang === 'en' ? WEEK_EN[now.getDay()] : WEEK_ZH[now.getDay()];
        $('analogSub').textContent = lunarTxt ? `${wk} ${lunarTxt}` : wk;
      }
      if ($('analogGreet')) $('analogGreet').textContent = greetStr;
      if ($('analogDigital')) $('analogDigital').textContent = is12h ? `${hm} ${ampm}` : hm;
    }

    if (showSec) $('clockS').textContent = s;
    const ampmEl = $('clockAmPm');
    if (ampmEl) {
      ampmEl.textContent = ampm;
      ampmEl.classList.toggle('show', is12h);
    }
    $('clockDate').textContent = dateStr;
    if ($('clockLunar')) $('clockLunar').textContent = lunarTxt;

    if (showSec) $('sbS').textContent = s;
    $('sbDate').textContent = dateStr;

    $('hmTime').textContent = is12h ? `${hm} ${ampm}` : hm;
    $('hmDate').textContent = dateStr;

    $('greetTxt').textContent = greetStr;
  }
  if (nightInitDone && now.getMinutes() !== lastNightCheckMin) {
    lastNightCheckMin = now.getMinutes();
    applyAutoNightCheck(rawHr);
  }
  if (lastMedia && lastMedia.active && lastMedia.playing) {
    tickMediaProgress();
  }
}

// ==================== 防残影护屏引擎 ====================
const SHIFT_PATH = [
  [0, 0], [0.18, 0.06], [0.25, 0.18], [0.06, 0.25],
  [-0.12, 0.18], [-0.25, 0.06], [-0.18, -0.12], [0, -0.18]
];
let shiftIdx = 0;
let shiftCount = 0;

function runPixelShift() {
  shiftIdx = (shiftIdx + 1) % SHIFT_PATH.length;
  shiftCount++;
  const [dx, dy] = SHIFT_PATH[shiftIdx];
  $('appStage').style.transform = `translate3d(${dx}rem, ${dy}rem, 0)`;
  $('shiftStatusTxt').textContent = activeLang === 'en'
    ? `Pixel shift ±0.25rem every 2 min · Cycle #${shiftCount}`
    : `每 2 分钟无感微移 ±4px · 已巡航 ${shiftCount} 次`;
}
setInterval(runPixelShift, 120 * 1000);

const SB_ZONES = [
  [0, 0], [-9, -8], [9, -6], [8, 9], [-8, 8], [0, -9], [10, 2], [-10, -2]
];
let sbZoneIdx = 0;
let sbDriftTimer = null;
let standbyActive = false;
let lastWakeTs = 0;
let autoStandby = localStorage.getItem('deskHub_autoStandby') !== '0';
const IDLE_TIMEOUT_MS = 3 * 60 * 1000;
let idleTimer = null;

function syncAutoSbBtn() {
  const btn = $('btnAutoSbToggle');
  if (!btn) return;
  btn.textContent = autoStandby ? t('stateOn') : t('stateOff');
  btn.classList.toggle('accent', autoStandby);
}

function toggleAutoStandby() {
  autoStandby = !autoStandby;
  localStorage.setItem('deskHub_autoStandby', autoStandby ? '1' : '0');
  syncAutoSbBtn();
  resetIdleTimer();
  showToast(autoStandby
    ? (activeLang === 'en' ? 'Auto StandBy enabled (3 min idle)' : '已开启 3 分钟无操作自动漂移屏保')
    : (activeLang === 'en' ? 'Auto StandBy disabled' : '已关闭自动屏保（仍可手动点击进入）'));
}

function updateStandbyPill() {
  const el = $('sbPill');
  const txtEl = $('sbPillTxt');
  const imgEl = $('sbCoverImg');
  el.className = 'sb-pill';
  imgEl.classList.remove('show');

  if (pomoTimer) {
    const mm = String(Math.floor(pomoSec / 60)).padStart(2, '0');
    const ss = String(pomoSec % 60).padStart(2, '0');
    el.classList.add('pomo');
    txtEl.textContent = `${t('sbPomo')}${mm}:${ss}`;
    return;
  }
  if (unreadCount > 0 && cachedNotifies.length > 0) {
    const top = cachedNotifies[0];
    el.classList.add('has-notify');
    txtEl.textContent = `🔔 ${unreadCount}${t('sbUnreadMid')}[${top.source}] ${top.title}`;
    return;
  }
  if (lastMedia && lastMedia.active && lastMedia.playing && lastMedia.title) {
    el.classList.add('playing');
    if (lastMedia.coverDataUrl) {
      imgEl.src = lastMedia.coverDataUrl;
      imgEl.classList.add('show');
    } else if (lastMedia.hasCover && lastMedia.coverVer) {
      const wantVer = lastMedia.coverVer;
      resolveMediaCoverUrl(lastMedia, (blobUrl) => {
        if (!blobUrl || !lastMedia || lastMedia.coverVer !== wantVer) return;
        imgEl.src = blobUrl;
        imgEl.classList.add('show');
      });
    }
    const who = lastMedia.artist ? ` · ${lastMedia.artist}` : '';
    txtEl.textContent = `♪ ${lastMedia.title}${who}`;
    return;
  }
  const g = lastStatusData && lastStatusData.host && lastStatusData.host.gpu;
  const gpuTxt = g && g.tempC != null
    ? `${shortGpuName(g.name, false)} ${g.tempC}°C`
    : t('hostOnline');
  txtEl.textContent = `✨ ${gpuTxt} · ${t('noUnread')}`;
}

function moveStandbyZone() {
  sbZoneIdx = (sbZoneIdx + 1) % SB_ZONES.length;
  const [vw, vh] = SB_ZONES[sbZoneIdx];
  $('sbStage').style.transform = `translate3d(${vw}vw, ${vh}vh, 0)`;
}

function enterStandby() {
  if (standbyActive) return;
  closeDrawer();
  standbyActive = true;
  clearTimeout(idleTimer);
  updateStandbyPill();
  sbZoneIdx = 0;
  $('sbStage').style.transform = 'translate3d(0, 0, 0)';
  $('standbyOverlay').classList.add('active');
  clearInterval(sbDriftTimer);
  sbDriftTimer = setInterval(moveStandbyZone, 90 * 1000);
  scheduleNextPoll(false);
}

function exitStandby(evt) {
  if (evt) { evt.preventDefault(); evt.stopPropagation(); }
  if (!standbyActive) return;
  standbyActive = false;
  lastWakeTs = Date.now();
  $('standbyOverlay').classList.remove('active');
  clearInterval(sbDriftTimer);
  sbDriftTimer = null;
  resetIdleTimer();
  updateClock(true);
  scheduleNextPoll(true);
}

function resetIdleTimer() {
  clearTimeout(idleTimer);
  if (!autoStandby || standbyActive) return;
  idleTimer = setTimeout(() => {
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT' || drawerOpen) {
      resetIdleTimer();
      return;
    }
    enterStandby();
  }, IDLE_TIMEOUT_MS);
}

['pointerdown', 'touchstart', 'keydown', 'wheel'].forEach(ev => {
  window.addEventListener(ev, () => {
    if (!standbyActive) resetIdleTimer();
  }, { passive: true });
});

// ==================== 正在播放媒体 & 专辑封面渲染 ====================
function fmtMediaSec(s) {
  s = Math.max(0, Math.floor(Number(s) || 0));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
}

function tickMediaProgress() {
  const m = lastMedia;
  if (!m || !m.active || !m.endSec || m.endSec <= 0) {
    setBarProgress('npProgFill', 0);
    setBarProgress('detMediaProg', 0);
    setBarProgress('hmProgFill', 0);
    $('npTime').textContent = '';
    $('detMediaPos').textContent = '00:00';
    $('detMediaEnd').textContent = '00:00';
    $('hmPos').textContent = '00:00';
    $('hmEnd').textContent = '00:00';
    return;
  }
  let cur = Number(m.posSec || 0);
  if (m.playing && m.sampledAt) {
    const delta = Math.max(0, (Date.now() - m.sampledAt) / 1000);
    cur = (cur + delta) % m.endSec;
    if (!IS_DEMO) cur = Math.min(m.endSec, Number(m.posSec || 0) + delta);
  }
  const pct = Math.min(100, Math.max(0, (cur / m.endSec) * 100));
  setBarProgress('npProgFill', pct);
  setBarProgress('detMediaProg', pct);
  setBarProgress('hmProgFill', pct);
  const curStr = fmtMediaSec(cur);
  const endStr = fmtMediaSec(m.endSec);
  $('npTime').textContent = `${curStr} / ${endStr}`;
  $('detMediaPos').textContent = curStr;
  $('detMediaEnd').textContent = endStr;
  $('hmPos').textContent = curStr;
  $('hmEnd').textContent = endStr;
}

function renderMedia(m) {
  lastMedia = m || null;
  const isPlaying = !!(m && m.active && m.playing);
  const playStateKey = isPlaying ? '1' : '0';
  const playHtml = uiIcon(isPlaying ? 'pause' : 'play');
  ['npPlayIco', 'detMediaPlayIco', 'hmPlayIco'].forEach(id => {
    const node = $(id);
    if (node && node.dataset.state !== playStateKey) {
      node.dataset.state = playStateKey;
      node.innerHTML = playHtml;
    }
  });
  $('npCoverBtn').classList.toggle('playing', !!(m && m.playing));
  $('hmCoverBox').classList.toggle('playing', !!(m && m.playing));
  if ($('hmVinylStage')) $('hmVinylStage').classList.toggle('playing', !!(m && m.active && m.playing));
  const eqParent = $('hmEqBars') && $('hmEqBars').parentElement;
  if (eqParent) eqParent.classList.toggle('playing', !!(m && m.active && m.playing));

  if (!m || !m.active || (!m.title && !m.artist)) {
    $('npTitle').textContent = t('mediaNoneShort');
    $('npArtist').textContent = t('mediaSubHint');
    $('detMediaApp').textContent = t('mediaNoneShort');
    $('detMediaTitle').textContent = t('mediaNone');
    $('detMediaArtist').textContent = t('mediaHint');
    $('detMediaAlbum').textContent = '';
    $('hmSource').textContent = t('mediaWaiting');
    $('hmTitle').textContent = t('mediaNone');
    $('hmArtist').textContent = t('mediaHint');
    $('hmAlbum').textContent = '';
    ['npCoverImg', 'detMediaCover', 'hmCoverImg'].forEach(id => $(id).classList.remove('show'));
    ['npCoverPh', 'detMediaPh', 'hmCoverPh'].forEach(id => $(id).style.display = '');
    $('npAmbient').classList.remove('show');
    $('hmBg').classList.remove('show');
    loadedCoverVer = -1;
    tickMediaProgress();
    return;
  }

  $('npTitle').textContent = m.title || t('unknownTrack');
  $('npArtist').textContent = m.artist || m.album || m.app || t('playing');

  const srcLabel = (m.app || 'Media') + ' · ' + (m.playing ? t('playing') : t('paused'));
  $('detMediaApp').textContent = srcLabel;
  $('detMediaTitle').textContent = m.title || t('unknownTrack');
  $('detMediaArtist').textContent = m.artist || t('unknownArtist');
  $('detMediaAlbum').textContent = m.album ? (t('albumPrefix') + m.album) : '';

  $('hmSource').textContent = srcLabel;
  $('hmTitle').textContent = m.title || t('unknownTrack');
  $('hmArtist').textContent = m.artist || t('unknownArtist');
  $('hmAlbum').textContent = m.album ? (t('albumDot') + m.album) : '';

  const hasMediaCover = !!(m.coverDataUrl || (m.hasCover && m.coverVer));
  if (hasMediaCover) {
    const wantKey = m.coverDataUrl
      ? ('data:' + (m.coverVer != null ? m.coverVer : m.coverDataUrl.length))
      : `${m.coverVer}|${authTokenRevision}`;
    if (wantKey !== loadedCoverVer) {
      loadedCoverVer = wantKey;
      const reqKey = wantKey;
      resolveMediaCoverUrl(m, (resolvedUrl) => {
        if (reqKey !== loadedCoverVer) return;
        if (!resolvedUrl) {
          // 拉取失败时必须复位 loadedCoverVer，避免同曲后续轮询永久锁死占位符（冷却退避由 resolveMediaCoverUrl 控制）
          loadedCoverVer = -1;
          ['npCoverImg', 'detMediaCover', 'hmCoverImg'].forEach(id => $(id).classList.remove('show'));
          ['npCoverPh', 'detMediaPh', 'hmCoverPh'].forEach(id => $(id).style.display = '');
          if ($('hmVinylLabel')) $('hmVinylLabel').style.backgroundImage = '';
          $('npAmbient').classList.remove('show');
          $('hmBg').classList.remove('show');
          return;
        }
        $('npCoverImg').src = resolvedUrl;
        $('detMediaCover').src = resolvedUrl;
        $('hmCoverImg').src = resolvedUrl;
        if ($('hmVinylLabel')) $('hmVinylLabel').style.backgroundImage = `url("${resolvedUrl}")`;
        ['npCoverImg', 'detMediaCover', 'hmCoverImg'].forEach(id => $(id).classList.add('show'));
        ['npCoverPh', 'detMediaPh', 'hmCoverPh'].forEach(id => $(id).style.display = 'none');
        buildAmbientCoverWash(resolvedUrl, (ambientUrl) => {
          if (reqKey !== loadedCoverVer) return;
          if (ambientUrl) {
            const cssBg = `url("${ambientUrl}")`;
            $('npAmbient').style.backgroundImage = cssBg;
            $('hmBg').style.backgroundImage = cssBg;
            $('npAmbient').classList.add('show');
            $('hmBg').classList.add('show');
          } else {
            $('npAmbient').classList.remove('show');
            $('hmBg').classList.remove('show');
          }
        });
      });
    }
  } else {
    loadedCoverVer = -1;
    revokeCoverBlob();
    ['npCoverImg', 'detMediaCover', 'hmCoverImg'].forEach(id => $(id).classList.remove('show'));
    ['npCoverPh', 'detMediaPh', 'hmCoverPh'].forEach(id => $(id).style.display = '');
    if ($('hmVinylLabel')) $('hmVinylLabel').style.backgroundImage = '';
    $('npAmbient').classList.remove('show');
    $('hmBg').classList.remove('show');
  }
  tickMediaProgress();
}

// ==================== 番茄钟 ====================
let pomoTotal = 25 * 60;
let pomoSec = 25 * 60;
let pomoTimer = null;

function renderPomo() {
  const mm = String(Math.floor(pomoSec / 60)).padStart(2, '0');
  const ss = String(pomoSec % 60).padStart(2, '0');
  const txt = mm + ':' + ss;
  $('pomoTime').textContent = txt;
  const pct = pomoTotal > 0 ? Math.min(100, Math.max(0, ((pomoTotal - pomoSec) / pomoTotal) * 100)) : 0;
  setBarProgress('pomoFill', pct);
  const liveTag = $('pomoLiveTag');
  liveTag.textContent = txt;
  liveTag.classList.toggle('show', !!pomoTimer || (pomoSec > 0 && pomoSec < pomoTotal));
  if (standbyActive) updateStandbyPill();
}

function setPomoPreset(mins) {
  if (pomoTimer) { clearInterval(pomoTimer); pomoTimer = null; }
  pomoTotal = mins * 60;
  pomoSec = pomoTotal;
  $('pomoToggle').textContent = t('pomoStart');
  renderPomo();
  showToast(activeLang === 'en' ? `Pomodoro set to ${mins} min` : `番茄钟已设为 ${mins} 分钟`);
}

function togglePomo() {
  if (pomoTimer) {
    clearInterval(pomoTimer);
    pomoTimer = null;
    $('pomoToggle').textContent = t('pomoResume');
  } else {
    $('pomoToggle').textContent = t('pomoPause');
    pomoTimer = setInterval(() => {
      if (pomoSec > 0) {
        pomoSec--;
        renderPomo();
      } else {
        clearInterval(pomoTimer);
        pomoTimer = null;
        $('pomoToggle').textContent = t('pomoStart');
        playChime();
        showToast(activeLang === 'en' ? '🍅 Focus session complete! Time for a break.' : '🍅 专注时间到！起来活动一下吧');
      }
    }, 1000);
  }
  renderPomo();
}

function resetPomo() {
  if (pomoTimer) { clearInterval(pomoTimer); pomoTimer = null; }
  pomoSec = pomoTotal;
  $('pomoToggle').textContent = t('pomoStart');
  renderPomo();
}

// ==================== 天气切换 ====================
function translateWeatherText(txt) {
  if (activeLang !== 'en') return txt || '多云';
  return WEATHER_EN_MAP[txt] || txt || 'Cloudy';
}

function renderWeather(w) {
  if (!w) return;
  const condTxt = translateWeatherText(w.text);
  $('wIcon').textContent = w.icon || '⛅';
  $('wTemp').textContent = w.tempC + '°';
  $('wCond').textContent = condTxt;
  $('wCity').textContent = (w.city || t('autoLocate'));
  const parts = [];
  if (w.feelsC != null) parts.push(`${t('feelsLike')} ${w.feelsC}°`);
  if (w.lowC != null && w.highC != null) parts.push(`${w.lowC}°~${w.highC}°`);
  if (w.rainProb != null && w.rainProb >= 30) parts.push(`${t('rainProb')} ${w.rainProb}%`);
  else if (w.humidity != null) parts.push(`${t('humidity')} ${w.humidity}%`);
  const detailTxt = parts.join(' · ');
  $('wDetail').textContent = detailTxt;

  if ($('analogWIcon')) $('analogWIcon').textContent = w.icon || '⛅';
  if ($('analogWTemp')) $('analogWTemp').textContent = w.tempC + '°';
  if ($('analogWCond')) $('analogWCond').textContent = condTxt;
  if ($('analogWCity')) $('analogWCity').textContent = (w.city || t('autoLocate'));
  if ($('analogWDetail')) $('analogWDetail').textContent = detailTxt;

  const briefW = `${w.icon || '⛅'} ${w.tempC}° ${condTxt} · ${w.city || ''}`;
  $('sbWeather').textContent = briefW;
  $('hmWeather').textContent = briefW;
  $('curWeatherDesc').textContent = `${w.city} (${w.auto ? t('autoLocate') : t('manualCity')}) · ${w.tempC}°C ${condTxt}`;
}

async function applyCustomCity() {
  const city = $('cityInput').value.trim();
  if (!city) return showToast(activeLang === 'en' ? 'Enter a city name' : '请输入城市名');
  await sendCityUpdate({ city });
}
async function quickCity(city) {
  $('cityInput').value = city;
  await sendCityUpdate({ city });
}
async function setWeatherAuto() {
  $('cityInput').value = '';
  await sendCityUpdate({ auto: true });
}
async function sendCityUpdate(payload) {
  if (IS_DEMO) {
    demoWeather.city = payload.auto ? (activeLang === 'en' ? 'Tokyo' : '上海') : payload.city;
    demoWeather.auto = !!payload.auto;
    renderWeather(demoWeather);
    showToast(activeLang === 'en' ? `Weather city: ${demoWeather.city}` : `天气城市已切换为 ${demoWeather.city}`);
    return;
  }
  try {
    showToast(activeLang === 'en' ? 'Updating weather...' : '正在更新天气...');
    const res = await apiFetch('./api/weather/city', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const d = await res.json();
    showToast(d.msg || (d.ok ? 'OK' : 'Failed'));
    if (d.weather) renderWeather(d.weather);
  } catch (_) { showToast(activeLang === 'en' ? 'Request failed' : '请求失败'); }
}

// ==================== 硬件与状态渲染 ====================
function fmtUptime(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (activeLang === 'en') return d > 0 ? `${t('uptimePrefix')}${d}d ${h}h` : `${t('uptimePrefix')}${h}h ${m}m`;
  return d > 0 ? `${t('uptimePrefix')}${d}天${h}时` : `${t('uptimePrefix')}${h}时${m}分`;
}

function setTileLevel(tileEl, valEl, barEl, level, baseBarCls) {
  tileEl.classList.remove('warn', 'hot');
  valEl.classList.remove('warn', 'hot');
  if (level === 'hot') {
    tileEl.classList.add('hot');
    valEl.classList.add('hot');
    barEl.className = 'bar-fill hot';
  } else if (level === 'warn') {
    tileEl.classList.add('warn');
    valEl.classList.add('warn');
    barEl.className = 'bar-fill warn';
  } else {
    barEl.className = 'bar-fill ' + (baseBarCls || '');
  }
}

function renderSpark(arr) {
  if (!arr || arr.length < 2) return;
  const w = 280, h = 32;
  const step = w / (arr.length - 1);
  const pts = arr.map((v, i) => `${(i * step).toFixed(1)},${(h - (v / 100) * (h - 4) + 1).toFixed(1)}`).join(' ');
  $('detCpuLine').setAttribute('points', pts);
}

function fmtNetSpeed(bps) {
  const n = Math.max(0, Number(bps) || 0);
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB/s';
  if (n >= 1024) return Math.round(n / 1024) + ' KB/s';
  return n + ' B/s';
}

function renderNetSpark(arr) {
  const line = $('detNetLine');
  if (!line || !arr || arr.length < 2) return;
  const maxV = Math.max(1024 * 64, ...arr);
  const w = 280, h = 32;
  const step = w / (arr.length - 1);
  const pts = arr.map((v, i) => `${(i * step).toFixed(1)},${(h - Math.min(1, v / maxV) * (h - 4) + 1).toFixed(1)}`).join(' ');
  line.setAttribute('points', pts);
}

function renderStatusPayload(d) {
  lastStatusData = d;
  if (d.uiConfig) applyUiConfig(d.uiConfig, false);
  applyUiConfigVisibility();

  if ($('authStatusDesc')) {
    $('authStatusDesc').textContent = d.authRequired ? t('authOn') : t('authOff');
  }
  if ($('btnEnableAutoToken')) {
    $('btnEnableAutoToken').style.display = (!d.authRequired && !IS_DEMO) ? '' : 'none';
  }
  $('connDot').classList.remove('offline');

  $('pillSd').classList.toggle('on', !!d.services.spacedesk);
  $('pillSun').classList.toggle('on', !!d.services.sunshine);
  $('pillRdp').classList.toggle('on', !!d.services.rdp);

  $('btnSpacedesk').classList.toggle('on', !!d.services.spacedesk);
  $('sdSub').textContent = d.services.spacedesk ? t('sdRunning') : t('sdStopped');
  $('detUptime').textContent = fmtUptime(d.host.uptimeSec || 0);

  if (d.weather) renderWeather(d.weather);
  renderMedia(d.media);

  // CPU
  const cpuPct = d.host.cpuPercent || 0;
  const cpuName = (d.host.cpuModel || 'CPU').replace(/\(R\)|\(TM\)|CPU|Processor|8-Core/gi, '').trim().slice(0, 22);
  $('cpuVal').textContent = cpuPct + '%';
  setBarProgress('cpuBar', cpuPct);
  $('cpuSub').textContent = cpuName.replace(/^AMD\s+/i, '');
  setTileLevel($('tileCpu'), $('cpuVal'), $('cpuBar'), cpuPct >= 85 ? 'hot' : cpuPct >= 70 ? 'warn' : '', '');
  $('detCpuName').textContent = `${cpuName} (${d.host.cpuCores} ${t('threadsUnit')})`;
  $('detCpuVal').textContent = cpuPct + '%';
  setBarProgress('detCpuBar', cpuPct);
  renderSpark(d.host.cpuHistory);

  // 实时网络吞吐
  const net = d.host.net || { rxBps: 0, txBps: 0, history: [] };
  if ($('detNetVal')) {
    $('detNetVal').textContent = `↓ ${fmtNetSpeed(net.rxBps)} · ↑ ${fmtNetSpeed(net.txBps)}`;
  }
  renderNetSpark(net.history);

  // GPU（NVIDIA 完整传感器 / AMD & Intel 优雅降级 / 无显卡自动切实时网速）
  if (d.host.gpu) {
    const g = d.host.gpu;
    $('gpuLabel').textContent = shortGpuName(g.name, true);
    if (!g.fallback && g.tempC != null) {
      $('gpuTemp').textContent = g.tempC + '°';
      setBarProgress('gpuBar', g.utilPercent || 0);
      $('gpuSub').textContent = `${g.utilPercent || 0}% · ${g.memUsedGB}G`;
      const gLvl = (g.tempC >= 78 || g.utilPercent >= 92) ? 'hot' : (g.tempC >= 66 || g.utilPercent >= 75) ? 'warn' : '';
      setTileLevel($('tileGpu'), $('gpuTemp'), $('gpuBar'), gLvl, 'gpu');

      $('detGpuName').textContent = g.name;
      $('detGpuVal').textContent = `${g.utilPercent}% · ${g.tempC}°C`;
      setBarProgress('detGpuBar', g.utilPercent || 0);
      $('detGpuMeta').innerHTML = `<span>${escHtml(t('tempLabel'))} ${escHtml(g.tempC)}°C</span><span>${escHtml(t('vramLabel'))} ${escHtml(g.memUsedGB)}/${escHtml(g.memTotalGB)} GB (${escHtml(g.memPercent)}%)</span><span>${escHtml(t('powerLabel'))} ${escHtml(g.powerW)} W</span>`;
    } else {
      const pct = g.utilPercent != null ? g.utilPercent : 0;
      $('gpuTemp').textContent = g.utilPercent != null ? (g.utilPercent + '%') : (g.memTotalGB ? (g.memTotalGB + 'G') : (g.vendor || 'GPU'));
      setBarProgress('gpuBar', pct);
      $('gpuSub').textContent = g.memTotalGB ? `${t('vramLabel')} ${g.memTotalGB}G` : t('gpuNoSensor');
      setTileLevel($('tileGpu'), $('gpuTemp'), $('gpuBar'), pct >= 90 ? 'hot' : pct >= 75 ? 'warn' : '', 'gpu');

      $('detGpuName').textContent = g.name;
      $('detGpuVal').textContent = g.utilPercent != null ? `${t('loadLabel')} ${g.utilPercent}%` : (g.vendor || 'GPU');
      setBarProgress('detGpuBar', pct);
      $('detGpuMeta').innerHTML = `<span>${escHtml(g.vendor || 'GPU')}</span><span>${g.memTotalGB ? `${escHtml(t('vramLabel'))} ${escHtml(g.memTotalGB)} GB` : escHtml(t('gpuNoSensor'))}</span>`;
    }
  } else {
    // 无独立 GPU 信息时自动复用第 2 格展示实时网络速率，避免出现空死卡片
    const totalNet = (net.rxBps || 0) + (net.txBps || 0);
    const netPct = Math.min(100, Math.round((totalNet / (20 * 1024 * 1024)) * 100));
    $('gpuLabel').textContent = t('netTileLabel');
    $('gpuTemp').textContent = fmtNetSpeed(net.rxBps).replace('/s', '');
    setBarProgress('gpuBar', netPct);
    $('gpuSub').textContent = `↑ ${fmtNetSpeed(net.txBps)}`;
    setTileLevel($('tileGpu'), $('gpuTemp'), $('gpuBar'), '', 'gpu');
  }

  // RAM
  const ramPct = d.host.memPercent || 0;
  $('ramVal').textContent = ramPct + '%';
  setBarProgress('ramBar', ramPct);
  $('ramSub').textContent = `${d.host.memUsedGB}/${d.host.memTotalGB}G`;
  setTileLevel($('tileRam'), $('ramVal'), $('ramBar'), ramPct >= 90 ? 'hot' : ramPct >= 80 ? 'warn' : '', 'ram');
  $('detRamVal').textContent = `${ramPct}% · ${d.host.memUsedGB} / ${d.host.memTotalGB} GB (${t('freeOf')} ${d.host.memFreeGB} GB)`;
  setBarProgress('detRamBar', ramPct);

  // Disks（自动适配系统盘/任意盘符）
  if (d.host.disks && d.host.disks.length) {
    const prefDrive = (uiCfg.primaryDrive && uiCfg.primaryDrive !== 'auto') ? uiCfg.primaryDrive : (d.host.systemDrive || 'C:');
    const mainDisk = d.host.disks.find(x => x.drive === prefDrive) || d.host.disks[0];
    const driveLetter = mainDisk.drive.replace(':', '');
    $('diskLabel').textContent = activeLang === 'en' ? `${driveLetter}:` : `${driveLetter}${t('diskSuffix')}`;
    $('diskVal').textContent = (mainDisk.freeGB >= 100 ? Math.round(mainDisk.freeGB) : mainDisk.freeGB) + 'G';
    setBarProgress('diskBar', mainDisk.percent);
    $('diskSub').textContent = `${t('usedPct')} ${mainDisk.percent}%`;
    const warnGB = Number(uiCfg.diskWarnGB || 25);
    const hotGB = Number(uiCfg.diskHotGB || 12);
    const diskLvl = (dk) => (dk.freeGB < hotGB || dk.percent >= 96) ? 'hot' : (dk.freeGB < warnGB || dk.percent >= 92) ? 'warn' : '';
    setTileLevel($('tileDisk'), $('diskVal'), $('diskBar'), diskLvl(mainDisk), '');

    $('detDiskList').innerHTML = d.host.disks.map(dk => {
      const cls = diskLvl(dk);
      const dkPct = Math.min(100, Math.max(0, Number(dk.percent) || 0));
      return `<div>
        <div style="display:flex;justify-content:space-between;margin-bottom:0.1875rem;">
          <strong>${escHtml(dk.drive)}</strong>
          <span>${escHtml(t('freeOf'))} ${escHtml(dk.freeGB)} GB / ${escHtml(t('totalOf'))} ${escHtml(dk.totalGB)} GB (${escHtml(dk.percent)}%)</span>
        </div>
        <div class="bar-track"><div class="bar-fill ${cls}" style="transform:scaleX(${(dkPct / 100).toFixed(4)});opacity:${dkPct > 0.15 ? 1 : 0}"></div></div>
      </div>`;
    }).join('');
  }

  // Tailscale
  const ignoreSet = new Set((uiCfg.ignorePeers || []).map(x => x.toLowerCase()));
  const items = [];
  if (d.tailscale && d.tailscale.self) items.push({ ...d.tailscale.self, isSelf: true });
  for (const p of ((d.tailscale && d.tailscale.peers) || [])) {
    if (ignoreSet.has(String(p.name || '').toLowerCase())) continue;
    items.push(p);
  }
  const onlineCnt = items.filter(x => x.online).length;
  $('tsBriefTxt').textContent = `${t('devLabel')} ${onlineCnt}/${items.length}`;
  $('tsMiniDots').innerHTML = items.slice(0, 5).map(x => `<span class="ts-mini-dot ${x.online ? 'on' : ''}"></span>`).join('');
  $('devListModal').innerHTML = items.length ? items.map(dev => {
    const tagCls = dev.isSelf ? 'self' : !dev.online ? '' : dev.direct ? 'direct' : 'relay';
    return `<div class="dev-item">
      <div class="dev-left">
        <span class="dev-dot ${dev.online ? 'on' : ''}"></span>
        <div>
          <div class="dev-name">${escHtml(dev.name)}</div>
          <div class="dev-ip">${escHtml(dev.ip)}</div>
        </div>
      </div>
      <span class="dev-tag ${tagCls}">${escHtml(dev.mode)}</span>
    </div>`;
  }).join('') : `<div class="dev-item"><span class="dev-name">Tailscale not detected</span></div>`;

  if (Array.isArray(d.widgets)) renderCustomWidgets(d.widgets);
  if (typeof renderExtensionsHub === 'function') renderExtensionsHub(d);
  if (standbyActive) updateStandbyPill();
  if (typeof window.onCoreStatusUpdate === 'function') window.onCoreStatusUpdate(d);
}

async function pollStatus() {
  if (IS_DEMO) {
    renderStatusPayload(buildDemoStatus());
    return;
  }
  try {
    const res = await apiFetch('./api/status');
    if (res.status === 401) {
      // 诚实状态：服务在线，仅等待配对口令，绝不谎报为“主机离线”
      consecutivePollFails = 0;
      $('connDot').classList.remove('offline');
      $('connDot').classList.add('auth-locked');
      $('connDot').title = activeLang === 'en' ? 'Online · Token pairing required' : '服务在线 · 需扫码配对或填写访问口令';
      document.body.classList.remove('host-offline');
      return;
    }
    if (res.status === 503) {
      let errBody = null;
      try { errBody = await res.json(); } catch (_) {}
      if (errBody && errBody.failClosed) {
        consecutivePollFails = 0;
        $('connDot').classList.remove('offline');
        $('connDot').classList.add('auth-locked');
        $('connDot').title = activeLang === 'en' ? 'Auth token file error (Fail-Closed)' : '口令文件异常，服务已保护性熔断';
        document.body.classList.remove('host-offline');
        const now = Date.now();
        if (now - lastFailClosedToastAt > 20000) {
          lastFailClosedToastAt = now;
          showToast(errBody.msg || (activeLang === 'en' ? '⚠️ Auth token file unreadable (Fail-Closed)' : '⚠️ 口令文件异常不可读，服务已进入保护模式，请检查 data/auth-token'));
        }
        return;
      }
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    $('connDot').classList.remove('auth-locked', 'offline');
    $('connDot').title = '';
    // 仅当服务端在运行期间发生了真实版本升级时才平滑刷新一次，消除静态常量不一致造成的首屏二次刷新
    if (d.appVersion) {
      if (loadedServerVersion === null) {
        loadedServerVersion = d.appVersion;
      } else if (d.appVersion !== loadedServerVersion) {
        const rk = 'deskhub_reload_ver_' + d.appVersion;
        loadedServerVersion = d.appVersion;
        try {
          if (!sessionStorage.getItem(rk)) {
            sessionStorage.setItem(rk, '1');
            location.reload();
            return;
          }
        } catch (_) {}
      }
    }
    if (consecutivePollFails >= 4) {
      document.body.classList.remove('host-offline');
      showToast(activeLang === 'en' ? '🟢 Host reconnected' : '🟢 主机已重新上线');
    }
    consecutivePollFails = 0;
    renderStatusPayload(d);

    if (d.notifyMeta) {
      $('notifyCnt').textContent = d.notifyMeta.count || 0;
      if (!notifyInitDone) {
        notifyInitDone = true;
        lastSeenNotifyId = d.notifyMeta.latestId || '';
      } else if (d.notifyMeta.latestId && d.notifyMeta.latestId !== lastSeenNotifyId) {
        lastSeenNotifyId = d.notifyMeta.latestId;
        await fetchNotifications();
        if (d.notifyMeta.latest) {
          if (drawerOpen && activeDrawerTab === 'notify') {
            markAllNotifiesRead();
          } else {
            showNotifyBanner(d.notifyMeta.latest);
          }
          playChime();
        }
      }
    }
  } catch (_) {
    consecutivePollFails++;
    $('connDot').classList.add('offline');
    if (consecutivePollFails >= 4) {
      document.body.classList.add('host-offline');
    }
  }
}


// ==================== 平板原生触控手势 + 桌面键盘快捷键 ====================
(function initGesturesAndKeys() {
  // 1. 屏幕右边缘向左滑动拉出通知抽屉；抽屉内向右滑动关闭；沉浸音乐舞台左右滑切歌
  let tx0 = null, ty0 = null, gestureMode = '';
  document.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length !== 1) { tx0 = null; return; }
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') { tx0 = null; return; }
    const t0 = e.touches[0];
    tx0 = t0.clientX;
    ty0 = t0.clientY;
    const anyModal = !!document.querySelector('.modal-backdrop.open');
    if (anyModal || standbyActive) { gestureMode = ''; return; }
    if (drawerOpen) {
      gestureMode = 'drawer-close';
    } else if (tx0 >= (window.innerWidth || 960) - 44) {
      gestureMode = 'edge-open';
    } else if (immersiveMode && e.target && e.target.closest && e.target.closest('#heroStage')) {
      gestureMode = 'music-swipe';
    } else {
      gestureMode = '';
    }
  }, { passive: true });

  document.addEventListener('touchend', (e) => {
    if (tx0 === null || !gestureMode || !e.changedTouches || !e.changedTouches.length) {
      tx0 = null; gestureMode = ''; return;
    }
    const t1 = e.changedTouches[0];
    const dx = t1.clientX - tx0;
    const dy = t1.clientY - ty0;
    const mode = gestureMode;
    tx0 = null; gestureMode = '';
    if (mode === 'music-swipe') {
      if (dy > 84 && Math.abs(dx) < 56) {
        setImmersive(false, false);
        return;
      }
      if (Math.abs(dy) <= 56 && Math.abs(dx) > 64) {
        doAction(dx < 0 ? 'media-next' : 'media-prev');
      }
      return;
    }
    if (Math.abs(dy) > 56) return;
    if (mode === 'edge-open' && dx < -46) {
      openDrawer('notify');
    } else if (mode === 'drawer-close' && dx > 62) {
      closeDrawer();
    }
  }, { passive: true });

  // 2. 桌面副屏 / 键盘快捷键
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'Escape') {
      const openM = document.querySelector('.modal-backdrop.open');
      if (openM) { openM.classList.remove('open'); return; }
      if (drawerOpen) { closeDrawer(); return; }
      if (standbyActive) { exitStandby(); return; }
      if (immersiveMode) { setImmersive(false, false); return; }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space') { e.preventDefault(); doAction('media-playpause'); }
    else if (e.key === 'm' || e.key === 'M') toggleImmersive();
    else if (e.key === 'c' || e.key === 'C') cycleClockFace();
    else if (e.key === 'n' || e.key === 'N') toggleNight();
    else if (e.key === 's' || e.key === 'S') { standbyActive ? exitStandby() : enterStandby(); }
    else if (e.key === 'f' || e.key === 'F') toggleFs();
    else if (immersiveMode && e.key === 'ArrowRight') doAction('media-next');
    else if (immersiveMode && e.key === 'ArrowLeft') doAction('media-prev');
  });
})();

// ==================== 启动初始化 ====================
initAnalogDialTicks();
applyTheme(uiCfg.theme || 'ocean');
applyClockFace(uiCfg.clockFace || 'minimal');
applyI18nDOM();
setImmersive(immersiveMode, true);
nightInitDone = true;
syncNightSettingsUI();
if (IS_DEMO) {
  initDemoData();
} else {
  applyAutoNightCheck(new Date().getHours());
}
updateClock(true);
setInterval(() => updateClock(false), 1000);
resetIdleTimer();
requestWakeLock(false);
// 自适应省电轮询：正常亮屏 2.5s · 屏保 15s · 主机休眠/离线 30s · 页面不可见暂停 0 唤醒
let pollTimer = null;
function getAdaptivePollMs() {
  if (IS_DEMO) return standbyActive ? 15000 : 2500;
  if (consecutivePollFails >= 4) return 30000;
  if (standbyActive) return 15000;
  return 2500;
}
function scheduleNextPoll(immediate) {
  clearTimeout(pollTimer);
  pollTimer = null;
  if (document.visibilityState === 'hidden') return;
  if (immediate) {
    pollStatus().finally(() => scheduleNextPoll(false));
  } else {
    pollTimer = setTimeout(() => {
      pollStatus().finally(() => scheduleNextPoll(false));
    }, getAdaptivePollMs());
  }
}

let hubSse = null;
let hubSseRetryTimer = null;

function stopHubSse() {
  clearTimeout(hubSseRetryTimer);
  hubSseRetryTimer = null;
  if (hubSse) {
    try { hubSse.close(); } catch (_) {}
    hubSse = null;
  }
}

function startHubSse() {
  if (IS_DEMO || typeof window.openDeskSse !== 'function' || document.visibilityState === 'hidden') return;
  // Desk Core 壳由 core-addon.js 维护独立的 /api/voice/stream SSE 通道
  if (typeof window.onCoreStatusUpdate === 'function') return;
  stopHubSse();
  try {
    hubSse = window.openDeskSse('./api/stream', {
      token: localAuthToken,
      onEvent(evName, rawData) {
        if (evName === 'media') {
          try {
            const m = JSON.parse(rawData || '{}');
            if (m && typeof m.active === 'boolean') renderMedia(m);
          } catch (_) {}
        } else if (evName === 'notify') {
          try {
            const meta = JSON.parse(rawData || '{}');
            if (meta && meta.latestId && meta.latestId !== lastSeenNotifyId) {
              lastSeenNotifyId = meta.latestId;
              fetchNotifications();
              if (meta.latest) {
                if (drawerOpen && activeDrawerTab === 'notify') markAllNotifiesRead();
                else showNotifyBanner(meta.latest);
                playChime();
              }
            } else if (meta && meta.count === 0) {
              fetchNotifications();
            }
          } catch (_) {}
        } else if (evName === 'config') {
          try {
            const d = JSON.parse(rawData || '{}');
            if (d && d.uiConfig) applyUiConfig(d.uiConfig, false);
          } catch (_) {}
        }
      },
      onError() {
        stopHubSse();
        if (document.visibilityState !== 'hidden') {
          hubSseRetryTimer = setTimeout(startHubSse, 5000);
        }
      }
    });
  } catch (_) {}
}

loadNote();
fetchNotifications();
scheduleNextPoll(true);
setTimeout(startHubSse, 0);

