# Desk Hub 零依赖 Windows 原生系统托盘驻留程序 (PowerShell + WinForms)
# 右键菜单支持：打开扫码连接页、打开主界面、重启服务、放行防火墙、开机自启开关、一键停止退出

param(
  [int]$Port = $(if ($env:DESK_HUB_PORT) { [int]$env:DESK_HUB_PORT } else { 8899 }),
  [int]$WakePort = $(if ($env:DESK_HUB_WAKE_PORT) { [int]$env:DESK_HUB_WAKE_PORT } else { 8898 })
)

$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# 单实例互斥锁，避免重复双击产生多个托盘图标
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\DeskHubTraySingleInstance', [ref]$createdNew)
if (-not $createdNew) {
  exit 0
}

$winDir = $PSScriptRoot
$root = Split-Path -Parent (Split-Path -Parent $winDir)
$startupDir = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startupDir 'DeskHub.lnk'

function Test-DeskHubAlive {
  try {
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
    return [bool]($r -and $r.ok)
  } catch {
    return $false
  }
}

function Test-WakeGuardAlive {
  try {
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$WakePort/api/wake-health" -TimeoutSec 2
    return [bool]($r -and $r.ok)
  } catch {
    return $false
  }
}

function Start-DeskHubBackend {
  $vbs = Join-Path $winDir 'start-desk-hub.vbs'
  if (Test-Path $vbs) {
    Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$vbs`"" -WorkingDirectory $root -WindowStyle Hidden
  }
}

function Start-WakeGuardBackend {
  $vbs = Join-Path $winDir 'start-wake-guard.vbs'
  if (Test-Path $vbs) {
    Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$vbs`"" -WorkingDirectory $root -WindowStyle Hidden
  }
}

function New-DeskHubIcon {
  $bmp = New-Object System.Drawing.Bitmap(32, 32)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  $rect = New-Object System.Drawing.Rectangle(1, 1, 30, 30)
  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 14, 165, 233),
    [System.Drawing.Color]::FromArgb(255, 79, 70, 229),
    45.0
  )
  $g.FillEllipse($bgBrush, $rect)

  $inner = New-Object System.Drawing.Rectangle(4, 4, 24, 24)
  $coreBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(220, 10, 18, 36))
  $g.FillEllipse($coreBrush, $inner)

  $font = New-Object System.Drawing.Font('Segoe UI', 14, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $sf = New-Object System.Drawing.StringFormat
  $sf.Alignment = [System.Drawing.StringAlignment]::Center
  $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
  $txtBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 224, 242, 254))
  $g.DrawString('D', $font, $txtBrush, [System.Drawing.RectangleF](New-Object System.Drawing.RectangleF(0, 1, 32, 31)), $sf)

  $hIcon = $bmp.GetHicon()
  $icon = [System.Drawing.Icon]::FromHandle($hIcon)
  $g.Dispose()
  $bgBrush.Dispose()
  $coreBrush.Dispose()
  $txtBrush.Dispose()
  $font.Dispose()
  return $icon
}

# 若后台服务或唤醒守卫未运行则自动拉起
$startedFresh = $false
if (-not (Test-DeskHubAlive)) {
  Start-DeskHubBackend
  $startedFresh = $true
}
if (-not (Test-WakeGuardAlive)) {
  Start-WakeGuardBackend
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = New-DeskHubIcon
$tray.Text = "Desk Hub · 桌面整合中心 (:$Port)"
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$miHeader = New-Object System.Windows.Forms.ToolStripMenuItem("Desk Hub · 端口 $Port")
$miHeader.Enabled = $false
$null = $menu.Items.Add($miHeader)
$null = $menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$miQr = New-Object System.Windows.Forms.ToolStripMenuItem("打开平板扫码连接页 (/qr)")
$miQr.Add_Click({ Start-Process "http://127.0.0.1:$Port/qr" })
$null = $menu.Items.Add($miQr)

$miOpen = New-Object System.Windows.Forms.ToolStripMenuItem("在浏览器打开主界面")
$miOpen.Add_Click({ Start-Process "http://127.0.0.1:$Port/" })
$null = $menu.Items.Add($miOpen)

$miDemo = New-Object System.Windows.Forms.ToolStripMenuItem("打开演示模式 (?demo=1)")
$miDemo.Add_Click({ Start-Process "http://127.0.0.1:$Port/?demo=1" })
$null = $menu.Items.Add($miDemo)

$null = $menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$miRestart = New-Object System.Windows.Forms.ToolStripMenuItem("重启后台服务")
$miRestart.Add_Click({
  $rs = Join-Path $winDir 'restart-desk-hub.ps1'
  if (Test-Path $rs) {
    Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$rs`"" -WindowStyle Hidden
    $tray.ShowBalloonTip(2000, 'Desk Hub', '后台服务正在静默重启...', [System.Windows.Forms.ToolTipIcon]::Info)
  }
})
$null = $menu.Items.Add($miRestart)

$miFw = New-Object System.Windows.Forms.ToolStripMenuItem("放行 Windows 防火墙 (私网 $Port/$WakePort)")
$miFw.Add_Click({
  $fw = Join-Path $winDir 'allow-firewall.ps1'
  if (Test-Path $fw) {
    Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$fw`""
  }
})
$null = $menu.Items.Add($miFw)

$miAuto = New-Object System.Windows.Forms.ToolStripMenuItem("开机自动启动 (托盘常驻 + 唤醒守卫)")
$miAuto.CheckOnClick = $true
$miAuto.Checked = Test-Path $lnkPath
$miAuto.Add_Click({
  if ($miAuto.Checked) {
    $inst = Join-Path $winDir 'install-startup.ps1'
    if (Test-Path $inst) {
      Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$inst`" -Mode Tray" -WindowStyle Hidden -Wait
    }
    $tray.ShowBalloonTip(2000, 'Desk Hub', '已启用开机自动启动（托盘 + 唤醒守卫）', [System.Windows.Forms.ToolTipIcon]::Info)
  } else {
    $uninst = Join-Path $winDir 'uninstall-startup.ps1'
    if (Test-Path $uninst) {
      Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$uninst`"" -WindowStyle Hidden -Wait
    }
    $tray.ShowBalloonTip(2000, 'Desk Hub', '已取消开机自动启动', [System.Windows.Forms.ToolTipIcon]::Info)
  }
})
$null = $menu.Items.Add($miAuto)

$null = $menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$miExit = New-Object System.Windows.Forms.ToolStripMenuItem("退出并停止 Desk Hub 服务")
$miExit.Add_Click({
  $stopScript = Join-Path $winDir 'stop-desk-hub.ps1'
  if (Test-Path $stopScript) {
    Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$stopScript`"" -WindowStyle Hidden -Wait
  }
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
})
$null = $menu.Items.Add($miExit)

$tray.ContextMenuStrip = $menu
$tray.Add_DoubleClick({ Start-Process "http://127.0.0.1:$Port/qr" })

if ($startedFresh) {
  $tray.ShowBalloonTip(2600, 'Desk Hub 已启动', "双击托盘图标可打开平板扫码连接页 (:$Port)", [System.Windows.Forms.ToolTipIcon]::Info)
}

[System.Windows.Forms.Application]::Run()
$mutex.ReleaseMutex() | Out-Null
$mutex.Dispose()
