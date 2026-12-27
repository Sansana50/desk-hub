'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
  process.env.DESK_HUB_TOKEN = 'unit-test-hub-token';
  const srv = createDeskHubServer();

  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. /api/health
    const hRes = await fetch(`${base}/api/health`);
    assert.equal(hRes.status, 200);
    const hJson = await hRes.json();
    assert.equal(hJson.ok, true);
    assert.equal(hJson.version, APP_VERSION);

    // 2. 未携带口令写接口与 SSE 应返回 401
    const unauthNotify = await fetch(`${base}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test', body: '验证码 123456' })
    });
    assert.equal(unauthNotify.status, 401);

    const unauthSse = await fetch(`${base}/api/stream`);
    assert.equal(unauthSse.status, 401);

    // 3. 携带口令 SSE 正常握手，且新通知推送后立即可查
    const c = new AbortController();
    const sseRes = await fetch(`${base}/api/stream?token=unit-test-hub-token`, { signal: c.signal });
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
  } finally {
    if (prevTok === undefined) delete process.env.DESK_HUB_TOKEN;
    else process.env.DESK_HUB_TOKEN = prevTok;
    await new Promise(resolve => srv.close(resolve));
  }
});

test('Windows 常驻守护进程 host-agent.ps1 JSON-RPC 管道通信实测', { skip: process.platform !== 'win32' }, async () => {
  const agentScript = path.resolve(__dirname, '..', 'host-agent.ps1');
  const hp = createHostPlatform({ agentScriptPath: agentScript, coverFilePath: '' });
  hp.startAgent();
  try {
    const deadline = Date.now() + 6000;
    while (!hp.isAgentReady() && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 80));
    }
    assert.equal(hp.isAgentReady(), true, 'host-agent.ps1 应在启动后正常输出 __READY__');
    const t0 = Date.now();
    const svc = await hp.sampleServices();
    const elapsed = Date.now() - t0;
    assert.ok(svc && typeof svc.services === 'object' && typeof svc.detected === 'object');
    assert.ok(elapsed < 1500, `常驻管道 RPC 查询应快速返回 (实际 ${elapsed}ms)`);
  } finally {
    hp.stopAgent();
  }
});
