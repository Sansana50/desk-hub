// =========================================================================
// Desk Hub · 跨平台主机算力坞适配层 (Windows 常驻守护管道 / macOS / Linux) (src/platform.js)
// 核心优势：
//   - Windows：单进程常驻 host-agent.ps1（Win32 按键/息屏/剪贴板/SMTC/服务状态合并，按键 <5ms 零毛刺，异常自动回退）
//   - macOS  ：原生兼容 osascript 媒体/音量/锁屏、pmset 息屏、pbcopy/pbpaste 剪贴板、netstat 网速与磁盘
//   - Linux  ：原生兼容 playerctl/pactl、loginctl 锁屏、wl-copy/xclip 剪贴板、/proc/net/dev 零进程网速
// =========================================================================

'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';

const VK_MAP = {
  'vol-mute': { hex: '0xAD', code: 0xAD, times: 1 },
  'vol-down': { hex: '0xAE', code: 0xAE, times: 2 },
  'vol-up': { hex: '0xAF', code: 0xAF, times: 2 },
  'media-next': { hex: '0xB0', code: 0xB0, times: 1 },
  'media-prev': { hex: '0xB1', code: 0xB1, times: 1 },
  'media-playpause': { hex: '0xB3', code: 0xB3, times: 1 }
};

function runExec(cmd, args, timeoutMs = 4500, inputStr = null) {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: (stdout || '').toString('utf8'),
          stderr: (stderr || '').toString('utf8')
        });
      }
    );
    if (inputStr !== null && child.stdin) {
      try {
        child.stdin.write(inputStr, 'utf8');
        child.stdin.end();
      } catch (_) {}
    }
  });
}

/**
 * 创建跨平台主机控制器实例
 */
function createHostPlatform({
  agentScriptPath,
  coverFilePath,
  onMediaUpdate
} = {}) {
  let agentChild = null;
  let agentReady = false;
  let stopped = false;
  let rpcSeq = 0;
  let restartTimer = null;
  const pendingRpc = new Map();

  function rejectAllPending(reason) {
    for (const [, entry] of pendingRpc) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: reason });
    }
    pendingRpc.clear();
  }

  function startAgent() {
    stopped = false;
    if (!IS_WIN || !agentScriptPath || !fs.existsSync(agentScriptPath)) return;
    if (agentChild) return;

    try {
      const child = spawn('powershell.exe', [
        '-Sta', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', agentScriptPath,
        '-ParentPid', String(process.pid),
        '-CoverPath', coverFilePath || ''
      ], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore']
      });
      agentChild = child;

      let buf = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          if (line.startsWith('__READY__:')) {
            agentReady = true;
          } else if (line.startsWith('__MEDIA__:')) {
            try {
              const obj = JSON.parse(line.slice(10));
              if (typeof onMediaUpdate === 'function') onMediaUpdate(obj);
            } catch (_) {}
          } else if (line.startsWith('__RESP__:')) {
            try {
              const resp = JSON.parse(line.slice(9));
              const hit = resp && resp.id ? pendingRpc.get(resp.id) : null;
              if (hit) {
                clearTimeout(hit.timer);
                pendingRpc.delete(resp.id);
                hit.resolve(resp);
              }
            } catch (_) {}
          }
        }
      });

      child.on('exit', () => {
        if (agentChild === child) {
          agentChild = null;
          agentReady = false;
          rejectAllPending('agent exited');
          if (!stopped) {
            clearTimeout(restartTimer);
            restartTimer = setTimeout(startAgent, 3500);
            if (typeof restartTimer.unref === 'function') restartTimer.unref();
          }
        }
      });
    } catch (_) {
      agentChild = null;
      agentReady = false;
    }
  }

  function stopAgent() {
    stopped = true;
    clearTimeout(restartTimer);
    restartTimer = null;
    rejectAllPending('agent stopped');
    if (agentChild) {
      const c = agentChild;
      agentChild = null;
      agentReady = false;
      try { c.stdin.end(); } catch (_) {}
      try { c.kill(); } catch (_) {}
    }
  }

  function callAgentRpc(op, params = {}, timeoutMs = 2200) {
    if (!IS_WIN || !agentChild || !agentReady || !agentChild.stdin || !agentChild.stdin.writable) {
      return Promise.resolve({ ok: false, unavailable: true });
    }
    return new Promise((resolve) => {
      const id = 'r' + (++rpcSeq);
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        resolve({ ok: false, timeout: true });
      }, timeoutMs);
      pendingRpc.set(id, { resolve, timer });
      try {
        agentChild.stdin.write(JSON.stringify({ id, op, ...params }) + '\n', 'utf8');
      } catch (e) {
        clearTimeout(timer);
        pendingRpc.delete(id);
        resolve({ ok: false, error: e && e.message });
      }
    });
  }

  // ==================== 跨平台媒体/音量控制 ====================
  async function sendMediaOrVolumeKey(actionName) {
    const info = VK_MAP[actionName];
    if (!info) return { ok: false, msg: '未知按键指令: ' + actionName };

    if (IS_WIN) {
      const rpc = await callAgentRpc('vk', { vk: info.code, times: info.times }, 1500);
      if (rpc && rpc.ok) return { ok: true };
      // 守护未就绪时的无缝回退
      const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class K { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'
for ($i=0; $i -lt ${info.times}; $i++) { [K]::keybd_event(${info.hex}, 0, 0, [UIntPtr]::Zero); [K]::keybd_event(${info.hex}, 0, 2, [UIntPtr]::Zero) }
`;
      const r = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4000);
      return { ok: r.ok };
    }

    if (IS_MAC) {
      const scripts = {
        'vol-up': 'set volume output volume ((output volume of (get volume settings)) + 8)',
        'vol-down': 'set volume output volume ((output volume of (get volume settings)) - 8)',
        'vol-mute': 'set volume output muted (not (output muted of (get volume settings)))',
        'media-playpause': 'tell application "System Events" to if (exists process "Music") then tell application "Music" to playpause\ntell application "System Events" to if (exists process "Spotify") then tell application "Spotify" to playpause',
        'media-next': 'tell application "System Events" to if (exists process "Music") then tell application "Music" to next track\ntell application "System Events" to if (exists process "Spotify") then tell application "Spotify" to next track',
        'media-prev': 'tell application "System Events" to if (exists process "Music") then tell application "Music" to previous track\ntell application "System Events" to if (exists process "Spotify") then tell application "Spotify" to previous track'
      };
      const r = await runExec('osascript', ['-e', scripts[actionName]], 3000);
      return { ok: r.ok };
    }

    if (IS_LINUX) {
      if (actionName.startsWith('media-')) {
        const map = { 'media-playpause': 'play-pause', 'media-next': 'next', 'media-prev': 'previous' };
        const r = await runExec('playerctl', [map[actionName]], 2500);
        return { ok: r.ok };
      }
      if (actionName === 'vol-up') return { ok: (await runExec('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '+5%'], 2500)).ok };
      if (actionName === 'vol-down') return { ok: (await runExec('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '-5%'], 2500)).ok };
      if (actionName === 'vol-mute') return { ok: (await runExec('pactl', ['set-sink-mute', '@DEFAULT_SINK@', 'toggle'], 2500)).ok };
    }

    return { ok: false, msg: '当前系统暂不支持该按键' };
  }

  // ==================== 跨平台息屏与锁屏 ====================
  async function sleepDisplay() {
    if (IS_WIN) {
      const rpc = await callAgentRpc('display-off', {}, 1500);
      if (rpc && rpc.ok) return { ok: true, msg: '已熄灭主力机显示器（动键鼠即亮）' };
      const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class D { [DllImport("user32.dll")] public static extern int SendMessage(int hWnd, int hMsg, int wParam, int lParam); }'
[D]::SendMessage(-1, 0x0112, 0xF170, 2) | Out-Null
`;
      const r = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4000);
      return { ok: r.ok, msg: '已熄灭主力机显示器（动键鼠即亮）' };
    }
    if (IS_MAC) {
      const r = await runExec('pmset', ['displaysleepnow'], 3000);
      return { ok: r.ok, msg: r.ok ? '已熄灭 Mac 显示器' : '息屏执行失败' };
    }
    if (IS_LINUX) {
      const r = await runExec('xset', ['dpms', 'force', 'off'], 3000);
      return { ok: r.ok, msg: r.ok ? '已熄灭显示器' : '息屏执行失败' };
    }
    return { ok: false, msg: '当前系统不支持远程息屏' };
  }

  async function lockWorkstation() {
    if (IS_WIN) {
      const r = await runExec('rundll32.exe', ['user32.dll,LockWorkStation'], 3000);
      return { ok: r.ok, msg: '主力机已锁屏' };
    }
    if (IS_MAC) {
      const r = await runExec('osascript', ['-e', 'tell application "System Events" to keystroke "q" using {control down, command down}'], 3000);
      return { ok: r.ok, msg: r.ok ? 'Mac 已锁屏' : '锁屏执行失败' };
    }
    if (IS_LINUX) {
      const r = await runExec('loginctl', ['lock-session'], 3000);
      return { ok: r.ok, msg: r.ok ? '主机已锁屏' : '锁屏执行失败' };
    }
    return { ok: false, msg: '当前系统不支持远程锁屏' };
  }

  // ==================== 跨平台剪贴板 ====================
  async function getClipboard() {
    if (IS_WIN) {
      const rpc = await callAgentRpc('get-clip', {}, 2000);
      if (rpc && rpc.ok && typeof rpc.b64 === 'string') {
        return { ok: true, text: Buffer.from(rpc.b64, 'base64').toString('utf8') };
      }
      const r = await runExec('powershell.exe', [
        '-Sta', '-NoProfile', '-NonInteractive', '-Command',
        '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw -ErrorAction SilentlyContinue'
      ], 3500);
      return { ok: r.ok, text: (r.stdout || '').replace(/\r?\n$/, '') };
    }
    if (IS_MAC) {
      const r = await runExec('pbpaste', [], 2500);
      return { ok: r.ok, text: r.stdout || '' };
    }
    if (IS_LINUX) {
      let r = await runExec('wl-paste', ['--no-newline'], 2000);
      if (!r.ok) r = await runExec('xclip', ['-selection', 'clipboard', '-o'], 2000);
      return { ok: r.ok, text: r.stdout || '' };
    }
    return { ok: false, text: '' };
  }

  async function setClipboard(text) {
    const str = String(text || '');
    if (IS_WIN) {
      const b64 = Buffer.from(str, 'utf8').toString('base64');
      const rpc = await callAgentRpc('set-clip', { b64 }, 2000);
      if (rpc && rpc.ok) return { ok: true, msg: '已写入主力机剪贴板' };
      const ps = `$t=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')); Set-Clipboard -Value $t`;
      const r = await runExec('powershell.exe', ['-Sta', '-NoProfile', '-NonInteractive', '-Command', ps], 3500);
      return { ok: r.ok, msg: r.ok ? '已写入主力机剪贴板' : '写入失败' };
    }
    if (IS_MAC) {
      const r = await runExec('pbcopy', [], 2500, str);
      return { ok: r.ok, msg: r.ok ? '已写入 Mac 剪贴板' : '写入失败' };
    }
    if (IS_LINUX) {
      let r = await runExec('wl-copy', [], 2000, str);
      if (!r.ok) r = await runExec('xclip', ['-selection', 'clipboard'], 2000, str);
      return { ok: r.ok, msg: r.ok ? '已写入主机剪贴板' : '写入失败' };
    }
    return { ok: false, msg: '当前系统暂不支持剪贴板写入' };
  }

  // ==================== 跨平台外部链接/应用安全唤起（零 Shell 注入） ====================
  function openExternalTarget(target) {
    const bin = IS_WIN ? 'explorer.exe' : (IS_MAC ? 'open' : 'xdg-open');
    execFile(bin, [String(target)], { windowsHide: true }, () => {});
  }

  // ==================== 跨平台服务状态与 GPU 占用 ====================
  async function sampleServices() {
    if (IS_WIN) {
      const rpc = await callAgentRpc('services', {}, 2200);
      if (rpc && rpc.ok && rpc.services && rpc.detected) {
        return { services: rpc.services, detected: rpc.detected };
      }
      const ps = `
$s1 = [bool](Get-Process -Name sunshine,sunshinesvc -ErrorAction SilentlyContinue)
$sdSvc = Get-Service spacedeskService -ErrorAction SilentlyContinue
$s2 = ($sdSvc -and $sdSvc.Status -eq 'Running')
$rdpSvc = Get-Service TermService -ErrorAction SilentlyContinue
$s3 = ($rdpSvc -and $rdpSvc.Status -eq 'Running')
$d1 = [bool]($s1 -or (Get-Service SunshineService -ErrorAction SilentlyContinue) -or (Test-Path "$env:ProgramFiles\\Sunshine\\sunshine.exe"))
$d2 = [bool]$sdSvc
$d3 = [bool]$rdpSvc
Write-Output "$s1,$s2,$s3,$d1,$d2,$d3"
`;
      const res = await runExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4000);
      if (res.ok && res.stdout.trim()) {
        const vals = res.stdout.trim().split(',').map(v => v.trim().toLowerCase() === 'true');
        return {
          services: { sunshine: !!vals[0], spacedesk: !!vals[1], rdp: !!vals[2] },
          detected: { sunshine: !!vals[3], spacedesk: !!vals[4], rdp: !!vals[5] }
        };
      }
      return null;
    }

    // macOS / Linux 检测 Sunshine 进程
    const res = await runExec('pgrep', ['-i', 'sunshine'], 2000);
    const sunRunning = res.ok && !!res.stdout.trim();
    return {
      services: { sunshine: sunRunning, spacedesk: false, rdp: false },
      detected: { sunshine: sunRunning, spacedesk: false, rdp: false }
    };
  }

  async function sampleWinFallbackGpuUtil() {
    if (!IS_WIN) return null;
    const rpc = await callAgentRpc('gpu-util', {}, 2500);
    if (rpc && rpc.ok) {
      return typeof rpc.utilPercent === 'number' ? rpc.utilPercent : null;
    }
    const rUtil = await runExec('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      '$s=(Get-Counter "\\GPU Engine(*engtype_3D)\\Utilization Percentage" -ErrorAction SilentlyContinue).CounterSamples; if($s){ [Math]::Round(($s | Measure-Object CookedValue -Sum).Sum) }'
    ], 3500);
    if (rUtil.ok && rUtil.stdout.trim() !== '') {
      const n = parseInt(rUtil.stdout.trim(), 10);
      if (Number.isFinite(n)) return Math.max(0, Math.min(100, n));
    }
    return null;
  }

  // ==================== 跨平台磁盘与实时网络吞吐 ====================
  function sampleDisks(systemDrive = 'C:') {
    const list = [];
    if (IS_WIN) {
      for (let code = 65; code <= 90; code++) {
        const d = String.fromCharCode(code) + ':';
        try {
          const s = fs.statfsSync(d + '\\');
          const total = Number(s.blocks) * Number(s.bsize);
          const free = Number(s.bavail) * Number(s.bsize);
          if (total > 0) {
            const used = Math.max(0, total - free);
            list.push({
              drive: d,
              isSystem: d === systemDrive,
              totalGB: +(total / 1024 ** 3).toFixed(1),
              freeGB: +(free / 1024 ** 3).toFixed(1),
              usedGB: +(used / 1024 ** 3).toFixed(1),
              percent: Math.round((used / total) * 100)
            });
          }
        } catch (_) {}
      }
      list.sort((a, b) => (b.isSystem - a.isSystem) || a.drive.localeCompare(b.drive));
      return list;
    }

    // macOS / Linux 常见挂载点采样（按容量指纹去重同一分区绑定挂载）
    const candidates = IS_MAC
      ? [{ mount: '/', label: 'Macintosh HD', sys: true }, { mount: '/Volumes', label: '/Volumes', sys: false }]
      : [{ mount: '/', label: '/', sys: true }, { mount: '/home', label: '/home', sys: false }, { mount: '/data', label: '/data', sys: false }];
    const seenSig = new Set();
    for (const item of candidates) {
      try {
        if (!fs.existsSync(item.mount)) continue;
        const s = fs.statfsSync(item.mount);
        const total = Number(s.blocks) * Number(s.bsize);
        const free = Number(s.bavail) * Number(s.bsize);
        if (total <= 0) continue;
        const sig = `${total}:${free}`;
        if (seenSig.has(sig)) continue;
        seenSig.add(sig);
        const used = Math.max(0, total - free);
        list.push({
          drive: item.label,
          isSystem: item.sys,
          totalGB: +(total / 1024 ** 3).toFixed(1),
          freeGB: +(free / 1024 ** 3).toFixed(1),
          usedGB: +(used / 1024 ** 3).toFixed(1),
          percent: Math.round((used / total) * 100)
        });
      } catch (_) {}
    }
    return list;
  }

  async function readNetByteTotals() {
    if (IS_LINUX) {
      try {
        const raw = fs.readFileSync('/proc/net/dev', 'utf8');
        let rx = 0, tx = 0;
        for (const line of raw.split('\n').slice(2)) {
          const m = line.trim().match(/^([^:]+):\s*(\d+)(?:\s+\d+){7}\s+(\d+)/);
          if (!m || m[1] === 'lo') continue;
          rx += Number(m[2]);
          tx += Number(m[3]);
        }
        return { rx, tx, wrap32: false };
      } catch (_) {
        return null;
      }
    }

    if (IS_MAC) {
      const res = await runExec('netstat', ['-ib'], 2500);
      if (!res.ok || !res.stdout) return null;
      let rx = 0, tx = 0;
      const seenIface = new Set();
      for (const line of res.stdout.split('\n').slice(1)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 10 || cols[0].startsWith('lo') || !cols[2].startsWith('<Link#')) continue;
        if (seenIface.has(cols[0])) continue;
        seenIface.add(cols[0]);
        const ibytes = Number(cols[6]);
        const obytes = Number(cols[9]);
        if (Number.isFinite(ibytes) && Number.isFinite(obytes)) {
          rx += ibytes;
          tx += obytes;
        }
      }
      return { rx, tx, wrap32: false };
    }

    // Windows netstat -e
    const res = await runExec('netstat.exe', ['-e'], 2500);
    if (!res.ok || !res.stdout) return null;
    for (const line of res.stdout.split(/\r?\n/)) {
      const m = line.match(/(?:Bytes|字节)\s+(\d+)\s+(\d+)/i) || line.match(/^\S[^\d]*\s+(\d{4,})\s+(\d{4,})\s*$/);
      if (m) {
        const rx = Number(m[1]);
        const tx = Number(m[2]);
        if (Number.isFinite(rx) && Number.isFinite(tx)) {
          return { rx, tx, wrap32: true };
        }
      }
    }
    return null;
  }

  return {
    isWin: IS_WIN,
    isMac: IS_MAC,
    isLinux: IS_LINUX,
    runExec,
    startAgent,
    stopAgent,
    isAgentReady: () => agentReady,
    sendMediaOrVolumeKey,
    sleepDisplay,
    lockWorkstation,
    getClipboard,
    setClipboard,
    openExternalTarget,
    sampleServices,
    sampleWinFallbackGpuUtil,
    sampleDisks,
    readNetByteTotals
  };
}

module.exports = {
  createHostPlatform,
  runExec
};
