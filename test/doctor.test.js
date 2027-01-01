'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runDoctorDiagnostics, formatDoctorReport } = require('../scripts/doctor');

test('desk-hub doctor 正常态诊断：联动探测 Hub/WakeGuard/MiHealth 且绝不泄露明文口令', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-doc-ok-'));
  const secretTok = 'SUPER-SECRET-HUB-DOCTOR-TOKEN-123456';
  try {
    fs.writeFileSync(path.join(tmpDir, 'auth-token'), secretTok + '\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'config.json'), JSON.stringify({ ui: { lang: 'zh' } }), 'utf8');

    const report = await runDoctorDiagnostics({
      dataDir: tmpDir,
      port: 8899,
      wakePort: 8898,
      healthPort: 8000,
      env: {},
      httpProbe: async (url, { headers } = {}) => {
        if (url === 'http://127.0.0.1:8899/api/health') {
          return { ok: true, status: 200, latencyMs: 2, json: { ok: true, version: '4.2.0', authStatus: 'file', failClosed: false } };
        }
        if (url === 'http://127.0.0.1:8899/api/status') {
          assert.equal(headers['X-DeskHub-Token'], secretTok);
          return { ok: true, status: 200, latencyMs: 3, json: { ok: true } };
        }
        if (url === 'http://127.0.0.1:8898/api/wake-health') {
          return { ok: true, status: 200, latencyMs: 2, json: { ok: true, guard: true, hubPort: 8899, authStatus: 'file', authError: false } };
        }
        if (url === 'http://127.0.0.1:8000/api/status') {
          return { ok: true, status: 200, latencyMs: 5, json: { status: 'ok' } };
        }
        return { ok: false, status: 0, error: 'unexpected' };
      }
    });

    assert.equal(report.summary.fail, 0);
    assert.equal(report.summary.warn, 0);
    const txt = formatDoctorReport(report);
    const jsonStr = JSON.stringify(report);
    assert.equal(txt.includes(secretTok), false, '文本报告绝不得泄露明文口令');
    assert.equal(jsonStr.includes(secretTok), false, 'JSON 报告绝不得泄露明文口令');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('desk-hub doctor 故障态诊断：识别口令进程不一致 (401) 与 Fail-Closed 同名目录冲突', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-doc-fail-'));
  try {
    // 制造同名目录冲突触发 Fail-Closed
    fs.mkdirSync(path.join(tmpDir, 'auth-token'));
    const report = await runDoctorDiagnostics({
      dataDir: tmpDir,
      port: 8899,
      wakePort: 8898,
      env: {},
      httpProbe: async (url) => {
        if (url === 'http://127.0.0.1:8899/api/health') {
          return { ok: true, status: 200, latencyMs: 2, json: { ok: true, version: '4.2.0', failClosed: true } };
        }
        if (url === 'http://127.0.0.1:8899/api/status') {
          return { ok: true, status: 503, latencyMs: 2, json: { ok: false, failClosed: true } };
        }
        return { ok: false, status: 0, error: 'ECONNREFUSED' };
      }
    });

    assert.equal(report.auth.failClosed, true);
    assert.ok(report.summary.fail >= 2);
    const txt = formatDoctorReport(report);
    assert.match(txt, /\[FAIL\]/);
    assert.match(txt, /Fail-Closed/);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});
