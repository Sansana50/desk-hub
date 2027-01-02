// =========================================================================
// Desk Core / Desk Hub · 拓展中心、主题/表盘、快捷宏/小组件、通知抽屉与遥控模块 (public/js/settings-and-controls.js)
// =========================================================================

'use strict';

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

function openSafeExternalUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(s)) return false;
  window.open(s, '_blank', 'noopener,noreferrer');
  return true;
}

async function runCustomAction(id) {
  if (Date.now() - lastWakeTs < 400) return;
  const act = (uiCfg.customActions || []).find(a => a.id === id);
  if (!act) return;
  if (act.type === 'url') {
    if (!openSafeExternalUrl(act.target)) {
      showToast(activeLang === 'en' ? 'Blocked non-HTTP(S) URL' : '已拦截非 http/https 链接');
    }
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
    if (d.openUrl) openSafeExternalUrl(d.openUrl);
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
  window.open(`https://${host}:${port}`, '_blank', 'noopener,noreferrer');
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

