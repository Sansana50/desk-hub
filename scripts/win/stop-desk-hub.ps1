# 停止 Desk Hub 主服务与常驻 host-agent（默认保留 wake-guard.js 以便平板远程拉起；加 -IncludeGuard 可一并停止）
param(
  [switch]$IncludeGuard
)

$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

$targets = Get-CimInstance Win32_Process | Where-Object {
  $_.ProcessId -ne $PID -and $_.CommandLine -like "*$root*" -and (
    ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.js*') -or
    ($IncludeGuard -and $_.Name -eq 'node.exe' -and $_.CommandLine -like '*wake-guard.js*') -or
    ($_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*host-agent.ps1*')
  )
}
if ($targets) {
  $targets | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force
    Write-Host "[OK] 已停止进程: $($_.Name) (PID $($_.ProcessId))"
  }
} else {
  Write-Host "[INFO] 当前未检测到运行中的 Desk Hub 服务。"
}
if (-not $IncludeGuard) {
  Write-Host "[INFO] Wake Guard (:8898) 保持运行以便平板远程拉起；如需一并停止请附加 -IncludeGuard。"
}
