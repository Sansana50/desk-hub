'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createWakeGuardServer } = require('../wake-guard');

test('wake-guard enforces shared auth token, deduplicates concurrent wakes, and waits for hub health', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-hub-wake-guard-'));
  const token = 'wake_guard_test_token_123456';
  fs.writeFileSync(path.join(tmpDir, 'auth-token'), token + '\n', 'utf8');

  const prevReqLoop = process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
  process.env.DESK_REQUIRE_LOOPBACK_TOKEN = '1';

  let hubUp = false;
  let spawnCount = 0;

  const srv = createWakeGuardServer({
    hubPort: 18899,
    dataDir: tmpDir,
    configFile: path.join(tmpDir, 'config.json'),
    probeHubHealth: async () => hubUp,
    spawnHubServer: () => {
      spawnCount += 1;
      setTimeout(() => { hubUp = true; }, 60);
      return 42424;
    },
    waitReadyTimeoutMs: 1200,
    pollIntervalMs: 25
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;

  try {
    // 1. Health endpoint shows host online and hub offline
    const h0 = await (await fetch(`${base}/api/wake-health`)).json();
    assert.equal(h0.ok, true);
    assert.equal(h0.hostOnline, true);
    assert.equal(h0.hubOnline, false);
    assert.equal(h0.authRequired, true);

    // 2. Unauthenticated wake-service returns 401 and does NOT spawn
    const unauth = await fetch(`${base}/api/wake-service`, { method: 'POST' });
    assert.equal(unauth.status, 401);
    assert.equal(spawnCount, 0);

    // 3. Concurrent authenticated wake-service requests merge into a single spawn and resolve ready
    const [r1, r2] = await Promise.all([
      fetch(`${base}/api/wake-service`, { method: 'POST', headers: { 'X-DeskHub-Token': token } }),
      fetch(`${base}/api/wake-service`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}` } })
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const d1 = await r1.json();
    const d2 = await r2.json();
    assert.equal(d1.ok, true);
    assert.equal(d1.started, true);
    assert.equal(d1.hubReady, true);
    assert.equal(d2.ok, true);
    assert.equal(spawnCount, 1);

    // 4. Subsequent wake when already online is idempotent without spawning again
    const r3 = await fetch(`${base}/api/wake-service`, { method: 'POST', headers: { 'X-DeskHub-Token': token } });
    const d3 = await r3.json();
    assert.equal(d3.ok, true);
    assert.equal(d3.alreadyRunning, true);
    assert.equal(d3.started, false);
    assert.equal(spawnCount, 1);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    if (prevReqLoop === undefined) delete process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
    else process.env.DESK_REQUIRE_LOOPBACK_TOKEN = prevReqLoop;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('wake-guard protects against spawn storms (cooldown & circuit breaker), per-IP rate limits, and fails closed on corrupt auth-token', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-hub-wake-circuit-'));
  const token = 'wake_circuit_token_987654';
  fs.writeFileSync(path.join(tmpDir, 'auth-token'), token + '\n', 'utf8');
  const prevReqLoop = process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
  process.env.DESK_REQUIRE_LOOPBACK_TOKEN = '1';

  let fakeNow = 100000;
  let hubUp = false;
  let spawnCount = 0;

  const srv = createWakeGuardServer({
    hubPort: 18999,
    dataDir: tmpDir,
    configFile: path.join(tmpDir, 'config.json'),
    probeHubHealth: async () => hubUp,
    spawnHubServer: () => {
      spawnCount += 1;
      return 50000 + spawnCount;
    },
    waitReadyTimeoutMs: 40,
    pollIntervalMs: 15,
    spawnCooldownMs: 10000,
    spawnFailureWindowMs: 60000,
    maxSpawnFailures: 2,
    rateLimitWindowMs: 60000,
    rateLimitMax: 6,
    nowFn: () => fakeNow
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const hdr = { 'X-DeskHub-Token': token };

  try {
    // 0) 鉴权优先于限流：连续发送超过 rateLimitMax 次的未认证请求（均 401）绝不得消耗合法唤醒限流额度
    for (let i = 0; i < 8; i++) {
      const bad = await fetch(`${base}/api/wake-service`, { method: 'POST', headers: { 'X-DeskHub-Token': 'wrong-token' } });
      assert.equal(bad.status, 401);
    }

    // 1) 第 1 次启动超时 -> 503，spawnCount=1（未受前面 8 次未认证请求影响）
    const f1 = await fetch(`${base}/api/wake-service`, { method: 'POST', headers: hdr });
    assert.equal(f1.status, 503);
    assert.equal(spawnCount, 1);

    // 2) 冷却期内立即重发 -> 429 circuitOpen，绝不重复 spawn
    const cool = await fetch(`${base}/api/wake-service`, { method: 'POST', headers: hdr });
    assert.equal(cool.status, 429);
    const coolBody = await cool.json();
    assert.equal(coolBody.circuitOpen, true);
    assert.equal(spawnCount, 1);

    // 3) 越过冷却期后第 2 次仍超时 -> 503，spawnCount=2
    fakeNow += 11000;
    const f2 = await fetch(`${base}/api/wake-service`, { method: 'POST', headers: hdr });
    assert.equal(f2.status, 503);
    assert.equal(spawnCount, 2);

    // 4) 即使越过单次冷却期，因 60s 内已连败 2 次达到 maxSpawnFailures，仍维持熔断 429
    fakeNow += 11000;
    const tripped = await fetch(`${base}/api/wake-service`, { method: 'POST', headers: hdr });
    assert.equal(tripped.status, 429);
    const trippedBody = await tripped.json();
    assert.equal(trippedBody.circuitOpen, true);
    assert.equal(spawnCount, 2);

    // 5) Hub 一旦恢复在线，熔断立即复位返回 200 alreadyRunning
    hubUp = true;
    const recovered = await fetch(`${base}/api/wake-service`, { method: 'POST', headers: hdr });
    assert.equal(recovered.status, 200);
    const recBody = await recovered.json();
    assert.equal(recBody.alreadyRunning, true);

    // 6) 超出 per-IP 速率限制返回 429 rateLimited
    await fetch(`${base}/api/wake-service`, { method: 'POST', headers: hdr }); // 第 6 次达到上限
    const rlRes = await fetch(`${base}/api/wake-service`, { method: 'POST', headers: hdr }); // 第 7 次拦截
    assert.equal(rlRes.status, 429);
    const rlBody = await rlRes.json();
    assert.equal(rlBody.rateLimited, true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    if (prevReqLoop === undefined) delete process.env.DESK_REQUIRE_LOOPBACK_TOKEN;
    else process.env.DESK_REQUIRE_LOOPBACK_TOKEN = prevReqLoop;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 7) 损坏/空 auth-token 文件启动的新守卫实例必须 Fail-Closed 返回 503，绝不放行拉起进程
  const corruptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-hub-wake-corrupt-'));
  fs.writeFileSync(path.join(corruptDir, 'auth-token'), '\n', 'utf8');
  let corruptSpawns = 0;
  const corruptSrv = createWakeGuardServer({
    hubPort: 18998,
    dataDir: corruptDir,
    configFile: path.join(corruptDir, 'config.json'),
    probeHubHealth: async () => false,
    spawnHubServer: () => { corruptSpawns += 1; return 1; }
  });
  await new Promise((resolve) => corruptSrv.listen(0, '127.0.0.1', resolve));
  const cBase = `http://127.0.0.1:${corruptSrv.address().port}`;
  try {
    const ch = await (await fetch(`${cBase}/api/wake-health`)).json();
    assert.equal(ch.authError, true);
    assert.equal(ch.authStatus, 'file-error');

    const blocked = await fetch(`${cBase}/api/wake-service`, { method: 'POST' });
    assert.equal(blocked.status, 503);
    const bJson = await blocked.json();
    assert.equal(bJson.failClosed, true);
    assert.equal(corruptSpawns, 0);
  } finally {
    await new Promise((resolve) => corruptSrv.close(resolve));
    fs.rmSync(corruptDir, { recursive: true, force: true });
  }
});
