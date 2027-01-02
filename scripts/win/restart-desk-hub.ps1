$ErrorActionPreference = 'SilentlyContinue'
$winDir = $PSScriptRoot
$root = Split-Path -Parent (Split-Path -Parent $winDir)

Get-CimInstance Win32_Process | Where-Object {
  $_.ProcessId -ne $PID -and $_.CommandLine -like "*$root*" -and (
    ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.js*') -or
    ($_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*host-agent.ps1*')
  )
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

Start-Sleep -Milliseconds 400
Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$winDir\start-desk-hub.vbs`"" -WorkingDirectory $root -WindowStyle Hidden
