'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-test-data-'));
process.env.DESK_HUB_DATA_DIR = TEST_DATA_DIR;

const { decodeXmlEntities, extractOtpCode } = require('../src/otp');
const { extractJsonPath, createWidgetFetcher } = require('../src/widgets');
const { createHostPlatform } = require('../src/platform');
const { createDeskHubServer, APP_VERSION } = require('../server');

test.after(() => {
  try { fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
});

test('decodeXmlEntities 安全处理越界与非法代理对码点而不抛异常', () => {
  assert.equal(decodeXmlEntities('Hello &amp; &lt;World&gt; &#65; &#x42;'), 'Hello & <World> A B');
  // 极端畸形码点：> 0x10FFFF 及 UTF-16 Surrogate (0xD800..0xDFFF)
  assert.doesNotThrow(() => {
    const out = decodeXmlEntities('Bad &#xFFFFFF; &#xD800; &#9999999; ok');
    assert.equal(out, 'Bad    ok');
  });
});

test('extractOtpCode 精准提取验证码并排除年份、金额与普通数字干扰', () => {
  assert.equal(extractOtpCode('【阿里云】您的验证码为 482910，5分钟内有效。'), '482910');
  assert.equal(extractOtpCode('839201 是您的登录动态码，请勿泄露'), '839201');
  assert.equal(extractOtpCode('Your verification code is 7391. Valid for 10 mins.'), '7391');
  assert.equal(extractOtpCode('【菜鸟驿站】凭验证码 904218 取件'), '904218');

  // 不含验证码语义的普通通知不误判
  assert.equal(extractOtpCode('您的账户今日消费 128500 元，余额 3021 元'), null);
  assert.equal(extractOtpCode('Build #482910 passed in 2026'), null);
  // 紧跟年/元的数字不误提取为验证码
  assert.equal(extractOtpCode('2026年安全口令活动已开启，验证码：654321'), '654321');
});

test('extractJsonPath 与 createWidgetFetcher 支持嵌套提取、缓存并免疫原型链访问', async () => {
  const sample = {
    stargazers_count: 256,
    data: { items: [{ temp: 24.567 }, { temp: 26.1 }] }
  };
  assert.equal(extractJsonPath(sample, 'stargazers_count'), '256');
  assert.equal(extractJsonPath(sample, 'data.items[0].temp'), '24.57');
  assert.equal(extractJsonPath(sample, 'data.items.1.temp'), '26.1');
  assert.equal(extractJsonPath({ value: 'OK' }, ''), 'OK');

  // 原型链防御
  assert.equal(extractJsonPath(sample, '__proto__.toString'), null);
  assert.equal(extractJsonPath(sample, 'constructor.prototype'), null);

  let callCount = 0;
  const fetcher = createWidgetFetcher({
    selfPort: 8899,
    fetchFn: async () => {
      callCount++;
      return { ok: true, status: 200, text: async () => JSON.stringify({ metrics: { online: 19 } }) };
    }
  });

  const wCfg = [{ id: 'w1', icon: '🟢', label: 'Online', url: 'https://example.com/stats.json', jsonPath: 'metrics.online', unit: '人', refreshSec: 60 }];
  const r1 = await fetcher.evaluateWidgets(wCfg, false);
  const r2 = await fetcher.evaluateWidgets(wCfg, false);
  assert.equal(r1[0].ok, true);
  assert.equal(r1[0].value, '19');
  assert.equal(r2[0].value, '19');
  assert.equal(callCount, 1); // 命中内存 TTL 缓存

  // SSRF 地址直接阻断，不触发 fetchFn
  const rBlocked = await fetcher.evaluateWidgets([
    { id: 'w2', label: 'Meta', url: 'http://169.254.169.254/latest/meta-data', jsonPath: '' }
  ], true);
  assert.equal(rBlocked[0].ok, false);
  assert.equal(callCount, 1);
});

test('Desk Hub HTTP Server 集成测试：健康检查、Token 鉴权、SSE 总线与 413 保护', async () => {
  const prevTok = process.env.DESK_HUB_TOKEN;
  const prevLoopReq = process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
  process.env.DESK_HUB_TOKEN = 'unit-test-hub-token';
  process.env.DESK_REQUIRE_LOOPBACK_TOKEN = '1';
  const srv = createDeskHubServer();

  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. /api/health 与本机扫码内嵌口令 (/api/network, /qr)
    const hRes = await fetch(`${base}/api/health`);
    assert.equal(hRes.status, 200);
    const hJson = await hRes.json();
    assert.equal(hJson.ok, true);
    assert.equal(hJson.version, APP_VERSION);

    // 严格回环模式 (DESK_REQUIRE_LOOPBACK_TOKEN=1)：无口令本机访问 /api/network 与 /qr 绝不得内嵌口令，/api/auth/enable 返回 403
    const unauthNet = await (await fetch(`${base}/api/network`)).json();
    assert.equal(unauthNet.ok, true);
    assert.equal(unauthNet.authRequired, true);
    assert.equal(unauthNet.tokenEmbedded, false);
    assert.equal((await fetch(`${base}/api/auth/enable`, { method: 'POST' })).status, 403);

    // 携带有效口令后 /api/network 与 /qr 正常内嵌配对口令，且 HTML 明文不回显口令
    const netJson = await (await fetch(`${base}/api/network`, { headers: { 'X-DeskHub-Token': 'unit-test-hub-token' } })).json();
    assert.equal(netJson.ok, true);
    assert.equal(netJson.authRequired, true);
    assert.equal(netJson.tokenEmbedded, true);
    const qrHtml = await (await fetch(`${base}/qr`, { headers: { 'X-DeskHub-Token': 'unit-test-hub-token' } })).text();
    assert.match(qrHtml, /已自动内嵌访问口令/);
    assert.equal(qrHtml.includes('unit-test-hub-token'), false, '/qr HTML 文本不得明文泄露访问口令');

    // 2. 声明式默认拒绝校验：匿名与错误口令访问全部敏感 GET 读接口、写接口与 SSE 均严格返回 401
    for (const privPath of [
      '/api/notifications',
      '/api/notes',
      '/api/mi-health',
      '/api/status',
      '/api/config',
      '/api/widgets',
      '/api/extensions',
      '/api/media/cover',
      '/api/stream'
    ]) {
      assert.equal((await fetch(`${base}${privPath}`)).status, 401, `匿名 GET ${privPath} 必须返回 401`);
      assert.equal((await fetch(`${base}${privPath}`, {
        headers: { 'X-DeskHub-Token': 'wrong-token' }
      })).status, 401, `错误口令 GET ${privPath} 必须返回 401`);
    }

    const unauthNotify = await fetch(`${base}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test', body: '验证码 123456' })
    });
    assert.equal(unauthNotify.status, 401);

    // 携带正确口令后可正常读取通知、便签、状态与健康数据
    for (const okPath of ['/api/notifications', '/api/notes', '/api/mi-health', '/api/status', '/api/config', '/api/widgets', '/api/extensions']) {
      assert.equal((await fetch(`${base}${okPath}`, {
        headers: { 'X-DeskHub-Token': 'unit-test-hub-token' }
      })).status, 200, `认证 GET ${okPath} 应返回 200`);
    }

    // 3. 服务端默认拒绝 ?token= 查询串 SSE（401），仅允许请求头认证建立 SSE
    const sseQueryReject = await fetch(`${base}/api/stream?token=unit-test-hub-token`);
    assert.equal(sseQueryReject.status, 401, 'SSE 查询串 ?token= 必须被服务端拒绝 (401)');

    const c = new AbortController();
    const sseRes = await fetch(`${base}/api/stream`, {
      headers: { 'X-DeskHub-Token': 'unit-test-hub-token' },
      signal: c.signal
    });
    assert.equal(sseRes.status, 200);
    assert.match(String(sseRes.headers.get('content-type')), /text\/event-stream/);
    c.abort();

    const okNotify = await fetch(`${base}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeskHub-Token': 'unit-test-hub-token' },
      body: JSON.stringify({ source: 'UnitTest', title: '登录通知', body: '您的动态验证码是 618294' })
    });
    assert.equal(okNotify.status, 200);
    const nData = await okNotify.json();
    assert.equal(nData.item.otp, '618294');

    // 4. 超大请求体优雅返回 413 而非重置连接
    const hugeRes = await fetch(`${base}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeskHub-Token': 'unit-test-hub-token' },
      body: JSON.stringify({ body: 'x'.repeat(80 * 1024) })
    });
    assert.equal(hugeRes.status, 413);

    // 5. 畸形 URL 编码与路径穿越攻击防御（不崩溃，分别返回 400 / 404）
    const badUriRes = await fetch(`${base}/%E0%A4%A`);
    assert.equal(badUriRes.status, 400);
    const traversalRes = await fetch(`${base}/..%2fpackage.json`);
    assert.equal(traversalRes.status, 404);

    // 6. 统一拓展中心开关接口鉴权与真停用校验
    assert.equal((await fetch(`${base}/api/extensions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ miHealth: false })
    })).status, 401);

    const disableExtRes = await fetch(`${base}/api/extensions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeskHub-Token': 'unit-test-hub-token' },
      body: JSON.stringify({ miHealth: false, lifeMemory: false })
    });
    assert.equal(disableExtRes.status, 200);
    const extData = await disableExtRes.json();
    assert.equal(extData.extensions.miHealth, false);
    assert.equal(extData.extensions.lifeMemory, false);

    assert.equal((await fetch(`${base}/api/mi-health/sync`, {
      method: 'POST',
      headers: { 'X-DeskHub-Token': 'unit-test-hub-token' }
    })).status, 503);
    assert.equal((await fetch(`${base}/api/memory/append`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeskHub-Token': 'unit-test-hub-token' },
      body: JSON.stringify({ text: 'test' })
    })).status, 503);

    // 恢复开启
    const reEnableRes = await fetch(`${base}/api/extensions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeskHub-Token': 'unit-test-hub-token' },
      body: JSON.stringify({ miHealth: true, lifeMemory: true })
    });
    assert.equal(reEnableRes.status, 200);
  } finally {
    if (prevTok === undefined) delete process.env.DESK_HUB_TOKEN;
    else process.env.DESK_HUB_TOKEN = prevTok;
    if (prevLoopReq === undefined) delete process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
    else process.env.DESK_REQUIRE_LOOPBACK_TOKEN = prevLoopReq;
    await new Promise(resolve => srv.close(resolve));
  }
});

test('Desk Hub HTTP Server 默认模式：本机合法回环免密放行、恶意跨站与 DNS Rebinding 严格 401/403', async () => {
  const prevTok = process.env.DESK_HUB_TOKEN;
  const prevLoopReq = process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
  const prevHubLoopReq = process.env.DESK_HUB_REQUIRE_LOOPBACK_TOKEN;
  delete process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
  delete process.env.DESK_HUB_REQUIRE_LOOPBACK_TOKEN;
  process.env.DESK_HUB_TOKEN = 'loopback-guard-token';

  const srv = createDeskHubServer();
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;

  const rawHttpPost = (headersObj, bodyStr = '{"title":"t","body":"b"}') => new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/api/notify',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr), ...headersObj }
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(bodyStr);
  });

  try {
    // 1) 合法本机回环原生请求（无 Origin，合法 Host）免 Token 放行写接口与隐私读接口
    const okRes = await fetch(`${base}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'Local', title: 'OK', body: 'loopback ok' })
    });
    assert.equal(okRes.status, 200);
    assert.equal((await fetch(`${base}/api/notifications`)).status, 200);
    assert.equal((await fetch(`${base}/api/notes`)).status, 200);

    // 2) 跨站 Origin / Origin: null / Sec-Fetch-Site: cross-site / 外部 Referer (旧 WebView GET CSRF) / DNS Rebinding Host 全部严格返回 401
    assert.equal(await rawHttpPost({ Host: `127.0.0.1:${port}`, Origin: 'https://evil.example' }), 401);
    assert.equal(await rawHttpPost({ Host: `127.0.0.1:${port}`, Origin: 'null' }), 401);
    assert.equal(await rawHttpPost({ Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' }), 401);
    assert.equal(await rawHttpPost({ Host: `127.0.0.1:${port}`, Referer: 'https://evil.example/page' }), 401);
    assert.equal(await rawHttpPost({ Host: 'evil.rebind.test:8899' }), 401);
    // 跨站读通知同样必须拦截 401
    assert.equal((await fetch(`${base}/api/notifications`, {
      headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }
    })).status, 401);

    // 3) 跨站请求访问 /api/network 不得内嵌口令二维码
    const evilNet = await (await fetch(`${base}/api/network`, {
      headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }
    })).json();
    assert.equal(evilNet.authRequired, true);
    assert.equal(evilNet.tokenEmbedded, false);

    // 4) 跨站调用 POST /api/auth/enable 严格拒绝 403；空口令模式本机调用返回新 24 位口令
    const evilEnable = await fetch(`${base}/api/auth/enable`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }
    });
    assert.equal(evilEnable.status, 403);

    delete process.env.DESK_HUB_TOKEN;
    const authFile = path.join(TEST_DATA_DIR, 'auth-token');
    // 5a) 运行期误删 auth-token 文件：内存缓存仍保持激活，严格回环无口令不得绕过（返回 403，杜绝 Silent Fail-Open）
    try { fs.unlinkSync(authFile); } catch (_) {}
    process.env.DESK_REQUIRE_LOOPBACK_TOKEN = '1';
    assert.equal((await fetch(`${base}/api/auth/enable`, { method: 'POST' })).status, 403);

    // 5b) 显式无口令态（file-disabled / 存量未设口令）且开启 DESK_REQUIRE_LOOPBACK_TOKEN=1：
    //     本机合法回环仍可调用 /api/auth/enable 初始化首份口令（修复 403 死锁），跨站仍拒绝 403
    fs.writeFileSync(authFile, 'off\n', 'utf8');
    assert.equal((await fetch(`${base}/api/auth/enable`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' }
    })).status, 403);
    const localEnable = await fetch(`${base}/api/auth/enable`, { method: 'POST' });
    assert.equal(localEnable.status, 200);
    const enabledJson = await localEnable.json();
    assert.equal(enabledJson.ok, true);
    assert.equal(enabledJson.token.length, 24);

    // 5c) rotate: true 权限回归：即使携带有效口令，非安全回环（跨站 Origin / 远程）严禁轮换全局口令 (403)
    const evilRotate = await fetch(`${base}/api/auth/enable`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DeskHub-Token': enabledJson.token,
        Origin: 'https://evil.example'
      },
      body: JSON.stringify({ rotate: true })
    });
    assert.equal(evilRotate.status, 403);

    // 本机合法回环携带当前有效口令允许轮换并产出全新 24 位口令
    const okRotate = await fetch(`${base}/api/auth/enable`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DeskHub-Token': enabledJson.token
      },
      body: JSON.stringify({ rotate: true })
    });
    assert.equal(okRotate.status, 200);
    const rotJson = await okRotate.json();
    assert.equal(rotJson.rotated, true);
    assert.notEqual(rotJson.token, enabledJson.token);
  } finally {
    if (prevTok === undefined) delete process.env.DESK_HUB_TOKEN;
    else process.env.DESK_HUB_TOKEN = prevTok;
    if (prevLoopReq === undefined) delete process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
    else process.env.DESK_REQUIRE_LOOPBACK_TOKEN = prevLoopReq;
    if (prevHubLoopReq === undefined) delete process.env.DESK_HUB_REQUIRE_LOOPBACK_TOKEN;
    else process.env.DESK_HUB_REQUIRE_LOOPBACK_TOKEN = prevHubLoopReq;
    await new Promise(resolve => srv.close(resolve));
  }
});

test('host-agent.ps1 回归守卫：禁止 .NET 4.x 同步阻塞的 [Console]::In.ReadLineAsync()', () => {
  const ps1 = fs.readFileSync(path.resolve(__dirname, '..', 'host-agent.ps1'), 'utf8');
  assert.equal(/Console\]::In\.ReadLineAsync\s*\(/i.test(ps1), false, 'Windows PowerShell 5.1 中 [Console]::In.ReadLineAsync 会同步阻塞主线程导致 SMTC 媒体采样饿死');
  assert.match(ps1, /StartStdinReader\s*\(\)/, '应使用独立后台 stdin 读取线程唤醒主循环');
});

test('Windows 常驻守护进程 host-agent.ps1 JSON-RPC 管道与自发 SMTC 媒体推送实测', { skip: process.platform !== 'win32' }, async () => {
  const agentScript = path.resolve(__dirname, '..', 'host-agent.ps1');
  const mediaEvents = [];
  const hp = createHostPlatform({
    agentScriptPath: agentScript,
    coverFilePath: '',
    onMediaUpdate: (m) => mediaEvents.push(m)
  });
  hp.startAgent();
  try {
    const deadline = Date.now() + 6000;
    while (!hp.isAgentReady() && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 80));
    }
    assert.equal(hp.isAgentReady(), true, 'host-agent.ps1 应在启动后正常输出 __READY__');

    // 1) 不发送任何 stdin RPC 时，也必须在 4 秒内自发推送至少一条 __MEDIA__ 状态
    const mediaDeadline = Date.now() + 4000;
    while (mediaEvents.length === 0 && Date.now() < mediaDeadline) {
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(mediaEvents.length >= 1, 'host-agent.ps1 在 stdin 空闲时应自发推送 __MEDIA__ 事件');
    assert.equal(typeof mediaEvents[0].active, 'boolean');

    // 2) 常驻管道 RPC 查询依旧瞬时响应
    const t0 = Date.now();
    const svc = await hp.sampleServices();
    const elapsed = Date.now() - t0;
    assert.ok(svc && typeof svc.services === 'object' && typeof svc.detected === 'object');
    assert.ok(elapsed < 1500, `常驻管道 RPC 查询应快速返回 (实际 ${elapsed}ms)`);
  } finally {
    hp.stopAgent();
  }
});

test('前端 UI 性能红线与矢量图标完整性校验：零 CSS blur、纯 GPU scaleX 进度条与 SVG symbol 闭合', () => {
  const rootDir = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(rootDir, 'public', 'style.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'public', 'app.js'), 'utf8');

  // 1. 严禁出现高耗电 backdrop-filter 或 CSS filter: blur(...)
  assert.equal(/backdrop-filter\s*:/i.test(css), false, 'style.css 不得使用 backdrop-filter');
  assert.equal(/filter\s*:\s*[^;]*blur\s*\(/i.test(css), false, 'style.css 不得使用 CSS filter: blur()');

  // 2. HTML 唯一 ID 校验 + 所有 <use href="#ico-..."> 必须在内联 <symbol> 中有定义
  const seenIds = new Set();
  const dupIds = [];
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    if (seenIds.has(m[1])) dupIds.push(m[1]);
    seenIds.add(m[1]);
  }
  assert.deepEqual(dupIds, [], `index.html 存在重复 ID: ${dupIds.join(', ')}`);

  for (const m of html.matchAll(/<use\s+[^>]*href="#(ico-[^"]+)"/g)) {
    assert.equal(seenIds.has(m[1]), true, `index.html 引用了未定义的 SVG symbol: #${m[1]}`);
  }
  for (const m of appJs.matchAll(/uiIcon\(['"]([a-z0-9-]+)['"]/g)) {
    assert.equal(seenIds.has('ico-' + m[1]), true, `app.js uiIcon 引用了未定义的 SVG symbol: #ico-${m[1]}`);
  }

  // 3. 进度条全面迁移至纯 GPU transform: scaleX，不再通过 .style.width 触发每秒 Layout
  assert.equal(/\.style\.width\s*=/.test(appJs), false, 'app.js 进度条应使用 setBarProgress (scaleX) 而非 .style.width');
});

test('Mi Health Pro 本地健康桥接：正常解析、生成 DeskMemory/health.md 且离线时不覆盖已有数据', async () => {
  const { createHealthBridge, formatSleepDuration } = require('../src/health-bridge');
  assert.equal(formatSleepDuration(452), '7小时32分');
  assert.equal(formatSleepDuration(45), '45分');

  const tmpMemDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-health-mem-'));
  let online = true;
  let updatedCount = 0;

  const mockFetch = async (url) => {
    if (!online) throw new Error('ECONNREFUSED');
    const makeRes = (obj) => ({ ok: true, json: async () => obj });
    if (url.endsWith('/api/status')) {
      return makeRes({ status: 'ok', data: { account: { connected: true }, queue: { running: 0, pending: 0 }, last_synced_at: '2026-12-29T12:00:00Z', stale: false } });
    }
    if (url.endsWith('/api/overview')) {
      return makeRes({
        status: 'ok',
        data: {
          date: '2026-12-29',
          activity: { steps: 6842, distance_m: 4820, active_kcal: 245, goals: { steps: 8000 } },
          heart: { latest_bpm: 72, resting_bpm: 58, min_bpm: 54, max_bpm: 112, samples: 120 },
          sleep: { local_date: '2026-12-29', time_asleep_minutes: 452, sleep_score: 84, start_at: '2026-12-28T23:30:00+08:00', end_at: '2026-12-29T07:02:00+08:00', stages: [{ stage: 'deep', minutes: 108 }, { stage: 'light', minutes: 246 }, { stage: 'rem', minutes: 98 }] },
          spo2: { latest: 98 },
          stress: { latest: 34, level: 'normal' }
        },
        meta: { last_synced_at: '2026-12-29T12:00:00Z', stale: false }
      });
    }
    if (url.endsWith('/api/daily')) {
      return makeRes({ status: 'ok', data: { days: [{ date: '2026-12-29', steps: 6842, active_kcal: 245, distance_m: 4820 }] } });
    }
    if (url.endsWith('/api/sleep')) {
      return makeRes({ status: 'ok', data: { sessions: [] } });
    }
    if (url.endsWith('/api/coverage')) {
      return makeRes({ status: 'ok', data: { types: [{ data_type: 'daily_activity', rows: 90, first: '2026-10-01', last: '2026-12-29' }] } });
    }
    return { ok: false };
  };

  try {
    const bridge = createHealthBridge({
      baseUrl: 'http://127.0.0.1:8000',
      memoryDir: tmpMemDir,
      fetchFn: mockFetch,
      onMemoryUpdated: () => { updatedCount++; }
    });

    const s1 = await bridge.syncNow();
    assert.equal(s1.available, true);
    assert.equal(s1.hasData, true);
    assert.equal(s1.steps, 6842);
    assert.equal(s1.heartLatest, 72);
    assert.equal(s1.sleepText, '7小时32分');
    assert.equal(s1.sleepDeepMin, 108);
    assert.equal(updatedCount, 1);

    const md = fs.readFileSync(path.join(tmpMemDir, 'health.md'), 'utf8');
    assert.match(md, /6842 \/ 8000 步/);
    assert.match(md, /7小时32分/);

    // 内容未变时不重复写盘
    await bridge.syncNow();
    assert.equal(updatedCount, 1);

    // 离线降级保留已有数据不清空
    online = false;
    const s2 = await bridge.syncNow();
    assert.equal(s2.available, false);
    assert.equal(s2.steps, 6842);
  } finally {
    try { fs.rmSync(tmpMemDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('Desk Hub 端到端安全闭环：口令轮换踢断存量 SSE、旧口令 401、Fail-Closed 503 本机恢复与零字节快拒', async () => {
  const prevTok = process.env.DESK_HUB_TOKEN;
  const prevLoopReq = process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
  delete process.env.DESK_HUB_TOKEN;
  delete process.env.DESK_REQUIRE_LOOPBACK_TOKEN;

  const srv = createDeskHubServer();
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;
  const tokenFile = path.join(TEST_DATA_DIR, 'auth-token');

  const openSse = (tok) => new Promise((resolve, reject) => {
    let closed = false;
    let onCloseResolve = null;
    const closedPromise = new Promise(r => { onCloseResolve = r; });
    const req = http.get(`${base}/api/stream`, { headers: { 'X-DeskHub-Token': tok } }, (res) => {
      if (res.statusCode !== 200) {
        req.destroy();
        return resolve({ statusCode: res.statusCode, req, closedPromise });
      }
      res.on('end', () => { closed = true; onCloseResolve('end'); });
      res.on('close', () => { closed = true; onCloseResolve('close'); });
      // 必须进入流动模式消费初始 hello 帧，否则 Readable 缓冲未清空时不会发射 end 事件
      res.resume();
      resolve({ statusCode: res.statusCode, req, closedPromise });
    });
    req.on('error', (err) => {
      if (!closed) { closed = true; onCloseResolve('error'); }
      reject(err);
    });
  });

  let sse1 = null;
  let sse2 = null;
  try {
    // 1. 初始化并拿到当前文件口令
    const en1 = await (await fetch(`${base}/api/auth/enable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    })).json();
    assert.equal(en1.ok, true);
    const tok1 = en1.token;

    // 2. 开启严格回环模式验证未认证慢请求零字节秒拒 403
    process.env.DESK_REQUIRE_LOOPBACK_TOKEN = '1';
    const fastReject = await new Promise((resolve, reject) => {
      const t0 = Date.now();
      const slowReq = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/auth/enable',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': '128' }
      }, (res) => {
        res.resume();
        slowReq.destroy();
        resolve({ status: res.statusCode, elapsed: Date.now() - t0 });
      });
      slowReq.on('error', () => {});
      slowReq.flushHeaders();
      setTimeout(() => { slowReq.destroy(); reject(new Error('enable 路由未零字节快拒')); }, 2000);
    });
    assert.equal(fastReject.status, 403);
    assert.ok(fastReject.elapsed < 800);

    // 3. 建立存量 /api/stream SSE 并执行本机 rotate: true
    sse1 = await openSse(tok1);
    assert.equal(sse1.statusCode, 200);

    const rotRes = await fetch(`${base}/api/auth/enable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeskHub-Token': tok1 },
      body: JSON.stringify({ rotate: true })
    });
    assert.equal(rotRes.status, 200);
    const rotJson = await rotRes.json();
    assert.equal(rotJson.rotated, true);
    assert.notEqual(rotJson.token, tok1);
    assert.ok(rotJson.kickedSseClients >= 1, '口令轮换后必须踢断存量 SSE 连接');

    await Promise.race([
      sse1.closedPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('Desk Hub 存量 SSE 未被轮换踢断')), 1500))
    ]);

    // 4. 旧口令被 401 驱逐，新口令恢复 200
    assert.equal((await fetch(`${base}/api/status`, { headers: { 'X-DeskHub-Token': tok1 } })).status, 401);
    assert.equal((await openSse(tok1)).statusCode, 401);
    sse2 = await openSse(rotJson.token);
    assert.equal(sse2.statusCode, 200);

    // 5. 运行期口令文件意外变空 -> 先沿用内存缓存口令拒绝错误口令 (401)，绝不静默降级无认证
    fs.writeFileSync(tokenFile, '', 'utf8');
    assert.equal((await fetch(`${base}/api/status`, { headers: { 'X-DeskHub-Token': 'wrong-tok' } })).status, 401);
    assert.equal((await fetch(`${base}/api/status`, { headers: { 'X-DeskHub-Token': rotJson.token } })).status, 200);

    // 6. 无缓存态下口令文件损坏为空 -> 进入 Fail-Closed 503 -> 本机安全回环 /api/auth/enable 一键重建恢复 200
    fs.writeFileSync(tokenFile, 'off\n', 'utf8');
    await fetch(`${base}/api/health`); // 刷新状态清除内存缓存
    fs.writeFileSync(tokenFile, '', 'utf8');
    const fcRes = await fetch(`${base}/api/status`, { headers: { 'X-DeskHub-Token': rotJson.token } });
    assert.equal(fcRes.status, 503);
    const fcBody = await fcRes.json();
    assert.equal(fcBody.failClosed, true);

    const recoverRes = await fetch(`${base}/api/auth/enable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(recoverRes.status, 200);
    const recoverJson = await recoverRes.json();
    assert.equal(recoverJson.ok, true);
    assert.ok(recoverJson.token && recoverJson.token.length >= 16);
    assert.equal((await fetch(`${base}/api/status`, { headers: { 'X-DeskHub-Token': recoverJson.token } })).status, 200);

    // 7. 路由级断连防误写副作用：先写便签，再发半截断连 POST /api/notes，绝不得把便签清空
    const noteTok = recoverJson.token;
    assert.equal((await fetch(`${base}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeskHub-Token': noteTok },
      body: JSON.stringify({ text: 'DeskHub重要便签' })
    })).status, 200);

    await new Promise((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/notes',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': '200',
          'X-DeskHub-Token': noteTok
        }
      });
      req.on('error', () => {});
      req.write('{"text":');
      setTimeout(() => { req.destroy(); setTimeout(resolve, 120); }, 40);
    });
    const noteAfter = await (await fetch(`${base}/api/notes`, { headers: { 'X-DeskHub-Token': noteTok } })).json();
    assert.equal(noteAfter.text, 'DeskHub重要便签', '半截断连 POST /api/notes 绝不得清空既有便签');

    // 8. 客户端伪造 {"__tooLarge":true} 属于合法 JSON 载荷，不应被带内污染误判为 413
    const spoofRes = await fetch(`${base}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeskHub-Token': noteTok },
      body: JSON.stringify({ __tooLarge: true, text: '含保留字段名也正常' })
    });
    assert.equal(spoofRes.status, 200);
    const spoofNote = await (await fetch(`${base}/api/notes`, { headers: { 'X-DeskHub-Token': noteTok } })).json();
    assert.equal(spoofNote.text, '含保留字段名也正常');
  } finally {
    if (sse1 && sse1.req) sse1.req.destroy();
    if (sse2 && sse2.req) sse2.req.destroy();
    if (prevTok === undefined) delete process.env.DESK_HUB_TOKEN;
    else process.env.DESK_HUB_TOKEN = prevTok;
    if (prevLoopReq === undefined) delete process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
    else process.env.DESK_REQUIRE_LOOPBACK_TOKEN = prevLoopReq;
    await new Promise(resolve => srv.close(resolve));
  }
});
