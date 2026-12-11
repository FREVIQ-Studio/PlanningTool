# Cleanup for admin-gates.ps1 (run elevated). Removes only what the spike creates.
# Windows keeps a virtual service account's profile hive loaded after the service is
# deleted, so C:\Windows\ServiceProfiles\FolioP0* can only be removed after a reboot:
# run this once more after the next restart.
$Root = 'C:\FolioP0Spike'
Get-NetFirewallRule -Group 'FolioP0Spike' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
foreach ($n in 'FolioP0Messenger', 'FolioP0Backup', 'FolioP0Caddy') {
  if (Get-Service $n -ErrorAction SilentlyContinue) { Stop-Service $n -Force -ErrorAction SilentlyContinue; & sc.exe delete $n | Out-Null }
}
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$Root\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
if (Test-Path $Root) { & takeown /f $Root /r /d y | Out-Null; & icacls $Root /reset /t /q | Out-Null; Remove-Item $Root -Recurse -Force }
$plist = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
Get-ChildItem $plist | Where-Object { (Get-ItemProperty $_.PSPath).ProfileImagePath -like '*\ServiceProfiles\FolioP0*' } | Remove-Item -Recurse -Force
foreach ($n in 'FolioP0Messenger', 'FolioP0Backup', 'FolioP0Caddy') {
  $p = "C:\Windows\ServiceProfiles\$n"
  if (Test-Path $p) {
    & takeown /f $p /r /d y | Out-Null; & icacls $p /reset /t /q | Out-Null
    Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $p) { "still in use (reboot first): $p" } else { "removed $p" }
  }
}
'cleanup done'
