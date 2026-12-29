// =========================================================================
// Desk Hub · Mi Health Pro 本地健康数据桥接模块 (src/health-bridge.js)
// 职责：
//   1. 定时从本机回环 Mi Health Pro (默认 http://127.0.0.1:8000) 拉取小米手环健康概览、近 7 日步数/睡眠与覆盖率
//   2. 零错误优雅降级：未安装或未启动 Mi Health Pro 时静默返回 available: false，不影响任何现有功能
//   3. 自动将紧凑 Markdown 健康摘要原子写入 Documents\DeskMemory\health.md（仅内容变更时写盘），
//      同时供电脑端 Muse 读取，并经 DeskMemory 指纹与 /api/status 无缝推送给平板 Desk Core 24h 离线缓存
// =========================================================================

'use strict';

const fs = require('fs');
const path = require('path');

function formatSleepDuration(minutes) {
  const m = Math.round(Number(minutes) || 0);
  if (m <= 0) return '';
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h <= 0) return `${rem}分`;
  return rem > 0 ? `${h}小时${rem}分` : `${h}小时`;
}

function extractTimeHHMM(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return '';
  const d = new Date(isoStr);
  if (Number.isFinite(d.getTime())) {
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const m = isoStr.match(/T(\d{2}:\d{2})/);
  return m ? m[1] : '';
}

function parseStageMinutes(sleepObj) {
  const out = { deep: null, light: null, rem: null, awake: null };
  if (!sleepObj || typeof sleepObj !== 'object') return out;
  const stages = sleepObj.stages;
  if (Array.isArray(stages)) {
    for (const s of stages) {
      if (!s || typeof s !== 'object') continue;
      const key = String(s.stage || s.type || '').toLowerCase();
      const mins = Math.round(Number(s.minutes ?? s.duration_minutes ?? 0));
      if (!Number.isFinite(mins) || mins < 0) continue;
      if (key === 'deep') out.deep = (out.deep || 0) + mins;
      else if (key === 'light') out.light = (out.light || 0) + mins;
      else if (key === 'rem') out.rem = (out.rem || 0) + mins;
      else if (key === 'awake') out.awake = (out.awake || 0) + mins;
    }
  } else if (stages && typeof stages === 'object') {
    if (stages.deep != null) out.deep = Math.round(Number(stages.deep));
    if (stages.light != null) out.light = Math.round(Number(stages.light));
    if (stages.rem != null) out.rem = Math.round(Number(stages.rem));
    if (stages.awake != null) out.awake = Math.round(Number(stages.awake));
  }
  return out;
}

/**
 * 将 Mi Health Pro 的多接口原始响应规整为紧凑结构化快照
 */
function normalizeMiHealthSnapshot({ statusRes, overviewRes, dailyRes, sleepRes, coverageRes, nowMs = Date.now() }) {
  const stData = (statusRes && statusRes.data) || {};
  const acc = stData.account || {};
  const ovData = (overviewRes && overviewRes.data) || {};
  const ovMeta = (overviewRes && overviewRes.meta) || {};

  const act = ovData.activity || {};
  const heart = ovData.heart || {};
  const spo2 = ovData.spo2 || {};
  const stress = ovData.stress || {};

  // 优先今日主睡眠；若今日尚未同步睡眠，回退到近 7 日最近一次主睡眠
  const sleepSessions = Array.isArray(sleepRes && sleepRes.data && sleepRes.data.sessions)
    ? sleepRes.data.sessions.filter(s => s && !s.is_nap)
    : [];
  const chosenSleep = ovData.sleep || (sleepSessions.length ? sleepSessions[sleepSessions.length - 1] : null);
  const sleepMinutes = chosenSleep
    ? Math.round(Number(chosenSleep.asleep_minutes ?? chosenSleep.time_asleep_minutes ?? chosenSleep.duration_minutes ?? 0))
    : 0;
  const stageMin = parseStageMinutes(chosenSleep);

  // 近 7 日步数（若今日尚为 0 且正在历史回填，保留最近有数据的日期供参考）
  const rawDays = Array.isArray(dailyRes && dailyRes.data && dailyRes.data.days) ? dailyRes.data.days : [];
  const sleepByDate = new Map();
  for (const s of sleepSessions) {
    if (s && s.local_date) {
      const mins = Math.round(Number(s.asleep_minutes ?? s.time_asleep_minutes ?? s.duration_minutes ?? 0));
      if (mins > 0) sleepByDate.set(String(s.local_date), mins);
    }
  }
  const recentDays = rawDays.slice(-7).map(d => ({
    date: String(d.date || ''),
    steps: Math.max(0, Math.round(Number(d.steps || 0))),
    activeKcal: Math.max(0, Math.round(Number(d.active_kcal || 0))),
    distanceKm: Number(((Number(d.distance_m || 0)) / 1000).toFixed(2)),
    sleepMinutes: sleepByDate.get(String(d.date || '')) || null
  })).filter(d => d.date);

  const covList = Array.isArray(coverageRes && coverageRes.data && coverageRes.data.types)
    ? coverageRes.data.types
    : [];
  const coverage = {};
  let totalRows = 0;
  for (const row of covList) {
    if (!row || !row.data_type) continue;
    const rows = Math.max(0, Math.round(Number(row.rows || 0)));
    totalRows += rows;
    coverage[row.data_type] = {
      rows,
      first: row.first || null,
      last: row.last || null
    };
  }

  const steps = Math.max(0, Math.round(Number(act.steps || 0)));
  const stepGoal = Math.max(1000, Math.round(Number((act.goals && act.goals.steps) || 8000)));
  const activeKcal = Math.max(0, Math.round(Number(act.active_kcal || 0)));
  const distanceKm = Number(((Number(act.distance_m || 0)) / 1000).toFixed(2));
  const heartLatest = heart.latest_bpm != null ? Math.round(Number(heart.latest_bpm)) : null;
  const heartResting = heart.resting_bpm != null ? Math.round(Number(heart.resting_bpm)) : null;
  const heartMin = heart.min_bpm != null ? Math.round(Number(heart.min_bpm)) : null;
  const heartMax = heart.max_bpm != null ? Math.round(Number(heart.max_bpm)) : null;
  const spo2Latest = spo2.latest != null ? Math.round(Number(spo2.latest)) : null;
  const stressLatest = stress.latest != null ? Math.round(Number(stress.latest)) : null;
  const queue = stData.queue || { running: 0, pending: 0, failed: 0 };
  const syncing = (Number(queue.running || 0) + Number(queue.pending || 0)) > 0;

  const hasData = (
    steps > 0 ||
    heartLatest != null ||
    sleepMinutes > 0 ||
    spo2Latest != null ||
    stressLatest != null ||
    recentDays.some(d => d.steps > 0) ||
    totalRows > 0
  );

  return {
    available: true,
    connected: !!acc.connected,
    hasData,
    syncing,
    date: String(ovData.date || ''),
    steps,
    stepGoal,
    activeKcal,
    distanceKm,
    heartLatest,
    heartResting,
    heartMin,
    heartMax,
    sleepDate: chosenSleep && chosenSleep.local_date ? String(chosenSleep.local_date) : '',
    sleepMinutes: sleepMinutes > 0 ? sleepMinutes : null,
    sleepText: sleepMinutes > 0 ? formatSleepDuration(sleepMinutes) : '',
    sleepScore: chosenSleep && (chosenSleep.sleep_score ?? chosenSleep.score) != null ? Math.round(Number(chosenSleep.sleep_score ?? chosenSleep.score)) : null,
    sleepBedtime: chosenSleep ? extractTimeHHMM(chosenSleep.start_at) : '',
    sleepWakeTime: chosenSleep ? extractTimeHHMM(chosenSleep.end_at) : '',
    sleepDeepMin: stageMin.deep,
    sleepLightMin: stageMin.light,
    sleepRemMin: stageMin.rem,
    spo2Latest,
    stressLatest,
    stressLevel: stress.level ? String(stress.level) : '',
    recentDays,
    coverage,
    totalRows,
    lastSyncedAt: ovMeta.last_synced_at || stData.last_synced_at || null,
    stale: ovMeta.stale !== undefined ? !!ovMeta.stale : !!stData.stale,
    updatedAt: nowMs
  };
}

/**
 * 生成适合写入 Documents\DeskMemory\health.md 的精简中文健康摘要（供 Muse 与 Desk Core 共享）
 */
function formatHealthMarkdown(snap) {
  if (!snap || !snap.available || !snap.hasData) return '';
  const lines = [
    '# 个人健康与睡眠摘要（小米手环 · Mi Health Pro 自动同步）',
    ''
  ];
  const syncStamp = snap.lastSyncedAt ? String(snap.lastSyncedAt).replace('T', ' ').slice(0, 16) : (snap.syncing ? '首次历史回填进行中' : '近期同步');
  lines.push(`- 统计日期：${snap.date || '--'}（同步状态：${syncStamp}）`);

  if (snap.steps > 0 || snap.activeKcal > 0) {
    lines.push(`- 今日活动：步数 ${snap.steps} / ${snap.stepGoal} 步 · 消耗 ${snap.activeKcal} 千卡 · 里程 ${snap.distanceKm} 公里`);
  }
  if (snap.heartLatest != null || snap.heartResting != null) {
    const parts = [];
    if (snap.heartLatest != null) parts.push(`最新 ${snap.heartLatest} bpm`);
    if (snap.heartResting != null) parts.push(`静息 ${snap.heartResting} bpm`);
    if (snap.heartMin != null && snap.heartMax != null) parts.push(`范围 ${snap.heartMin}~${snap.heartMax} bpm`);
    lines.push(`- 心率状态：${parts.join(' · ')}`);
  }
  if (snap.sleepMinutes > 0) {
    const stageParts = [];
    if (snap.sleepScore != null) stageParts.push(`评分 ${snap.sleepScore}`);
    if (snap.sleepBedtime && snap.sleepWakeTime) stageParts.push(`${snap.sleepBedtime}~${snap.sleepWakeTime}`);
    if (snap.sleepDeepMin != null) stageParts.push(`深睡 ${snap.sleepDeepMin} 分`);
    if (snap.sleepLightMin != null) stageParts.push(`浅睡 ${snap.sleepLightMin} 分`);
    if (snap.sleepRemMin != null) stageParts.push(`REM ${snap.sleepRemMin} 分`);
    const dateTag = snap.sleepDate && snap.sleepDate !== snap.date ? `（${snap.sleepDate}）` : '';
    lines.push(`- 最近睡眠${dateTag}：${snap.sleepText}${stageParts.length ? '（' + stageParts.join(' · ') + '）' : ''}`);
  }
  const extra = [];
  if (snap.spo2Latest != null) extra.push(`血氧 ${snap.spo2Latest}%`);
  if (snap.stressLatest != null) extra.push(`压力 ${snap.stressLatest}${snap.stressLevel ? ' (' + snap.stressLevel + ')' : ''}`);
  if (extra.length) lines.push(`- 血氧与压力：${extra.join(' · ')}`);

  if (Array.isArray(snap.recentDays) && snap.recentDays.length > 0) {
    const validDays = snap.recentDays.filter(d => d.steps > 0 || d.sleepMinutes > 0);
    if (validDays.length > 0) {
      lines.push('- 近 7 日趋势：');
      for (const d of validDays) {
        const sPart = d.sleepMinutes > 0 ? ` · 睡眠 ${formatSleepDuration(d.sleepMinutes)}` : '';
        lines.push(`  - ${d.date}：${d.steps} 步（${d.activeKcal} 千卡）${sPart}`);
      }
    }
  }

  const covSummary = [];
  if (snap.coverage && snap.coverage.daily_activity && snap.coverage.daily_activity.rows > 0) {
    const c = snap.coverage.daily_activity;
    covSummary.push(`活动 ${c.rows} 天 (${c.first || '?'}~${c.last || '?'})`);
  }
  if (snap.coverage && snap.coverage.sleep && snap.coverage.sleep.rows > 0) {
    covSummary.push(`睡眠 ${snap.coverage.sleep.rows} 晚`);
  }
  if (snap.coverage && snap.coverage.heart_rate && snap.coverage.heart_rate.rows > 0) {
    covSummary.push(`心率 ${snap.coverage.heart_rate.rows} 条`);
  }
  if (covSummary.length) {
    lines.push(`- 本地健康库归档：${covSummary.join(' · ')}`);
  }

  return lines.join('\n') + '\n';
}

function createHealthBridge({
  baseUrl = process.env.MI_HEALTH_PRO_URL || 'http://127.0.0.1:8000',
  apiKey = process.env.MI_HEALTH_PRO_API_KEY || '',
  memoryDir = '',
  fetchFn = fetch,
  onMemoryUpdated = null,
  nowFn = () => Date.now()
} = {}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  let snapshot = {
    available: false,
    connected: false,
    hasData: false,
    syncing: false,
    updatedAt: 0
  };
  let lastMarkdown = '';
  let syncingNow = false;

  async function fetchLocalJson(subPath, timeoutMs = 2500) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), timeoutMs);
    try {
      const headers = { 'User-Agent': 'DeskHub-HealthBridge/1.0' };
      if (apiKey) headers['X-API-Key'] = apiKey;
      const r = await fetchFn(cleanBase + subPath, { signal: c.signal, headers });
      if (!r.ok) return null;
      return await r.json();
    } catch (_) {
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  function writeHealthMarkdownIfChanged(snap) {
    if (!memoryDir || !snap || !snap.hasData) return false;
    const md = formatHealthMarkdown(snap);
    if (!md || md === lastMarkdown) return false;
    try {
      if (!fs.existsSync(memoryDir)) fs.mkdirSync(memoryDir, { recursive: true });
      const target = path.join(memoryDir, 'health.md');
      if (fs.existsSync(target)) {
        const existing = fs.readFileSync(target, 'utf8');
        if (existing === md) {
          lastMarkdown = md;
          return false;
        }
      }
      const tmp = target + '.tmp';
      fs.writeFileSync(tmp, md, 'utf8');
      fs.renameSync(tmp, target);
      lastMarkdown = md;
      if (typeof onMemoryUpdated === 'function') {
        try { onMemoryUpdated(target); } catch (_) {}
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  async function syncNow() {
    if (!cleanBase || syncingNow) return snapshot;
    syncingNow = true;
    try {
      const statusRes = await fetchLocalJson('/api/status', 2000);
      if (!statusRes || statusRes.status !== 'ok') {
        // 服务暂时不可达时保留上一次有效数据，仅将 available 置 false
        snapshot = { ...snapshot, available: false };
        return snapshot;
      }

      const [overviewRes, dailyRes, sleepRes, coverageRes] = await Promise.all([
        fetchLocalJson('/api/overview', 2500),
        fetchLocalJson('/api/daily', 2500),
        fetchLocalJson('/api/sleep', 2500),
        fetchLocalJson('/api/coverage', 2500)
      ]);

      const next = normalizeMiHealthSnapshot({
        statusRes,
        overviewRes,
        dailyRes,
        sleepRes,
        coverageRes,
        nowMs: nowFn()
      });

      // 若之前已有有效数据而本次尚未产出任何记录，保留关键统计不回退为空
      if (!next.hasData && snapshot.hasData) {
        snapshot = { ...snapshot, available: true, connected: next.connected, syncing: next.syncing };
      } else {
        snapshot = next;
        writeHealthMarkdownIfChanged(snapshot);
      }
      return snapshot;
    } finally {
      syncingNow = false;
    }
  }

  function getSnapshot() {
    return snapshot;
  }

  return {
    syncNow,
    getSnapshot
  };
}

module.exports = {
  createHealthBridge,
  normalizeMiHealthSnapshot,
  formatSleepDuration,
  formatHealthMarkdown
};
