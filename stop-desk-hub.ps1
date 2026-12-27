$ErrorActionPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$targets = Get-CimInstance Win32_Process | Where-Object {
  $_.ProcessId -ne $PID -and (
    ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.js*' -and $_.CommandLine -like "*$root*") -or
    ($_.Name -eq 'powershell.exe' -and ($_.CommandLine -like '*media-watcher.ps1*' -or $_.CommandLine -like '*host-agent.ps1*'))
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
