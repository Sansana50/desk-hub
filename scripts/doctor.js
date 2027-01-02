#!/usr/bin/env node
'use strict';

// =========================================================================
// Desk Hub 一键诊断工具 (npm run doctor · 复用共享 src/doctor-kit.js)
// 严格对齐 server.js (DESK_HUB_PORT)、wake-guard.js (DESK_HUB_WAKE_PORT) 与
// health-bridge.js (MI_HEALTH_PRO_URL) 真实契约。
// =========================================================================

const path = require('node:path');
const { SHARED_FILES, readManifestStrict, sha256Normalized } = require('./verify-shared-ui');
const {
  isTailscaleIPv4,
  collectNetworkEndpoints,
  defaultHttpProbe,
  checkNodeVersion,
  checkDataDirWritable,
  diagnoseAuthToken,
  checkJsonConfigFile,
  checkSharedManifest,
  probeLocalServiceAndAuth,
  buildDoctorSummary,
  formatDoctorReport: formatBaseReport
} = require('../src/doctor-kit');

const ROOT_DIR = path.resolve(__dirname, '..');

function resolveHealthBaseUrl(env = process.env, explicitPort = null) {
  if (explicitPort != null && Number.isFinite(Number(explicitPort))) {
    return `http://127.0.0.1:${parseInt(explicitPort, 10)}`;
  }
  const raw = String(env.MI_HEALTH_PRO_URL || '').trim().replace(/\/+$/, '');
  if (raw) return raw;
  const p = parseInt(env.MI_HEALTH_PORT || '8000', 10) || 8000;
  return `http://127.0.0.1:${p}`;
}

async function runDoctorDiagnostics({
  rootDir = ROOT_DIR,
  env = process.env,
  dataDir = env.DESK_HUB_DATA_DIR || path.join(rootDir, 'data'),
  port = parseInt(env.DESK_HUB_PORT || '8899', 10) || 8899,
  wakePort = parseInt(env.DESK_HUB_WAKE_PORT || env.WAKE_GUARD_PORT || '8898', 10) || 8898,
  healthPort = null,
  httpProbe = defaultHttpProbe
} = {}) {
  const checks = [];
  checks.push(checkNodeVersion(18));
  checks.push({ name: '数据目录写权限', ...checkDataDirWritable(dataDir) });

  const authDiag = diagnoseAuthToken(dataDir, {
    envKeys: ['DESK_HUB_TOKEN'],
    strictEnvKeys: ['DESK_REQUIRE_LOOPBACK_TOKEN', 'DESK_HUB_REQUIRE_LOOPBACK_TOKEN'],
    env,
    enableHint: '启动服务后在本机打开设置点击「一键启用随机口令」'
  });
  checks.push({ name: '访问口令与 Fail-Closed', status: authDiag.status, detail: authDiag.detail, fix: authDiag.fix });

  const cfgCheck = checkJsonConfigFile(path.join(dataDir, 'config.json'), 'config.json');
  checks.push({ name: '配置文件完整性', status: cfgCheck.status, detail: cfgCheck.detail, fix: cfgCheck.fix });

  checks.push({
    name: '共享模块 Manifest',
    ...checkSharedManifest(rootDir, {
      sharedFiles: SHARED_FILES,
      readManifestStrict,
      sha256Normalized,
      fixHint: '请勿直接在 desk-hub 修改共享文件，改为在 desk-core 修改后执行 "npm run sync-ui"'
    })
  });

  const endpoints = collectNetworkEndpoints(port);

  // 1. 本机 Desk Hub 探活 + 鉴权自洽性校验
  const localProbe = await probeLocalServiceAndAuth({
    serviceLabel: 'Desk Hub',
    port,
    dataDir,
    tokenHeaderName: 'X-DeskHub-Token',
    resolvedToken: authDiag.resolvedToken,
    envVarHint: 'DESK_HUB_TOKEN',
    startHint: '运行 start.bat / npm start 启动 Desk Hub（或通过 Wake Guard 远程拉起）',
    httpProbe
  });
  checks.push(...localProbe.checks);

  const liveHub = localProbe.live
    ? {
        version: localProbe.live.version,
        authStatus: localProbe.live.authStatus,
        failClosed: localProbe.live.failClosed,
        latencyMs: localProbe.live.latencyMs
      }
    : null;

  // 2. Wake Guard 守护服务探活（路由 /api/wake-health，熔断字段 authError）
  const wgHealth = await httpProbe(`http://127.0.0.1:${wakePort}/api/wake-health`, { timeoutMs: 1500 });
  if (wgHealth.ok && wgHealth.status === 200 && wgHealth.json) {
    const wgFailClosed = !!(wgHealth.json.authError || wgHealth.json.failClosed);
    checks.push({
      name: 'Wake Guard 唤醒守护',
      status: wgFailClosed ? 'FAIL' : 'PASS',
      detail: `127.0.0.1:${wakePort} 在线 (${wgHealth.latencyMs}ms · 目标 Hub :${wgHealth.json.hubPort || port} · 口令源: ${wgHealth.json.authStatus || 'unknown'})`,
      fix: wgFailClosed ? 'Wake Guard 处于 Fail-Closed，请检查共享 data/auth-token' : undefined
    });
  } else {
    checks.push({
      name: 'Wake Guard 唤醒守护',
      status: 'WARN',
      detail: `127.0.0.1:${wakePort} 未运行（平板“优先唤醒服务再 WOL”功能将降级）`,
      fix: '运行 "npm run wake-guard" 或执行 "npm run install-startup" 注册开机自启'
    });
  }

  // 3. 可选 Mi Health Pro 本地桥接探活（优先读取与 health-bridge.js 一致的 MI_HEALTH_PRO_URL）
  const healthBaseUrl = resolveHealthBaseUrl(env, healthPort);
  const miHealth = await httpProbe(`${healthBaseUrl}/api/status`, { timeoutMs: 1500 });
  checks.push({
    name: 'Mi Health Pro 健康桥接（可选）',
    status: 'PASS',
    detail: (miHealth.ok && miHealth.status === 200)
      ? `${healthBaseUrl} 在线 (${miHealth.latencyMs}ms)`
      : `${healthBaseUrl} 未启用或离线（可选组件，不影响 Desk Hub 主功能）`
  });

  return {
    service: 'desk-hub',
    port,
    wakePort,
    dataDir,
    endpoints,
    auth: {
      source: authDiag.source,
      failClosed: authDiag.failClosed,
      strictLoopback: authDiag.strictLoopback,
      hasToken: authDiag.hasToken,
      tokenLength: authDiag.tokenLength
    },
    live: liveHub,
    summary: buildDoctorSummary(checks),
    checks
  };
}

function formatDoctorReport(report) {
  return formatBaseReport(report, `Desk Hub Doctor 诊断报告 (:${report.port} / Wake :${report.wakePort})`);
}

if (require.main === module) {
  const asJson = process.argv.includes('--json');
  runDoctorDiagnostics()
    .then((report) => {
      console.log(asJson ? JSON.stringify(report, null, 2) : formatDoctorReport(report));
      process.exit(report.summary.fail > 0 ? 1 : 0);
    })
    .catch((err) => {
      console.error(`[desk-hub doctor] 诊断异常: ${err && err.message ? err.message : String(err)}`);
      process.exit(1);
    });
}

module.exports = {
  runDoctorDiagnostics,
  formatDoctorReport,
  isTailscaleIPv4
};
