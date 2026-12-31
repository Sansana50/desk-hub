# 为当前 Windows 用户创建开机自启快捷方式，并提示放行内网防火墙端口
$root = $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startup 'DeskHub.lnk'

$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($lnkPath)
$sc.TargetPath = 'wscript.exe'
$sc.Arguments = "`"$root\start-desk-hub.vbs`""
$sc.WorkingDirectory = $root
$sc.Description = 'Desk Hub - Windows 桌面整合中心后台服务'
$sc.Save()

$guardLnkPath = Join-Path $startup 'DeskHubWakeGuard.lnk'
$scGuard = $shell.CreateShortcut($guardLnkPath)
$scGuard.TargetPath = 'wscript.exe'
$scGuard.Arguments = "`"$root\start-wake-guard.vbs`""
$scGuard.WorkingDirectory = $root
$scGuard.Description = 'Desk Hub Wake Guard - 主机在线时隔空拉起 Desk Hub 的轻量守卫'
$scGuard.Save()

Write-Host "[OK] 已创建开机自启快捷方式: $lnkPath"
Write-Host "[OK] 已创建唤醒守卫开机自启: $guardLnkPath"
Write-Host ""
Write-Host "如果局域网或 Tailscale 平板无法访问 8899 端口，请以管理员身份运行以下命令放行私网入站："
Write-Host 'New-NetFirewallRule -Name "DeskHub-LAN-TS" -DisplayName "Desk Hub (LAN & Tailscale)" -Direction Inbound -Protocol TCP -Action Allow -LocalPort 8899 -RemoteAddress LocalSubnet,100.64.0.0/10'
