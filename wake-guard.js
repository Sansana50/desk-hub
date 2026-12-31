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
  isRequestAuthorized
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
  pollIntervalMs = 250
} = {}) {
  const authManager = createAuthTokenManager({
    dataDir,
    configFile,
    envKeys: ['DESK_HUB_TOKEN']
  });

  let activeWakePromise = null;

  function getActiveToken() {
    return authManager.resolveState().token;
  }

  async function ensureHubRunning() {
    if (activeWakePromise) return activeWakePromise;
    activeWakePromise = (async () => {
      const t0 = Date.now();
      const alreadyUp = await probeHubHealth(hubPort, 650);
      if (alreadyUp) {
        return {
          ok: true,
          alreadyRunning: true,
          started: false,
          hubReady: true,
          hubPort,
          elapsedMs: Date.now() - t0,
          msg: 'Desk Hub 服务已在线'
        };
      }

      let pid = null;
      try {
        pid = spawnHubServer(serverScriptPath, workDir);
      } catch (err) {
        return {
          ok: false,
          alreadyRunning: false,
          started: false,
          hubReady: false,
          hubPort,
          msg: '拉起 Desk Hub 失败：' + (err && err.message ? err.message : String(err))
        };
      }

      const deadline = Date.now() + waitReadyTimeoutMs;
      let ready = false;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));
        if (await probeHubHealth(hubPort, 600)) {
          ready = true;
          break;
        }
      }

      return {
        ok: ready,
        alreadyRunning: false,
        started: true,
        hubReady: ready,
        pid,
        hubPort,
        elapsedMs: Date.now() - t0,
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
      const expectedTok = getActiveToken();
      const allowLoopbackBypass = !isLoopbackTokenRequired(['DESK_REQUIRE_LOOPBACK_TOKEN', 'DESK_HUB_REQUIRE_LOOPBACK_TOKEN']);

      if (urlPath === '/api/wake-health' && req.method === 'GET') {
        const hubOnline = await probeHubHealth(hubPort, 600);
        return sendJson(res, 200, {
          ok: true,
          guard: true,
          hostOnline: true,
          hubPort,
          hubOnline,
          authRequired: !!expectedTok,
          uptimeSec: Math.floor(process.uptime())
        });
      }

      if (urlPath === '/api/wake-service' && req.method === 'POST') {
        const authed = isRequestAuthorized(req, parsedUrl, expectedTok, { remoteIp, allowLoopbackBypass });
        if (!authed) {
          return sendJson(res, 401, {
            ok: false,
            authError: true,
            hostOnline: true,
            msg: '访问口令无效，拒绝拉起 Desk Hub 服务'
          });
        }
        const result = await ensureHubRunning();
        return sendJson(res, result.ok ? 200 : 503, result);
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
