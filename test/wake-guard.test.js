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
