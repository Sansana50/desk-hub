param(
  [int]$ParentPid = 0,
  [string]$CoverPath = ""
)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

# 一次性预编译原生 Win32 键盘控制、显示器电源指令与独立后台 stdin 队列（常驻内存，调用延迟 <3ms）
# 注意：Windows PowerShell 5.1 (.NET 4.x) 的 [Console]::In 是 SyncTextReader，ReadLineAsync() 会同步阻塞主线程导致媒体采样饿死；
# 因此改用独立后台线程读取原始 stdin 流并经 AutoResetEvent 瞬时唤醒主 STA 循环，兼顾 <1ms RPC 响应与稳定 1.5s SMTC 采样。
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class DeskHubNative {
    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    private static readonly ConcurrentQueue<string> _stdinQueue = new ConcurrentQueue<string>();
    private static readonly AutoResetEvent _stdinSignal = new AutoResetEvent(false);
    private static volatile bool _stdinEof = false;
    private static int _stdinStarted = 0;

    public static void StartStdinReader() {
        if (Interlocked.Exchange(ref _stdinStarted, 1) != 0) return;
        var t = new Thread(() => {
            try {
                using (var sr = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8, false, 4096, true)) {
                    string line;
                    while ((line = sr.ReadLine()) != null) {
                        _stdinQueue.Enqueue(line);
                        _stdinSignal.Set();
                    }
                }
            } catch {
            } finally {
                _stdinEof = true;
                _stdinSignal.Set();
            }
        });
        t.IsBackground = true;
        t.Name = "DeskHubStdinReader";
        t.Start();
    }

    public static string TryDequeueLine() {
        string line;
        return _stdinQueue.TryDequeue(out line) ? line : null;
    }

    public static bool IsStdinEof() {
        return _stdinEof;
    }

    public static bool WaitStdin(int timeoutMs) {
        if (!_stdinQueue.IsEmpty || _stdinEof) return true;
        return _stdinSignal.WaitOne(timeoutMs);
    }

    public static void TapKey(byte vk, int times) {
        for (int i = 0; i < times; i++) {
            keybd_event(vk, 0, 0, UIntPtr.Zero);
            keybd_event(vk, 0, 2, UIntPtr.Zero);
        }
    }

    public static void SleepMonitor() {
        SendMessage(new IntPtr(-1), 0x0112, new IntPtr(0xF170), new IntPtr(2));
    }
}
'@

Add-Type -AssemblyName System.Windows.Forms

# 尝试加载 Windows Runtime SMTC（即使在无 SMTC 的精简版/Server 系统上也不退出，继续提供常驻 RPC 能力）
$mgr = $null
$asTaskOp1 = $null
$asStreamMethod = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]

  $asTaskOp1 = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

  $asStreamMethod = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IRandomAccessStream'
  } | Select-Object -First 1
  if (-not $asStreamMethod) {
    $asStreamMethod = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsStream' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IRandomAccessStream'
    } | Select-Object -First 1
  }
} catch {}

function AwaitOp($WinRtTask, $ResultType) {
  if ($null -eq $WinRtTask -or $null -eq $asTaskOp1) { return $null }
  try {
    $t = $asTaskOp1.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    if (-not $t.Wait(2800)) { return $null }
    return $t.Result
  } catch {
    return $null
  }
}

try {
  if ($asTaskOp1) {
    $mgr = AwaitOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  }
} catch {}

function Write-ProtoLine([string]$prefix, $obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 5
  [Console]::Out.WriteLine("$prefix$json")
  [Console]::Out.Flush()
}

function MapAppName([string]$raw) {
  if (-not $raw) { return '' }
  $low = $raw.ToLowerInvariant()
  if ($low -like '*salt player*') { return 'Salt Player' }
  if ($low -like '*cloudmusic*') { return '网易云音乐' }
  if ($low -like '*qqmusic*') { return 'QQ 音乐' }
  if ($low -like '*kugou*') { return '酷狗音乐' }
  if ($low -like '*kuwo*') { return '酷我音乐' }
  if ($low -like '*spotify*') { return 'Spotify' }
  if ($low -like '*applemusic*' -or $low -like '*itunes*') { return 'Apple Music' }
  if ($low -like '*lx-music*') { return '落雪音乐' }
  if ($low -like '*yesplaymusic*') { return 'YesPlayMusic' }
  if ($low -like '*foobar*') { return 'foobar2000' }
  if ($low -like '*potplayer*') { return 'PotPlayer' }
  if ($low -like '*bilibili*') { return '哔哩哔哩' }
  if ($low -like '*msedge*' -or $low -like '*edge*') { return 'Edge' }
  if ($low -like '*chrome*') { return 'Chrome' }
  if ($low -like '*firefox*') { return 'Firefox' }
  $clean = $raw -replace '\.exe$', ''
  if ($clean.Contains('!')) { $clean = ($clean -split '!')[0] }
  if ($clean.Contains('.')) { $clean = ($clean -split '\.')[-1] }
  return $clean.Substring(0, [Math]::Min(18, $clean.Length))
}

function DetectMime([byte[]]$bytes) {
  if ($null -eq $bytes -or $bytes.Length -lt 12) { return 'application/octet-stream' }
  if ($bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47) { return 'image/png' }
  if ($bytes[0] -eq 0xFF -and $bytes[1] -eq 0xD8 -and $bytes[2] -eq 0xFF) { return 'image/jpeg' }
  if ($bytes[0] -eq 0x52 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x46 -and $bytes[3] -eq 0x46) { return 'image/webp' }
  if ($bytes[0] -eq 0x47 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x46) { return 'image/gif' }
  if ($bytes[0] -eq 0x42 -and $bytes[1] -eq 0x4D) { return 'image/bmp' }
  return 'image/jpeg'
}

function Handle-RpcCommand([string]$rawLine) {
  if (-not $rawLine) { return }
  $cmdObj = $null
  try { $cmdObj = $rawLine | ConvertFrom-Json } catch { return }
  if (-not $cmdObj -or -not $cmdObj.id) { return }
  $id = $cmdObj.id
  $op = [string]$cmdObj.op

  try {
    switch ($op) {
      'vk' {
        $vkCode = [byte]([int]$cmdObj.vk)
        $times = if ($cmdObj.times -and [int]$cmdObj.times -gt 1) { [Math]::Min(8, [int]$cmdObj.times) } else { 1 }
        [DeskHubNative]::TapKey($vkCode, $times)
        Write-ProtoLine '__RESP__:' @{ id = $id; ok = $true }
      }
      'display-off' {
        [DeskHubNative]::SleepMonitor()
        Write-ProtoLine '__RESP__:' @{ id = $id; ok = $true }
      }
      'get-clip' {
        $txt = ''
        try {
          if ([System.Windows.Forms.Clipboard]::ContainsText()) {
            $txt = [System.Windows.Forms.Clipboard]::GetText()
          }
        } catch {
          $txt = [string](Get-Clipboard -Raw -ErrorAction SilentlyContinue)
        }
        $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$txt))
        Write-ProtoLine '__RESP__:' @{ id = $id; ok = $true; b64 = $b64 }
      }
      'set-clip' {
        $b64In = [string]$cmdObj.b64
        $decoded = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64In))
        $okSet = $false
        try {
          if ($decoded.Length -eq 0) {
            [System.Windows.Forms.Clipboard]::Clear()
          } else {
            [System.Windows.Forms.Clipboard]::SetText($decoded)
          }
          $okSet = $true
        } catch {
          Set-Clipboard -Value $decoded -ErrorAction SilentlyContinue
          $okSet = $?
        }
        Write-ProtoLine '__RESP__:' @{ id = $id; ok = $okSet }
      }
      'services' {
        $s1 = [bool](Get-Process -Name sunshine,sunshinesvc -ErrorAction SilentlyContinue)
        $sdSvc = Get-Service spacedeskService -ErrorAction SilentlyContinue
        $s2 = [bool]($sdSvc -and $sdSvc.Status -eq 'Running')
        $rdpSvc = Get-Service TermService -ErrorAction SilentlyContinue
        $s3 = [bool]($rdpSvc -and $rdpSvc.Status -eq 'Running')
        $d1 = [bool]($s1 -or (Get-Service SunshineService -ErrorAction SilentlyContinue) -or (Test-Path "$env:ProgramFiles\Sunshine\sunshine.exe"))
        $d2 = [bool]($null -ne $sdSvc)
        $d3 = [bool]($null -ne $rdpSvc)
        Write-ProtoLine '__RESP__:' @{
          id = $id; ok = $true
          services = @{ sunshine = $s1; spacedesk = $s2; rdp = $s3 }
          detected = @{ sunshine = $d1; spacedesk = $d2; rdp = $d3 }
        }
      }
      'gpu-util' {
        $pct = $null
        $samples = (Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples
        if ($samples) {
          $sum = ($samples | Measure-Object CookedValue -Sum).Sum
          $pct = [Math]::Max(0, [Math]::Min(100, [int][Math]::Round($sum)))
        }
        Write-ProtoLine '__RESP__:' @{ id = $id; ok = $true; utilPercent = $pct }
      }
      default {
        Write-ProtoLine '__RESP__:' @{ id = $id; ok = $false; error = "unknown op: $op" }
      }
    }
  } catch {
    Write-ProtoLine '__RESP__:' @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
}

$lastTrackKey = ''
$hasCover = $false
$coverRetries = 0
$coverMime = 'image/png'
$coverVer = 0
$lastPayloadJson = ''
$mediaTick = 0
$lastMediaSampleMs = 0
$lastParentCheckMs = 0
$lastMgrRetryMs = 0

[DeskHubNative]::StartStdinReader()
Write-ProtoLine '__READY__:' @{ pid = $PID; smtc = ($null -ne $mgr) }

while ($true) {
  # 1) 优先排空所有已到达的 stdin RPC 指令，保证按键/剪贴板 <5ms 瞬时响应
  while ($true) {
    $lineIn = [DeskHubNative]::TryDequeueLine()
    if ($null -eq $lineIn) { break }
    Handle-RpcCommand $lineIn
  }
  if ([DeskHubNative]::IsStdinEof()) { break }

  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()

  # 2) 每 3 秒检查父进程存活，防止孤儿进程残留
  if ($ParentPid -gt 0 -and ($nowMs - $lastParentCheckMs) -ge 3000) {
    $lastParentCheckMs = $nowMs
    if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  }

  # 2.5) 若开机自启或休眠唤醒导致 SMTC 句柄未就绪/断开，每 10 秒自动重连一次
  if ($null -eq $mgr -and $null -ne $asTaskOp1 -and ($nowMs - $lastMgrRetryMs) -ge 10000) {
    $lastMgrRetryMs = $nowMs
    try {
      $mgr = AwaitOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    } catch { $mgr = $null }
  }

  # 3) 每 1.5 秒执行一次 SMTC 媒体状态与专辑封面采样
  if ($null -ne $mgr -and ($nowMs - $lastMediaSampleMs) -ge 1500) {
    $lastMediaSampleMs = $nowMs
    $outObj = $null
    try {
      $sessions = @($mgr.GetSessions())
      $chosen = $null
      if ($sessions.Count -gt 0) {
        foreach ($s in $sessions) {
          if ($null -eq $s) { continue }
          try {
            $pb0 = $s.GetPlaybackInfo()
            if ($pb0 -and $pb0.PlaybackStatus.ToString() -eq 'Playing') {
              $chosen = $s
              break
            }
          } catch {}
        }
        if (-not $chosen) { $chosen = $mgr.GetCurrentSession() }
        if (-not $chosen) { $chosen = $sessions[0] }
      }

      if ($chosen) {
        $pb = $chosen.GetPlaybackInfo()
        $statusStr = if ($pb) { $pb.PlaybackStatus.ToString() } else { 'Stopped' }
        $props = AwaitOp ($chosen.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $tl = $chosen.GetTimelineProperties()

        $title = if ($props -and $props.Title) { [string]$props.Title } else { '' }
        $artist = if ($props -and $props.Artist) { [string]$props.Artist } else { '' }
        $album = if ($props -and $props.AlbumTitle) { [string]$props.AlbumTitle } else { '' }
        $appName = MapAppName ([string]$chosen.SourceAppUserModelId)

        $posSec = 0
        $endSec = 0
        if ($tl) {
          $endSec = [Math]::Max(0, [int]$tl.EndTime.TotalSeconds)
          $posSec = [Math]::Max(0, [int]$tl.Position.TotalSeconds)
          if ($statusStr -eq 'Playing' -and $tl.LastUpdatedTime -and $tl.LastUpdatedTime.Year -gt 2000) {
            $delta = ([DateTimeOffset]::UtcNow - $tl.LastUpdatedTime).TotalSeconds
            if ($delta -gt 0 -and $delta -lt 7200) {
              $posSec = [int]([Math]::Floor($tl.Position.TotalSeconds + $delta))
            }
          }
          if ($endSec -gt 0 -and $posSec -gt $endSec) { $posSec = $endSec }
        }

        if ($title -or $artist) {
          $trackKey = "$appName|$title|$artist|$album"
          if ($trackKey -ne $lastTrackKey) {
            $lastTrackKey = $trackKey
            $hasCover = $false
            $coverRetries = 0
          }
          if (-not $hasCover -and $coverRetries -lt 3 -and $props -and $props.Thumbnail -and $CoverPath -and $asStreamMethod) {
            $coverRetries++
            try {
              $st = AwaitOp ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
              if ($st) {
                $netStream = $asStreamMethod.Invoke($null, @($st))
                $ms = New-Object System.IO.MemoryStream
                $netStream.CopyTo($ms)
                $bytes = $ms.ToArray()
                $ms.Dispose()
                $netStream.Dispose()
                if ($bytes -and $bytes.Length -gt 64) {
                  $tmpFile = "$CoverPath.tmp"
                  [System.IO.File]::WriteAllBytes($tmpFile, $bytes)
                  try {
                    Move-Item -LiteralPath $tmpFile -Destination $CoverPath -Force
                  } catch {
                    [System.IO.File]::WriteAllBytes($CoverPath, $bytes)
                    Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
                  }
                  $coverMime = DetectMime $bytes
                  $hasCover = $true
                  $coverVer = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                }
              }
            } catch {}
          }

          $outObj = [ordered]@{
            active    = $true
            playing   = ($statusStr -eq 'Playing')
            status    = $statusStr
            app       = $appName
            title     = $title
            artist    = $artist
            album     = $album
            hasCover  = $hasCover
            coverMime = $coverMime
            coverVer  = $coverVer
            posSec    = $posSec
            endSec    = $endSec
            sampledAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
          }
        }
      }
    } catch {
      $mgr = $null
    }

    if (-not $outObj) {
      $lastTrackKey = ''
      $hasCover = $false
      $coverRetries = 0
      $outObj = [ordered]@{
        active    = $false
        playing   = $false
        status    = 'Closed'
        app       = ''
        title     = ''
        artist    = ''
        album     = ''
        hasCover  = $false
        coverMime = ''
        coverVer  = 0
        posSec    = 0
        endSec    = 0
        sampledAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      }
    }

    $sigObj = [ordered]@{
      active = $outObj.active; playing = $outObj.playing; status = $outObj.status
      app = $outObj.app; title = $outObj.title; artist = $outObj.artist
      album = $outObj.album; hasCover = $outObj.hasCover; coverVer = $outObj.coverVer
    }
    $sigJson = $sigObj | ConvertTo-Json -Compress
    $mediaTick++
    if ($sigJson -ne $lastPayloadJson -or ($outObj.playing -and ($mediaTick % 2 -eq 0)) -or ($mediaTick % 10 -eq 0)) {
      $lastPayloadJson = $sigJson
      Write-ProtoLine '__MEDIA__:' $outObj
    }
  }

  # 4) 零空转等待下一条 stdin 指令（最长 150ms 后自动醒来检查媒体 tick，收到指令 <1ms 瞬时唤醒）
  $null = [DeskHubNative]::WaitStdin(150)
}
