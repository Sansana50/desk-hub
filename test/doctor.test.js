'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-doctor-e2e-'));
process.env.DESK_HUB_DATA_DIR = TEST_DATA_DIR;
delete process.env.DESK_HUB_TOKEN;

const { createDeskHubServer } = require('../server');
const { createWakeGuardServer } = require('../wake-guard');
const { runDoctorDiagnostics, formatDoctorReport } = require('../scripts/doctor');

test.after(() => {
  try { fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
});

test('desk-hub doctor 真实双服端到端：联测真实 Desk Hub + Wake Guard，忽略通用 PORT 且绝不泄露口令', async () => {
  const secretTok = 'REAL-E2E-HUB-DOCTOR-TOKEN-775533';
  fs.writeFileSync(path.join(TEST_DATA_DIR, 'auth-token'), secretTok + '\n', 'utf8');
  fs.writeFileSync(path.join(TEST_DATA_DIR, 'config.json'), JSON.stringify({ ui: { lang: 'zh' } }), 'utf8');

  const hubSrv = createDeskHubServer();
  await new Promise(r => hubSrv.listen(0, '127.0.0.1', r));
  const hubPort = hubSrv.address().port;

  const wgSrv = createWakeGuardServer({
    dataDir: TEST_DATA_DIR,
    hubPort,
    env: {},
    logger: { log() {}, warn() {}, error() {} }
  });
  await new Promise(r => wgSrv.listen(0, '127.0.0.1', r));
  const wakePort = wgSrv.address().port;

  try {
    const report = await runDoctorDiagnostics({
      dataDir: TEST_DATA_DIR,
      port: hubPort,
      wakePort,
      healthPort: 59998,
      env: {}
    });

    assert.equal(report.summary.fail, 0);
    assert.equal(report.summary.warn, 0);
    assert.equal(report.live.failClosed, false);
    assert.equal(report.checks.find(c => c.name === '本机 Desk Hub 服务').status, 'PASS');
    assert.equal(report.checks.find(c => c.name === '本机接口鉴权自洽性').status, 'PASS');
    assert.equal(report.checks.find(c => c.name === 'Wake Guard 唤醒守护').status, 'PASS');

    const txt = formatDoctorReport(report);
    const jsonStr = JSON.stringify(report);
    assert.equal(txt.includes(secretTok), false, '文本报告绝不得泄露明文口令');
    assert.equal(jsonStr.includes(secretTok), false, 'JSON 报告绝不得泄露明文口令');

    // 验证通用 PORT 不会覆盖默认 DESK_HUB_PORT (8899)，且 DESK_HUB_WAKE_PORT 优先于旧 WAKE_GUARD_PORT
    const portCheckReport = await runDoctorDiagnostics({
      dataDir: TEST_DATA_DIR,
      env: { PORT: '59999', DESK_HUB_WAKE_PORT: '18898', WAKE_GUARD_PORT: '28898' },
      httpProbe: async () => ({ ok: false, status: 0, error: 'ECONNREFUSED' })
    });
    assert.equal(portCheckReport.port, 8899, 'doctor 必须仅认 DESK_HUB_PORT，忽略通用 PORT');
    assert.equal(portCheckReport.wakePort, 18898, 'doctor 必须优先对齐 wake-guard.js 的 DESK_HUB_WAKE_PORT');

    const fallbackWakeReport = await runDoctorDiagnostics({
      dataDir: TEST_DATA_DIR,
      env: { WAKE_GUARD_PORT: '28898' },
      httpProbe: async () => ({ ok: false, status: 0, error: 'ECONNREFUSED' })
    });
    assert.equal(fallbackWakeReport.wakePort, 28898, '未设 DESK_HUB_WAKE_PORT 时向后兼容 WAKE_GUARD_PORT');
  } finally {
    await new Promise(r => wgSrv.close(r));
    await new Promise(r => hubSrv.close(r));
  }
});

test('desk-hub doctor 真实双服 Fail-Closed 熔断契约：Desk Hub 与 Wake Guard 均通过 authError 直接判 FAIL', async () => {
  const tokenFile = path.join(TEST_DATA_DIR, 'auth-token');
  const hubSrv = createDeskHubServer();
  await new Promise(r => hubSrv.listen(0, '127.0.0.1', r));
  const hubPort = hubSrv.address().port;

  const wgSrv = createWakeGuardServer({
    dataDir: TEST_DATA_DIR,
    hubPort,
    env: {},
    logger: { log() {}, warn() {}, error() {} }
  });
  await new Promise(r => wgSrv.listen(0, '127.0.0.1', r));
  const wakePort = wgSrv.address().port;

  try {
    // 清空内存缓存并破坏口令文件，使真实 Hub 和 Wake Guard 同时进入 Fail-Closed
    fs.writeFileSync(tokenFile, 'off\n', 'utf8');
    await fetch(`http://127.0.0.1:${hubPort}/api/health`);
    await fetch(`http://127.0.0.1:${wakePort}/api/wake-health`);
    fs.writeFileSync(tokenFile, '', 'utf8');

    const rawHubHealth = await (await fetch(`http://127.0.0.1:${hubPort}/api/health`)).json();
    assert.equal(rawHubHealth.authError, true);

    const report = await runDoctorDiagnostics({
      dataDir: TEST_DATA_DIR,
      port: hubPort,
      wakePort,
      healthPort: 59998,
      env: {}
    });

    assert.equal(report.auth.failClosed, true);
    assert.equal(report.live.failClosed, true, '必须从真实 /api/health.authError 识别出 Fail-Closed');
    assert.equal(report.checks.find(c => c.name === '本机 Desk Hub 服务').status, 'FAIL');
    assert.equal(report.checks.find(c => c.name === 'Wake Guard 唤醒守护').status, 'FAIL');
    assert.equal(report.checks.find(c => c.name === '本机接口鉴权自洽性').status, 'FAIL');
    assert.ok(report.summary.fail >= 4);
  } finally {
    await new Promise(r => wgSrv.close(r));
    await new Promise(r => hubSrv.close(r));
  }
});
