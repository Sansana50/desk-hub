'use strict';

// =========================================================================
// Desk Core / Desk Hub 共享运维诊断工具集 (src/doctor-kit.js · 零外部依赖)
// 由 desk-core 唯一维护并通过 sync-shared-ui.js 同步至 desk-hub。
// 安全红线：严禁在终端报告或 JSON 中输出明文访问口令、API Key 或个人敏感正文。
// =========================================================================

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { createAuthTokenManager, isLoopbackTokenRequired } = require('./security');

const MAX_PROBE_RESPONSE_BYTES = 256 * 1024;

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

/**
 * 原生 http/https 直连探活（不受系统 HTTP_PROXY 代理劫持影响，并限制最大响应体）
 */
function defaultHttpProbe(urlStr, { timeoutMs = 2000, headers = {}, ca = null, certFingerprint256 = '' } = {}) {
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
    const reqOpts = {
      hostname: String(parsed.hostname || '').replace(/^\[|\]$/g, ''),
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers,
      timeout: timeoutMs
    };
    if (parsed.protocol === 'https:' && ca) {
      reqOpts.ca = ca;
      reqOpts.rejectUnauthorized = true;
      // 本机 127.0.0.1 探活若服务端使用域名 SAN 证书，按精确叶证书 SHA-256 指纹核验以防域名误报同时杜绝 MITM
      if (certFingerprint256) {
        const expectedFp = String(certFingerprint256).trim().toUpperCase();
        reqOpts.checkServerIdentity = (_host, cert) => {
          const actualFp = String((cert && cert.fingerprint256) || '').trim().toUpperCase();
          if (actualFp && actualFp === expectedFp) return undefined;
          return new Error(`TLS peer certificate fingerprint mismatch (expected ${expectedFp})`);
        };
      }
    }
    const req = mod.request(reqOpts, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total <= MAX_PROBE_RESPONSE_BYTES) chunks.push(c);
      });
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

function checkNodeVersion(minMajor = 18) {
  const nodeMajor = parseInt(String(process.versions.node || '0').split('.')[0], 10);
  return {
    name: 'Node 运行环境',
    status: nodeMajor >= minMajor ? 'PASS' : 'FAIL',
    detail: `Node ${process.version} (${process.platform}/${process.arch})`,
    fix: nodeMajor >= minMajor ? undefined : `请升级至 Node.js >= ${minMajor}.0.0`
  };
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

function diagnoseAuthToken(dataDir, {
  envKeys = ['DESK_HUB_TOKEN'],
  strictEnvKeys = ['DESK_REQUIRE_LOOPBACK_TOKEN'],
  env = process.env,
  enableHint = '启动服务后在本机打开设置点击「一键启用随机口令」'
} = {}) {
  const tokenFile = path.join(dataDir, 'auth-token');
  const mgr = createAuthTokenManager({
    dataDir,
    envKeys,
    env,
    logger: { warn() {}, error() {} }
  });
  const st = mgr.resolveState();
  const strictLoopback = isLoopbackTokenRequired(strictEnvKeys, env);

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
      resolvedToken: '',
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
      resolvedToken: '',
      detail: `口令保护已显式关闭 (${st.source})，局域网设备可直接访问 API`,
      fix: '如需重新开启，移除 auth-token 中的 "off"（或对应环境变量）并在本机执行一键启用口令'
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
      resolvedToken: st.token,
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
    resolvedToken: '',
    detail: '尚未配置持久化访问口令（旧版存量或未首次启动）',
    fix: enableHint
  };
}

function checkJsonConfigFile(cfgPath, fileLabel) {
  if (!fs.existsSync(cfgPath)) {
    return { status: 'PASS', config: null, detail: `使用默认运行配置（尚未生成 ${fileLabel}）` };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'FAIL', config: null, detail: `配置文件结构异常: ${cfgPath}`, fix: `备份并检查 ${cfgPath} 的 JSON 内容` };
    }
    return { status: 'PASS', config: parsed, detail: `${fileLabel} 解析正常 (${cfgPath})` };
  } catch (err) {
    return {
      status: 'FAIL',
      config: null,
      detail: `${fileLabel} JSON 语法损坏: ${err.message}`,
      fix: `修复或备份移除损坏文件 ${cfgPath} 后重启服务`
    };
  }
}

function checkSharedManifest(rootDir, {
  sharedFiles,
  readManifestStrict,
  sha256Normalized,
  fixHint
}) {
  try {
    const manifest = readManifestStrict(rootDir);
    const drifted = [];
    for (const rel of sharedFiles) {
      const full = path.join(rootDir, rel);
      if (!fs.existsSync(full) || sha256Normalized(full) !== manifest.sharedFiles[rel]) {
        drifted.push(rel);
      }
    }
    if (drifted.length > 0) {
      return {
        status: 'FAIL',
        detail: `共享文件与 shared-ui.manifest.json 不一致: ${drifted.join(', ')}`,
        fix: fixHint
      };
    }
    return { status: 'PASS', detail: `全部 ${sharedFiles.length} 个共享模块与 manifest 哈希一致` };
  } catch (err) {
    return {
      status: 'FAIL',
      detail: `共享文件 manifest 校验失败: ${err.message}`,
      fix: fixHint
    };
  }
}

/**
 * 统一探测本机服务 /api/health（严格同时识别 authError 与 failClosed）及 /api/status 鉴权自洽性
 */
async function probeLocalServiceAndAuth({
  serviceLabel,
  port,
  scheme = 'http',
  ca = null,
  certFingerprint256 = '',
  dataDir,
  tokenHeaderName,
  resolvedToken,
  envVarHint,
  startHint,
  httpProbe,
  formatLiveDetail
}) {
  const checks = [];
  const proto = scheme === 'https' ? 'https' : 'http';
  const probeOpts = ca ? { timeoutMs: 2000, ca, certFingerprint256 } : { timeoutMs: 2000 };
  const healthRes = await httpProbe(`${proto}://127.0.0.1:${port}/api/health`, probeOpts);
  if (!healthRes.ok || healthRes.status !== 200 || !healthRes.json) {
    checks.push({
      name: `本机 ${serviceLabel} 服务`,
      status: 'WARN',
      detail: `${proto}://127.0.0.1:${port} 当前未响应 (${healthRes.error || `HTTP ${healthRes.status}`})`,
      fix: startHint
    });
    return { live: null, checks };
  }

  const h = healthRes.json;
  // 双仓 /api/health 返回 authError: !!authSt.failClosed，同时兼容 failClosed 字段
  const isFailClosed = !!(h.authError || h.failClosed);
  const live = {
    version: h.version || 'unknown',
    authStatus: h.authStatus || 'unknown',
    failClosed: isFailClosed,
    latencyMs: healthRes.latencyMs,
    raw: h
  };

  checks.push({
    name: `本机 ${serviceLabel} 服务`,
    status: isFailClosed ? 'FAIL' : 'PASS',
    detail: typeof formatLiveDetail === 'function'
      ? formatLiveDetail(live, h)
      : `在线 v${live.version} (${live.latencyMs}ms) · 口令源: ${live.authStatus}${isFailClosed ? ' · Fail-Closed 熔断' : ''}`,
    fix: isFailClosed ? '服务处于 Fail-Closed 保护熔断，请先修复 data/auth-token 后通过本机 POST /api/auth/enable 恢复' : undefined
  });

  const headers = resolvedToken ? { [tokenHeaderName]: resolvedToken } : {};
  const statusRes = await httpProbe(`${proto}://127.0.0.1:${port}/api/status`, { ...probeOpts, headers });
  if (statusRes.ok && statusRes.status === 200) {
    checks.push({ name: '本机接口鉴权自洽性', status: 'PASS', detail: '/api/status 校验通过 (200)' });
  } else if (statusRes.status === 503 && statusRes.json && (statusRes.json.failClosed || statusRes.json.authError)) {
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
      fix: `检查是否以不同的 ${envVarHint} 环境变量启动了旧进程，或重启服务统一口令源`
    });
  } else {
    checks.push({
      name: '本机接口鉴权自洽性',
      status: 'WARN',
      detail: `/api/status 返回异常 (${statusRes.error || `HTTP ${statusRes.status}`})`
    });
  }

  return { live, checks };
}

function buildDoctorSummary(checks) {
  return {
    pass: checks.filter(c => c.status === 'PASS').length,
    warn: checks.filter(c => c.status === 'WARN').length,
    fail: checks.filter(c => c.status === 'FAIL').length
  };
}

function formatDoctorReport(report, headerTitle) {
  const lines = [];
  lines.push('==================================================');
  lines.push(`  ${headerTitle}`);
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

module.exports = {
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
  formatDoctorReport
};
