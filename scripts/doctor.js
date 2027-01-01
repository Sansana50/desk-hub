#!/usr/bin/env node
'use strict';

// =========================================================================
// Desk Hub 一键诊断工具 (npm run doctor · 零外部依赖)
// 检查：运行环境、数据目录权限、访问口令/Fail-Closed 状态与一键恢复指引、
//       Desk Hub / Wake Guard / Mi Health Pro 实时探活、配置与共享 Manifest 完整性。
// 安全红线：严禁在终端或 JSON 输出中打印明文访问口令、API Key 或隐私正文。
// =========================================================================

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { createAuthTokenManager, isLoopbackTokenRequired } = require('../src/security');
const { SHARED_FILES, readManifestStrict, sha256Normalized } = require('./verify-shared-ui');

const ROOT_DIR = path.resolve(__dirname, '..');

function isTailscaleIPv4(ip) {
  const parts = String(ip || '').split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function collectNetworkEndpoints(port) {
  const ifaces = os.networkInterfaces();
  const lan = [];
  const tailscale = [];
  for (const list of Object.values(ifaces)) {
    for (const info of (list || [])) {
      if (!info || info.family !== 'IPv4' || info.internal) continue;
      if (isTailscaleIPv4(info.address)) tailscale.push(`http://${info.address}:${port}`);
      else lan.push(`http://${info.address}:${port}`);
    }
  }
  return {
    local: `http://127.0.0.1:${port}`,
    qr: `http://127.0.0.1:${port}/qr`,
    lan,
    tailscale
  };
}

function defaultHttpProbe(urlStr, { timeoutMs = 2000, headers = {} } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      return resolve({ ok: false, status: 0, latencyMs: 0, error: err.message });
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const req = mod.request({
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers,
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) {}
        finish({ ok: true, status: res.statusCode || 0, latencyMs: Date.now() - t0, json });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, status: 0, latencyMs: Date.now() - t0, error: `timeout (${timeoutMs}ms)` });
    });
    req.on('error', (err) => {
      finish({ ok: false, status: 0, latencyMs: Date.now() - t0, error: (err && (err.code || err.message)) || 'network error' });
    });
    req.end();
  });
}

function checkDataDirWritable(dataDir) {
  try {
    if (!fs.existsSync(dataDir)) {
      return { status: 'WARN', detail: `数据目录尚未创建 (${dataDir})，首次启动时会自动创建` };
    }
    const stat = fs.statSync(dataDir);
    if (!stat.isDirectory()) {
      return { status: 'FAIL', detail: `数据路径不是目录: ${dataDir}`, fix: `移除同名文件并创建目录 ${dataDir}` };
    }
    fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK);
    return { status: 'PASS', detail: `数据目录读写正常 (${dataDir})` };
  } catch (err) {
    return {
      status: 'FAIL',
      detail: `数据目录不可读写 (${dataDir}): ${err.message}`,
      fix: `检查目录归属与写权限，确保当前用户可读写 ${dataDir}`
    };
  }
}

function diagnoseAuthToken(dataDir, env) {
  const tokenFile = path.join(dataDir, 'auth-token');
  const mgr = createAuthTokenManager({
    dataDir,
    envKeys: ['DESK_HUB_TOKEN'],
    env,
    logger: { warn() {}, error() {} }
  });
  const st = mgr.resolveState();
  const strictLoopback = isLoopbackTokenRequired(['DESK_REQUIRE_LOOPBACK_TOKEN', 'DESK_HUB_REQUIRE_LOOPBACK_TOKEN'], env);

  let fileMeta = 'missing';
  try {
    if (fs.existsSync(tokenFile)) {
      const stat = fs.statSync(tokenFile);
      fileMeta = stat.isDirectory() ? 'is-directory' : `${stat.size} bytes`;
    }
  } catch (err) {
    fileMeta = `stat-error: ${err.message}`;
  }

  if (st.failClosed) {
    return {
      status: 'FAIL',
      source: st.source,
      failClosed: true,
      strictLoopback,
      hasToken: false,
      tokenLength: 0,
      fileMeta,
      detail: `访问口令进入 Fail-Closed 保护熔断 (${st.warning || st.source}, auth-token: ${fileMeta})`,
      fix: `排查 ${tokenFile}（确认非空文件/非同名目录且有读权限）；若需一键重建，删除坏文件后在本机执行 POST http://127.0.0.1:<port>/api/auth/enable 或重启服务`
    };
  }

  if (st.disabled) {
    return {
      status: 'WARN',
      source: st.source,
      failClosed: false,
      strictLoopback,
      hasToken: false,
      tokenLength: 0,
      fileMeta,
      detail: `口令保护已显式关闭 (${st.source})，局域网设备可直接访问 API`,
      fix: '如需重新开启，移除 auth-token 中的 "off" 或环境变量并在本机启用随机口令'
    };
  }

  if (st.token) {
    return {
      status: 'PASS',
      source: st.source,
      failClosed: false,
      strictLoopback,
      hasToken: true,
      tokenLength: st.token.length,
      fileMeta,
      detail: `口令保护已就绪 (来源: ${st.source}, 长度: ${st.token.length} 字符${strictLoopback ? ', 严格本机回环校验已开启' : ', 本机安全回环免密'})`
    };
  }

  return {
    status: 'WARN',
    source: st.source,
    failClosed: false,
    strictLoopback,
    hasToken: false,
    tokenLength: 0,
    fileMeta,
    detail: '尚未配置持久化访问口令（旧版存量或未首次启动）',
    fix: '启动服务后在本机打开设置点击「一键启用随机口令」'
  };
}

function checkManifestIntegrity(rootDir) {
  try {
    const manifest = readManifestStrict(rootDir);
    const drifted = [];
    for (const rel of SHARED_FILES) {
      const full = path.join(rootDir, rel);
      if (!fs.existsSync(full) || sha256Normalized(full) !== manifest.sharedFiles[rel]) {
        drifted.push(rel);
      }
    }
    if (drifted.length > 0) {
      return {
        status: 'FAIL',
        detail: `共享文件与 shared-ui.manifest.json 不一致: ${drifted.join(', ')}`,
        fix: '请勿直接在 desk-hub 修改共享文件，改为在 desk-core 修改后执行 "npm run sync-ui"'
      };
    }
    return { status: 'PASS', detail: `全部 ${SHARED_FILES.length} 个共享模块与 manifest 哈希一致` };
  } catch (err) {
    return {
      status: 'FAIL',
      detail: `共享文件 manifest 校验失败: ${err.message}`,
      fix: '在 ../desk-core 目录运行 "npm run sync-ui" 同步共享文件与 manifest'
    };
  }
}

function checkConfigFile(dataDir) {
  const cfgPath = path.join(dataDir, 'config.json');
  if (!fs.existsSync(cfgPath)) {
    return { status: 'PASS', detail: '使用默认配置（尚未生成 config.json）' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      return { status: 'FAIL', detail: `配置文件结构异常: ${cfgPath}`, fix: `备份并检查 ${cfgPath}` };
    }
    return { status: 'PASS', detail: `config.json 解析正常 (${cfgPath})` };
  } catch (err) {
    return {
      status: 'FAIL',
      detail: `config.json JSON 语法损坏: ${err.message}`,
      fix: `修复或备份移除损坏文件 ${cfgPath} 后重启 Desk Hub`
    };
  }
}

async function runDoctorDiagnostics({
  rootDir = ROOT_DIR,
  dataDir = process.env.DESK_HUB_DATA_DIR || path.join(rootDir, 'data'),
  port = parseInt(process.env.PORT || process.env.DESK_HUB_PORT || '8899', 10) || 8899,
  wakePort = parseInt(process.env.WAKE_GUARD_PORT || '8898', 10) || 8898,
  healthPort = parseInt(process.env.MI_HEALTH_PORT || '8000', 10) || 8000,
  env = process.env,
  httpProbe = defaultHttpProbe
} = {}) {
  const checks = [];
  const nodeMajor = parseInt(String(process.versions.node || '0').split('.')[0], 10);
  checks.push({
    name: 'Node 运行环境',
    status: nodeMajor >= 18 ? 'PASS' : 'FAIL',
    detail: `Node ${process.version} (${process.platform}/${process.arch})`,
    fix: nodeMajor >= 18 ? undefined : '请升级至 Node.js >= 18.0.0'
  });

  checks.push({ name: '数据目录写权限', ...checkDataDirWritable(dataDir) });

  const authDiag = diagnoseAuthToken(dataDir, env);
  checks.push({ name: '访问口令与 Fail-Closed', status: authDiag.status, detail: authDiag.detail, fix: authDiag.fix });

  checks.push({ name: '配置文件完整性', ...checkConfigFile(dataDir) });
  checks.push({ name: '共享模块 Manifest', ...checkManifestIntegrity(rootDir) });

  const endpoints = collectNetworkEndpoints(port);

  // 1. 本机 Desk Hub 探活
  const hubHealth = await httpProbe(`http://127.0.0.1:${port}/api/health`, { timeoutMs: 2000 });
  let liveHub = null;
  if (!hubHealth.ok || hubHealth.status !== 200 || !hubHealth.json) {
    checks.push({
      name: '本机 Desk Hub 服务',
      status: 'WARN',
      detail: `127.0.0.1:${port} 当前未响应 (${hubHealth.error || `HTTP ${hubHealth.status}`})`,
      fix: '运行 start.bat / npm start 启动 Desk Hub（或通过 Wake Guard 远程拉起）'
    });
  } else {
    const h = hubHealth.json;
    liveHub = {
      version: h.version || 'unknown',
      authStatus: h.authStatus || 'unknown',
      failClosed: !!h.failClosed,
      latencyMs: hubHealth.latencyMs
    };
    checks.push({
      name: '本机 Desk Hub 服务',
      status: h.failClosed ? 'FAIL' : 'PASS',
      detail: `在线 v${liveHub.version} (${liveHub.latencyMs}ms) · 口令源: ${liveHub.authStatus}`,
      fix: h.failClosed ? '服务处于 Fail-Closed 保护熔断，请先修复 data/auth-token 后在本机恢复' : undefined
    });

    const mgr = createAuthTokenManager({
      dataDir,
      envKeys: ['DESK_HUB_TOKEN'],
      env,
      logger: { warn() {}, error() {} }
    });
    const resolvedTok = mgr.resolveState().token;
    const statusRes = await httpProbe(`http://127.0.0.1:${port}/api/status`, {
      timeoutMs: 2000,
      headers: resolvedTok ? { 'X-DeskHub-Token': resolvedTok } : {}
    });
    if (statusRes.ok && statusRes.status === 200) {
      checks.push({ name: '本机接口鉴权自洽性', status: 'PASS', detail: '/api/status 校验通过 (200)' });
    } else if (statusRes.status === 503 && statusRes.json && statusRes.json.failClosed) {
      checks.push({
        name: '本机接口鉴权自洽性',
        status: 'FAIL',
        detail: '/api/status 返回 503 Fail-Closed 保护熔断',
        fix: `检查 ${path.join(dataDir, 'auth-token')} 并通过本机 POST /api/auth/enable 恢复`
      });
    } else if (statusRes.status === 401) {
      checks.push({
        name: '本机接口鉴权自洽性',
        status: 'FAIL',
        detail: '/api/status 返回 401：运行中进程所持口令与当前磁盘/环境变量不一致',
        fix: '检查是否通过不同的 DESK_HUB_TOKEN 环境变量启动了旧进程，或重启服务统一口令源'
      });
    } else {
      checks.push({
        name: '本机接口鉴权自洽性',
        status: 'WARN',
        detail: `/api/status 返回异常 (${statusRes.error || `HTTP ${statusRes.status}`})`
      });
    }
  }

  // 2. Wake Guard 守护服务探活（路由为 /api/wake-health，熔断标记为 authError）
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

  // 3. 可选 Mi Health Pro 本地桥接探活
  const miHealth = await httpProbe(`http://127.0.0.1:${healthPort}/api/status`, { timeoutMs: 1500 });
  if (miHealth.ok && miHealth.status === 200) {
    checks.push({
      name: 'Mi Health Pro 健康桥接（可选）',
      status: 'PASS',
      detail: `127.0.0.1:${healthPort} 在线 (${miHealth.latencyMs}ms)`
    });
  } else {
    checks.push({
      name: 'Mi Health Pro 健康桥接（可选）',
      status: 'PASS',
      detail: `127.0.0.1:${healthPort} 未启用或离线（可选组件，不影响 Desk Hub 主功能）`
    });
  }

  const summary = {
    pass: checks.filter(c => c.status === 'PASS').length,
    warn: checks.filter(c => c.status === 'WARN').length,
    fail: checks.filter(c => c.status === 'FAIL').length
  };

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
    summary,
    checks
  };
}

function formatDoctorReport(report) {
  const lines = [];
  lines.push('==================================================');
  lines.push(`  Desk Hub Doctor 诊断报告 (:${report.port} / Wake :${report.wakePort})`);
  lines.push('==================================================');
  for (const c of report.checks) {
    const badge = c.status === 'PASS' ? '[PASS]' : (c.status === 'WARN' ? '[WARN]' : '[FAIL]');
    lines.push(`${badge} ${c.name}: ${c.detail}`);
    if (c.fix) lines.push(`       -> 建议修复: ${c.fix}`);
  }
  lines.push('--------------------------------------------------');
  lines.push(`本机访问: ${report.endpoints.local}  |  本机扫码配对: ${report.endpoints.qr}`);
  if (report.endpoints.lan.length) lines.push(`局域网入口: ${report.endpoints.lan.join(', ')}`);
  if (report.endpoints.tailscale.length) lines.push(`Tailscale 入口: ${report.endpoints.tailscale.join(', ')}`);
  lines.push(`汇总: PASS ${report.summary.pass} · WARN ${report.summary.warn} · FAIL ${report.summary.fail}`);
  lines.push('==================================================');
  return lines.join('\n');
}

if (require.main === module) {
  const asJson = process.argv.includes('--json');
  runDoctorDiagnostics()
    .then((report) => {
      if (asJson) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatDoctorReport(report));
      }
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
  diagnoseAuthToken,
  isTailscaleIPv4
};
