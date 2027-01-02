// =========================================================================
// Desk Core / Desk Hub · 零后端交互演示模式 (?demo=1 / GitHub Pages) (public/js/demo-mode.js)
// =========================================================================

'use strict';

// ==================== 零后端交互演示模式 (?demo=1) ====================
function makeDemoCoverSvg(c1, c2, c3, label) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${c1}"/><stop offset="52%" stop-color="${c2}"/><stop offset="100%" stop-color="${c3}"/>
      </linearGradient>
      <radialGradient id="s" cx="35%" cy="28%" r="65%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.38"/><stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="400" height="400" fill="url(#g)"/>
    <circle cx="200" cy="200" r="134" fill="rgba(7,12,24,0.45)" stroke="rgba(255,255,255,0.28)" stroke-width="3"/>
    <circle cx="200" cy="200" r="96" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="2"/>
    <circle cx="200" cy="200" r="62" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="2"/>
    <circle cx="200" cy="200" r="34" fill="url(#g)" stroke="rgba(255,255,255,0.6)" stroke-width="3"/>
    <circle cx="200" cy="200" r="10" fill="#070c17"/>
    <rect width="400" height="400" fill="url(#s)"/>
    <text x="200" y="368" text-anchor="middle" fill="rgba(255,255,255,0.82)" font-family="sans-serif" font-size="22" font-weight="700" letter-spacing="4">${label}</text>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

const DEMO_TRACKS = [
  {
    app: 'Spotify', title: 'Midnight Glass · Lo-Fi Sessions', artist: 'Aoi & The Night Shift', album: 'Neon Harbor (2026)',
    endSec: 234, posSec: 92, coverVer: 101, coverDataUrl: makeDemoCoverSvg('#0ea5e9', '#6366f1', '#1e1b4b', 'NEON HARBOR')
  },
  {
    app: '网易云音乐', title: '星尘漫步 · Starlight Drift', artist: 'Sora Quartet', album: 'Desk Reverie EP',
    endSec: 268, posSec: 64, coverVer: 102, coverDataUrl: makeDemoCoverSvg('#14b8a6', '#2563eb', '#312e81', 'STARLIGHT')
  },
  {
    app: 'Apple Music', title: 'Rain on Warm Glass', artist: 'Kaito Studio', album: 'Quiet Hours',
    endSec: 198, posSec: 45, coverVer: 103, coverDataUrl: makeDemoCoverSvg('#ec4899', '#8b5cf6', '#0f172a', 'QUIET HOURS')
  }
];
let demoTrackIdx = 0;
let demoPlaying = true;
let demoTrackOffsetSec = 92;
let demoTrackTickMs = Date.now();
let demoSpacedeskOn = true;
let demoCpuHist = [16, 19, 22, 18, 25, 29, 24, 21, 18, 23, 27, 22, 19, 24, 20, 18, 22, 26];
let demoNetHist = [180000, 420000, 310000, 680000, 520000, 290000, 840000, 1250000, 640000, 390000, 510000, 720000];
let demoWeather = {
  city: '上海', auto: true, tempC: 19, feelsC: 18, humidity: 54,
  windKmh: 11, highC: 22, lowC: 13, rainProb: 15, text: '晴朗', icon: '☀️', isDay: true
};
let demoAlertSeq = 0;

function initDemoData() {
  $('demoPill').classList.add('show');
  if ($('btnDemoNotifyCtrl')) $('btnDemoNotifyCtrl').style.display = '';
  if (!uiCfg.customActions || !uiCfg.customActions.length) {
    uiCfg.customActions = [
      { id: 'demo-lamp', icon: '💡', label: activeLang === 'en' ? 'Desk Lamp' : '书房台灯', sub: 'Home Assistant', type: 'webhook', target: 'http://homeassistant.local:8123/api/webhook/lamp' },
      { id: 'demo-snip', icon: '📸', label: activeLang === 'en' ? 'Screenshot' : '截图工具', sub: 'Win Snip', type: 'key', target: 'snip' }
    ];
    renderCustomActions();
  }
  if (!uiCfg.customWidgets || !uiCfg.customWidgets.length) {
    uiCfg.customWidgets = [
      { id: 'demo-w1', icon: '⭐', label: 'Desk Hub Stars', url: 'https://api.github.com/repos/Sansana50/desk-hub', jsonPath: 'stargazers_count', unit: '★', demoValue: '128' },
      { id: 'demo-w2', icon: '🌿', label: activeLang === 'en' ? 'Room CO₂' : '书房 CO₂', url: 'http://sensor.local/api/co2', jsonPath: 'ppm', unit: 'ppm', demoValue: '462' }
    ];
    renderCustomWidgets();
  }
  const now = Date.now();
  cachedNotifies = [
    {
      id: 'demo-1', source: 'Claude', tag: 'ai', channel: 'Push',
      title: 'Build & Test Suite Passed (100%)',
      body: 'All 42 checks succeeded on main branch. Ready for release v3.5.',
      otp: null, ts: now - 140000
    },
    {
      id: 'demo-2', source: 'SMS', tag: 'phone', channel: 'Push',
      title: '登录安全验证码 849206',
      body: '您的安全验证码为 849206，5 分钟内有效，请勿泄露给他人。',
      otp: '849206', ts: now - 420000
    },
    {
      id: 'demo-3', source: 'Windows', tag: 'sys', channel: 'Windows',
      title: 'Backup completed',
      body: 'Workspace snapshot synced cleanly to D:\\Backups.',
      otp: null, ts: now - 1100000
    }
  ];
  lastReadNotifyTs = now - 300000; // 保留 1 条未读高亮状态便于游客直观看到未读徽标
  if (activeLang === 'en') demoWeather.city = 'Tokyo';
  renderNotifyListFromCache();
  // Demo 模式初始强制明亮展示（不因当地深夜自动变暗，便于随时预览真实视觉效果）
  applyNightState(false);
  manualNightOverridePhase = isInNightWindow(new Date().getHours()) ? 'night' : 'day';
}

function buildDemoStatus() {
  const cpu = Math.max(8, Math.min(68, (demoCpuHist[demoCpuHist.length - 1] || 22) + Math.round((Math.random() - 0.48) * 7)));
  demoCpuHist.push(cpu);
  if (demoCpuHist.length > 24) demoCpuHist.shift();
  const tr = DEMO_TRACKS[demoTrackIdx];
  const nowMs = Date.now();
  if (demoPlaying) {
    demoTrackOffsetSec = (demoTrackOffsetSec + (nowMs - demoTrackTickMs) / 1000) % tr.endSec;
  }
  demoTrackTickMs = nowMs;
  return {
    appVersion: FALLBACK_DEMO_VERSION,
    authRequired: false,
    detected: { tailscale: true, spacedesk: true, sunshine: true, rdp: true, gpuNvidia: true },
    host: {
      hostname: 'WORKSTATION-PC',
      systemDrive: 'C:',
      cpuModel: 'AMD Ryzen 7 7800X3D',
      cpuCores: 16,
      cpuPercent: cpu,
      cpuHistory: demoCpuHist.slice(),
      memTotalGB: 32.0,
      memUsedGB: +(11.4 + (cpu % 7) * 0.1).toFixed(1),
      memFreeGB: +(20.6 - (cpu % 7) * 0.1).toFixed(1),
      memPercent: 36,
      uptimeSec: 184200,
      gpu: {
        name: 'RTX 4070', vendor: 'NVIDIA', fallback: false,
        tempC: 44 + (cpu % 5), utilPercent: 12 + (cpu % 14),
        memUsedGB: 2.4, memTotalGB: 12.0, memPercent: 20, powerW: 24
      },
      net: (() => {
        const rx = Math.round((0.3 + Math.random() * 2.4) * 1024 * 1024);
        const tx = Math.round((0.05 + Math.random() * 0.45) * 1024 * 1024);
        demoNetHist.push(rx + tx);
        if (demoNetHist.length > 24) demoNetHist.shift();
        return { rxBps: rx, txBps: tx, history: demoNetHist.slice() };
      })(),
      disks: [
        { drive: 'C:', isSystem: true, totalGB: 512.0, freeGB: 186.4, usedGB: 325.6, percent: 64 },
        { drive: 'D:', isSystem: false, totalGB: 1024.0, freeGB: 412.8, usedGB: 611.2, percent: 60 }
      ]
    },
    services: { sunshine: true, spacedesk: demoSpacedeskOn, rdp: true, tailscale: true },
    tailscale: {
      self: { name: 'workstation-pc', ip: '100.64.0.10', os: 'windows', online: true, mode: activeLang === 'en' ? 'Host' : '本机' },
      peers: [
        { name: 'desk-tablet', ip: '100.64.0.11', os: 'android', online: true, direct: true, mode: activeLang === 'en' ? 'Direct' : '直连' },
        { name: 'laptop-pro', ip: '100.64.0.12', os: 'windows', online: true, direct: true, mode: activeLang === 'en' ? 'Direct' : '直连' },
        { name: 'phone-5g', ip: '100.64.0.13', os: 'android', online: false, direct: false, mode: activeLang === 'en' ? 'Offline' : '离线' }
      ]
    },
    weather: demoWeather,
    media: {
      active: true, playing: demoPlaying, status: demoPlaying ? 'Playing' : 'Paused',
      app: tr.app, title: tr.title, artist: tr.artist, album: tr.album,
      hasCover: true, coverVer: tr.coverVer, coverDataUrl: tr.coverDataUrl,
      posSec: Math.floor(demoTrackOffsetSec), endSec: tr.endSec, sampledAt: nowMs
    },
    notifyMeta: { count: cachedNotifies.length, latestId: cachedNotifies[0] ? cachedNotifies[0].id : '', latest: cachedNotifies[0] || null }
  };
}

function handleDemoAction(action) {
  if (action === 'media-playpause') {
    const tr = DEMO_TRACKS[demoTrackIdx];
    const nowMs = Date.now();
    if (demoPlaying) demoTrackOffsetSec = (demoTrackOffsetSec + (nowMs - demoTrackTickMs) / 1000) % tr.endSec;
    demoTrackTickMs = nowMs;
    demoPlaying = !demoPlaying;
    showToast(demoPlaying ? '▶ Playing (Demo)' : '❚❚ Paused (Demo)');
  } else if (action === 'media-next') {
    demoTrackIdx = (demoTrackIdx + 1) % DEMO_TRACKS.length;
    demoTrackOffsetSec = DEMO_TRACKS[demoTrackIdx].posSec;
    demoTrackTickMs = Date.now();
    demoPlaying = true;
    showToast('⏭ ' + DEMO_TRACKS[demoTrackIdx].title);
  } else if (action === 'media-prev') {
    demoTrackIdx = (demoTrackIdx - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length;
    demoTrackOffsetSec = DEMO_TRACKS[demoTrackIdx].posSec;
    demoTrackTickMs = Date.now();
    demoPlaying = true;
    showToast('⏮ ' + DEMO_TRACKS[demoTrackIdx].title);
  } else if (action === 'spacedesk-toggle') {
    demoSpacedeskOn = !demoSpacedeskOn;
    showToast(demoSpacedeskOn ? 'Spacedesk ON (Demo)' : 'Spacedesk OFF (Demo)');
  } else if (action === 'refresh-all') {
    showToast(activeLang === 'en' ? 'Demo telemetry refreshed' : '已刷新演示数据');
  } else {
    showToast(`Demo action: ${action}`);
  }
  renderStatusPayload(buildDemoStatus());
}

function triggerDemoNotification() {
  demoAlertSeq++;
  const otp = String(100000 + Math.floor(Math.random() * 899999));
  const samples = [
    {
      source: 'Claude', tag: 'ai',
      title: activeLang === 'en' ? 'Deployment Finished · Production v3.5' : 'AI 助手任务完成 · Desk Hub v3.5 已就绪',
      body: activeLang === 'en' ? `Verification code ${otp} · Tap banner or swipe up to dismiss.` : `构建与实机测试全部通过，验证码 ${otp}（可点右上 ✕ 或直接上滑关闭）`,
      otp
    },
    {
      source: 'SMS', tag: 'phone',
      title: activeLang === 'en' ? `Security Verification Code ${otp}` : `安全登录验证码 ${otp}`,
      body: activeLang === 'en' ? `Use ${otp} to sign in. Tap button to copy directly to PC.` : `您的验证码为 ${otp}，点击下方按钮可一键写入电脑剪贴板。`,
      otp
    }
  ];
  const pick = samples[demoAlertSeq % samples.length];
  const item = {
    id: 'demo-live-' + Date.now(),
    source: pick.source, tag: pick.tag, channel: 'Push',
    title: pick.title, body: pick.body, otp: pick.otp, ts: Date.now()
  };
  cachedNotifies.unshift(item);
  if (cachedNotifies.length > 20) cachedNotifies.length = 20;
  renderNotifyListFromCache();
  showNotifyBanner(item);
  playChime();
}

