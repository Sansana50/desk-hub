// =========================================================================
// Desk Hub · 极轻量独立服务唤醒守卫 (wake-guard.js)
// 职责：
//   当 PC 主机开机在线但 Desk Hub 主服务 (:8899) 被关闭或意外退出时，
//   响应来自平板 Desk Core 的认证请求 (POST /api/wake-service)，自动以
//   独立后台进程重新拉起同目录的 server.js，避免平板对已开机的电脑误发 WOL。
// 安全：
//   - 零第三方依赖，仅放行本机回环 / 私有局域网 / Tailscale
//   - 动态共用 Desk Hub 同一份 data/auth-token（或 DESK_HUB_TOKEN）
//   - 仅允许拉起写死的本地 server.js，绝不接受外部命令参数
// =========================================================================

'use strict';

const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const {
  isAllowedIP,
  createAuthTokenManager,
  isLoopbackTokenRequired,
  isRequestAuthorized,
  createRateLimiter
} = require('./src/security');

const WAKE_PORT = parseInt(process.env.DESK_HUB_WAKE_PORT || '8898', 10);
const HUB_PORT = parseInt(process.env.DESK_HUB_PORT || '8899', 10);
const DATA_DIR = path.resolve(process.env.DESK_HUB_DATA_DIR || path.join(__dirname, 'data'));
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const HUB_SERVER_PATH = path.join(__dirname, 'server.js');

function sendJson(res, statusCode, payload) {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length
  });
  res.end(buf);
}

async function defaultProbeHubHealth(hubPort, timeoutMs = 650) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`http://127.0.0.1:${hubPort}/api/health`, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'DeskHubWakeGuard/1.0' }
    });
    if (!resp.ok) return false;
    const data = await resp.json().catch(() => null);
    return !!(data && data.ok);
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function defaultSpawnHubServer(serverScriptPath, workDir) {
  const child = spawn(process.execPath, [serverScriptPath], {
    cwd: workDir,
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  });
  child.unref();
  return child.pid || null;
}

function createWakeGuardServer({
  hubPort = HUB_PORT,
  dataDir = DATA_DIR,
  configFile = CONFIG_FILE,
  serverScriptPath = HUB_SERVER_PATH,
  workDir = __dirname,
  probeHubHealth = defaultProbeHubHealth,
  spawnHubServer = defaultSpawnHubServer,
  waitReadyTimeoutMs = 5500,
  pollIntervalMs = 250,
  spawnCooldownMs = 15000,
  spawnFailureWindowMs = 10 * 60 * 1000,
  maxSpawnFailures = 3,
  rateLimitWindowMs = 60 * 1000,
  rateLimitMax = 20,
  nowFn = () => Date.now()
} = {}) {
  const authManager = createAuthTokenManager({
    dataDir,
    configFile,
    envKeys: ['DESK_HUB_TOKEN'],
    nowFn
  });
  const wakeRateLimiter = createRateLimiter({
    windowMs: rateLimitWindowMs,
    max: rateLimitMax,
    nowFn
  });

  let activeWakePromise = null;
  let lastFailedSpawnAt = 0;
  let spawnFailureTimes = [];

  function pruneFailures(now) {
    const cutoff = now - spawnFailureWindowMs;
    spawnFailureTimes = spawnFailureTimes.filter(ts => ts > cutoff);
  }

  function checkSpawnCircuit(now) {
    pruneFailures(now);
    if (lastFailedSpawnAt > 0 && spawnCooldownMs > 0 && (now - lastFailedSpawnAt) < spawnCooldownMs) {
      const retryAfterSec = Math.max(1, Math.ceil((spawnCooldownMs - (now - lastFailedSpawnAt)) / 1000));
      return {
        blocked: true,
        retryAfterSec,
        failuresInWindow: spawnFailureTimes.length,
        msg: `上次拉起 Desk Hub 未能就绪，防崩溃风暴冷却中，请 ${retryAfterSec} 秒后重试`
      };
    }
    if (maxSpawnFailures > 0 && spawnFailureTimes.length >= maxSpawnFailures) {
      const retryAfterSec = Math.max(1, Math.ceil(((spawnFailureTimes[0] + spawnFailureWindowMs) - now) / 1000));
      return {
        blocked: true,
        retryAfterSec,
        failuresInWindow: spawnFailureTimes.length,
        msg: `连续 ${spawnFailureTimes.length} 次拉起 Desk Hub 失败，已触发熔断保护（请在本机运行 start.bat 查看启动报错，或 ${retryAfterSec} 秒后重试）`
      };
    }
    return { blocked: false, retryAfterSec: 0, failuresInWindow: spawnFailureTimes.length };
  }

  async function ensureHubRunning() {
    if (activeWakePromise) return activeWakePromise;
    activeWakePromise = (async () => {
      const t0 = nowFn();
      const alreadyUp = await probeHubHealth(hubPort, 650);
      if (alreadyUp) {
        spawnFailureTimes = [];
        lastFailedSpawnAt = 0;
        return {
          ok: true,
          alreadyRunning: true,
          started: false,
          hubReady: true,
          hubPort,
          elapsedMs: nowFn() - t0,
          msg: 'Desk Hub 服务已在线'
        };
      }

      const circuit = checkSpawnCircuit(nowFn());
      if (circuit.blocked) {
        return {
          ok: false,
          alreadyRunning: false,
          started: false,
          hubReady: false,
          circuitOpen: true,
          retryAfterSec: circuit.retryAfterSec,
          failuresInWindow: circuit.failuresInWindow,
          hubPort,
          msg: circuit.msg
        };
      }

      let pid = null;
      try {
        pid = spawnHubServer(serverScriptPath, workDir);
      } catch (err) {
        const failAt = nowFn();
        lastFailedSpawnAt = failAt;
        spawnFailureTimes.push(failAt);
        return {
          ok: false,
          alreadyRunning: false,
          started: false,
          hubReady: false,
          hubPort,
          msg: '拉起 Desk Hub 失败：' + (err && err.message ? err.message : String(err))
        };
      }

      // 实际等待子进程就绪始终以真实墙钟计时（与熔断/限流所用的逻辑时钟 nowFn 分离）
      const deadline = Date.now() + waitReadyTimeoutMs;
      let ready = false;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));
        if (await probeHubHealth(hubPort, 600)) {
          ready = true;
          break;
        }
      }

      if (ready) {
        spawnFailureTimes = [];
        lastFailedSpawnAt = 0;
      } else {
        const failAt = nowFn();
        lastFailedSpawnAt = failAt;
        spawnFailureTimes.push(failAt);
      }

      return {
        ok: ready,
        alreadyRunning: false,
        started: true,
        hubReady: ready,
        pid,
        hubPort,
        elapsedMs: nowFn() - t0,
        msg: ready
          ? '已自动拉起 Desk Hub 服务并确认就绪'
          : '已触发启动 Desk Hub，但等待健康就绪超时'
      };
    })();

    try {
      return await activeWakePromise;
    } finally {
      activeWakePromise = null;
    }
  }

  return http.createServer(async (req, res) => {
    try {
      const remoteIp = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
      if (!isAllowedIP(remoteIp)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden: Private LAN / Tailscale only');
        return;
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(req.url || '/', 'http://localhost');
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      const urlPath = parsedUrl.pathname;
      const authSt = authManager.resolveState();
      const expectedTok = authSt.token;
      const allowLoopbackBypass = !isLoopbackTokenRequired(['DESK_REQUIRE_LOOPBACK_TOKEN', 'DESK_HUB_REQUIRE_LOOPBACK_TOKEN']);

      if (urlPath === '/api/wake-health' && req.method === 'GET') {
        const hubOnline = await probeHubHealth(hubPort, 600);
        return sendJson(res, 200, {
          ok: true,
          guard: true,
          hostOnline: true,
          hubPort,
          hubOnline,
          authRequired: !!expectedTok || !!authSt.failClosed,
          authStatus: authSt.source,
          authError: !!authSt.failClosed,
          uptimeSec: Math.floor(process.uptime())
        });
      }

      if (urlPath === '/api/wake-service' && req.method === 'POST') {
        if (authSt.failClosed) {
          return sendJson(res, 503, {
            ok: false,
            authError: true,
            failClosed: true,
            hostOnline: true,
            msg: '访问口令文件异常不可读，唤醒守卫已进入 Fail-Closed 保护模式'
          });
        }
        const allowUnauthenticated = !!(authSt && !authSt.failClosed && !expectedTok && (authSt.disabled || authSt.source === 'legacy-open'));
        const authed = isRequestAuthorized(req, parsedUrl, expectedTok, {
          remoteIp,
          allowLoopbackBypass,
          allowQueryToken: false,
          allowUnauthenticated,
          failClosed: !!authSt.failClosed
        });
        if (!authed) {
          return sendJson(res, 401, {
            ok: false,
            authError: true,
            hostOnline: true,
            msg: '访问口令无效，拒绝拉起 Desk Hub 服务'
          });
        }
        // 鉴权通过后再计入业务限流，防止同出口 IP 下未认证流量耗尽合法唤醒额度
        const rl = wakeRateLimiter.check(remoteIp);
        if (!rl.allowed) {
          res.setHeader('Retry-After', String(rl.retryAfterSec));
          return sendJson(res, 429, {
            ok: false,
            rateLimited: true,
            retryAfterSec: rl.retryAfterSec,
            hostOnline: true,
            msg: `唤醒请求过于频繁，请 ${rl.retryAfterSec} 秒后再试`
          });
        }
        const result = await ensureHubRunning();
        const code = result.ok ? 200 : (result.circuitOpen ? 429 : 503);
        if (result.circuitOpen && result.retryAfterSec) {
          res.setHeader('Retry-After', String(result.retryAfterSec));
        }
        return sendJson(res, code, result);
      }

      return sendJson(res, 404, { ok: false, msg: 'Not Found' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, msg: 'Wake guard internal error' });
      }
    }
  });
}

if (require.main === module) {
  const srv = createWakeGuardServer();
  srv.listen(WAKE_PORT, '0.0.0.0', () => {
    console.log(`[DeskHubWakeGuard] Listening on 0.0.0.0:${WAKE_PORT} -> guards Desk Hub :${HUB_PORT}`);
  });
}

module.exports = {
  WAKE_PORT,
  HUB_PORT,
  createWakeGuardServer
};
