param(
  [int]$ParentPid = 0,
  [string]$CoverPath = ""
)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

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

function AwaitOp($WinRtTask, $ResultType) {
  if ($null -eq $WinRtTask) { return $null }
  $t = $asTaskOp1.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  if (-not $t.Wait(3500)) { return $null }
  return $t.Result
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

$mgr = AwaitOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
if ($null -eq $mgr) { exit 1 }

$lastTrackKey = ''
$hasCover = $false
$coverMime = 'image/png'
$coverVer = 0
$lastPayloadJson = ''
$tick = 0

while ($true) {
  if ($ParentPid -gt 0) {
    if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  }

  $outObj = $null
  try {
    $sessions = $mgr.GetSessions()
    $chosen = $null

    # 优先选正在播放的会话，其次系统当前会话，最后第一个有歌名的会话
    if ($sessions -and $sessions.Count -gt 0) {
      foreach ($s in $sessions) {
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
          if ($props -and $props.Thumbnail -and $CoverPath -and $asStreamMethod) {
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
                  Move-Item -LiteralPath $tmpFile -Destination $CoverPath -Force
                  $coverMime = DetectMime $bytes
                  $hasCover = $true
                  $coverVer = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                }
              }
            } catch {}
          }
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
  } catch {}

  if (-not $outObj) {
    $lastTrackKey = ''
    $hasCover = $false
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

  # 用不含 sampledAt 的指纹判断是否变化，同时播放中每 3 秒同步一次进度
  $sigObj = [ordered]@{
    active = $outObj.active; playing = $outObj.playing; status = $outObj.status
    app = $outObj.app; title = $outObj.title; artist = $outObj.artist
    album = $outObj.album; hasCover = $outObj.hasCover; coverVer = $outObj.coverVer
  }
  $sigJson = $sigObj | ConvertTo-Json -Compress
  $tick++
  if ($sigJson -ne $lastPayloadJson -or ($outObj.playing -and ($tick % 2 -eq 0)) -or ($tick % 10 -eq 0)) {
    $lastPayloadJson = $sigJson
    $line = '__MEDIA__:' + ($outObj | ConvertTo-Json -Compress)
    [Console]::Out.WriteLine($line)
    [Console]::Out.Flush()
  }

  Start-Sleep -Milliseconds 1500
}
