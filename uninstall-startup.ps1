# 移除 Desk Hub 开机自启快捷方式
$startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startup 'DeskHub.lnk'

if (Test-Path $lnkPath) {
  Remove-Item -LiteralPath $lnkPath -Force
  Write-Host "[OK] 已移除开机自启快捷方式: $lnkPath"
} else {
  Write-Host "[INFO] 未找到开机自启快捷方式 ($lnkPath)，无需清理。"
}
