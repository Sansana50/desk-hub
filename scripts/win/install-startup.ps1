# 为当前 Windows 用户统一创建 Desk Hub 与 Wake Guard 开机自启快捷方式
param(
  [ValidateSet('Background', 'Tray')]
  [string]$Mode = 'Background'
)

$winDir = $PSScriptRoot
$root = Split-Path -Parent (Split-Path -Parent $winDir)
$startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startup 'DeskHub.lnk'

$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($lnkPath)
$sc.TargetPath = 'wscript.exe'
if ($Mode -eq 'Tray') {
  $sc.Arguments = "`"$winDir\start-tray.vbs`""
  $sc.Description = 'Desk Hub - Windows 桌面整合中心（托盘常驻）'
} else {
  $sc.Arguments = "`"$winDir\start-desk-hub.vbs`""
  $sc.Description = 'Desk Hub - Windows 桌面整合中心后台服务'
}
$sc.WorkingDirectory = $root
$sc.Save()

$guardLnkPath = Join-Path $startup 'DeskHubWakeGuard.lnk'
$scGuard = $shell.CreateShortcut($guardLnkPath)
$scGuard.TargetPath = 'wscript.exe'
$scGuard.Arguments = "`"$winDir\start-wake-guard.vbs`""
$scGuard.WorkingDirectory = $root
$scGuard.Description = 'Desk Hub Wake Guard - 主机在线时隔空拉起 Desk Hub 的轻量守卫'
$scGuard.Save()

Write-Host "[OK] 已创建开机自启快捷方式 ($Mode): $lnkPath"
Write-Host "[OK] 已创建唤醒守卫开机自启: $guardLnkPath"
Write-Host ""
Write-Host "如果局域网或 Tailscale 平板无法访问 8899 / 8898 端口，请运行根目录的 allow-firewall.bat（管理员权限）一键放行私网入站。"
