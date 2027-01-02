# 为 Desk Hub 放行 Windows 防火墙私网（局域网 + Tailscale 100.64.0.0/10）入站端口
param(
  [int]$Port = $(if ($env:DESK_HUB_PORT) { [int]$env:DESK_HUB_PORT } else { 8899 }),
  [int]$WakePort = $(if ($env:DESK_HUB_WAKE_PORT) { [int]$env:DESK_HUB_WAKE_PORT } else { 8898 })
)

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Host "[INFO] 正在请求管理员权限以添加 Windows 防火墙私网放行规则..."
  Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port -WakePort $WakePort"
  exit 0
}

$ruleName = "DeskHub-LAN-TS-$Port"
Remove-NetFirewallRule -Name "DeskHub-LAN-TS" -ErrorAction SilentlyContinue | Out-Null
Remove-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue | Out-Null

New-NetFirewallRule `
  -Name $ruleName `
  -DisplayName "Desk Hub (LAN & Tailscale TCP $Port)" `
  -Direction Inbound `
  -Protocol TCP `
  -Action Allow `
  -LocalPort $Port `
  -RemoteAddress LocalSubnet,100.64.0.0/10 `
  -Profile Private,Domain,Public | Out-Null

$wakeRuleName = "DeskHub-WakeGuard-LAN-TS-$WakePort"
Remove-NetFirewallRule -Name $wakeRuleName -ErrorAction SilentlyContinue | Out-Null
New-NetFirewallRule `
  -Name $wakeRuleName `
  -DisplayName "Desk Hub Wake Guard (LAN & Tailscale TCP $WakePort)" `
  -Direction Inbound `
  -Protocol TCP `
  -Action Allow `
  -LocalPort $WakePort `
  -RemoteAddress LocalSubnet,100.64.0.0/10 `
  -Profile Private,Domain,Public | Out-Null

Write-Host "[OK] 已放行局域网 (LocalSubnet) 与 Tailscale (100.64.0.0/10) 访问本机 TCP 端口 $Port 与唤醒守卫端口 $WakePort。"
Write-Host "按任意键关闭此窗口..."
$null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
