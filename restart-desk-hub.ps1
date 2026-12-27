$ErrorActionPreference = 'SilentlyContinue'
$root = $PSScriptRoot
Get-CimInstance Win32_Process | Where-Object {
  $_.ProcessId -ne $PID -and (
    ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.js*' -and $_.CommandLine -like "*$root*") -or
    ($_.Name -eq 'powershell.exe' -and ($_.CommandLine -like '*media-watcher.ps1*' -or $_.CommandLine -like '*host-agent.ps1*'))
  )
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Milliseconds 400
Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$root\start-desk-hub.vbs`"" -WorkingDirectory $root -WindowStyle Hidden
