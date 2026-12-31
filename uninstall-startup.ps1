# 移除 Desk Hub 与唤醒守卫开机自启快捷方式
$startup = [Environment]::GetFolderPath('Startup')
foreach ($name in @('DeskHub.lnk', 'DeskHubWakeGuard.lnk')) {
  $lnkPath = Join-Path $startup $name
  if (Test-Path $lnkPath) {
    Remove-Item -LiteralPath $lnkPath -Force
    Write-Host "[OK] 已移除开机自启快捷方式: $lnkPath"
  }
}
