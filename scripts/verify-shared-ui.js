#!/usr/bin/env node
// =========================================================================
// Desk Hub · 共享模块清单校验与 DOM 契约硬闸 (scripts/verify-shared-ui.js)
// 上游唯一真相源：desk-core（修改共享文件请先改 desk-core 再运行 npm run sync-ui）
// =========================================================================

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HUB_ROOT = path.resolve(__dirname, '..');
const CORE_ROOT = path.resolve(HUB_ROOT, '..', 'desk-core');
const MANIFEST_NAME = 'shared-ui.manifest.json';

const SHARED_FRONTEND_SCRIPTS = [
  'public/js/i18n.js',
  'public/js/sse-client.js',
  'public/js/settings-and-controls.js',
  'public/js/demo-mode.js',
  'public/app.js'
];

const SHARED_FILES = [
  'qr.js',
  ...SHARED_FRONTEND_SCRIPTS,
  'public/style.css',
  'public/highlight-card.css',
  'src/security.js',
  'src/outbound-fetch.js',
  'src/doctor-kit.js',
  'src/config-schema.js',
  'src/otp.js',
  'src/weather.js',
  'src/widgets.js'
];

// app.js 中仅在 Desk Core 壳存在的条件判空元素 ID
const HUB_OPTIONAL_CROSS_SHELL_IDS = new Set([
  'modalCore'
]);

const HTML_ID_ATTR_RE = /(?:^|[\s<])id="([^"]+)"/g;
const JS_DOM_ID_REF_RE = /(?<![A-Za-z0-9_$.])(?:\$|el|document\.getElementById)\s*\(\s*['"]([A-Za-z][A-Za-z0-9_-]+)['"]\s*\)/g;

function sha256Normalized(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function readManifestStrict(rootDir) {
  const manifestPath = path.join(rootDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing ${MANIFEST_NAME} in ${rootDir}`);
  }
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (
    !parsed ||
    parsed.schemaVersion !== 1 ||
    parsed.sourceOfTruth !== 'desk-core' ||
    !parsed.sharedFiles ||
    typeof parsed.sharedFiles !== 'object'
  ) {
    throw new Error(`Invalid ${MANIFEST_NAME} format or schemaVersion in ${rootDir}`);
  }
  const actualKeys = Object.keys(parsed.sharedFiles).sort();
  const expectedKeys = [...SHARED_FILES].sort();
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((k, i) => k !== expectedKeys[i])) {
    throw new Error(`${MANIFEST_NAME} key set mismatch in ${rootDir} (expected ${expectedKeys.length} exact entries)`);
  }
  return parsed;
}

function verifyDomContract() {
  const htmlPath = path.join(HUB_ROOT, 'public', 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const htmlIds = new Set();
  const dupIds = [];
  for (const m of html.matchAll(HTML_ID_ATTR_RE)) {
    if (htmlIds.has(m[1])) dupIds.push(m[1]);
    htmlIds.add(m[1]);
  }
  if (dupIds.length > 0) {
    throw new Error(`desk-hub/public/index.html 存在重复 DOM id: ${dupIds.join(', ')}`);
  }

  const missingSvg = [];
  for (const m of html.matchAll(/<use\s+[^>]*href="#(ico-[^"]+)"/g)) {
    if (!htmlIds.has(m[1])) missingSvg.push(m[1]);
  }
  if (missingSvg.length > 0) {
    throw new Error(`desk-hub/public/index.html 引用了未定义的 SVG symbol: ${missingSvg.join(', ')}`);
  }

  const seenRefs = new Set();
  const missingDom = [];
  for (const rel of SHARED_FRONTEND_SCRIPTS) {
    const jsSrc = fs.readFileSync(path.join(HUB_ROOT, rel), 'utf8');
    for (const m of jsSrc.matchAll(JS_DOM_ID_REF_RE)) {
      const id = m[1];
      if (seenRefs.has(id) || HUB_OPTIONAL_CROSS_SHELL_IDS.has(id)) continue;
      seenRefs.add(id);
      if (!htmlIds.has(id)) missingDom.push(`${rel}:#${id}`);
    }
    for (const m of jsSrc.matchAll(/uiIcon\(\s*['"]([a-z0-9-]+)['"]/g)) {
      const sym = 'ico-' + m[1];
      if (!htmlIds.has(sym)) missingDom.push(`${rel}:svg#${sym}`);
    }
  }
  if (missingDom.length > 0) {
    throw new Error(`DOM 契约校验失败（前端脚本引用了 desk-hub/public/index.html 不存在的元素）:\n  - ${missingDom.join('\n  - ')}`);
  }
}

function main() {
  const manifest = readManifestStrict(HUB_ROOT);
  const drifted = [];
  for (const rel of SHARED_FILES) {
    const full = path.join(HUB_ROOT, rel);
    if (!fs.existsSync(full)) {
      drifted.push(`${rel} (missing file)`);
      continue;
    }
    if (sha256Normalized(full) !== manifest.sharedFiles[rel]) {
      drifted.push(`${rel} (modified directly in desk-hub? Edit desk-core and run sync-ui instead)`);
    }
  }
  if (drifted.length > 0) {
    throw new Error(`Shared file manifest mismatch in desk-hub:\n  - ${drifted.join('\n  - ')}`);
  }

  verifyDomContract();

  if (fs.existsSync(CORE_ROOT)) {
    const coreManifest = readManifestStrict(CORE_ROOT);
    const crossDrifted = [];
    for (const rel of SHARED_FILES) {
      const hubFile = path.join(HUB_ROOT, rel);
      const coreFile = path.join(CORE_ROOT, rel);
      if (!fs.existsSync(coreFile) || sha256Normalized(hubFile) !== sha256Normalized(coreFile)) {
        crossDrifted.push(rel);
      } else if (coreManifest.sharedFiles[rel] !== manifest.sharedFiles[rel]) {
        crossDrifted.push(`${rel} (manifest mismatch with ../desk-core)`);
      }
    }
    if (crossDrifted.length > 0) {
      throw new Error(`Drift detected against upstream ../desk-core:\n  - ${crossDrifted.join('\n  - ')}`);
    }
    console.log(`[verify-shared] OK: manifest verified, DOM contract closed, and all ${SHARED_FILES.length} shared files match upstream ../desk-core.`);
  } else {
    console.log(`[verify-shared] OK (standalone CI): manifest verified & DOM contract closed for all ${SHARED_FILES.length} shared files.`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[verify-shared] FAILED: ${err && err.message ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = {
  SHARED_FILES,
  MANIFEST_NAME,
  sha256Normalized,
  readManifestStrict,
  verifyDomContract
};
