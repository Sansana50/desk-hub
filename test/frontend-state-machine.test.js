'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const FRONTEND_SCRIPTS = [
  'js/i18n.js',
  'js/sse-client.js',
  'js/settings-and-controls.js',
  'js/demo-mode.js',
  'app.js'
];

/**
 * 零依赖前端状态机回归测试（直接加载 desk-hub/public/app.js），
 * 独立检出 desk-hub 时同样能保护封面 Blob 状态机、401/503 诚实状态与口令切换逻辑。
 */
function createHubAppSandbox({ fetchImpl, initialToken = '' } = {}) {
  let nowMs = 1_700_000_000_000;
  let blobSeq = 0;
  const createdBlobs = [];
  const revokedBlobs = [];
  const storageMap = new Map();
  const sessionMap = new Map();
  if (initialToken) storageMap.set('deskHub_token', initialToken);

  function createClassList() {
    const set = new Set();
    return {
      add(...cls) { cls.forEach(c => { if (c) set.add(String(c)); }); },
      remove(...cls) { cls.forEach(c => set.delete(String(c))); },
      toggle(c, force) {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return !!force;
      },
      contains(c) { return set.has(c); }
    };
  }

  function createMockElement(id = '', tagName = 'DIV') {
    const attrs = new Map();
    return {
      id,
      tagName: String(tagName || 'DIV').toUpperCase(),
      className: '',
      classList: createClassList(),
      style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
      dataset: {},
      textContent: '',
      innerHTML: '',
      value: '',
      checked: false,
      disabled: false,
      src: '',
      title: '',
      href: '',
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'title') this.title = String(v); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) { this.children.push(child); return child; },
      remove() {},
      focus() {},
      select() {},
      click() {},
      querySelector() { return createMockElement('', 'DIV'); },
      querySelectorAll() { return []; },
      closest() { return null; },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect() { return { width: 1280, height: 800, top: 0, left: 0, right: 1280, bottom: 800 }; },
      getContext() {
        return {
          imageSmoothingEnabled: true,
          clearRect() {},
          drawImage() {},
          getImageData: () => ({ data: new Uint8ClampedArray(24 * 24 * 4) }),
          putImageData() {}
        };
      },
      toDataURL() { return 'data:image/png;base64,MOCKAMBIENT'; }
    };
  }

  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createMockElement(id));
    return elements.get(id);
  };
  const bodyEl = createMockElement('__body__', 'BODY');
  const documentStub = {
    body: bodyEl,
    documentElement: createMockElement('__html__', 'HTML'),
    head: createMockElement('__head__', 'HEAD'),
    visibilityState: 'visible',
    hidden: false,
    title: 'Desk Hub',
    getElementById: getEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => createMockElement('', tag),
    addEventListener() {},
    removeEventListener() {}
  };

  class MockEventSource {
    constructor(url) { this.url = url; this.closed = false; }
    addEventListener() {}
    close() { this.closed = true; }
  }
  class MockImage {
    set src(val) {
      this._src = val;
      if (val) queueMicrotask(() => { if (typeof this.onload === 'function') this.onload(); });
    }
    get src() { return this._src || ''; }
  }
  const RealDate = Date;
  class ControlledDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(nowMs); else super(...args); }
    static now() { return nowMs; }
  }

  let fetchHandler = fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({}), blob: async () => ({ size: 16 }) }));
  const fetchCalls = [];
  async function wrappedFetch(url, opts = {}) {
    fetchCalls.push({ url, opts });
    return fetchHandler(url, opts);
  }

  const URLStub = {
    createObjectURL(blob) {
      blobSeq += 1;
      const u = `blob:hub-test/${blobSeq}`;
      createdBlobs.push({ url: u, blob });
      return u;
    },
    revokeObjectURL(url) { revokedBlobs.push(url); }
  };

  let timerSeq = 0;
  const noopSetTimer = () => ++timerSeq;
  const windowStub = {
    location: { href: 'http://127.0.0.1:8899/', pathname: '/', search: '', hash: '', reload() {} },
    history: { replaceState() {} },
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    document: documentStub,
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    },
    sessionStorage: {
      getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
      setItem: (k, v) => sessionMap.set(k, String(v)),
      removeItem: (k) => sessionMap.delete(k)
    },
    navigator: { language: 'zh-CN', clipboard: { writeText: async () => {} } },
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    fetch: wrappedFetch,
    EventSource: MockEventSource,
    URL: URLStub,
    Image: MockImage,
    setTimeout: noopSetTimer,
    clearTimeout() {},
    setInterval: noopSetTimer,
    clearInterval() {},
    Date: ControlledDate,
    AbortController,
    TextDecoder,
    URLSearchParams,
    console: { log() {}, warn() {}, error() {} }
  };
  windowStub.window = windowStub;
  windowStub.self = windowStub;
  windowStub.globalThis = windowStub;

  const ctx = vm.createContext(windowStub);

  for (const rel of FRONTEND_SCRIPTS.slice(0, -1)) {
    const modSrc = fs.readFileSync(path.join(PUBLIC_DIR, rel), 'utf8');
    vm.runInContext(modSrc, ctx, { filename: `public/${rel}` });
  }
  const src = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
  vm.runInContext(`${src}
;globalThis.__TEST_HOOKS__ = {
  renderMedia, updateStandbyPill, pollStatus, startHubSse, stopHubSse, saveLocalToken, buildDemoStatus, COVER_RETRY_COOLDOWN_MS,
  getLoadedCoverVer: () => loadedCoverVer,
  getConsecutivePollFails: () => consecutivePollFails
};`, ctx, { filename: 'public/app.js' });
  fetchCalls.length = 0;

  return {
    hooks: ctx.__TEST_HOOKS__,
    getEl,
    bodyEl,
    fetchCalls,
    createdBlobs,
    revokedBlobs,
    advanceNow(ms) { nowMs += ms; },
    flushMicrotasks: async () => {
      await new Promise(r => setImmediate(r));
      await new Promise(r => setImmediate(r));
    }
  };
}

test('Desk Hub 前端状态机：封面 Blob 失败复位与退避自愈、401/503 Fail-Closed 诚实状态灯', async () => {
  let coverFail = true;
  let statusMode = '401';
  const sb = createHubAppSandbox({
    initialToken: 'hub-tok-1',
    fetchImpl: async (url) => {
      if (url.startsWith('./api/media/cover')) {
        if (coverFail) return { ok: false, status: 503 };
        return { ok: true, status: 200, blob: async () => ({ size: 32 }) };
      }
      if (url === './api/status') {
        if (statusMode === '401') return { ok: false, status: 401, json: async () => ({ ok: false }) };
        if (statusMode === '503') return { ok: false, status: 503, json: async () => ({ ok: false, failClosed: true }) };
        return { ok: true, status: 200, json: async () => sb.hooks.buildDemoStatus() };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });

  const m = { active: true, playing: true, title: '七里香', artist: '周杰伦', hasCover: true, coverVer: 7 };
  sb.getEl('hmVinylLabel').style.backgroundImage = 'url("blob:old")';
  sb.hooks.renderMedia(m);
  await sb.flushMicrotasks();
  assert.equal(sb.hooks.getLoadedCoverVer(), -1);
  assert.equal(sb.getEl('hmVinylLabel').style.backgroundImage, '');

  coverFail = false;
  sb.advanceNow(sb.hooks.COVER_RETRY_COOLDOWN_MS + 50);
  sb.hooks.renderMedia(m);
  await sb.flushMicrotasks();
  assert.equal(sb.createdBlobs.length, 1);
  assert.equal(sb.getEl('npCoverImg').classList.contains('show'), true);

  await sb.hooks.pollStatus();
  assert.equal(sb.getEl('connDot').classList.contains('auth-locked'), true);
  assert.equal(sb.bodyEl.classList.contains('host-offline'), false);

  statusMode = '503';
  await sb.hooks.pollStatus();
  assert.equal(sb.getEl('connDot').classList.contains('auth-locked'), true);
  assert.equal(sb.bodyEl.classList.contains('host-offline'), false);

  statusMode = '200';
  await sb.hooks.pollStatus();
  assert.equal(sb.getEl('connDot').classList.contains('auth-locked'), false);
  assert.equal(sb.getEl('connDot').classList.contains('offline'), false);
});
