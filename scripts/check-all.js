#!/usr/bin/env node
// =========================================================================
// Desk Hub · 全仓自动枚举语法检查、敏感文件防跟踪与共享清单校验 (scripts/check-all.js)
// =========================================================================

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'build', 'dist']);
const IS_STRICT = process.env.CI === 'true' || process.env.CHECK_ALL_STRICT === '1';

const FORBIDDEN_TRACKED_PATTERNS = [
  /^data\//i,
  /(^|\/)auth-token$/i,
  /(^|\/)sensor-token$/i,
  /\.local\.txt$/i,
  /\.secrets/i,
  /-secrets\./i,
  /\.pem$/i,
  /\.key$/i
];

function collectJsFiles(dir, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      collectJsFiles(full, out);
    } else if (ent.isFile() && ent.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

function checkAllJsSyntax() {
  const files = collectJsFiles(ROOT).sort();
  if (!files.length) throw new Error('No .js files discovered for syntax check');
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
  console.log(`[check-all] Syntax OK: verified ${files.length} JavaScript files automatically.`);
}

function checkNoTrackedSecrets() {
  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    if (IS_STRICT) throw new Error('Strict mode requires .git metadata to verify zero tracked secrets');
    return;
  }
  let tracked = '';
  try {
    tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (IS_STRICT) throw new Error(`git ls-files failed in strict mode: ${(err && err.message) || err}`);
    return;
  }
  const violations = [];
  for (const line of tracked.split(/\r?\n/)) {
    const rel = line.trim();
    if (!rel) continue;
    if (FORBIDDEN_TRACKED_PATTERNS.some((re) => re.test(rel))) violations.push(rel);
  }
  if (violations.length > 0) {
    throw new Error(`Forbidden sensitive/runtime files tracked by git:\n  - ${violations.join('\n  - ')}`);
  }
  console.log('[check-all] Git hygiene OK: zero sensitive/runtime files tracked.');
}

function checkSharedUi() {
  const verifyScript = path.join(ROOT, 'scripts', 'verify-shared-ui.js');
  if (fs.existsSync(verifyScript)) {
    execFileSync(process.execPath, [verifyScript], { cwd: ROOT, stdio: 'inherit' });
  }
}

try {
  checkAllJsSyntax();
  checkNoTrackedSecrets();
  checkSharedUi();
} catch (err) {
  console.error('[check-all] FAILED:', (err && err.stderr && err.stderr.toString('utf8')) || (err && err.message) || err);
  process.exit(1);
}
