// =========================================================================
// Desk Hub · 网络边界、常量时间鉴权、SSRF 防护与原子 I/O 安全模块 (src/security.js)
// =========================================================================

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * 判断来源 IP 是否为本机回环地址
 */
function isLoopbackIP(rawIp) {
  if (!rawIp) return false;
  const ip = String(rawIp).trim().replace(/^::ffff:/i, '').toLowerCase();
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

/**
 * 仅放行本机回环、RFC1918 IPv4 私网、Tailscale CGNAT (100.64.0.0/10) 及 IPv6 本地私网 (ULA/Link-Local)
 */
function isAllowedIP(rawIp) {
  if (!rawIp) return false;
  const raw = String(rawIp).trim();
  if (!raw) return false;
  const ip = raw.replace(/^::ffff:/i, '').replace(/%.*$/, '').toLowerCase();
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;

  // IPv6 ULA (fc00::/7 -> fc.. / fd..) 与 Link-Local (fe80::/10)
  if (ip.includes(':')) {
    if (/^(fc|fd)[0-9a-f]{0,2}:/i.test(ip)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
    return false;
  }

  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || !parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return false;
  }
  if (parts[0] === 127) return true;
  if (parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

/**
 * 常量时间 Token 比对（SHA-256 定长化，消除长度与时序侧信道）
 */
function timingSafeTokenMatch(provided, expected) {
  const exp = String(expected || '').trim();
  if (!exp) return true;
  const prov = String(provided || '').trim();
  if (!prov) return false;
  const h1 = crypto.createHash('sha256').update(prov, 'utf8').digest();
  const h2 = crypto.createHash('sha256').update(exp, 'utf8').digest();
  return crypto.timingSafeEqual(h1, h2);
}

/**
 * 判断环境变量或持久化口令文件是否显式关闭鉴权（off / none / false / 0）
 */
function isTokenExplicitlyDisabled(rawVal) {
  const s = String(rawVal || '').trim().toLowerCase();
  return s === 'off' || s === 'none' || s === 'false' || s === '0';
}

/**
 * 生成 24 字符 URL-safe 随机访问口令（144 bits 熵）
 */
function generateRandomAuthToken() {
  return crypto.randomBytes(18).toString('base64url');
}

/**
 * 原子写入独立持久化口令文件（尝试设置 0o600 私有权限，防止残留 .tmp）
 */
function writeAuthTokenFileSync(tokenFilePath, tokenValue) {
  if (!tokenFilePath) return false;
  const dir = path.dirname(tokenFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const content = String(tokenValue || '').trim() + '\n';
  const tmpFile = `${tokenFilePath}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    fs.writeFileSync(tmpFile, content, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(tmpFile, 0o600); } catch (_) {}
    try {
      fs.renameSync(tmpFile, tokenFilePath);
    } catch (_) {
      fs.writeFileSync(tokenFilePath, content, { encoding: 'utf8', mode: 0o600 });
      try { fs.unlinkSync(tmpFile); } catch (_) {}
    }
    try { fs.chmodSync(tokenFilePath, 0o600); } catch (_) {}
    return true;
  } catch (_) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    return false;
  }
}

/**
 * 创建持久化口令管理器：
 * 优先级：环境变量 (DESK_*_TOKEN) > data/auth-token > 全新安装自动生成（存量配置升级不静默强开）
 */
function createAuthTokenManager({
  dataDir,
  configFile,
  envKeys = ['DESK_HUB_TOKEN'],
  envObj = process.env
} = {}) {
  const tokenFile = path.join(String(dataDir || '.'), 'auth-token');

  function readEnvState() {
    for (const key of envKeys) {
      if (!Object.prototype.hasOwnProperty.call(envObj, key)) continue;
      const raw = String(envObj[key] || '').trim();
      if (!raw) continue;
      if (isTokenExplicitlyDisabled(raw)) {
        return { token: '', source: 'env-disabled', envKey: key, disabled: true };
      }
      return { token: raw, source: 'env', envKey: key, disabled: false };
    }
    return null;
  }

  function readFileState() {
    try {
      if (!fs.existsSync(tokenFile)) return null;
      const raw = fs.readFileSync(tokenFile, 'utf8').trim();
      if (!raw) return null;
      if (isTokenExplicitlyDisabled(raw)) {
        return { token: '', source: 'file-disabled', disabled: true };
      }
      return { token: raw, source: 'file', disabled: false };
    } catch (_) {
      return null;
    }
  }

  function resolveState() {
    const envSt = readEnvState();
    if (envSt) return envSt;
    const fileSt = readFileState();
    if (fileSt) return fileSt;
    return { token: '', source: 'none', disabled: false };
  }

  function init({ isFreshInstall } = {}) {
    const cur = resolveState();
    if (cur.source !== 'none') {
      return { ...cur, generated: false, legacyUpgrade: false };
    }
    const fresh = typeof isFreshInstall === 'boolean'
      ? isFreshInstall
      : !(configFile && fs.existsSync(configFile));
    if (fresh) {
      const tok = generateRandomAuthToken();
      if (writeAuthTokenFileSync(tokenFile, tok)) {
        return { token: tok, source: 'file', disabled: false, generated: true, legacyUpgrade: false };
      }
    }
    return { token: '', source: 'none', disabled: false, generated: false, legacyUpgrade: !fresh };
  }

  function enableGeneratedToken() {
    const envSt = readEnvState();
    if (envSt && envSt.token) {
      return { ok: false, msg: `当前已通过环境变量 ${envSt.envKey} 固定配置访问口令` };
    }
    if (envSt && envSt.disabled) {
      return { ok: false, msg: `当前环境变量 ${envSt.envKey} 已显式关闭口令保护，请移除后再启用` };
    }
    const tok = generateRandomAuthToken();
    if (!writeAuthTokenFileSync(tokenFile, tok)) {
      return { ok: false, msg: '写入 data/auth-token 失败，请检查目录写权限' };
    }
    return { ok: true, token: tok, source: 'file' };
  }

  return {
    tokenFile,
    resolveState,
    getActiveToken: () => resolveState().token,
    init,
    enableGeneratedToken
  };
}

/**
 * 校验 Host 头是否严格为本机回环主机名（防 DNS Rebinding）
 */
function isLoopbackHostHeader(rawHost) {
  const s = String(rawHost || '').trim().toLowerCase();
  if (!s || /[\s/@\\]/.test(s)) return false;
  if (s.startsWith('[')) {
    const m = s.match(/^\[([^\]]+)\](?::\d{1,5})?$/);
    return !!(m && m[1] === '::1');
  }
  const m = s.match(/^([^:]+)(?::\d{1,5})?$/);
  if (!m) return false;
  return m[1] === '127.0.0.1' || m[1] === 'localhost';
}

/**
 * 校验浏览器 Origin 头是否严格为同源本机回环（拒绝任意外部域及 Origin: null 沙盒盲打）
 */
function isSafeLoopbackOrigin(rawOrigin) {
  const s = String(rawOrigin || '').trim();
  if (!s || s.toLowerCase() === 'null') return false;
  let parsed;
  try {
    parsed = new URL(s);
  } catch (_) {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = (parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

/**
 * 本机回环免 Token 豁免硬约束：
 * 必须同时满足：
 *   1) 来源套接字确为本机回环 IP；
 *   2) Host 头严格为回环（防 DNS Rebinding）；
 *   3) Sec-Fetch-Site 不得为 cross-site；
 *   4) 若携带 Origin 或 Referer，必须严格为本机回环源（防浏览器跨站盲打及旧版 WebView GET CSRF）。
 */
function isSafeLoopbackBypass(req, remoteIp) {
  if (!isLoopbackIP(remoteIp)) return false;
  const headers = (req && req.headers) || {};
  if (!isLoopbackHostHeader(headers.host)) return false;
  const secFetchSite = String(headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') return false;
  if (headers.origin !== undefined && String(headers.origin).trim() !== '') {
    if (!isSafeLoopbackOrigin(headers.origin)) return false;
  }
  if (headers.referer !== undefined && String(headers.referer).trim() !== '') {
    if (!isSafeLoopbackOrigin(headers.referer)) return false;
  }
  return true;
}

/**
 * 检查是否通过环境变量强制要求本机回环请求也必须携带 Token
 */
function isLoopbackTokenRequired(envKeys = ['DESK_REQUIRE_LOOPBACK_TOKEN'], envObj = process.env) {
  for (const key of envKeys) {
    const raw = String(envObj[key] || '').trim().toLowerCase();
    if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') return true;
  }
  return false;
}

/**
 * 校验 HTTP 请求是否携带有效访问口令（支持 X-DeskHub-Token、Authorization Bearer、?token= 及受约束的本机回环豁免）
 */
function isRequestAuthorized(req, parsedUrl, expectedToken, options = {}) {
  const token = String(expectedToken || '').trim();
  if (!token) return true;
  const headers = (req && req.headers) || {};
  const rawHeader = String(headers['x-deskhub-token'] || headers['x-deskcore-token'] || headers['authorization'] || '')
    .replace(/^Bearer\s+/i, '')
    .trim();
  if (rawHeader && timingSafeTokenMatch(rawHeader, token)) return true;
  const queryTok = parsedUrl && parsedUrl.searchParams ? String(parsedUrl.searchParams.get('token') || '').trim() : '';
  if (queryTok && timingSafeTokenMatch(queryTok, token)) return true;
  if (options && options.allowLoopbackBypass && isSafeLoopbackBypass(req, options.remoteIp)) {
    return true;
  }
  return false;
}

/**
 * 构造扫码配对 URL：使用 URL Fragment (#token=...) 内嵌访问口令，避免口令出现在 HTTP 请求行、服务端日志或 Referer 中
 */
function buildPairingUrl(baseUrl, token) {
  const raw = String(baseUrl || '').trim();
  const tok = String(token || '').trim();
  if (!raw || !tok) return raw;
  const hashIdx = raw.indexOf('#');
  const encoded = 'token=' + encodeURIComponent(tok);
  if (hashIdx === -1) return raw + '#' + encoded;
  const prefix = raw.slice(0, hashIdx);
  const frag = raw.slice(hashIdx + 1).replace(/(?:^|&)token=[^&]*/g, '').replace(/^&+|&+$/g, '');
  return prefix + '#' + (frag ? frag + '&' + encoded : encoded);
}

/**
 * 校验外部 Webhook / Widget URL，阻断非 HTTP(S) 协议、云元数据地址 (169.254.x.x) 与本服务自身端口递归调用
 */
function validateExternalHttpUrl(rawUrl, { selfPort = 0, allowLocalhost = true } = {}) {
  const s = String(rawUrl || '').trim();
  if (!s || s.length > 1024 || /[\r\n\0]/.test(s)) {
    return { ok: false, msg: 'URL 格式无效' };
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch (_) {
    return { ok: false, msg: 'URL 解析失败' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, msg: '仅支持 http/https 协议' };
  }
  const host = (parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === '0.0.0.0' || host === '::') {
    return { ok: false, msg: '禁止访问未指定目标地址' };
  }
  // 阻断云厂商 IMDS 元数据地址（AWS/Azure/GCP 169.254.0.0/16 与阿里云 IMDS）
  const octets = host.split('.');
  const isCloudImds = host.startsWith('169.254.')
    || host === 'metadata.google.internal'
    || (octets.length === 4 && octets[0] === '100' && octets[1] === '100' && octets[2] === '100' && octets[3] === '200');
  if (isCloudImds) {
    return { ok: false, msg: '安全限制：已阻止访问保留元数据地址' };
  }
  const isLocal = host === '127.0.0.1' || host === '::1' || host === 'localhost';
  if (isLocal && !allowLocalhost) {
    return { ok: false, msg: '安全限制：禁止访问本机回环地址' };
  }
  const effPort = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
  if (selfPort > 0 && effPort === selfPort && (isLocal || host.startsWith('192.168.') || host.startsWith('10.'))) {
    if (parsed.pathname.startsWith('/api/custom-action') || parsed.pathname.startsWith('/api/action') || parsed.pathname.startsWith('/api/widgets')) {
      return { ok: false, msg: '安全限制：禁止配置指向本服务自身的递归接口' };
    }
  }
  return { ok: true, url: parsed.toString(), parsed };
}

/**
 * 校验主机本地应用启动目标：禁止 Shell 元字符、控制字符与远程 UNC 共享路径 (\\server\share)
 */
function isSafeAppTarget(rawTarget) {
  const s = String(rawTarget || '').trim();
  if (!s || s.length > 320) return false;
  if (/[&|;<>`$\r\n\0]/.test(s)) return false;
  // 阻断 UNC 网络共享可执行路径与 file:// 远程路径，防止局域网 SMB 远程载荷拉起
  if (/^(\\\\|\/\/)/.test(s) || /^file:/i.test(s)) return false;
  // 阻断直接调用高危命令行解释器附带参数
  if (/^(cmd|powershell|pwsh|wscript|cscript|mshta|rundll32|regsvr32)(\.exe)?\s+/i.test(s)) return false;
  return true;
}

/**
 * 保护 customActions 中的 type='app' 条目：
 * 当服务端未开启 Token 且请求来自非本机局域网 IP 时，禁止远程静默注入新的主机可执行路径
 */
function guardCustomActionsWrite(incomingActions, existingActions, { isLoopback = false, tokenConfigured = false } = {}) {
  const incoming = Array.isArray(incomingActions) ? incomingActions : [];
  if (isLoopback || tokenConfigured) {
    return { actions: incoming, blockedAppWrite: false };
  }
  const existingAppSet = new Set(
    (Array.isArray(existingActions) ? existingActions : [])
      .filter(a => a && a.type === 'app' && a.id && a.target)
      .map(a => `${a.id}::${a.target}`)
  );
  let blockedAppWrite = false;
  const filtered = incoming.filter(a => {
    if (!a || a.type !== 'app') return true;
    const key = `${a.id}::${a.target}`;
    if (existingAppSet.has(key)) return true;
    blockedAppWrite = true;
    return false;
  });
  return { actions: filtered, blockedAppWrite };
}

/**
 * 原子写入 JSON 文件（先写同目录临时文件再 rename，防止掉电或并发强杀产生 0 字节损坏配置）
 */
function writeJsonAtomicSync(filePath, data) {
  if (!filePath) return false;
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const json = JSON.stringify(data, null, 2);
  const tmpFile = `${filePath}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    fs.writeFileSync(tmpFile, json, 'utf8');
    try {
      fs.renameSync(tmpFile, filePath);
    } catch (_) {
      // Windows 下目标文件被杀毒/索引瞬时锁定时回退直接写入
      fs.writeFileSync(filePath, json, 'utf8');
      try { fs.unlinkSync(tmpFile); } catch (_) {}
    }
    return true;
  } catch (_) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    return false;
  }
}

/**
 * 安全流式读取 HTTP 请求体（Buffer 拼接避免跨 TCP 分包的 UTF-8 多字节字符乱码，超限优雅返回 __tooLarge）
 */
function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;

    function done(val) {
      if (settled) return;
      settled = true;
      resolve(val);
    }

    req.on('data', (chunk) => {
      if (tooLarge) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      total += buf.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (tooLarge) return done({ __tooLarge: true });
      if (!chunks.length) return done({});
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return done({});
      try {
        const parsed = JSON.parse(raw);
        return done(parsed && typeof parsed === 'object' ? parsed : { body: String(parsed) });
      } catch (_) {
        const params = new URLSearchParams(raw);
        if (params.has('title') || params.has('content') || params.has('msg') || params.has('body') || params.has('text') || params.has('source')) {
          const obj = {};
          for (const [k, v] of params.entries()) obj[k] = v;
          return done(obj);
        }
        return done({ body: raw.slice(0, 2000) });
      }
    });

    req.on('error', () => done({}));
  });
}

module.exports = {
  isLoopbackIP,
  isAllowedIP,
  timingSafeTokenMatch,
  isTokenExplicitlyDisabled,
  generateRandomAuthToken,
  writeAuthTokenFileSync,
  createAuthTokenManager,
  isLoopbackHostHeader,
  isSafeLoopbackOrigin,
  isSafeLoopbackBypass,
  isLoopbackTokenRequired,
  isRequestAuthorized,
  buildPairingUrl,
  validateExternalHttpUrl,
  isSafeAppTarget,
  guardCustomActionsWrite,
  writeJsonAtomicSync,
  readJsonBody
};
