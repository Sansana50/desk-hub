'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  isLoopbackIP,
  isAllowedIP,
  timingSafeTokenMatch,
  isTokenExplicitlyDisabled,
  createAuthTokenManager,
  isLoopbackHostHeader,
  isSafeLoopbackOrigin,
  isSafeLoopbackBypass,
  isRequestAuthorized,
  createRateLimiter,
  createConcurrencyLimiter,
  buildPairingUrl,
  validateExternalHttpUrl,
  isSafeAppTarget,
  guardCustomActionsWrite,
  writeJsonAtomicSync,
  readJsonBody
} = require('../src/security');
const {
  normalizeServiceMode,
  normalizeCustomActions,
  normalizeCustomWidgets,
  normalizeUiConfig
} = require('../src/config-schema');

const REPO_ROOT = path.resolve(__dirname, '..');

test('IP 白名单边界校验：精确放行私网/Tailscale/IPv6 ULA 并拒绝越界与畸形地址', () => {
  assert.equal(isLoopbackIP('127.0.0.1'), true);
  assert.equal(isLoopbackIP('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackIP('::1'), true);
  assert.equal(isLoopbackIP('192.168.1.5'), false);

  assert.equal(isAllowedIP('127.0.0.1'), true);
  assert.equal(isAllowedIP('::1'), true);
  assert.equal(isAllowedIP('::ffff:192.168.31.10'), true);
  assert.equal(isAllowedIP('10.255.255.254'), true);
  assert.equal(isAllowedIP('172.16.0.1'), true);
  assert.equal(isAllowedIP('172.31.255.254'), true);
  assert.equal(isAllowedIP('100.64.0.1'), true);
  assert.equal(isAllowedIP('100.127.255.254'), true);
  assert.equal(isAllowedIP('fd12:3456:789a::1'), true);
  assert.equal(isAllowedIP('fe80::1234:abcd%eth0'), true);

  assert.equal(isAllowedIP('172.15.255.255'), false);
  assert.equal(isAllowedIP('172.32.0.1'), false);
  assert.equal(isAllowedIP('100.63.255.255'), false);
  assert.equal(isAllowedIP('100.128.0.1'), false);
  assert.equal(isAllowedIP('8.8.8.8'), false);
  assert.equal(isAllowedIP('2001:4860:4860::8888'), false);
  assert.equal(isAllowedIP('192.168.1.999'), false);
  assert.equal(isAllowedIP('192.168.1'), false);
  assert.equal(isAllowedIP(''), false);
  assert.equal(isAllowedIP(null), false);
});

test('常量时间 Token 鉴权：支持多请求头、Query 参数并抵御长度不等与空口令边界', () => {
  assert.equal(timingSafeTokenMatch('', ''), false, 'timingSafeTokenMatch 空期望口令必须严格 Fail-Closed 返回 false');
  assert.equal(timingSafeTokenMatch('abc', ''), false);
  assert.equal(timingSafeTokenMatch('abc', 'abc'), true);
  assert.equal(timingSafeTokenMatch('abc', 'abcd'), false);
  assert.equal(timingSafeTokenMatch('', 'secret'), false);
  assert.equal(timingSafeTokenMatch('中文口令-2026', '中文口令-2026'), true);

  const uPlain = new URL('http://localhost/api/config');
  const uTok = new URL('http://localhost/api/config?token=s3cr3t');
  assert.equal(isRequestAuthorized({ headers: {} }, uPlain, ''), false);
  assert.equal(isRequestAuthorized({ headers: {} }, uPlain, '', { allowUnauthenticated: true }), true);
  assert.equal(isRequestAuthorized({ headers: { 'x-deskhub-token': 's3cr3t' } }, uPlain, 's3cr3t'), true);
  assert.equal(isRequestAuthorized({ headers: { authorization: 'Bearer s3cr3t' } }, uPlain, 's3cr3t'), true);
  assert.equal(isRequestAuthorized({ headers: {} }, uTok, 's3cr3t'), false);
  assert.equal(isRequestAuthorized({ headers: {} }, uTok, 's3cr3t', { allowQueryToken: true }), true);
  assert.equal(isRequestAuthorized({ headers: { 'x-deskhub-token': 'wrong' } }, uPlain, 's3cr3t'), false);

  // 扫码配对 URL Fragment 嵌入与编码
  assert.equal(buildPairingUrl('http://192.168.1.10:8899/', ''), 'http://192.168.1.10:8899/');
  assert.equal(buildPairingUrl('http://192.168.1.10:8899/', 'a+b/c=1'), 'http://192.168.1.10:8899/#token=a%2Bb%2Fc%3D1');
  assert.equal(buildPairingUrl('http://192.168.1.10:8899/#view=clock&token=old', 'newTok'), 'http://192.168.1.10:8899/#view=clock&token=newTok');
});

test('默认持久化 Token 生命周期：新装自动生成、存量升级不静默强开、支持 off 显式关闭', () => {
  assert.equal(isTokenExplicitlyDisabled('off'), true);
  assert.equal(isTokenExplicitlyDisabled('NONE'), true);
  assert.equal(isTokenExplicitlyDisabled('false'), true);
  assert.equal(isTokenExplicitlyDisabled('0'), true);
  assert.equal(isTokenExplicitlyDisabled('my-token'), false);

  // 1) 全新空目录：自动生成 24 位随机持久化 Token
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-fresh-tok-'));
  try {
    const mgr = createAuthTokenManager({
      dataDir: freshDir,
      configFile: path.join(freshDir, 'config.json'),
      envKeys: ['DESK_HUB_TOKEN'],
      envObj: {}
    });
    const initRes = mgr.init();
    assert.equal(initRes.generated, true);
    assert.equal(initRes.source, 'file');
    assert.equal(initRes.token.length, 24);
    assert.equal(fs.existsSync(path.join(freshDir, 'auth-token')), true);
    assert.equal(mgr.getActiveToken(), initRes.token);

    // 环境变量显式设为 off 覆盖持久化文件
    const mgrOff = createAuthTokenManager({
      dataDir: freshDir,
      configFile: path.join(freshDir, 'config.json'),
      envKeys: ['DESK_HUB_TOKEN'],
      envObj: { DESK_HUB_TOKEN: 'off' }
    });
    assert.equal(mgrOff.getActiveToken(), '');
    assert.equal(mgrOff.resolveState().source, 'env-disabled');
  } finally {
    fs.rmSync(freshDir, { recursive: true, force: true });
  }

  // 2) 老用户升级（已存在 config.json 且无 auth-token）：不静默强开，支持一键生成启用
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-legacy-tok-'));
  try {
    const cfgPath = path.join(legacyDir, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ ui: { title: 'Old' } }), 'utf8');
    const mgr = createAuthTokenManager({
      dataDir: legacyDir,
      configFile: cfgPath,
      envKeys: ['DESK_HUB_TOKEN'],
      envObj: {}
    });
    const initRes = mgr.init();
    assert.equal(initRes.generated, false);
    assert.equal(initRes.legacyUpgrade, true);
    assert.equal(mgr.getActiveToken(), '');
    assert.equal(fs.existsSync(path.join(legacyDir, 'auth-token')), false);

    const enabled = mgr.enableGeneratedToken();
    assert.equal(enabled.ok, true);
    assert.equal(enabled.token.length, 24);
    assert.equal(mgr.getActiveToken(), enabled.token);

    // 重复调用 enableGeneratedToken 默认幂等返回已有口令，不会并发覆盖踢下线
    const enabledAgain = mgr.enableGeneratedToken();
    assert.equal(enabledAgain.ok, true);
    assert.equal(enabledAgain.alreadyEnabled, true);
    assert.equal(enabledAgain.token, enabled.token);
  } finally {
    fs.rmSync(legacyDir, { recursive: true, force: true });
  }
});

test('杜绝 Silent Fail-Open：口令文件损坏/变空时 Fail-Closed，运行期被误删沿用内存缓存绝不裸奔', () => {
  const silentLogger = { warn() {}, error() {} };
  const u = new URL('http://192.168.1.10:8899/api/notifications');

  // 1) 启动时 auth-token 文件存在但内容为空：必须进入 failClosed，isRequestAuthorized 拒绝放行
  const corruptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-corrupt-tok-'));
  try {
    fs.writeFileSync(path.join(corruptDir, 'auth-token'), '   \n', 'utf8');
    const mgr = createAuthTokenManager({
      dataDir: corruptDir,
      configFile: path.join(corruptDir, 'config.json'),
      envKeys: ['DESK_HUB_TOKEN'],
      envObj: {},
      logger: silentLogger
    });
    const st = mgr.resolveState();
    assert.equal(st.source, 'file-error');
    assert.equal(st.failClosed, true);
    assert.equal(st.token, '');
    assert.equal(isRequestAuthorized({ headers: {} }, u, st.token, { failClosed: st.failClosed }), false);
  } finally {
    fs.rmSync(corruptDir, { recursive: true, force: true });
  }

  // 2) auth-token 路径意外成为目录（readFileSync 抛 EISDIR）：同样 Fail-Closed
  const dirErrRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-dir-tok-'));
  try {
    fs.mkdirSync(path.join(dirErrRoot, 'auth-token'));
    const mgr = createAuthTokenManager({
      dataDir: dirErrRoot,
      configFile: path.join(dirErrRoot, 'config.json'),
      envKeys: ['DESK_HUB_TOKEN'],
      envObj: {},
      logger: silentLogger
    });
    const st = mgr.resolveState();
    assert.equal(st.source, 'file-error');
    assert.equal(st.failClosed, true);
  } finally {
    fs.rmSync(dirErrRoot, { recursive: true, force: true });
  }

  // 3) 运行期曾加载有效口令，随后文件被意外删除或清空：沿用内存缓存（source: 'file-cached'），拒绝降级裸奔
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-runtime-tok-'));
  try {
    const tokFile = path.join(runtimeDir, 'auth-token');
    fs.writeFileSync(tokFile, 'live_cached_secret_token_999\n', 'utf8');
    const mgr = createAuthTokenManager({
      dataDir: runtimeDir,
      configFile: path.join(runtimeDir, 'config.json'),
      envKeys: ['DESK_HUB_TOKEN'],
      envObj: {},
      logger: silentLogger
    });
    assert.equal(mgr.resolveState().token, 'live_cached_secret_token_999');

    fs.unlinkSync(tokFile);
    const afterDelete = mgr.resolveState();
    assert.equal(afterDelete.source, 'file-cached');
    assert.equal(afterDelete.token, 'live_cached_secret_token_999');
    assert.equal(isRequestAuthorized({ headers: {} }, u, afterDelete.token, { failClosed: afterDelete.failClosed }), false);
    assert.equal(isRequestAuthorized({ headers: { 'x-deskhub-token': 'live_cached_secret_token_999' } }, u, afterDelete.token), true);

    // 显式写入 off 后才允许合法关闭
    fs.writeFileSync(tokFile, 'off\n', 'utf8');
    const disabled = mgr.resolveState();
    assert.equal(disabled.source, 'file-disabled');
    assert.equal(disabled.token, '');
    assert.equal(disabled.failClosed, false);
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }

  // 4) 全新安装首次生成口令写盘失败（例如 dataDir 被非目录文件占坑）：必须持续 Fail-Closed，绝不静默裸奔
  const blockerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-initfail-'));
  try {
    const blockerFile = path.join(blockerRoot, 'not-a-dir');
    fs.writeFileSync(blockerFile, 'block', 'utf8');
    const mgr = createAuthTokenManager({
      dataDir: blockerFile,
      configFile: path.join(blockerFile, 'config.json'),
      envKeys: ['DESK_HUB_TOKEN'],
      envObj: {},
      logger: silentLogger
    });
    const initRes = mgr.init({ isFreshInstall: true });
    assert.equal(initRes.generated, false);
    assert.equal(initRes.source, 'file-error');
    assert.equal(initRes.failClosed, true);
    const later = mgr.resolveState();
    assert.equal(later.failClosed, true);
    assert.equal(isRequestAuthorized({ headers: {} }, u, later.token, { failClosed: later.failClosed }), false);
  } finally {
    fs.rmSync(blockerRoot, { recursive: true, force: true });
  }
});

test('createRateLimiter 与 createConcurrencyLimiter 滑动窗口限流与并发槽幂等释放', () => {
  let fakeNow = 10000;
  const rl = createRateLimiter({ windowMs: 10000, max: 2, nowFn: () => fakeNow });
  assert.equal(rl.check('192.168.2.5').allowed, true);
  assert.equal(rl.check('::ffff:192.168.2.5').allowed, true);
  const blocked = rl.check('192.168.2.5');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);

  fakeNow += 10001;
  assert.equal(rl.check('192.168.2.5').allowed, true);

  const conc = createConcurrencyLimiter(2);
  const r1 = conc.acquire();
  const r2 = conc.acquire();
  assert.ok(r1 && r2);
  assert.equal(conc.acquire(), null);
  r1();
  r1(); // 重复释放幂等，不把计数减成负值
  assert.equal(conc.getActiveCount(), 1);
  const r3 = conc.acquire();
  assert.ok(r3);
  r2();
  r3();
  assert.equal(conc.getActiveCount(), 0);
});

test('本机回环豁免防 DNS Rebinding 与防浏览器跨站 CSRF 盲打约束', () => {
  assert.equal(isLoopbackHostHeader('127.0.0.1:8899'), true);
  assert.equal(isLoopbackHostHeader('localhost:8899'), true);
  assert.equal(isLoopbackHostHeader('[::1]:8899'), true);
  assert.equal(isLoopbackHostHeader('evil.rebind.test:8899'), false);
  assert.equal(isLoopbackHostHeader('127.0.0.1.evil.test'), false);

  assert.equal(isSafeLoopbackOrigin('http://127.0.0.1:8899'), true);
  assert.equal(isSafeLoopbackOrigin('http://localhost:8890'), true);
  assert.equal(isSafeLoopbackOrigin('http://[::1]:8890'), true);
  assert.equal(isSafeLoopbackOrigin('https://evil.example'), false);
  assert.equal(isSafeLoopbackOrigin('null'), false);

  const u = new URL('http://127.0.0.1:8899/api/notify');
  // 合法本机原生客户端（无 Origin）与本机同源浏览器：豁免放行
  assert.equal(isSafeLoopbackBypass({ headers: { host: '127.0.0.1:8899' } }, '127.0.0.1'), true);
  assert.equal(isSafeLoopbackBypass({ headers: { host: 'localhost:8899', origin: 'http://localhost:8899', 'sec-fetch-site': 'same-origin' } }, '::1'), true);
  assert.equal(isRequestAuthorized({ headers: { host: '127.0.0.1:8899' } }, u, 's3cr3t', { remoteIp: '127.0.0.1', allowLoopbackBypass: true }), true);

  // 恶意跨站 Origin / Origin: null / Sec-Fetch-Site: cross-site / 外部 Referer / DNS Rebinding Host：全部拦截
  assert.equal(isSafeLoopbackBypass({ headers: { host: '127.0.0.1:8899', origin: 'https://evil.example' } }, '127.0.0.1'), false);
  assert.equal(isSafeLoopbackBypass({ headers: { host: '127.0.0.1:8899', origin: 'null' } }, '127.0.0.1'), false);
  assert.equal(isSafeLoopbackBypass({ headers: { host: '127.0.0.1:8899', 'sec-fetch-site': 'cross-site' } }, '127.0.0.1'), false);
  assert.equal(isSafeLoopbackBypass({ headers: { host: '127.0.0.1:8899', referer: 'https://evil.example/page' } }, '127.0.0.1'), false);
  assert.equal(isSafeLoopbackBypass({ headers: { host: '127.0.0.1:8899', referer: 'http://127.0.0.1:8899/' } }, '127.0.0.1'), true);
  assert.equal(isSafeLoopbackBypass({ headers: { host: 'evil.rebind.test:8899' } }, '127.0.0.1'), false);
  assert.equal(isRequestAuthorized({ headers: { host: '127.0.0.1:8899', origin: 'https://evil.example' } }, u, 's3cr3t', { remoteIp: '127.0.0.1', allowLoopbackBypass: true }), false);
  assert.equal(isRequestAuthorized({ headers: { host: '127.0.0.1:8899', referer: 'https://evil.example/page' } }, u, 's3cr3t', { remoteIp: '127.0.0.1', allowLoopbackBypass: true }), false);

  // 非回环局域网 IP 无口令始终拒绝
  assert.equal(isRequestAuthorized({ headers: { host: '127.0.0.1:8899' } }, u, 's3cr3t', { remoteIp: '192.168.1.50', allowLoopbackBypass: true }), false);
});

test('SSRF 与递归风暴防护：拦截元数据地址、非法协议与本机自递归接口', () => {
  assert.equal(validateExternalHttpUrl('https://api.github.com/repos/Sansana50/desk-hub').ok, true);
  assert.equal(validateExternalHttpUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateExternalHttpUrl('http://100.100.100.200/latest/meta-data').ok, false);
  assert.equal(validateExternalHttpUrl('http://metadata.google.internal/').ok, false);
  assert.equal(validateExternalHttpUrl('file:///C:/Windows/win.ini').ok, false);
  assert.equal(validateExternalHttpUrl('javascript:alert(1)').ok, false);
  assert.equal(validateExternalHttpUrl('http://0.0.0.0:8080/test').ok, false);
  assert.equal(validateExternalHttpUrl('http://127.0.0.1:8899/api/custom-action', { selfPort: 8899, allowLocalhost: true }).ok, false);
  assert.equal(validateExternalHttpUrl('http://127.0.0.1:8123/api/webhook/lamp', { selfPort: 8899 }).ok, false, '默认 allowLocalhost=false 必须阻断回环地址');
  assert.equal(validateExternalHttpUrl('http://127.0.0.1:8123/api/webhook/lamp', { selfPort: 8899, allowLocalhost: true }).ok, true);
  assert.equal(validateExternalHttpUrl('http://192.168.1.50:8123/api/webhook/lamp', { selfPort: 8899 }).ok, false, '默认 allowPrivateLan=false 必须阻断私有局域网地址');
  assert.equal(validateExternalHttpUrl('http://192.168.1.50:8123/api/webhook/lamp', { selfPort: 8899, allowPrivateLan: true }).ok, true);
});

test('快捷宏 app 路径安全校验与远程无口令写入守卫', () => {
  assert.equal(isSafeAppTarget('C:\\Program Files\\App\\app.exe'), true);
  assert.equal(isSafeAppTarget('vscode://'), true);
  assert.equal(isSafeAppTarget('\\\\192.168.1.50\\share\\payload.exe'), false);
  assert.equal(isSafeAppTarget('//evil-host/share/run.exe'), false);
  assert.equal(isSafeAppTarget('file:////server/share/a.exe'), false);
  assert.equal(isSafeAppTarget('calc.exe & whoami'), false);
  assert.equal(isSafeAppTarget('powershell.exe -EncodedCommand AAA'), false);
  assert.equal(isSafeAppTarget('cmd /c calc'), false);

  const existing = [{ id: 'a1', label: 'Existing', type: 'app', target: 'notepad.exe' }];
  const incoming = [
    { id: 'a1', label: 'Existing', type: 'app', target: 'notepad.exe' },
    { id: 'a2', label: 'Injected', type: 'app', target: 'C:\\evil.exe' },
    { id: 'w1', label: 'Lamp', type: 'webhook', target: 'http://192.168.1.2:8123/api/webhook/1' }
  ];

  // 非本机且未设 Token：拦截新增 app，保留已有 app 与普通 webhook
  const gUntrusted = guardCustomActionsWrite(incoming, existing, { isLoopback: false, tokenConfigured: false });
  assert.equal(gUntrusted.blockedAppWrite, true);
  assert.equal(gUntrusted.actions.length, 2);
  assert.equal(gUntrusted.actions.some(x => x.id === 'a2'), false);

  // 本机回环或已配置 Token：允许管理
  const gLocal = guardCustomActionsWrite(incoming, existing, { isLoopback: true, tokenConfigured: false });
  assert.equal(gLocal.blockedAppWrite, false);
  assert.equal(gLocal.actions.length, 3);
});

test('readJsonBody 正确拼接跨 chunk UTF-8 多字节中文并拦截超大请求体', async () => {
  const payloadStr = JSON.stringify({ title: '极端拆包测试🚀你好世界', count: 42 });
  const fullBuf = Buffer.from(payloadStr, 'utf8');

  // 故意在多字节 UTF-8 字符中间逐字节/每 5 字节切片喂入
  const req1 = new EventEmitter();
  const p1 = readJsonBody(req1, 1024);
  for (let i = 0; i < fullBuf.length; i += 5) {
    req1.emit('data', fullBuf.subarray(i, Math.min(fullBuf.length, i + 5)));
  }
  req1.emit('end');
  const res1 = await p1;
  assert.equal(res1.title, '极端拆包测试🚀你好世界');
  assert.equal(res1.count, 42);

  // 超出大小上限返回 __tooLarge
  const req2 = new EventEmitter();
  const p2 = readJsonBody(req2, 32);
  req2.emit('data', Buffer.alloc(64, 'a'));
  req2.emit('end');
  const res2 = await p2;
  assert.equal(res2.__tooLarge, true);
});

test('writeJsonAtomicSync 原子落盘且不残留 .tmp 临时文件', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskhub-atomic-'));
  try {
    const file = path.join(tmpDir, 'config.json');
    assert.equal(writeJsonAtomicSync(file, { hello: '世界', v: 1 }), true);
    assert.equal(writeJsonAtomicSync(file, { hello: '更新', v: 2 }), true);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.hello, '更新');
    assert.equal(parsed.v, 2);
    const leftovers = fs.readdirSync(tmpDir).filter(f => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('normalizeUiConfig 兼容服务显示布尔/字符串模式并规范化宏与 JSON 小组件', () => {
  assert.equal(normalizeServiceMode(true), true);
  assert.equal(normalizeServiceMode('show'), true);
  assert.equal(normalizeServiceMode(false), false);
  assert.equal(normalizeServiceMode('hide'), false);
  assert.equal(normalizeServiceMode('auto'), 'auto');

  const ui = normalizeUiConfig({
    services: { tailscale: 'hide', spacedesk: 'show', sunshine: false, rdp: 'auto' },
    customActions: [
      { id: 'm1', label: '台灯', sub: 'HA', type: 'webhook', target: 'http://192.168.1.10:8123/hook', method: 'GET', body: '' },
      { id: 'bad', label: 'UNC', type: 'app', target: '\\\\10.0.0.1\\evil.exe' }
    ],
    customWidgets: [
      { id: 'w1', icon: '⭐', label: 'Stars', url: 'https://api.github.com/repos/Sansana50/desk-hub', jsonPath: 'stargazers_count', unit: '★', refreshSec: 2 },
      { id: 'w-bad', label: 'Invalid', url: 'javascript:alert(1)' }
    ]
  });

  assert.equal(ui.services.tailscale, false);
  assert.equal(ui.services.spacedesk, true);
  assert.equal(ui.services.sunshine, false);
  assert.equal(ui.services.rdp, 'auto');
  assert.equal(ui.customActions.length, 1);
  assert.equal(ui.customActions[0].method, 'GET');
  assert.equal(ui.customActions[0].sub, 'HA');
  assert.equal(ui.customWidgets.length, 1);
  assert.equal(ui.customWidgets[0].refreshSec, 10);
});

test('隐私与密钥防泄漏扫描 + HTML 唯一 ID 完整性检查', () => {
  const SKIP_DIRS = new Set(['.git', 'data', 'node_modules', 'docs']);
  const TEXT_EXTS = new Set(['.js', '.json', '.css', '.html', '.md', '.ps1', '.bat', '.vbs', '.yml', '.yaml']);
  const SECRET_PATTERNS = [
    { name: 'OpenCode API Key', re: /\boc_sk_[A-Za-z0-9_-]{12,}\b/ },
    { name: 'OpenAI/Anthropic Key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}\b/ },
    { name: 'GitHub PAT', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
    { name: 'Hardcoded Tailscale IP', re: /\b100\.(?:6[5-9]|[7-9]\d|1[01]\d|12[0-6])\.\d{1,3}\.\d{1,3}\b/ }
  ];

  const violations = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(REPO_ROOT, full).replace(/\\/g, '/');
      if (rel === 'public/local-theme.css' || rel === 'test/security-and-schema.test.js') continue;
      if (entry.isDirectory()) { walk(full); continue; }
      if (!TEXT_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
      const content = fs.readFileSync(full, 'utf8');
      for (const pat of SECRET_PATTERNS) {
        if (pat.re.test(content)) violations.push(`${rel}: matched ${pat.name}`);
      }
    }
  }
  walk(REPO_ROOT);
  assert.deepEqual(violations, []);

  // 检查 public/index.html 中不存在重复的 DOM id
  const html = fs.readFileSync(path.join(REPO_ROOT, 'public', 'index.html'), 'utf8');
  const seenIds = new Set();
  const dupIds = [];
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    if (seenIds.has(m[1])) dupIds.push(m[1]);
    seenIds.add(m[1]);
  }
  assert.deepEqual(dupIds, [], `public/index.html 存在重复 ID: ${dupIds.join(', ')}`);
});
