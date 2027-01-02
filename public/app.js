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

// ==================== 中英双语国际化 (i18n) ====================
const I18N = {
  zh: {
    defaultTitle: '桌面整合中心',
    tsTooltip: '查看 Tailscale 设备网',
    svcSpacedesk: '副屏',
    tipNotify: '打开通知二级菜单',
    btnNotify: '通知',
    tipCtrl: '打开快捷控台与番茄专注',
    btnCtrl: '控台',
    tipImmersive: '切换极简大时钟 / 听歌沉浸模式',
    btnMusic: '沉浸',
    tipStandby: '立即进入防残影屏保',
    btnStandby: '屏保',
    tipWeather: '点击切换天气城市',
    weatherLoading: '获取天气中',
    autoLocate: '自动定位',
    manualCity: '手动指定',
    tipBackClock: '点此切回极简大时钟',
    mediaWaiting: '等待音乐播放',
    mediaNone: '当前未播放媒体',
    mediaNoneShort: '未在播放媒体',
    mediaHint: '主机打开播放器后自动同步封面与进度',
    mediaSubHint: '播放音乐或视频时自动显示封面',
    tipMediaDetail: '点击查看大图与歌曲详情',
    ramLabel: '内存',
    tabNotify: '通知',
    tabCtrl: '控台',
    tabClip: '剪贴板',
    btnClear: '清空',
    notifyLoading: '加载实时通知中...',
    ctrlHostTitle: '主机快捷操作',
    qSpacedesk: '🖥 副屏服务',
    qDisplayOff: '🌙 主机息屏',
    qDisplayOffSub: '动键鼠即亮',
    qSunshineSub: '串流控制台',
    qLock: '🔒 锁定主机',
    qLockSub: '双击防误触',
    qDemoAlert: '✨ 触发示例通知弹窗',
    qDemoAlertSub: '体验流光卡片顶部横幅、验证码提取与上滑关闭',
    pomoSection: '番茄专注计时器',
    pomoLabel: '🍅 专注倒计时',
    pomoStart: '开始',
    pomoPause: '暂停',
    pomoResume: '继续',
    pomoReset: '重置',
    clipPlaceholder: '在这里输入文字，点「推到主机」直接写入电脑剪贴板，或点「拉取主机」把电脑复制的内容传到平板...',
    btnPullClip: '⬇ 拉取主机',
    btnPushClip: '⬆ 推到主机',
    btnSaveNote: '💾 存便签',
    sbHint: '防残影漂移护屏中 · 轻点唤醒',
    modalDevicesTitle: '🌐 Tailscale 设备网',
    modalHwTitle: '📊 主机硬件详情',
    detRamTitle: '系统内存 (RAM)',
    detDiskTitle: '本地磁盘空间',
    modalSetTitle: '⚙️ Desk Hub 设置中心',
    setTabWeather: '🌤️ 护屏天气',
    setTabUi: '🎛️ 界面监控',
    setTabRule: '✨ 通知安全',
    setTabExt: '🧩 拓展',
    setTabConnect: '📱 扫码连接',
    setWeatherCity: '🌤️ 天气所在城市',
    cityPlaceholder: '输入城市名（如 北京、上海、Tokyo）',
    btnSwitch: '切换',
    setAutoSb: '🛡️ 3 分钟无操作自动漂移屏保',
    setAutoSbDesc: '防止 LCD / OLED 长期静止留残影，轻点即醒',
    setAutoNight: '🌙 定时夜间护眼模式',
    setAutoNightDesc: '到点自动柔光暗屏，早上恢复（点 🌙 可临时覆盖）',
    nightWindow: '夜间时段',
    nightTo: '至',
    setWakeLock: '🔒 网页防息屏 (Screen Wake Lock)',
    btnRelock: '重新锁定',
    setPixelShift: '✨ 后台像素微漂移 (Pixel Shift)',
    btnEnterSb: '立即进屏保',
    setDisplayScale: '📐 语言与等比例画面缩放',
    setDisplayScaleDesc: '界面自动按视口等比例缩放；也可按观看距离微调本设备倍率',
    lblLang: '界面语言 / Language',
    lblScaleMul: '本机缩放微调 (基于等比基准)',
    setBrandTitle: '🏷️ 顶部名称、端口与快捷城市',
    lblTitle: '顶部标题名称',
    lblSunPort: 'Sunshine 端口',
    lblQuickCities: '快捷切换城市（逗号分隔）',
    setServicesTitle: '🔌 可选服务模块显示（点按切换 自动 / 显示 / 隐藏）',
    setServicesDesc: '默认「自动」：仅当主机已安装对应软件时显示，避免出现离线灰灯',
    setDiskTitle: '💾 磁盘空间告警阈值 (GB)',
    lblDiskWarn: '黄灯阈值（剩余小于 GB）',
    lblDiskHot: '红灯阈值（剩余小于 GB）',
    btnSaveConfig: '💾 保存到主机配置',
    setHlKw: '✨ 高亮特效通知匹配关键词',
    setHlKwDesc: '通知来源或标题包含任一关键词（逗号分隔）时启用流光飘雪特效卡片',
    setIgnorePeers: '🌐 Tailscale 列表隐藏节点名',
    setIgnorePeersDesc: '不想在顶栏设备数和弹窗里显示的节点名（逗号分隔，留空显示全部）',
    setTokenTitle: '🔐 局域网访问口令（可选 · DESK_HUB_TOKEN）',
    tokenPlaceholder: '若主机设置了 DESK_HUB_TOKEN，请填在此处',
    btnApply: '应用',
    setThemeInfo: '🎨 本地私有皮肤隔离',
    setThemeInfoDesc: '开源样式位于 public/highlight-card.css；私人图标/主题放 public/local-theme.css（已 gitignore）',
    btnSaveRules: '💾 保存通知与节点规则',
    setQrTitle: '📱 平板 / 手机扫码直连',
    setQrDesc: '使用平板相机扫码即可直接打开中控台（局域网连不上时请先运行 allow-firewall.ps1）',
    setDemoRow: '✨ 交互演示模式 (?demo=1)',
    setDemoRowDesc: '零后端模拟硬件、音乐与弹窗，适合无环境快速体验',
    btnOpenImmersive: '✨ 沉浸大舞台',
    stateOn: '已开启',
    stateOff: '已关闭',
    svcAuto: '自动',
    svcShow: '显示',
    svcHide: '隐藏',
    greetNight: '深夜专注',
    greetMorning: '上午好',
    greetNoon: '中午好',
    greetAfternoon: '下午好',
    greetEvening: '晚上好',
    feelsLike: '体感',
    humidity: '湿度',
    rainProb: '降水',
    usedPct: '已用',
    freeOf: '可用',
    totalOf: '共',
    diskSuffix: '盘',
    devLabel: '设备',
    playing: '播放中',
    paused: '已暂停',
    albumPrefix: '专辑：',
    albumDot: '专辑 · ',
    unknownTrack: '未知曲目',
    unknownArtist: '未知艺术家',
    justNow: '刚刚',
    minsAgo: '分钟前',
    bannerTapHint: '刚刚 · 点此查看',
    copyOtpPrefix: '📋 复制验证码 ',
    noNotify: '暂无通知',
    noNotifyHint: '有新通知时会自动弹出横幅并亮起未读标识',
    clearedNotify: '已清空通知',
    clearedNotifyHint: '新通知到达时会自动弹出横幅',
    sdRunning: '运行中 · 点此关闭',
    sdStopped: '已停止 · 点此开启',
    hostOnline: '主机在线',
    noUnread: '暂无未读通知',
    sbPomo: '🍅 专注进行中 · 剩余 ',
    sbUnreadMid: ' 条未读通知 · ',
    authOn: '已启用访问口令保护（跨机需匹配口令，本机免填，扫码自动配对）',
    authOff: '当前未启用访问口令（仅私网 / Tailscale 放行，共享网络建议一键启用）',
    btnEnableToken: '🔑 一键启用',
    demoBtnEnter: '进入演示',
    demoBtnExit: '退出演示',
    demoNotifyBtn: '发示例通知',
    gpuNoSensor: '集成 / 通用显卡',
    gpuNotFound: '未检测到显卡',
    tempLabel: '温度',
    vramLabel: '显存',
    powerLabel: '功耗',
    loadLabel: '负载',
    threadsUnit: '线程',
    uptimePrefix: '主机已运行 ',
    shiftRunning: '每 2 分钟无感微移 ±4px · 运行中',
    wlUnsupported: '当前浏览器不支持 Wake Lock（HTTP 页面建议开启平板充电常亮）',
    wlActive: '已锁定屏幕常亮 · 切回页面自动续锁',
    wlReleased: '屏幕锁已释放 · 切回前台时自动恢复',
    wlWaitTouch: '等待轻触页面以激活防息屏锁',
    hostOfflineMsg: '💤 主机已休眠或离线 · 自动重连中…',
    customMacroSection: '⚡ 自定义快捷宏 (Stream Deck)',
    btnManageMacros: '⚙️ 管理',
    detNetTitle: '🌐 实时网络吞吐',
    setThemeTitle: '🎨 主题色板（零功耗纯变量切换）',
    setFaceTitle: '🕰 表盘风格（也可直接轻点主时钟切换）',
    tipCycleFace: '点击切换表盘样式（极简 / 3D 翻页 / 指针）',
    faceMinimal: '极简',
    faceFlip: '翻页',
    faceAnalog: '指针',
    faceMinimalFull: '极简大字 (StandBy)',
    faceFlipFull: '3D 机械翻页时钟',
    faceAnalogFull: '极简模拟指针 + 双栏',
    themeOcean: '深海蓝',
    themeOled: 'OLED 纯黑',
    themeAmber: '暖琥珀',
    themeAurora: '极光绿',
    themeCyber: '赛博紫',
    setClockPrefs: '🕒 时钟显示偏好（隐藏秒数可再降待机功耗）',
    setMacrosTitle: '⚡ 自定义快捷宏按钮（最多 6 个 · 显示在控台抽屉）',
    setMacrosDesc: '可配置 Home Assistant 智能灯 Webhook、系统截图/声音设置、启动软件或平板快捷网页',
    macroNamePh: '按钮名称（如 书房台灯）',
    macroTargetPh: 'URL / 路径 / 指令名（如 snip, sound-settings, calc）',
    btnAddMacro: '+ 添加',
    netTileLabel: '网络',
    macroEmptyHint: '暂未配置自定义按钮，可在「⚙️ 设置 → 界面监控」中添加',
    customWidgetSection: '📊 实时数据小组件 (JSON Widgets)',
    setWidgetsTitle: '📊 自定义 JSON 数据小组件（最多 4 个 · 服务端防跨域缓存拉取）',
    setWidgetsDesc: '填入任意 HTTP JSON 接口与点路径（如 stargazers_count 或 data.temp），在控台实时展示',
    widgetEmptyHint: '暂未添加自定义数据小组件'
  },
  en: {
    defaultTitle: 'Desk Hub',
    tsTooltip: 'View Tailscale Mesh',
    svcSpacedesk: 'Display',
    tipNotify: 'Open Notification Drawer',
    btnNotify: 'Alerts',
    tipCtrl: 'Open Controls & Pomodoro',
    btnCtrl: 'Controls',
    tipImmersive: 'Toggle Clock / Immersive Music',
    btnMusic: 'Music',
    tipStandby: 'Enter Anti-Burn-In StandBy',
    btnStandby: 'StandBy',
    tipWeather: 'Click to change weather city',
    weatherLoading: 'Loading weather',
    autoLocate: 'Auto',
    manualCity: 'Manual',
    tipBackClock: 'Tap to return to Clock view',
    mediaWaiting: 'Waiting for media',
    mediaNone: 'Nothing Playing',
    mediaNoneShort: 'Not Playing',
    mediaHint: 'Play music on your PC to sync artwork & progress',
    mediaSubHint: 'Cover art syncs automatically via Windows SMTC',
    tipMediaDetail: 'View artwork & track details',
    ramLabel: 'RAM',
    tabNotify: 'Alerts',
    tabCtrl: 'Controls',
    tabClip: 'Clip',
    btnClear: 'Clear',
    notifyLoading: 'Loading notifications...',
    ctrlHostTitle: 'Host Quick Actions',
    qSpacedesk: '🖥 Spacedesk',
    qDisplayOff: '🌙 Sleep Monitor',
    qDisplayOffSub: 'Move mouse to wake',
    qSunshineSub: 'Streaming Web UI',
    qLock: '🔒 Lock PC',
    qLockSub: 'Tap twice to confirm',
    qDemoAlert: '✨ Trigger Demo Alert Banner',
    qDemoAlertSub: 'Preview aurora card, OTP extraction & swipe-up dismiss',
    pomoSection: 'Pomodoro Timer',
    pomoLabel: '🍅 Focus Countdown',
    pomoStart: 'Start',
    pomoPause: 'Pause',
    pomoResume: 'Resume',
    pomoReset: 'Reset',
    clipPlaceholder: 'Type text here and tap "Push to PC" to write Windows clipboard, or "Pull PC" to fetch from host...',
    btnPullClip: '⬇ Pull PC',
    btnPushClip: '⬆ Push to PC',
    btnSaveNote: '💾 Save Note',
    sbHint: 'Anti-burn-in drift active · Tap anywhere to wake',
    modalDevicesTitle: '🌐 Tailscale Devices',
    modalHwTitle: '📊 Host Hardware Details',
    detRamTitle: 'System Memory (RAM)',
    detDiskTitle: 'Local Storage',
    modalSetTitle: '⚙️ Desk Hub Settings',
    setTabWeather: '🌤️ Screen',
    setTabUi: '🎛️ Display',
    setTabRule: '✨ Alerts',
    setTabExt: '🧩 Extensions',
    setTabConnect: '📱 Connect',
    setWeatherCity: '🌤️ Weather Location',
    cityPlaceholder: 'City name (e.g. Tokyo, London, Shanghai)',
    btnSwitch: 'Apply',
    setAutoSb: '🛡️ Auto StandBy after 3 min idle',
    setAutoSbDesc: 'Prevents image retention on LCD / OLED panels',
    setAutoNight: '🌙 Scheduled Night Dimming',
    setAutoNightDesc: 'Auto-dims at night and restores in morning (tap 🌙 to override)',
    nightWindow: 'Schedule',
    nightTo: 'to',
    setWakeLock: '🔒 Screen Wake Lock',
    btnRelock: 'Re-lock',
    setPixelShift: '✨ Background Pixel Shift',
    btnEnterSb: 'StandBy Now',
    setDisplayScale: '📐 Language & Proportional Scaling',
    setDisplayScaleDesc: 'UI scales proportionally to viewport; fine-tune per viewing distance',
    lblLang: 'Language / 语言',
    lblScaleMul: 'Local Scale Fine-Tune',
    setBrandTitle: '🏷️ Header Title, Port & Quick Cities',
    lblTitle: 'Topbar Title',
    lblSunPort: 'Sunshine Port',
    lblQuickCities: 'Quick Cities (comma-separated)',
    setServicesTitle: '🔌 Optional Modules (tap to cycle Auto / Show / Hide)',
    setServicesDesc: '"Auto" only shows services actually detected on this PC',
    setDiskTitle: '💾 Disk Free-Space Alert Thresholds (GB)',
    lblDiskWarn: 'Amber Warn (< GB free)',
    lblDiskHot: 'Red Alert (< GB free)',
    btnSaveConfig: '💾 Save Host Config',
    setHlKw: '✨ Highlight Card Keywords',
    setHlKwDesc: 'Triggers aurora & snow animation when sender/title matches (comma-separated)',
    setIgnorePeers: '🌐 Hidden Tailscale Peers',
    setIgnorePeersDesc: 'Peer hostnames to hide from status pill & list (comma-separated)',
    setTokenTitle: '🔐 LAN Access Token (Optional · DESK_HUB_TOKEN)',
    tokenPlaceholder: 'Enter DESK_HUB_TOKEN if configured on host',
    btnApply: 'Apply',
    setThemeInfo: '🎨 Local Private Theme Override',
    setThemeInfoDesc: 'Public theme: public/highlight-card.css · Local private override: public/local-theme.css (gitignored)',
    btnSaveRules: '💾 Save Rules',
    setQrTitle: '📱 Scan QR to Open on Tablet',
    setQrDesc: 'Scan with tablet camera on the same Wi-Fi or Tailscale (run allow-firewall.ps1 if unreachable)',
    setDemoRow: '✨ Interactive Demo Mode (?demo=1)',
    setDemoRowDesc: 'Explore UI with simulated telemetry, music & notifications',
    btnOpenImmersive: '✨ Full Stage',
    stateOn: 'On',
    stateOff: 'Off',
    svcAuto: 'Auto',
    svcShow: 'Show',
    svcHide: 'Hide',
    greetNight: 'Late Focus',
    greetMorning: 'Good Morning',
    greetNoon: 'Good Noon',
    greetAfternoon: 'Good Afternoon',
    greetEvening: 'Good Evening',
    feelsLike: 'Feels',
    humidity: 'RH',
    rainProb: 'Rain',
    usedPct: 'Used',
    freeOf: 'Free',
    totalOf: 'of',
    diskSuffix: '',
    devLabel: 'Peers',
    playing: 'Playing',
    paused: 'Paused',
    albumPrefix: 'Album: ',
    albumDot: 'Album · ',
    unknownTrack: 'Unknown Track',
    unknownArtist: 'Unknown Artist',
    justNow: 'Just now',
    minsAgo: 'm ago',
    bannerTapHint: 'Just now · Tap to open',
    copyOtpPrefix: '📋 Copy Code ',
    noNotify: 'No notifications',
    noNotifyHint: 'Incoming alerts pop down as a top banner with unread badge',
    clearedNotify: 'Notifications cleared',
    clearedNotifyHint: 'New alerts will appear automatically',
    sdRunning: 'Running · Tap to stop',
    sdStopped: 'Stopped · Tap to start',
    hostOnline: 'Host Online',
    noUnread: 'All caught up',
    sbPomo: '🍅 Focus active · ',
    sbUnreadMid: ' unread · ',
    authOn: 'Access token enabled (required across LAN, localhost exempt, QR auto-pairs)',
    authOff: 'No token enabled (Private LAN allowlist active; recommended on shared Wi-Fi)',
    btnEnableToken: '🔑 Enable Token',
    demoBtnEnter: 'Try Demo',
    demoBtnExit: 'Exit Demo',
    demoNotifyBtn: 'Test Alert',
    gpuNoSensor: 'Integrated / Generic GPU',
    gpuNotFound: 'No GPU detected',
    tempLabel: 'Temp',
    vramLabel: 'VRAM',
    powerLabel: 'Power',
    loadLabel: 'Load',
    threadsUnit: 'Threads',
    uptimePrefix: 'Uptime ',
    shiftRunning: 'Pixel shift ±4px every 2 min · Active',
    wlUnsupported: 'Wake Lock unavailable in this WebView (use system stay-awake on HTTP)',
    wlActive: 'Screen Wake Lock active · Auto-reacquires on focus',
    wlReleased: 'Wake Lock released · Will resume on focus',
    wlWaitTouch: 'Tap screen to activate Wake Lock',
    hostOfflineMsg: '💤 Host sleeping or offline · Reconnecting…',
    customMacroSection: '⚡ Custom Macros (Stream Deck)',
    btnManageMacros: '⚙️ Edit',
    detNetTitle: '🌐 Real-Time Network I/O',
    setThemeTitle: '🎨 Color Theme (Zero-Overhead CSS Variables)',
    setFaceTitle: '🕰 Clock Face (or tap the main clock to cycle)',
    tipCycleFace: 'Tap to switch clock face (Minimal / Flip / Analog)',
    faceMinimal: 'Minimal',
    faceFlip: 'Flip',
    faceAnalog: 'Analog',
    faceMinimalFull: 'StandBy Minimal',
    faceFlipFull: '3D Split-Flap Flip',
    faceAnalogFull: 'Minimal Analog + Split',
    themeOcean: 'Deep Ocean',
    themeOled: 'OLED True Black',
    themeAmber: 'Warm Amber',
    themeAurora: 'Aurora Green',
    themeCyber: 'Cyber Violet',
    setClockPrefs: '🕒 Clock Preferences (Hide seconds for ~0 FPS idle)',
    setMacrosTitle: '⚡ Custom Quick Macros (up to 6 · Shown in Controls)',
    setMacrosDesc: 'Trigger Home Assistant webhooks, Windows shortcuts, apps, or tablet links',
    macroNamePh: 'Button label (e.g. Desk Lamp)',
    macroTargetPh: 'URL / Path / Key (e.g. snip, sound-settings, calc)',
    btnAddMacro: '+ Add',
    netTileLabel: 'Network',
    macroEmptyHint: 'No custom macros yet. Add them in Settings → Display.',
    customWidgetSection: '📊 Live JSON Widgets',
    setWidgetsTitle: '📊 Custom JSON Data Widgets (up to 4 · Server-Cached)',
    setWidgetsDesc: 'Fetch any HTTP JSON endpoint with dot-path (e.g. stargazers_count or data.temp)',
    widgetEmptyHint: 'No custom JSON widgets configured yet.'
  }
};

const WEATHER_EN_MAP = {
  '晴夜': 'Clear Night', '晴朗': 'Clear', '大部晴朗': 'Mostly Clear', '多云': 'Partly Cloudy',
  '阴天': 'Overcast', '有雾': 'Fog', '微雨': 'Drizzle', '细雨': 'Light Drizzle',
  '冻毛毛雨': 'Freezing Drizzle', '小雨': 'Light Rain', '中雨': 'Rain', '大雨': 'Heavy Rain',
  '冻雨': 'Freezing Rain', '小雪': 'Light Snow', '降雪': 'Snow', '阵雨': 'Showers',
  '阵雪': 'Snow Showers', '雷阵雨': 'Thunderstorm'
};

let activeLang = 'zh';
function resolveLang(pref) {
  if (pref === 'zh' || pref === 'en') return pref;
  const nav = String(navigator.language || 'zh').toLowerCase();
  return nav.startsWith('zh') ? 'zh' : 'en';
}
function isCoreShellDom() {
  return typeof document !== 'undefined' && !!$('modalCore');
}
function t(key) {
  let raw = (I18N[activeLang] && I18N[activeLang][key]) || I18N.zh[key] || key;
  if (typeof raw === 'string' && isCoreShellDom()) {
    raw = raw
      .replace(/Desk Hub/g, 'Desk Core')
      .replace(/DESK_HUB_TOKEN/g, 'DESK_CORE_TOKEN')
      .replace(/allow-firewall\.ps1/g, '8890 端口 / DESK_CORE_PUBLIC_HOST');
  }
  return raw;
}
function applyI18nDOM() {
  document.documentElement.lang = activeLang === 'en' ? 'en' : 'zh-CN';
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const k = el.getAttribute('data-i18n');
    if (k) el.textContent = t(k);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const k = el.getAttribute('data-i18n-placeholder');
    if (k) el.setAttribute('placeholder', t(k));
  });
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    const k = el.getAttribute('data-i18n-title');
    if (k) el.setAttribute('title', t(k));
  });
  syncAutoSbBtn();
  syncNightSettingsUI();
  syncCfgSvcBtns();
  syncClockPrefBtns();
  renderQuickCityChips();
  renderCustomActions();
  renderCustomWidgets();
  updateClock(true);
  if ($('btnDemoAction')) {
    $('btnDemoAction').textContent = IS_DEMO ? t('demoBtnExit') : t('demoBtnEnter');
  }
  if ($('shiftStatusTxt') && shiftCount === 0) $('shiftStatusTxt').textContent = t('shiftRunning');
}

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

/**
 * 通过带 X-DeskHub-Token 请求头的 apiFetch 拉取专辑封面并转为同源 Blob URL，
 * 避免将长期持久化口令拼入 <img> URL Query 或 CSS background-image。
 */
function resolveMediaCoverUrl(m, onReady) {
  if (!m) return onReady('', '');
  if (m.coverDataUrl) {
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

// ==================== 🧩 统一拓展中心逻辑（Desk Hub / Desk Core 双端共用） ====================
let latestExtensions = { voice: true, esp32: true, miHealth: true, lifeMemory: true };
let activeExtPanelId = '';

function openExtensionPanel(extId) {
  activeExtPanelId = String(extId || '');
  const listWrap = $('extListView');
  const detailWrap = $('extDetailView');
  if (!detailWrap) return;
  if (listWrap) listWrap.classList.add('hidden');
  detailWrap.classList.add('active');
  document.querySelectorAll('.ext-subpage').forEach(p => {
    p.classList.toggle('active', p.id === 'extPane_' + activeExtPanelId);
  });
  if (typeof window.onExtensionPanelOpen === 'function') {
    window.onExtensionPanelOpen(activeExtPanelId);
  }
}

function closeExtensionPanel() {
  activeExtPanelId = '';
  const listWrap = $('extListView');
  const detailWrap = $('extDetailView');
  if (listWrap) listWrap.classList.remove('hidden');
  if (detailWrap) detailWrap.classList.remove('active');
  document.querySelectorAll('.ext-subpage').forEach(p => p.classList.remove('active'));
}

function openExtensionsSettings(extId) {
  if ($('modalCore')) closeModal('modalCore');
  openModal('modalSettings');
  switchSettingsTab('extensions');
  if (extId) openExtensionPanel(extId);
}

async function toggleExtension(extId, enabled) {
  const flag = !!enabled;
  const prev = latestExtensions[extId] !== false;
  latestExtensions = { ...latestExtensions, [extId]: flag };
  syncExtensionSwitchDom();
  if (IS_DEMO) {
    showToast(flag ? '已在演示模式启用该拓展' : '已在演示模式关闭该拓展');
    return;
  }
  try {
    const res = await apiFetch('./api/extensions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [extId]: flag })
    });
    const d = await res.json();
    if (d && d.ok && d.extensions) {
      latestExtensions = { ...latestExtensions, ...d.extensions };
      syncExtensionSwitchDom();
      const names = { voice: 'AI 语音助手', esp32: 'ESP32 硬件外设', miHealth: '小米手环健康', lifeMemory: 'Muse 共享记忆' };
      showToast(`${names[extId] || extId}已${flag ? '启用' : '关闭'}`);
      pollStatus();
    } else {
      latestExtensions = { ...latestExtensions, [extId]: prev };
      syncExtensionSwitchDom();
      showToast((d && d.msg) || '切换拓展状态失败');
    }
  } catch (_) {
    latestExtensions = { ...latestExtensions, [extId]: prev };
    syncExtensionSwitchDom();
    showToast('切换拓展状态失败，请检查网络连接');
  }
}

function syncExtensionSwitchDom() {
  for (const key of ['voice', 'esp32', 'miHealth', 'lifeMemory']) {
    const on = latestExtensions[key] !== false;
    const card = $('extCard_' + key);
    if (card) card.classList.toggle('disabled', !on);
    const sw = $('extToggle_' + key);
    if (sw) sw.checked = on;
    const subSw = $('extSubToggle_' + key);
    if (subSw) subSw.checked = on;
  }
}

function renderExtensionsHub(d) {
  if (!d || typeof d !== 'object') return;
  const isCore = !!(d.core && d.core.isCore);
  const exts = (isCore ? d.core.extensions : d.extensions) || latestExtensions;
  latestExtensions = {
    voice: exts.voice !== false,
    esp32: exts.esp32 !== false,
    miHealth: exts.miHealth !== false,
    lifeMemory: exts.lifeMemory !== false
  };
  syncExtensionSwitchDom();

  // 1) Mi Health 状态与 KPI 渲染（Desk Hub 与 Desk Core 双端共用）
  const mh = isCore ? (d.core && d.core.miHealth) : d.miHealth;
  const mhOn = latestExtensions.miHealth;
  if ($('extDot_miHealth')) {
    $('extDot_miHealth').className = 'ext-status-dot ' + (!mhOn ? '' : (mh && mh.hasData ? 'on' : (mh && mh.available ? 'warn' : '')));
  }
  if ($('extState_miHealth')) {
    if (!mhOn) $('extState_miHealth').textContent = '已停用';
    else if (mh && mh.hasData) $('extState_miHealth').textContent = mh.steps > 0 ? `今日 ${mh.steps} 步${mh.sleepText ? ' · 睡' + mh.sleepText : ''}` : `已归档 ${mh.totalRows || 0} 条`;
    else if (mh && mh.available) $('extState_miHealth').textContent = mh.connected ? '后台回填中…' : '待扫码登录';
    else $('extState_miHealth').textContent = '等待 Mi Health Pro (:8000)';
  }
  if ($('extHealthSteps')) $('extHealthSteps').textContent = mhOn && mh && mh.steps > 0 ? String(mh.steps) : '--';
  if ($('extHealthStepsSub')) $('extHealthStepsSub').textContent = mhOn && mh && mh.hasData ? `目标 ${mh.stepGoal || 8000} · ${mh.activeKcal || 0} kcal` : '未同步';
  if ($('extHealthSleep')) $('extHealthSleep').textContent = mhOn && mh && mh.sleepText ? mh.sleepText : '--';
  if ($('extHealthSleepSub')) $('extHealthSleepSub').textContent = mhOn && mh && mh.sleepScore != null ? `评分 ${mh.sleepScore}${mh.sleepDeepMin != null ? ' · 深睡' + mh.sleepDeepMin + 'm' : ''}` : (mhOn && mh && mh.syncing ? '回填中…' : '等待睡眠记录');
  if ($('extHealthHr')) $('extHealthHr').textContent = mhOn && mh && mh.heartLatest != null ? `${mh.heartLatest} bpm` : (mhOn && mh && mh.heartResting != null ? `${mh.heartResting} bpm` : '--');
  if ($('extHealthHrSub')) $('extHealthHrSub').textContent = mhOn && mh && mh.heartResting != null ? `静息 ${mh.heartResting} bpm` : (mhOn && mh && mh.syncing ? '回填中…' : '心率样本');
  if ($('extHealthSpo2')) $('extHealthSpo2').textContent = mhOn && mh && mh.spo2Latest != null ? `${mh.spo2Latest}%` : '--';
  if ($('extHealthSpo2Sub')) $('extHealthSpo2Sub').textContent = mhOn && mh && mh.stressLatest != null ? `压力 ${mh.stressLatest}` : `归档 ${mh && mh.totalRows ? mh.totalRows : 0} 条`;

  // 2) DeskMemory / Muse 共享记忆状态（Desk Hub 与 Desk Core 双端共用）
  const lmOn = latestExtensions.lifeMemory;
  const lm = isCore ? (d.core && d.core.lifeMemory) : d.memoryMeta;
  if ($('extDot_lifeMemory')) {
    $('extDot_lifeMemory').className = 'ext-status-dot ' + (!lmOn ? '' : (lm && lm.fileCount > 0 ? 'on' : 'warn'));
  }
  if ($('extState_lifeMemory')) {
    if (!lmOn) $('extState_lifeMemory').textContent = '已停用';
    else if (lm && lm.fileCount > 0) $('extState_lifeMemory').textContent = `已同步 ${lm.fileCount} 份记忆${lm.museCount ? ' · Muse ' + lm.museCount + ' 条' : ''}`;
    else $('extState_lifeMemory').textContent = '等待 DeskMemory 目录';
  }
  if ($('hubLifeMemDesc')) {
    if (!lmOn) $('hubLifeMemDesc').textContent = '共享生活记忆拓展已关闭（开启后自动向平板同步 Documents\\DeskMemory）';
    else if (lm && lm.fileCount > 0) $('hubLifeMemDesc').textContent = `目录 ${lm.dir || 'Documents\\DeskMemory'} · 共 ${lm.fileCount} 份 Markdown 记忆文件`;
    else $('hubLifeMemDesc').textContent = '在 Documents\\DeskMemory 写入课表、偏好或备忘 Markdown 后自动同步';
  }
}

async function syncHubMiHealthNow() {
  const btn = $('btnHubSyncMiHealth');
  if (btn) btn.textContent = '⏳ 同步中…';
  try {
    const res = await apiFetch('./api/mi-health/sync', { method: 'POST' });
    const d = await res.json();
    showToast(d.ok ? (d.hasData ? `手环健康已刷新（今日 ${d.steps || 0} 步）` : '已检测 Mi Health Pro，等待数据回填') : (d.msg || '同步失败'));
    setTimeout(pollStatus, 250);
  } catch (_) {
    showToast('同步手环健康失败');
  } finally {
    if (btn) btn.textContent = '🔄 立即同步';
  }
}

function renderQuickCityChips() {
  const box = $('quickCityChips');
  if (!box) return;
  const defCities = activeLang === 'en' ? ['Tokyo', 'London', 'New York', 'Singapore', 'Shanghai'] : ['北京', '上海', '广州', '深圳', '杭州', '成都'];
  const cities = (uiCfg.quickCities && uiCfg.quickCities.length) ? uiCfg.quickCities : defCities;
  box.innerHTML = `<button class="mini-btn" onclick="setWeatherAuto()">📍 ${escHtml(t('autoLocate'))}</button>`
    + cities.map(c => `<button class="mini-btn" data-city="${escHtml(c)}" onclick="quickCity(this.dataset.city)">${escHtml(c)}</button>`).join('');
}

function syncCfgSvcBtns() {
  const s = uiCfg.services || {};
  const labels = {
    tailscale: 'Tailscale',
    spacedesk: activeLang === 'en' ? 'Spacedesk' : '副屏',
    sunshine: 'Sunshine',
    rdp: 'RDP'
  };
  const ids = { tailscale: 'cfgSvcTs', spacedesk: 'cfgSvcSd', sunshine: 'cfgSvcSun', rdp: 'cfgSvcRdp' };
  for (const key of Object.keys(ids)) {
    const btn = $(ids[key]);
    if (!btn) continue;
    const v = s[key];
    const modeTxt = v === true ? t('svcShow') : v === false ? t('svcHide') : t('svcAuto');
    const icon = v === true ? '✓ ' : v === false ? '✕ ' : '◎ ';
    btn.textContent = `${icon}${labels[key]}: ${modeTxt}`;
    btn.classList.toggle('accent', v === true);
    btn.classList.toggle('cyan', v === 'auto' || v === undefined);
  }
}

function cycleCfgSvc(key) {
  uiCfg.services = Object.assign({ tailscale: 'auto', spacedesk: 'auto', sunshine: 'auto', rdp: 'auto' }, uiCfg.services);
  const cur = uiCfg.services[key];
  uiCfg.services[key] = (cur === 'auto' || cur === undefined) ? true : (cur === true ? false : 'auto');
  syncCfgSvcBtns();
  applyUiConfigVisibility();
}

function applyUiConfigVisibility() {
  const showTs = resolveServiceVisible('tailscale');
  const showSd = resolveServiceVisible('spacedesk');
  const showSun = resolveServiceVisible('sunshine');
  const showRdp = resolveServiceVisible('rdp');
  $('btnTsPill').style.display = showTs ? '' : 'none';
  $('pillSd').style.display = showSd ? '' : 'none';
  $('pillSun').style.display = showSun ? '' : 'none';
  $('pillRdp').style.display = showRdp ? '' : 'none';
  $('topMidBar').style.display = (showSd || showSun || showRdp) ? '' : 'none';
  $('btnSpacedesk').style.display = showSd ? '' : 'none';
  $('btnSunshine').style.display = showSun ? '' : 'none';

  const title = (uiCfg.title === '桌面整合中心' && activeLang === 'en') ? 'Desk Hub' : (uiCfg.title || t('defaultTitle'));
  $('brandTitle').textContent = title;
  document.title = title + ' · Desk Hub';
}

function populateSettingsForm() {
  if ($('cfgLang')) $('cfgLang').value = uiCfg.lang || 'auto';
  if ($('cfgUiScale')) $('cfgUiScale').value = String(uiScaleMul);
  if ($('cfgTitle')) $('cfgTitle').value = uiCfg.title || '桌面整合中心';
  if ($('cfgSunshinePort')) $('cfgSunshinePort').value = uiCfg.sunshinePort || 47990;
  if ($('cfgQuickCities')) $('cfgQuickCities').value = (uiCfg.quickCities || []).join(', ');
  if ($('cfgDiskWarn')) $('cfgDiskWarn').value = uiCfg.diskWarnGB || 25;
  if ($('cfgDiskHot')) $('cfgDiskHot').value = uiCfg.diskHotGB || 12;
  if ($('cfgHighlightKw')) $('cfgHighlightKw').value = (uiCfg.highlightKeywords || []).join(', ');
  if ($('cfgIgnorePeers')) $('cfgIgnorePeers').value = (uiCfg.ignorePeers || []).join(', ');
  if ($('cfgAuthToken')) $('cfgAuthToken').value = localAuthToken;
  syncThemeUI();
  syncClockFaceUI();
  syncClockPrefBtns();
  syncCfgSvcBtns();
  renderCustomActions();
  renderCustomWidgets();
}

// ==================== 5 套零功耗主题色板 & 时钟偏好 ====================
function applyTheme(name) {
  const valid = ['ocean', 'oled', 'amber', 'aurora', 'cyber'].includes(name) ? name : 'ocean';
  uiCfg.theme = valid;
  document.body.setAttribute('data-theme', valid);
  localStorage.setItem('deskHub_theme', valid);
  syncThemeUI();
}

function syncThemeUI() {
  document.querySelectorAll('[data-theme-pick]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-theme-pick') === (uiCfg.theme || 'ocean'));
  });
}

function pickTheme(name) {
  applyTheme(name);
  const labelMap = { ocean: t('themeOcean'), oled: t('themeOled'), amber: t('themeAmber'), aurora: t('themeAurora'), cyber: t('themeCyber') };
  showToast((activeLang === 'en' ? 'Theme: ' : '主题已切换：') + (labelMap[name] || name));
}

// ==================== 3 套 Apple StandBy / Braun 硬件表盘切换 ====================
const CLOCK_FACES = ['minimal', 'flip', 'analog'];

function applyClockFace(face) {
  const valid = CLOCK_FACES.includes(face) ? face : 'minimal';
  uiCfg.clockFace = valid;
  document.body.setAttribute('data-face', valid);
  localStorage.setItem('deskHub_clockFace', valid);
  syncClockFaceUI();
  updateClock(true);
}

function syncClockFaceUI() {
  const cur = uiCfg.clockFace || 'minimal';
  document.querySelectorAll('[data-face-pick]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-face-pick') === cur);
  });
  document.querySelectorAll('[data-face-btn]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-face-btn') === cur);
  });
}

function pickClockFace(face) {
  applyClockFace(face);
  const names = { minimal: t('faceMinimalFull'), flip: t('faceFlipFull'), analog: t('faceAnalogFull') };
  showToast((activeLang === 'en' ? 'Clock Face: ' : '表盘已切换：') + (names[face] || face));
}

function cycleClockFace() {
  const cur = uiCfg.clockFace || 'minimal';
  const next = CLOCK_FACES[(CLOCK_FACES.indexOf(cur) + 1) % CLOCK_FACES.length];
  pickClockFace(next);
}

function initAnalogDialTicks() {
  const g = $('analogTicks');
  if (!g || g.childElementCount > 0) return;
  let html = '';
  for (let i = 0; i < 60; i++) {
    const major = i % 5 === 0;
    const deg = i * 6;
    const y1 = major ? 18 : 20;
    const y2 = major ? 31 : 25;
    html += `<line class="${major ? 'dial-tick-major' : 'dial-tick-minor'}" x1="120" y1="${y1}" x2="120" y2="${y2}" transform="rotate(${deg} 120 120)"/>`;
  }
  g.innerHTML = html;
}

function syncClockPrefBtns() {
  document.body.classList.toggle('hide-seconds', uiCfg.showSeconds === false);
  const b24 = $('cfgClock24Btn');
  if (b24) {
    b24.textContent = uiCfg.clock24h !== false
      ? (activeLang === 'en' ? '🕒 24-Hour' : '🕒 24 小时制')
      : (activeLang === 'en' ? '🕒 12-Hour (AM/PM)' : '🕒 12 小时制 (AM/PM)');
    b24.classList.toggle('accent', uiCfg.clock24h === false);
  }
  const bSec = $('cfgShowSecBtn');
  if (bSec) {
    bSec.textContent = uiCfg.showSeconds !== false
      ? (activeLang === 'en' ? '⏱ Seconds: On' : '⏱ 显示秒数: 开')
      : (activeLang === 'en' ? '⏱ Seconds: Off (~0 FPS)' : '⏱ 隐藏秒数 (极低刷)');
    bSec.classList.toggle('accent', uiCfg.showSeconds === false);
  }
  const bLun = $('cfgShowLunarBtn');
  if (bLun) {
    const mode = uiCfg.showLunar;
    const modeTxt = mode === true ? t('svcShow') : mode === false ? t('svcHide') : t('svcAuto');
    bLun.textContent = (activeLang === 'en' ? '🌙 Lunar: ' : '🌙 农历: ') + modeTxt;
    bLun.classList.toggle('accent', mode === true);
  }
}

function toggleClock24h() {
  uiCfg.clock24h = uiCfg.clock24h === false;
  localStorage.setItem('deskHub_clock24h', uiCfg.clock24h ? '1' : '0');
  syncClockPrefBtns();
  updateClock(true);
}

function toggleShowSeconds() {
  uiCfg.showSeconds = uiCfg.showSeconds === false;
  localStorage.setItem('deskHub_showSec', uiCfg.showSeconds ? '1' : '0');
  syncClockPrefBtns();
  updateClock(true);
  showToast(uiCfg.showSeconds
    ? (activeLang === 'en' ? 'Seconds displayed' : '已开启秒数显示')
    : (activeLang === 'en' ? 'Seconds hidden (ultra-low power)' : '已隐藏秒数，待机降为每分钟刷新一次'));
}

function cycleShowLunar() {
  const cur = uiCfg.showLunar;
  uiCfg.showLunar = (cur === 'auto' || cur === undefined) ? true : (cur === true ? false : 'auto');
  localStorage.setItem('deskHub_showLunar', String(uiCfg.showLunar));
  syncClockPrefBtns();
  updateClock(true);
}

// ==================== 自定义快捷宏 (Stream Deck) ====================
const MACRO_PRESETS = {
  snip: { icon: '📸', label: '截图工具', sub: 'Win 截图', type: 'key', target: 'snip' },
  'sound-settings': { icon: '🎧', label: '声音输出', sub: '切耳机/音箱', type: 'key', target: 'sound-settings' },
  calc: { icon: '🧮', label: '计算器', sub: '主机计算器', type: 'key', target: 'calc' },
  taskmgr: { icon: '📊', label: '任务管理器', sub: '性能诊断', type: 'key', target: 'taskmgr' }
};

function renderCustomActions() {
  const list = Array.isArray(uiCfg.customActions) ? uiCfg.customActions : [];
  const sec = $('customActionsSection');
  const grid = $('customActionGrid');
  if (sec && grid) {
    if (!list.length) {
      grid.innerHTML = `<div style="grid-column:1/-1;font-size:0.75rem;color:var(--muted);padding:0.35rem 0.2rem;">${escHtml(t('macroEmptyHint'))}</div>`;
    } else {
      grid.innerHTML = list.map(a => `
        <button class="q-btn" data-action-id="${escHtml(a.id)}" onclick="runCustomAction(this.dataset.actionId)">
          <span class="qt">${escHtml(a.icon || '⚡')} ${escHtml(a.label)}</span>
          <span class="qs">${escHtml(a.sub || a.type.toUpperCase())}</span>
        </button>
      `).join('');
    }
  }
  const cfgBox = $('macroConfigList');
  if (cfgBox) {
    cfgBox.innerHTML = list.length ? list.map(a => `
      <div class="macro-row">
        <div class="macro-row-info">
          <div class="macro-row-name">${escHtml(a.icon || '⚡')} ${escHtml(a.label)} <span style="opacity:.6;font-weight:500;">[${escHtml(a.type)}]</span></div>
          <div class="macro-row-target">${escHtml(a.target)}</div>
        </div>
        <button class="mini-btn" data-action-id="${escHtml(a.id)}" onclick="runCustomAction(this.dataset.actionId)">▶</button>
        <button class="mini-btn" data-action-id="${escHtml(a.id)}" onclick="removeCustomAction(this.dataset.actionId)">✕</button>
      </div>
    `).join('') : `<div class="setting-desc">${escHtml(t('macroEmptyHint'))}</div>`;
  }
}

function addCustomActionFromForm() {
  const list = Array.isArray(uiCfg.customActions) ? uiCfg.customActions.slice() : [];
  if (list.length >= 6) return showToast(activeLang === 'en' ? 'Max 6 custom macros' : '最多支持 6 个自定义快捷按钮');
  const icon = ($('mIcon').value || '⚡').trim().slice(0, 4) || '⚡';
  const label = ($('mLabel').value || '').trim().slice(0, 18);
  const type = ($('mType').value || 'webhook');
  const target = ($('mTarget').value || '').trim().slice(0, 320);
  if (!label || !target) return showToast(activeLang === 'en' ? 'Enter name and target' : '请填写按钮名称与目标地址/指令');
  if ((type === 'url' || type === 'pc-url' || type === 'webhook') && !/^https?:\/\//i.test(target)) {
    return showToast(activeLang === 'en' ? 'URL must start with http:// or https://' : '网址或 Webhook 必须以 http:// 或 https:// 开头');
  }
  const subMap = { webhook: 'Webhook', key: '快捷指令', app: '启动应用', url: '打开网页', 'pc-url': '主机网页' };
  list.push({ id: 'm-' + Date.now().toString(36), icon, label, sub: subMap[type] || type, type, target, method: 'POST', body: '' });
  uiCfg.customActions = list;
  $('mLabel').value = '';
  $('mTarget').value = '';
  renderCustomActions();
  showToast(activeLang === 'en' ? 'Added (click Save to persist)' : '已添加，点击下方「保存」即同步到主机');
}

function quickAddPresetMacro(presetKey) {
  const p = MACRO_PRESETS[presetKey];
  if (!p) return;
  const list = Array.isArray(uiCfg.customActions) ? uiCfg.customActions.slice() : [];
  if (list.length >= 6) return showToast(activeLang === 'en' ? 'Max 6 custom macros' : '最多支持 6 个自定义快捷按钮');
  if (list.some(x => x.type === p.type && x.target === p.target)) {
    return showToast(activeLang === 'en' ? 'Already added' : '该预设按钮已在列表中');
  }
  list.push(Object.assign({ id: 'p-' + presetKey + '-' + Date.now().toString(36) }, p));
  uiCfg.customActions = list;
  renderCustomActions();
  showToast(activeLang === 'en' ? `Added ${p.label}` : `已添加「${p.label}」，记得点保存`);
}

function removeCustomAction(id) {
  uiCfg.customActions = (uiCfg.customActions || []).filter(a => a.id !== id);
  renderCustomActions();
}

// ==================== 自定义 JSON 数据小组件 (Widgets) ====================
let latestWidgetValues = [];

function renderCustomWidgets(valuesOverride) {
  if (Array.isArray(valuesOverride)) latestWidgetValues = valuesOverride;
  const cfgList = Array.isArray(uiCfg.customWidgets) ? uiCfg.customWidgets : [];
  const sec = $('customWidgetsSection');
  const grid = $('customWidgetGrid');
  if (sec && grid) {
    if (!cfgList.length) {
      sec.style.display = 'none';
      grid.innerHTML = '';
    } else {
      sec.style.display = '';
      const valMap = new Map((latestWidgetValues || []).map(v => [v.id, v]));
      grid.innerHTML = cfgList.map(w => {
        const hit = valMap.get(w.id);
        const val = hit && hit.value !== undefined ? hit.value : (w.demoValue !== undefined ? w.demoValue : '--');
        const unitHtml = w.unit ? `<span class="wgt-u">${escHtml(w.unit)}</span>` : '';
        return `<div class="wgt-card" title="${escHtml(hit && hit.error ? hit.error : w.url)}">
          <div class="wgt-k">${escHtml(w.icon || '📊')} ${escHtml(w.label)}</div>
          <div class="wgt-v">${escHtml(String(val))}${unitHtml}</div>
        </div>`;
      }).join('');
    }
  }
  const cfgBox = $('widgetConfigList');
  if (cfgBox) {
    cfgBox.innerHTML = cfgList.length ? cfgList.map(w => `
      <div class="macro-row">
        <div class="macro-row-info">
          <div class="macro-row-name">${escHtml(w.icon || '📊')} ${escHtml(w.label)} ${w.unit ? `<span style="opacity:.65;">(${escHtml(w.unit)})</span>` : ''}</div>
          <div class="macro-row-target">${escHtml(w.jsonPath ? (w.jsonPath + ' ← ') : '')}${escHtml(w.url)}</div>
        </div>
        <button class="mini-btn" type="button" data-widget-id="${escHtml(w.id)}" onclick="removeCustomWidget(this.dataset.widgetId)">✕</button>
      </div>
    `).join('') : `<div class="setting-desc">${escHtml(t('widgetEmptyHint'))}</div>`;
  }
}

function addCustomWidgetFromForm() {
  const list = Array.isArray(uiCfg.customWidgets) ? uiCfg.customWidgets.slice() : [];
  if (list.length >= 4) return showToast(activeLang === 'en' ? 'Max 4 JSON widgets' : '最多支持 4 个自定义数据小组件');
  const icon = ($('wgtIcon') && $('wgtIcon').value || '📊').trim().slice(0, 4) || '📊';
  const label = ($('wgtLabel') && $('wgtLabel').value || '').trim().slice(0, 20);
  const url = ($('wgtUrl') && $('wgtUrl').value || '').trim().slice(0, 500);
  const jsonPath = ($('wgtPath') && $('wgtPath').value || '').trim().slice(0, 120);
  const unit = ($('wgtUnit') && $('wgtUnit').value || '').trim().slice(0, 12);
  if (!label || !/^https?:\/\//i.test(url)) {
    return showToast(activeLang === 'en' ? 'Enter widget name and valid http/https URL' : '请填写名称与有效的 http/https JSON 地址');
  }
  list.push({ id: 'wgt-' + Date.now().toString(36), icon, label, url, jsonPath, unit, refreshSec: 60 });
  uiCfg.customWidgets = list;
  if ($('wgtLabel')) $('wgtLabel').value = '';
  if ($('wgtUrl')) $('wgtUrl').value = '';
  if ($('wgtPath')) $('wgtPath').value = '';
  if ($('wgtUnit')) $('wgtUnit').value = '';
  renderCustomWidgets();
  showToast(activeLang === 'en' ? 'Widget added (click Save to persist)' : '已添加小组件，点击下方「保存」即生效');
}

function removeCustomWidget(id) {
  uiCfg.customWidgets = (uiCfg.customWidgets || []).filter(w => w.id !== id);
  renderCustomWidgets();
}

async function refreshCustomWidgetsNow() {
  if (IS_DEMO) {
    renderCustomWidgets();
    return showToast(activeLang === 'en' ? 'Demo widgets refreshed' : '演示小组件已刷新');
  }
  try {
    const res = await apiFetch('./api/widgets?refresh=1');
    const d = await res.json();
    if (d && Array.isArray(d.items)) {
      renderCustomWidgets(d.items);
      showToast(activeLang === 'en' ? 'Widgets updated' : '数据小组件已刷新');
    }
  } catch (_) {}
}

async function runCustomAction(id) {
  if (Date.now() - lastWakeTs < 400) return;
  const act = (uiCfg.customActions || []).find(a => a.id === id);
  if (!act) return;
  if (act.type === 'url') {
    window.open(act.target, '_blank');
    return;
  }
  if (IS_DEMO) {
    showToast(`⚡ ${act.icon} ${act.label} (${activeLang === 'en' ? 'Demo triggered' : '演示已触发'})`);
    return;
  }
  try {
    const res = await apiFetch('./api/custom-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
    const d = await res.json();
    if (d.openUrl) window.open(d.openUrl, '_blank');
    showToast(d.msg || (d.ok ? 'OK' : 'Failed'));
  } catch (_) {
    showToast(activeLang === 'en' ? 'Action failed' : '执行失败，请先保存配置并检查网络');
  }
}

function onLangSelectChange() {
  const val = $('cfgLang').value || 'auto';
  uiCfg.lang = val;
  localStorage.setItem('deskHub_lang', val);
  activeLang = resolveLang(val);
  applyI18nDOM();
  applyUiConfigVisibility();
  if (lastStatusData) renderStatusPayload(lastStatusData);
  renderNotifyListFromCache();
  showToast(activeLang === 'en' ? 'Language switched to English' : '界面已切换为简体中文');
}

function onScaleMulChange() {
  const v = parseFloat($('cfgUiScale').value || '1');
  uiScaleMul = (Number.isFinite(v) && v >= 0.8 && v <= 1.25) ? v : 1;
  localStorage.setItem('deskHub_uiScaleMul', String(uiScaleMul));
  applyProportionalScale();
  showToast(activeLang === 'en' ? `Display scale: ${Math.round(uiScaleMul * 100)}%` : `本机缩放微调已设为 ${Math.round(uiScaleMul * 100)}%`);
}

function applyUiConfig(cfg, forceForm) {
  if (!cfg) return;
  const hash = JSON.stringify(cfg);
  if (!forceForm && hash === lastUiCfgHash) return;
  const prevKw = JSON.stringify(uiCfg.highlightKeywords || []);
  const prevLang = uiCfg.lang;
  lastUiCfgHash = hash;
  uiCfg = Object.assign({}, uiCfg, cfg, {
    services: Object.assign({ tailscale: 'auto', spacedesk: 'auto', sunshine: 'auto', rdp: 'auto' }, cfg.services || {}),
    customActions: Array.isArray(cfg.customActions) ? cfg.customActions : (uiCfg.customActions || []),
    customWidgets: Array.isArray(cfg.customWidgets) ? cfg.customWidgets : (uiCfg.customWidgets || [])
  });
  const localTheme = localStorage.getItem('deskHub_theme');
  if (!localTheme && uiCfg.theme) applyTheme(uiCfg.theme);
  else syncThemeUI();
  const localFace = URL_FACE || localStorage.getItem('deskHub_clockFace');
  if (!localFace && uiCfg.clockFace) applyClockFace(uiCfg.clockFace);
  else syncClockFaceUI();
  syncClockPrefBtns();
  const localLangPref = localStorage.getItem('deskHub_lang');
  const effLang = resolveLang(localLangPref || uiCfg.lang);
  if (effLang !== activeLang || prevLang !== uiCfg.lang) {
    activeLang = effLang;
    applyI18nDOM();
  }
  applyUiConfigVisibility();
  renderQuickCityChips();
  renderCustomActions();
  renderCustomWidgets();
  if (forceForm || !$('modalSettings').classList.contains('open')) {
    populateSettingsForm();
  }
  if (prevKw !== JSON.stringify(uiCfg.highlightKeywords || [])) {
    fetchNotifications();
  }
}

async function saveServerUiConfig() {
  const payload = {
    title: ($('cfgTitle').value || '').trim() || '桌面整合中心',
    lang: ($('cfgLang') && $('cfgLang').value) || 'auto',
    theme: uiCfg.theme || 'ocean',
    clockFace: uiCfg.clockFace || 'minimal',
    clock24h: uiCfg.clock24h !== false,
    showSeconds: uiCfg.showSeconds !== false,
    showLunar: uiCfg.showLunar !== undefined ? uiCfg.showLunar : 'auto',
    sunshinePort: parseInt($('cfgSunshinePort').value, 10) || 47990,
    quickCities: ($('cfgQuickCities').value || '').split(/[,，\s]+/).map(x => x.trim()).filter(Boolean),
    diskWarnGB: parseInt($('cfgDiskWarn').value, 10) || 25,
    diskHotGB: parseInt($('cfgDiskHot').value, 10) || 12,
    highlightKeywords: ($('cfgHighlightKw').value || '').split(/[,，]+/).map(x => x.trim()).filter(Boolean),
    ignorePeers: ($('cfgIgnorePeers').value || '').split(/[,，\s]+/).map(x => x.trim()).filter(Boolean),
    services: uiCfg.services,
    customActions: uiCfg.customActions || [],
    customWidgets: uiCfg.customWidgets || []
  };
  if (IS_DEMO) {
    applyUiConfig(payload, true);
    renderStatusPayload(buildDemoStatus());
    renderNotifyListFromCache();
    showToast(activeLang === 'en' ? 'Saved locally (Demo Mode)' : '已在演示模式生效');
    return;
  }
  try {
    const res = await apiFetch('./api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const d = await res.json();
    if (d.ok && d.ui) {
      applyUiConfig(d.ui, true);
      pollStatus();
      fetchNotifications();
    }
    showToast(d.msg || (d.ok ? (activeLang === 'en' ? 'Saved' : '设置已保存') : 'Failed'));
  } catch (_) {
    showToast(activeLang === 'en' ? 'Failed to save config' : '保存配置失败，请检查网络连接');
  }
}

function saveLocalToken() {
  localAuthToken = ($('cfgAuthToken').value || '').trim();
  localStorage.setItem('deskHub_token', localAuthToken);
  handleAuthTokenUpdated();
  showToast(localAuthToken
    ? (activeLang === 'en' ? '🔐 Token saved on this device' : '🔐 访问口令已保存至本设备')
    : (activeLang === 'en' ? 'Token cleared' : '已清空本地访问口令'));
}

function clearLocalToken() {
  localAuthToken = '';
  localStorage.removeItem('deskHub_token');
  if ($('cfgAuthToken')) $('cfgAuthToken').value = '';
  handleAuthTokenUpdated();
  showToast(activeLang === 'en' ? 'Token cleared' : '已清空本地访问口令');
}

async function enableAutoAuthToken() {
  if (IS_DEMO) {
    showToast(activeLang === 'en' ? 'Unavailable in Demo Mode' : '演示模式下不可用');
    return;
  }
  try {
    const res = await apiFetch('./api/auth/enable', { method: 'POST' });
    const d = await res.json();
    if (!res.ok || !d.ok) {
      showToast(d.msg || (activeLang === 'en' ? 'Failed to enable token' : '启用访问口令失败'));
      return;
    }
    if (d.token) {
      localAuthToken = d.token;
      localStorage.setItem('deskHub_token', d.token);
      if ($('cfgAuthToken')) $('cfgAuthToken').value = d.token;
      handleAuthTokenUpdated();
    }
    if ($('authStatusDesc')) $('authStatusDesc').textContent = t('authOn');
    if ($('btnEnableAutoToken')) $('btnEnableAutoToken').style.display = 'none';
    loadNetworkQr();
    showToast(d.msg || (activeLang === 'en' ? '🔐 Access token enabled' : '🔐 已生成并启用访问口令'));
  } catch (_) {
    showToast(activeLang === 'en' ? 'Failed to enable token' : '启用访问口令失败，请检查网络连接');
  }
}

async function loadNetworkQr() {
  const grid = $('qrConnectGrid');
  if (!grid) return;
  if (IS_DEMO) {
    grid.innerHTML = `<div class="qr-card"><div class="qr-meta">${activeLang === 'en' ? 'Running in static Demo Mode — start server.js on Windows to get live LAN / Tailscale QR codes.' : '当前为离线演示模式 · 在 Windows 运行 npm start 后此处将自动生成本机局域网与 Tailscale 二维码'}</div></div>`;
    return;
  }
  try {
    const res = await apiFetch('./api/network');
    const d = await res.json();
    if (!d.ok || !d.urls || !d.urls.length) {
      grid.innerHTML = `<div class="qr-card"><div class="qr-url">http://127.0.0.1:${d.port || 8899}/</div></div>`;
      return;
    }
    const tokBadge = d.tokenEmbedded
      ? `<div class="qr-meta" style="color:var(--ok,#34d399)">${activeLang === 'en' ? '🔐 Pairing token embedded' : '🔐 已内嵌配对口令，扫码自动鉴权'}</div>`
      : (d.authRequired
        ? `<div class="qr-meta" style="color:var(--warn,#f59e0b)">${activeLang === 'en' ? '🔒 Open /qr on host for token-embedded QR' : '🔒 已启用口令保护，请在本机打开 /qr 扫码或先填入本设备口令'}</div>`
        : '');
    grid.innerHTML = d.urls.slice(0, 3).map(u => `
      <div class="qr-card">
        <div class="qr-meta">${u.type === 'tailscale' ? 'Tailscale' : 'LAN'} · ${escHtml(u.iface)}</div>
        <div class="qr-svg-wrap">${u.qrSvg}</div>
        <div class="qr-url">${escHtml(u.url)}</div>
        ${tokBadge}
      </div>
    `).join('');
  } catch (_) {
    grid.innerHTML = `<div class="qr-card"><div class="qr-meta">--</div></div>`;
  }
}

function toggleDemoMode() {
  if (IS_DEMO) {
    if (location.protocol === 'file:' || /\.github\.io$/i.test(location.hostname)) {
      showToast(activeLang === 'en' ? 'Static host stays in Demo Mode' : '当前为静态页面托管，保持演示模式');
      return;
    }
    location.href = location.pathname;
  } else {
    location.href = location.pathname + '?demo=1';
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
      $('detGpuMeta').innerHTML = `<span>${t('tempLabel')} ${g.tempC}°C</span><span>${t('vramLabel')} ${g.memUsedGB}/${g.memTotalGB} GB (${g.memPercent}%)</span><span>${t('powerLabel')} ${g.powerW} W</span>`;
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

// ==================== 统一通知中心 ====================
let notifyInitDone = false;
let lastSeenNotifyId = '';
let soundOn = false;
let audioCtx = null;
let bannerTimer = null;
let cachedNotifies = [];
let hlSeenIds = new Set();
let hlFirstRender = true;

function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtRelTime(ts) {
  if (!ts) return '';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return t('justNow');
  if (diff < 3600) return Math.floor(diff / 60) + t('minsAgo');
  const d = new Date(ts);
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return hm;
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
}

function switchTab(tab) {
  activeDrawerTab = tab;
  $('tabNotifyBtn').classList.toggle('active', tab === 'notify');
  $('tabCtrlBtn').classList.toggle('active', tab === 'ctrl');
  $('tabClipBtn').classList.toggle('active', tab === 'clip');
  $('paneNotify').classList.toggle('active', tab === 'notify');
  $('paneCtrl').classList.toggle('active', tab === 'ctrl');
  $('paneClip').classList.toggle('active', tab === 'clip');
  $('clearNotifyBtn').style.display = tab === 'notify' ? '' : 'none';
  if (tab === 'notify' && drawerOpen) markAllNotifiesRead();
}

function toggleSound() {
  soundOn = !soundOn;
  $('btnSound').innerHTML = uiIcon(soundOn ? 'bell' : 'bell-off');
  $('btnSound').classList.toggle('active', soundOn);
  if (soundOn) {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      playChime();
      showToast(activeLang === 'en' ? 'Alert chime enabled' : '新通知提示音已开启');
    } catch (_) {}
  } else {
    showToast(activeLang === 'en' ? 'Muted' : '已切回静音');
  }
}

function playChime() {
  if (!soundOn || !audioCtx) return;
  try {
    const now = audioCtx.currentTime;
    [587.33, 880].forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.13, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.24);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.26);
    });
  } catch (_) {}
}

async function copyCodeToPc(code, evt) {
  if (evt) evt.stopPropagation();
  if (IS_DEMO) {
    try { navigator.clipboard && navigator.clipboard.writeText(code); } catch (_) {}
    showToast(activeLang === 'en' ? `Copied OTP ${code} (Demo)` : `验证码 ${code} 已复制（演示模式）`);
    return;
  }
  try {
    const res = await apiFetch('./api/clipboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: code })
    });
    if (res.ok) showToast(activeLang === 'en' ? `Code ${code} copied to PC clipboard` : `验证码 ${code} 已复制到主机剪贴板`);
  } catch (_) { showToast(activeLang === 'en' ? 'Copy failed' : '复制失败'); }
}

function renderNotifyListFromCache() {
  $('notifyCnt').textContent = cachedNotifies.length;
  if (!cachedNotifies.length) {
    hlFirstRender = false;
    $('notifyList').innerHTML = `<div class="n-empty"><div>${escHtml(t('noNotify'))}</div><div style="font-size:0.71875rem;opacity:.72;">${escHtml(t('noNotifyHint'))}</div></div>`;
    refreshUnreadUI();
    return;
  }
  $('notifyList').innerHTML = cachedNotifies.map((n) => {
    const otpHtml = n.otp ? `<button class="otp-btn" data-otp="${escHtml(n.otp)}" onclick="copyCodeToPc(this.dataset.otp, event)">${escHtml(t('copyOtpPrefix'))}${escHtml(n.otp)}</button>` : '';
    const isHl = isHighlightNotif(n);
    const isNewHl = isHl && !hlFirstRender && !hlSeenIds.has(n.id);
    const inner = `<div class="n-top">
        <span class="n-tag t-${escHtml(n.tag)}">${escHtml(n.source)}</span>
        <span class="n-time">${fmtRelTime(n.ts)}</span>
      </div>
      <div class="n-title">${escHtml(n.title)}</div>
      ${n.body ? `<div class="n-body">${escHtml(n.body)}</div>` : ''}
      ${otpHtml}`;
    return `<div class="n-item${isHl ? ' hl-card' : ''}${isNewHl ? ' hl-new' : ''}" onclick="this.classList.toggle('expanded')">${isHl ? `<div class="hl-bg" aria-hidden="true"><div class="hl-snow"></div></div><div class="hl-avatar" role="img" aria-label="${escHtml(n.source)}"></div><div class="hl-main">${inner}</div>` : inner}</div>`;
  }).join('');
  cachedNotifies.forEach((n) => hlSeenIds.add(n.id));
  hlFirstRender = false;
  refreshUnreadUI();
}

async function fetchNotifications() {
  if (IS_DEMO) {
    renderNotifyListFromCache();
    return;
  }
  try {
    const res = await apiFetch('./api/notifications');
    const d = await res.json();
    cachedNotifies = d.items || [];
    renderNotifyListFromCache();
  } catch (_) {}
}

async function clearNotifications() {
  if (IS_DEMO) {
    cachedNotifies = [];
    renderNotifyListFromCache();
    markAllNotifiesRead();
    showToast(t('clearedNotify'));
    return;
  }
  try {
    const res = await apiFetch('./api/notifications/clear', { method: 'POST' });
    if (!res.ok) return;
    cachedNotifies = [];
    lastSeenNotifyId = '';
    $('notifyCnt').textContent = '0';
    $('notifyList').innerHTML = `<div class="n-empty"><div>${escHtml(t('clearedNotify'))}</div><div style="font-size:0.71875rem;opacity:.72;">${escHtml(t('clearedNotifyHint'))}</div></div>`;
    markAllNotifiesRead();
    showToast(t('clearedNotify'));
  } catch (_) {}
}

function showNotifyBanner(n) {
  const otpHtml = n.otp ? `<button class="otp-btn" data-otp="${escHtml(n.otp)}" onclick="copyCodeToPc(this.dataset.otp, event)">${escHtml(t('copyOtpPrefix'))}${escHtml(n.otp)}</button>` : '';
  const bannerHl = isHighlightNotif(n);
  const bannerInner = `
    <div class="n-top">
      <span class="n-tag t-${escHtml(n.tag)}">${escHtml(n.source)}</span>
      <span class="n-time">${escHtml(t('bannerTapHint'))}</span>
    </div>
    <div class="n-title" style="white-space:normal;">${escHtml(n.title)}</div>
    ${n.body ? `<div class="n-body">${escHtml(n.body)}</div>` : ''}
    ${otpHtml}
  `;
  const closeBtnHtml = `<button class="hud-close" onclick="dismissBannerBtn(event)" aria-label="Close">${uiIcon('close')}</button>`;
  const banner = $('hudBanner');
  banner.classList.remove('show');
  banner.innerHTML = closeBtnHtml + (bannerHl ? `<div class="hl-bg" aria-hidden="true"><div class="hl-snow"></div></div><div class="hl-avatar" role="img" aria-label="${escHtml(n.source)}"></div><div class="hl-main">${bannerInner}</div>` : bannerInner);
  banner.classList.toggle('hl-card', bannerHl);
  void banner.offsetWidth;
  banner.classList.add('show');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(hideBanner, 6500);
}

function hideBanner() {
  $('hudBanner').classList.remove('show');
}

// ==================== 快捷遥控与剪贴板 ====================
async function doAction(action) {
  if (Date.now() - lastWakeTs < 400) return;
  if (IS_DEMO) {
    handleDemoAction(action);
    return;
  }
  try {
    const res = await apiFetch('./api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action })
    });
    const d = await res.json();
    showToast(d.msg || (d.ok ? 'OK' : 'Failed'));
    setTimeout(pollStatus, 400);
  } catch (_) {
    showToast(activeLang === 'en' ? 'Request failed' : '请求失败，请检查网络');
  }
}

let lockArm = 0;
function confirmLock() {
  if (Date.now() - lastWakeTs < 400) return;
  const now = Date.now();
  if (now - lockArm < 3000) {
    lockArm = 0;
    doAction('lock-pc');
  } else {
    lockArm = now;
    showToast(activeLang === 'en' ? 'Tap again to lock PC' : '再点一次确认锁定主机');
  }
}

function openSunshine() {
  if (Date.now() - lastWakeTs < 400) return;
  if (IS_DEMO) return showToast('Demo Mode: opens https://<host>:47990');
  let host = location.hostname || '127.0.0.1';
  if (lastStatusData && lastStatusData.core && lastStatusData.core.pcBaseUrl) {
    try { host = new URL(lastStatusData.core.pcBaseUrl).hostname; } catch (_) {}
  }
  const port = uiCfg.sunshinePort || 47990;
  window.open(`https://${host}:${port}`, '_blank');
}

async function pullClipboard() {
  if (IS_DEMO) {
    $('syncBox').value = 'https://github.com/Sansana50/desk-hub';
    return showToast(activeLang === 'en' ? 'Pulled demo clipboard' : '已拉取演示剪贴板');
  }
  try {
    const res = await apiFetch('./api/clipboard', { cache: 'no-store' });
    if (!res.ok) return;
    const d = await res.json();
    $('syncBox').value = d.text || '';
    showToast(d.text ? (activeLang === 'en' ? 'Clipboard pulled' : '已拉取主机剪贴板') : (activeLang === 'en' ? 'Host clipboard is empty' : '主机剪贴板为空'));
  } catch (_) { showToast(activeLang === 'en' ? 'Pull failed' : '拉取失败'); }
}

async function pushClipboard() {
  const text = $('syncBox').value;
  if (!text) return showToast(activeLang === 'en' ? 'Input is empty' : '文本框为空');
  if (IS_DEMO) return showToast(activeLang === 'en' ? 'Pushed to PC (Demo)' : '已推送到主机剪贴板（演示模式）');
  try {
    const res = await apiFetch('./api/clipboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    });
    const d = await res.json();
    showToast(d.msg || (activeLang === 'en' ? 'Pushed to PC' : '已写入主机剪贴板'));
  } catch (_) { showToast(activeLang === 'en' ? 'Push failed' : '同步失败'); }
}

async function saveNote() {
  const text = $('syncBox').value;
  if (IS_DEMO) {
    localStorage.setItem('deskHub_demoNote', text);
    return showToast(activeLang === 'en' ? 'Note saved locally' : '便签已保存在本地');
  }
  try {
    const res = await apiFetch('./api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    });
    if (res.ok) showToast(activeLang === 'en' ? 'Note saved to PC' : '便签已保存到主机');
  } catch (_) { showToast(activeLang === 'en' ? 'Save failed' : '保存失败'); }
}

async function loadNote() {
  if (IS_DEMO) {
    $('syncBox').value = localStorage.getItem('deskHub_demoNote') || '';
    return;
  }
  try {
    const res = await apiFetch('./api/notes', { cache: 'no-store' });
    if (!res.ok) return;
    const d = await res.json();
    if (d.text) $('syncBox').value = d.text;
  } catch (_) {}
}

// ==================== 听歌沉浸模式 ====================
let immersiveMode = localStorage.getItem('deskHub_immersive') === '1';
function setImmersive(on, silent) {
  immersiveMode = !!on;
  localStorage.setItem('deskHub_immersive', immersiveMode ? '1' : '0');
  $('appStage').classList.toggle('immersive-mode', immersiveMode);
  document.body.classList.toggle('immersive-mode', immersiveMode);
  $('btnImmersive').classList.toggle('active', immersiveMode);
  if (!silent) {
    showToast(immersiveMode
      ? (activeLang === 'en' ? '🎵 Pure Player · Swipe down, Esc, or top-right to exit' : '🎵 纯沉浸播放器 · 下滑 / Esc / 右上角返回')
      : (activeLang === 'en' ? '🕒 Clock Dashboard' : '🕒 已切回极简居中时钟'));
  }
}
function toggleImmersive() { setImmersive(!immersiveMode, false); }

// ==================== 定时夜间护眼模式 ====================
let autoNight = localStorage.getItem('deskHub_autoNight') !== '0';
let nightStartHr = parseInt(localStorage.getItem('deskHub_nightStart') || '23', 10);
let nightEndHr = parseInt(localStorage.getItem('deskHub_nightEnd') || '7', 10);
let manualNightOverridePhase = '';

function isInNightWindow(hr) {
  if (nightStartHr > nightEndHr) return hr >= nightStartHr || hr < nightEndHr;
  return hr >= nightStartHr && hr < nightEndHr;
}

function applyNightState(on) {
  document.body.classList.toggle('night-dim', !!on);
  $('btnNight').classList.toggle('active', !!on);
}

function applyAutoNightCheck(hr) {
  if (!autoNight) return;
  const inNight = isInNightWindow(hr);
  const phase = inNight ? 'night' : 'day';
  if (manualNightOverridePhase && manualNightOverridePhase === phase) return;
  manualNightOverridePhase = '';
  applyNightState(inNight);
}

function syncNightSettingsUI() {
  const btn = $('btnAutoNightToggle');
  if (btn) {
    btn.textContent = autoNight ? t('stateOn') : t('stateOff');
    btn.classList.toggle('accent', autoNight);
  }
  if ($('nightStartSel')) $('nightStartSel').value = String(nightStartHr);
  if ($('nightEndSel')) $('nightEndSel').value = String(nightEndHr);
}

function toggleAutoNight() {
  autoNight = !autoNight;
  localStorage.setItem('deskHub_autoNight', autoNight ? '1' : '0');
  manualNightOverridePhase = '';
  syncNightSettingsUI();
  if (autoNight) applyAutoNightCheck(new Date().getHours());
  showToast(autoNight
    ? (activeLang === 'en' ? `🌙 Night schedule (${nightStartHr}:00–${nightEndHr}:00)` : `🌙 已开启定时夜间护眼 (${nightStartHr}:00–${nightEndHr}:00)`)
    : (activeLang === 'en' ? 'Night schedule disabled' : '已关闭定时夜间护眼'));
}

function saveNightSchedule() {
  nightStartHr = parseInt($('nightStartSel').value, 10);
  nightEndHr = parseInt($('nightEndSel').value, 10);
  localStorage.setItem('deskHub_nightStart', String(nightStartHr));
  localStorage.setItem('deskHub_nightEnd', String(nightEndHr));
  manualNightOverridePhase = '';
  if (autoNight) applyAutoNightCheck(new Date().getHours());
  showToast(activeLang === 'en' ? `Night hours: ${nightStartHr}:00–${nightEndHr}:00` : `夜间时段已设为 ${nightStartHr}:00 – ${nightEndHr}:00`);
}

function toggleNight() {
  const next = !document.body.classList.contains('night-dim');
  applyNightState(next);
  manualNightOverridePhase = isInNightWindow(new Date().getHours()) ? 'night' : 'day';
}

// ==================== 网页防息屏 (Screen Wake Lock) ====================
let wakeLockSentinel = null;
async function requestWakeLock(manualToast) {
  const desc = $('wakeLockDesc');
  if (!('wakeLock' in navigator)) {
    if (desc) desc.textContent = t('wlUnsupported');
    if (manualToast) showToast(t('wlUnsupported'));
    return;
  }
  try {
    if (wakeLockSentinel) { try { await wakeLockSentinel.release(); } catch (_) {} }
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    if (desc) desc.textContent = t('wlActive');
    if (manualToast) showToast(activeLang === 'en' ? '🔒 Screen Wake Lock active' : '🔒 已重新锁定屏幕防息屏');
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
      if (desc) desc.textContent = t('wlReleased');
    });
  } catch (_) {
    if (desc) desc.textContent = t('wlWaitTouch');
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (!wakeLockSentinel) requestWakeLock(false);
    updateClock(true);
    scheduleNextPoll(true);
    startHubSse();
  } else {
    clearTimeout(pollTimer);
    pollTimer = null;
    stopHubSse();
  }
});
document.addEventListener('pointerdown', () => {
  if (!wakeLockSentinel && 'wakeLock' in navigator) requestWakeLock(false);
}, { passive: true });

function toggleFs() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen && document.exitFullscreen().catch(() => {});
  }
}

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
  if (IS_DEMO || typeof EventSource === 'undefined' || document.visibilityState === 'hidden') return;
  // Desk Core 壳由 core-addon.js 维护独立的 /api/voice/stream SSE 通道
  if (typeof window.onCoreStatusUpdate === 'function') return;
  stopHubSse();
  try {
    const qs = localAuthToken ? ('?token=' + encodeURIComponent(localAuthToken)) : '';
    const es = new EventSource('./api/stream' + qs);
    hubSse = es;
    es.addEventListener('media', (ev) => {
      try {
        const m = JSON.parse(ev.data || '{}');
        if (m && typeof m.active === 'boolean') renderMedia(m);
      } catch (_) {}
    });
    es.addEventListener('notify', (ev) => {
      try {
        const meta = JSON.parse(ev.data || '{}');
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
    });
    es.addEventListener('config', (ev) => {
      try {
        const d = JSON.parse(ev.data || '{}');
        if (d && d.uiConfig) applyUiConfig(d.uiConfig, false);
      } catch (_) {}
    });
    es.onerror = () => {
      stopHubSse();
      if (document.visibilityState !== 'hidden') {
        hubSseRetryTimer = setTimeout(startHubSse, 5000);
      }
    };
  } catch (_) {}
}

loadNote();
fetchNotifications();
scheduleNextPoll(true);
setTimeout(startHubSse, 0);
