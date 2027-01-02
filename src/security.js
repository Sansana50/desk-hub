// =========================================================================
// Desk Hub · 网络边界、常量时间鉴权、SSRF 防护与原子 I/O 安全模块 (src/security.js)
// =========================================================================

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

/**
 * 统一归一化远端 IP（剥离 ::ffff: 与 IPv6 zone-id，并将十六进制 IPv4-mapped IPv6 解码为点分 IPv4）
 */
function normalizeRemoteIp(rawIp) {
  if (!rawIp) return '';
  const raw = String(rawIp).trim();
  if (!raw) return '';
  let ip = raw.replace(/^::ffff:/i, '').replace(/%.*$/, '').toLowerCase();
  const hexMapped = ip.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (/^::ffff:/i.test(raw) && hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    ip = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return ip;
}

/**
 * 判断来源 IP 是否为本机回环地址
 */
function isLoopbackIP(rawIp) {
  const ip = normalizeRemoteIp(rawIp);
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

/**
 * 仅放行本机回环、RFC1918 IPv4 私网、Tailscale CGNAT (100.64.0.0/10) 及 IPv6 本地私网 (ULA/Link-Local)
 */
function isAllowedIP(rawIp) {
  const ip = normalizeRemoteIp(rawIp);
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;

  // IPv6 ULA (fc00::/7 -> fc00..fdff) 与 Link-Local (fe80::/10)
  if (ip.includes(':')) {
    if (/^(fc|fd)[0-9a-f]{2}:/i.test(ip)) return true;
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
 * 常量时间 Token 比对（SHA-256 定长化，消除长度与时序侧信道；严格 Fail-Closed：空期望口令一律返回 false）
 */
function timingSafeTokenMatch(provided, expected) {
  const exp = String(expected || '').trim();
  if (!exp) return false;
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
  const tmpFile = `${tokenFilePath}.${process.pid}.${Date.now().toString(36)}.${crypto.randomBytes(6).toString('hex')}.tmp`;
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
 *
 * Fail-Closed 保障（杜绝 Silent Fail-Open）：
 * - 若 data/auth-token 曾成功加载过有效口令，运行期遇到杀毒软件瞬时锁文件、权限异常或被误删，
 *   优先继续沿用进程内最后一次有效口令（source: 'file-cached'）并输出限频告警，绝不静默降级为无认证。
 * - 若文件存在但首次读取失败、为目录或内容意外为空，且无进程内缓存，则返回 failClosed: true，
 *   上层安全守卫必须拒绝受保护接口请求（503/401），绝不放行。
 */
function createAuthTokenManager({
  dataDir,
  configFile,
  envKeys = ['DESK_HUB_TOKEN'],
  envObj = process.env,
  nowFn = () => Date.now(),
  logger = console
} = {}) {
  const tokenFile = path.join(String(dataDir || '.'), 'auth-token');
  let lastKnownFileToken = '';
  let observedFileToken = false;
  let initWriteFailed = false;
  let lastWarnAt = 0;

  function warnThrottled(msg, isError = false) {
    const now = nowFn();
    if (now - lastWarnAt < 60000) return;
    lastWarnAt = now;
    try {
      if (isError && logger && typeof logger.error === 'function') logger.error(msg);
      else if (logger && typeof logger.warn === 'function') logger.warn(msg);
    } catch (_) {}
  }

  function readEnvState() {
    for (const key of envKeys) {
      if (!Object.prototype.hasOwnProperty.call(envObj, key)) continue;
      const raw = String(envObj[key] || '').trim();
      if (!raw) continue;
      if (isTokenExplicitlyDisabled(raw)) {
        return { token: '', source: 'env-disabled', envKey: key, disabled: true, failClosed: false };
      }
      return { token: raw, source: 'env', envKey: key, disabled: false, failClosed: false };
    }
    return null;
  }

  let cachedFileSig = '';
  let cachedFileState = null;

  function readFileState() {
    let stat = null;
    try {
      stat = fs.statSync(tokenFile);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        cachedFileSig = '';
        cachedFileState = null;
        if (observedFileToken && lastKnownFileToken) {
          warnThrottled(`[DeskSecurity] 检测到持久化口令文件缺失 (${tokenFile})，继续保持内存缓存口令保护（拒绝降级为无认证）`);
          return {
            token: lastKnownFileToken,
            source: 'file-cached',
            disabled: false,
            failClosed: false,
            warning: 'auth-token-missing-using-cache'
          };
        }
        return null;
      }
      stat = null;
    }

    const sig = stat && stat.isFile() ? `${stat.mtimeMs}:${stat.size}` : '';
    if (sig && sig === cachedFileSig && cachedFileState) {
      return { ...cachedFileState };
    }

    try {
      const raw = fs.readFileSync(tokenFile, 'utf8').trim();
      if (!raw) {
        cachedFileSig = '';
        cachedFileState = null;
        if (observedFileToken && lastKnownFileToken) {
          warnThrottled(`[DeskSecurity] 口令文件意外为空 (${tokenFile})，已继续沿用内存缓存口令保护`);
          return {
            token: lastKnownFileToken,
            source: 'file-cached',
            disabled: false,
            failClosed: false,
            warning: 'auth-token-empty-using-cache'
          };
        }
        warnThrottled(`[DeskSecurity] 口令文件存在但内容为空 (${tokenFile})，已进入 Fail-Closed 保护模式`, true);
        return {
          token: '',
          source: 'file-error',
          disabled: false,
          failClosed: true,
          warning: 'auth-token-empty'
        };
      }
      if (isTokenExplicitlyDisabled(raw)) {
        observedFileToken = false;
        lastKnownFileToken = '';
        initWriteFailed = false;
        const stObj = { token: '', source: 'file-disabled', disabled: true, failClosed: false };
        if (sig) { cachedFileSig = sig; cachedFileState = stObj; }
        return stObj;
      }
      observedFileToken = true;
      lastKnownFileToken = raw;
      initWriteFailed = false;
      const stObj = { token: raw, source: 'file', disabled: false, failClosed: false };
      if (sig) { cachedFileSig = sig; cachedFileState = stObj; }
      return stObj;
    } catch (err) {
      cachedFileSig = '';
      cachedFileState = null;
      const errMsg = err && err.message ? err.message : String(err);
      if (observedFileToken && lastKnownFileToken) {
        warnThrottled(`[DeskSecurity] 读取口令文件失败 (${errMsg})，已沿用内存缓存口令防止瞬时锁导致裸奔`);
        return {
          token: lastKnownFileToken,
          source: 'file-cached',
          disabled: false,
          failClosed: false,
          warning: 'auth-token-unreadable-using-cache'
        };
      }
      warnThrottled(`[DeskSecurity] 读取口令文件失败 (${errMsg})，已进入 Fail-Closed 保护模式`, true);
      return {
        token: '',
        source: 'file-error',
        disabled: false,
        failClosed: true,
        warning: 'auth-token-unreadable'
      };
    }
  }

  function resolveState() {
    const envSt = readEnvState();
    if (envSt) return envSt;
    const fileSt = readFileState();
    if (fileSt) return fileSt;
    if (initWriteFailed) {
      return {
        token: '',
        source: 'file-error',
        disabled: false,
        failClosed: true,
        warning: 'auth-token-init-write-failed'
      };
    }
    return { token: '', source: 'none', disabled: false, failClosed: false };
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
        observedFileToken = true;
        lastKnownFileToken = tok;
        initWriteFailed = false;
        return { token: tok, source: 'file', disabled: false, failClosed: false, generated: true, legacyUpgrade: false };
      }
      // 全新安装写盘失败时必须进入 Fail-Closed，绝不静默降级为无认证裸奔
      initWriteFailed = true;
      warnThrottled(`[DeskSecurity] 全新安装生成初始口令写入失败 (${tokenFile})，已进入 Fail-Closed 保护模式`, true);
      return {
        token: '',
        source: 'file-error',
        disabled: false,
        failClosed: true,
        generated: false,
        legacyUpgrade: false,
        warning: 'auth-token-init-write-failed'
      };
    }
    return { token: '', source: 'none', disabled: false, failClosed: false, generated: false, legacyUpgrade: !fresh };
  }

  function enableGeneratedToken({ rotate = false } = {}) {
    const envSt = readEnvState();
    if (envSt && envSt.token) {
      return { ok: false, msg: `当前已通过环境变量 ${envSt.envKey} 固定配置访问口令` };
    }
    if (envSt && envSt.disabled) {
      return { ok: false, msg: `当前环境变量 ${envSt.envKey} 已显式关闭口令保护，请移除后再启用` };
    }
    if (!rotate) {
      const curFile = readFileState();
      if (curFile && curFile.source === 'file' && curFile.token) {
        return { ok: true, token: curFile.token, source: 'file', alreadyEnabled: true };
      }
    }
    const tok = generateRandomAuthToken();
    if (!writeAuthTokenFileSync(tokenFile, tok)) {
      return { ok: false, msg: '写入 data/auth-token 失败，请检查目录权限并确认该路径不是同名目录' };
    }
    observedFileToken = true;
    lastKnownFileToken = tok;
    initWriteFailed = false;
    cachedFileSig = '';
    cachedFileState = null;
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
  // 若携带代理转发头，说明请求来自反向代理后的外部客户端，严禁享受本机回环豁免
  if (headers['x-forwarded-for'] || headers.forwarded) return false;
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
 * 校验 HTTP 请求是否携带有效访问口令（严格 Fail-Closed 原语）：
 * - 默认仅接受请求头（X-DeskHub-Token / X-DeskCore-Token / Authorization Bearer；
 *   options.acceptSensorHeader=true 时额外接受 X-DeskSensor-Token，仅限传感器上报）；
 * - 空期望口令默认拒绝，仅当 options.allowUnauthenticated === true 时显式放行无口令模式；
 * - 默认拒绝 URL 查询串 ?token=，仅当 options.allowQueryToken === true 时显式兼容；
 * - options.failClosed === true 时强制拒绝，绝不 Fail-Open。
 */
function isRequestAuthorized(req, parsedUrl, expectedToken, options = {}) {
  if (options && options.failClosed) return false;
  const token = String(expectedToken || '').trim();
  if (!token) {
    if (options && options.allowUnauthenticated === true) return true;
    // 存量未配口令且非显式 off 时：仅允许本机安全回环豁免（便于本机管理与一键启用口令），局域网严格 Fail-Closed 拒绝
    if (options && options.allowLoopbackBypass && isSafeLoopbackBypass(req, options.remoteIp)) {
      return true;
    }
    return false;
  }
  const headers = (req && req.headers) || {};
  const candidates = [];
  if (options && options.acceptSensorHeader && headers['x-desksensor-token']) {
    candidates.push(headers['x-desksensor-token']);
  }
  if (headers['x-deskhub-token']) candidates.push(headers['x-deskhub-token']);
  if (headers['x-deskcore-token']) candidates.push(headers['x-deskcore-token']);
  if (headers['authorization']) candidates.push(headers['authorization']);
  for (const raw of candidates) {
    const cleaned = String(raw || '').replace(/^Bearer\s+/i, '').trim();
    if (cleaned && timingSafeTokenMatch(cleaned, token)) return true;
  }
  if (options && options.allowQueryToken === true) {
    const queryTok = parsedUrl && parsedUrl.searchParams ? String(parsedUrl.searchParams.get('token') || '').trim() : '';
    if (queryTok && timingSafeTokenMatch(queryTok, token)) return true;
  }
  if (options && options.allowLoopbackBypass && isSafeLoopbackBypass(req, options.remoteIp)) {
    return true;
  }
  return false;
}

/**
 * 轻量滑动窗口速率限制器（按 IP/Key 限流，5 秒 sweep 节流 + 真 LRU 活跃刷新，零第三方依赖）
 */
function createRateLimiter({
  windowMs = 60 * 1000,
  max = 30,
  maxKeys = 256,
  sweepIntervalMs = 5000,
  nowFn = () => Date.now()
} = {}) {
  const buckets = new Map();
  let lastSweepAt = 0;

  function sweep(now) {
    lastSweepAt = now;
    const cutoff = now - windowMs;
    for (const [k, arr] of buckets.entries()) {
      const kept = arr.filter(ts => ts > cutoff);
      if (kept.length === 0) buckets.delete(k);
      else buckets.set(k, kept);
    }
    while (buckets.size > maxKeys) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }

  function touchLru(key, active) {
    // JS Map 按插入序迭代：先 delete 再 set 刷新活跃客户端至尾部，防止被优先驱逐
    if (buckets.has(key)) buckets.delete(key);
    buckets.set(key, active);
    if (buckets.size > maxKeys) {
      if (nowFn() - lastSweepAt >= sweepIntervalMs) {
        sweep(nowFn());
      }
      while (buckets.size > maxKeys) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }
  }

  function check(rawKey, limitOverride) {
    const key = normalizeRemoteIp(rawKey) || String(rawKey || 'unknown').trim() || 'unknown';
    const limit = Number.isFinite(Number(limitOverride)) && Number(limitOverride) > 0 ? Number(limitOverride) : max;
    const now = nowFn();
    const cutoff = now - windowMs;
    if (buckets.size > maxKeys && (now - lastSweepAt) >= sweepIntervalMs) sweep(now);
    const prev = buckets.get(key) || [];
    const active = prev.filter(ts => ts > cutoff);
    if (active.length >= limit) {
      touchLru(key, active);
      const retryAfterMs = Math.max(1000, (active[0] + windowMs) - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(retryAfterMs / 1000)
      };
    }
    active.push(now);
    touchLru(key, active);
    return {
      allowed: true,
      remaining: Math.max(0, limit - active.length),
      retryAfterSec: 0
    };
  }

  function reset() {
    buckets.clear();
    lastSweepAt = 0;
  }

  return { check, reset };
}

/**
 * 轻量并发闸门（防止昂贵外部请求如 TTS 合成被打爆）
 */
function createConcurrencyLimiter(maxConcurrent = 2) {
  const limit = Math.max(1, parseInt(maxConcurrent, 10) || 1);
  let active = 0;

  function acquire() {
    if (active >= limit) return null;
    active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
    };
  }

  return {
    acquire,
    getActiveCount: () => active,
    maxConcurrent: limit
  };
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
 * 归一化 URL hostname：去掉 IPv6 方括号与域名末尾点号，并将 IPv4-mapped IPv6（点分或 WHATWG 十六进制）还原为标准 IPv4
 */
function normalizeUrlHostname(rawHost) {
  let h = String(rawHost || '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  h = h.replace(/\.+$/, '');
  const dotted = h.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return dotted[1];
  const hex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return h;
}

/**
 * 判断归一化后的主机名/IP 是否属于云厂商元数据 (IMDS)、未指定地址或 IPv6 链路本地地址 (fe80::/10)
 */
function isBlockedMetadataOrLinkLocalHost(rawHost) {
  const host = normalizeUrlHostname(rawHost);
  if (!host || host === '0.0.0.0' || host === '::') return true;
  const aliyunMeta = [100, 100, 100, 200].join('.');
  if (host === 'metadata.google.internal' || host === 'metadata' || host === aliyunMeta || host === 'fd00:ec2::254') return true;
  if (host.startsWith('169.254.')) return true;
  // RFC 4291: IPv6 组内仅省略前导零不省略尾零，fe80::/10 首组范围为 0xfe80-0xfebf（恒为 4 位十六进制；fe8::1 实为 0x0fe8 不属链路本地）
  if (/^fe[89ab][0-9a-f]:/i.test(host)) return true;
  return false;
}

let localNicCache = { at: 0, ips: null };

/**
 * 采集本机所有活跃网卡 IP（含回环、私网、Tailscale、IPv6 及 Docker 宿主机映射地址 DESK_CORE_PUBLIC_HOST），用于真网卡级自递归拦截（缓存 5s）
 */
function getLocalInterfaceIpSet(force = false) {
  const now = Date.now();
  if (!force && localNicCache.ips && (now - localNicCache.at) < 5000) {
    return localNicCache.ips;
  }
  const set = new Set(['127.0.0.1', '::1', 'localhost']);
  try {
    const ifaces = os.networkInterfaces();
    for (const addrs of Object.values(ifaces || {})) {
      for (const item of (addrs || [])) {
        if (!item || !item.address) continue;
        const norm = normalizeUrlHostname(String(item.address).replace(/%.*$/, ''));
        if (norm) set.add(norm);
      }
    }
  } catch (_) {}
  for (const envKey of ['DESK_CORE_PUBLIC_HOST', 'DESK_ADVERTISE_HOST']) {
    const raw = String(process.env[envKey] || '').trim();
    if (!raw) continue;
    try {
      const u = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
      const h = normalizeUrlHostname(u.hostname);
      if (h) set.add(h);
    } catch (_) {}
  }
  localNicCache = { at: now, ips: set };
  return set;
}

function isLocalMachineAddress(rawHost) {
  const host = normalizeUrlHostname(String(rawHost || '').replace(/%.*$/, ''));
  if (!host) return false;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('127.')) return true;
  return getLocalInterfaceIpSet().has(host);
}

/**
 * 判断归一化后的 IP 是否属于 RFC1918 私网、Tailscale/CGNAT (100.64.0.0/10) 或 IPv6 ULA (fc00::/7)
 */
function isPrivateOrCgnatIp(rawHost) {
  const host = normalizeUrlHostname(String(rawHost || '').replace(/%.*$/, ''));
  if (!host) return false;
  if (host.includes(':')) {
    return /^(fc|fd)[0-9a-f]{2}:/i.test(host);
  }
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || !parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return false;
  }
  if (parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

/**
 * 校验外部 Webhook / Widget URL：
 * - 阻断非 HTTP(S) 协议、云元数据 (169.254/16, fe80::/10, AWS IPv6 IMDS, IPv6-mapped)；
 * - 与 src/outbound-fetch.js 保持严格一致：默认禁回环 (allowLocalhost=false) 且默认禁私网 (allowPrivateLan=false)，
 *   需由调用方按场景显式授权私网；
 * - 基于本机真实网卡集合 (os.networkInterfaces) 拦截指向自身端口 (selfPort) 的全路径自递归。
 */
function validateExternalHttpUrl(rawUrl, { selfPort = 0, allowLocalhost = false, allowPrivateLan = false } = {}) {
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
  const host = normalizeUrlHostname(parsed.hostname);
  if (!host || host === '0.0.0.0' || host === '::') {
    return { ok: false, msg: '禁止访问未指定目标地址' };
  }
  if (isBlockedMetadataOrLinkLocalHost(host)) {
    return { ok: false, msg: '安全限制：已阻止访问保留元数据或链路本地地址' };
  }
  const isLocal = host === '127.0.0.1' || host === '::1' || host === 'localhost' || host.startsWith('127.');
  if (isLocal && !allowLocalhost) {
    return { ok: false, msg: '安全限制：禁止访问本机回环地址' };
  }
  if (!allowPrivateLan && isPrivateOrCgnatIp(host)) {
    return { ok: false, msg: '安全限制：当前接口禁止访问私有局域网或 Tailscale 地址' };
  }
  const effPort = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
  if (selfPort > 0 && effPort === Number(selfPort) && isLocalMachineAddress(host)) {
    return { ok: false, msg: '安全限制：禁止配置指向本机服务自身端口的递归地址' };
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
  const tmpFile = `${filePath}.${process.pid}.${Date.now().toString(36)}.${crypto.randomBytes(6).toString('hex')}.tmp`;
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
 * 带外状态信封流式读取 HTTP 请求体（Buffer 拼接防 UTF-8 分包乱码，
 * 返回 { ok, body, error: null | 'too_large' | 'timeout' | 'aborted' | 'error' }，
 * 彻底消除带内 __tooLarge/__timeout 命名空间污染，并在异常/超时/断连时自动清理监听器）。
 */
function readJsonBodyResult(req, maxBytes = 64 * 1024, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;
    let timer = null;

    function cleanupListeners() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof req.removeListener === 'function') {
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.removeListener('error', onError);
        req.removeListener('aborted', onAborted);
        req.removeListener('close', onClose);
      }
    }

    function done(result) {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolve(result);
    }

    function onData(chunk) {
      if (tooLarge || settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      total += buf.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    }

    function onEnd() {
      if (tooLarge) return done({ ok: false, body: {}, error: 'too_large' });
      if (!chunks.length) return done({ ok: true, body: {}, error: null });
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return done({ ok: true, body: {}, error: null });
      try {
        const parsed = JSON.parse(raw);
        const body = (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
          ? parsed
          : { body: String(parsed) };
        return done({ ok: true, body, error: null });
      } catch (_) {
        return done({ ok: false, body: {}, error: 'invalid_json' });
      }
    }

    function onError() {
      done({ ok: false, body: {}, error: 'error' });
    }

    function onAborted() {
      done({ ok: false, body: {}, error: 'aborted' });
    }

    function onClose() {
      if (!settled && !req.complete) {
        done({ ok: false, body: {}, error: 'aborted' });
      }
    }

    const parsedTimeout = Number(timeoutMs);
    if (Number.isFinite(parsedTimeout) && parsedTimeout > 0) {
      timer = setTimeout(() => {
        done({ ok: false, body: {}, error: 'timeout' });
      }, parsedTimeout);
      if (typeof timer.unref === 'function') timer.unref();
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

/**
 * 路由层统一请求体读取与异常拦截助手：
 * 遇到超限(413) / 超时(408) / 半途断连或流错误(400/静默结束) 时立即响应并返回 null，
 * 杜绝业务写路由在连接异常时带着空对象执行副作用（如清空剪贴板、覆盖配置）。
 */
async function readBodyOrReject(req, res, {
  maxBytes = 64 * 1024,
  timeoutMs = 10000,
  tooLargeMsg = '请求体过大',
  timeoutMsg = '请求体读取超时',
  abortedMsg = '请求连接已中断或读取失败',
  invalidJsonMsg = '请求体必须为合法 JSON',
  unsupportedMediaMsg = '仅支持 application/json 请求体',
  sendJson
} = {}) {
  const emit = typeof sendJson === 'function'
    ? sendJson
    : (resp, code, obj) => {
        const buf = Buffer.from(JSON.stringify(obj), 'utf8');
        resp.writeHead(code, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': buf.length
        });
        resp.end(buf);
      };
  // 拦截浏览器表单/纯文本简单请求（防旧版浏览器绕过预检 CSRF）
  const ctHeader = String((req && req.headers && req.headers['content-type']) || '').trim().toLowerCase();
  if (ctHeader) {
    const mediaType = ctHeader.split(';')[0].trim();
    if (mediaType && mediaType !== 'application/json' && !mediaType.endsWith('+json')) {
      if (res && !res.writableEnded && !res.destroyed) {
        emit(res, 415, { ok: false, msg: unsupportedMediaMsg });
      }
      return null;
    }
  }
  const r = await readJsonBodyResult(req, maxBytes, timeoutMs);
  if (r.ok) return r.body;
  if (res && !res.writableEnded && !res.destroyed) {
    if (r.error === 'too_large') {
      emit(res, 413, { ok: false, msg: tooLargeMsg });
    } else if (r.error === 'timeout') {
      emit(res, 408, { ok: false, msg: timeoutMsg });
    } else if (r.error === 'invalid_json') {
      emit(res, 400, { ok: false, msg: invalidJsonMsg });
    } else {
      emit(res, 400, { ok: false, aborted: r.error === 'aborted', msg: abortedMsg });
    }
  }
  return null;
}

/**
 * @deprecated 请勿在服务端新路由中使用（带内哨兵仅保留给历史单测兼容）；
 * 服务端 HTTP 路由请统一使用 `readBodyOrReject` 或带外信封 `readJsonBodyResult`。
 */
async function readJsonBody(req, maxBytes = 64 * 1024, timeoutMs = 10000) {
  const r = await readJsonBodyResult(req, maxBytes, timeoutMs);
  if (r.ok) return r.body;
  if (r.error === 'too_large') return { __tooLarge: true };
  if (r.error === 'timeout') return { __timeout: true };
  if (r.error === 'aborted') return { __aborted: true };
  return { __error: true };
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
  createRateLimiter,
  createConcurrencyLimiter,
  buildPairingUrl,
  normalizeUrlHostname,
  isBlockedMetadataOrLinkLocalHost,
  getLocalInterfaceIpSet,
  isLocalMachineAddress,
  isPrivateOrCgnatIp,
  validateExternalHttpUrl,
  isSafeAppTarget,
  guardCustomActionsWrite,
  writeJsonAtomicSync,
  readJsonBodyResult,
  readBodyOrReject,
  readJsonBody
};
