# Phase 0 spike: gates that need an elevated shell (throwaway).
# Creates three services under virtual service accounts, folder ACLs and firewall
# rules, measures, and ALWAYS removes everything it created in the finally block.
# Nothing PC-wide is changed: no trust store, no Defender exclusions, no power settings.
#
# Run elevated:  pwsh -NoProfile -ExecutionPolicy Bypass -File admin\admin-gates.ps1
# Results:       out\admin\results.jsonl (+ copied service logs)
# While it waits (phase "hold"), the non-elevated session runs the standard-user
# ACL checks and then creates out\admin\continue.flag.
param(
  [int]$HoldMinutes = 10
)
$ErrorActionPreference = 'Stop'
$Spike = Split-Path -Parent $PSScriptRoot                    # ...\spikes\phase0
$Out = Join-Path $Spike 'out\admin'
New-Item -ItemType Directory -Force $Out | Out-Null
Remove-Item "$Out\*" -Force -Recurse -ErrorAction SilentlyContinue
$Results = Join-Path $Out 'results.jsonl'

$Root = 'C:\FolioP0Spike'
$Bin = "$Root\bin"; $Conf = "$Root\conf"; $Data = "$Root\data"
$DMsg = "$Data\messenger"; $DBak = "$Data\backups"; $DCaddy = "$Data\caddy"
$Svc = @{ Msg = 'FolioP0Messenger'; Bak = 'FolioP0Backup'; Caddy = 'FolioP0Caddy' }
$FwGroup = 'FolioP0Spike'
$PublicIp = '203.0.113.10'; $TlsPort = 18443

function Write-Result($check, $ok, $detail) {
  $o = [ordered]@{ t = (Get-Date).ToString('o'); check = $check; ok = $ok; detail = $detail }
  ($o | ConvertTo-Json -Compress -Depth 8) | Add-Content -Encoding utf8 $Results
  Write-Host "$check ok=$ok"
}
function Get-SvcLog($dir) {
  $f = Join-Path $dir 'serve.log'
  if (Test-Path $f) { Get-Content $f | ForEach-Object { $_ | ConvertFrom-Json } } else { @() }
}
function Wait-Until([scriptblock]$cond, [int]$sec = 30) {
  $end = (Get-Date).AddSeconds($sec)
  while ((Get-Date) -lt $end) { if (& $cond) { return $true }; Start-Sleep -Milliseconds 500 }
  return $false
}
function Get-SvcPid($name) { (Get-CimInstance Win32_Service -Filter "Name='$name'").ProcessId }
function Get-LastOutbound($dir, [datetime]$after) {
  Get-SvcLog $dir | Where-Object { $_.event -eq 'outbound' -and ([datetime]$_.t).ToUniversalTime() -gt $after.ToUniversalTime() } | Select-Object -Last 1
}

try {
  # ---------- setup ----------
  foreach ($d in $Bin, $Conf, $DMsg, $DBak, $DCaddy) { New-Item -ItemType Directory -Force $d | Out-Null }
  Copy-Item "$Spike\dist\folio-p0-probe.exe" "$Bin\folio-p0-probe.exe"
  Copy-Item "$Spike\bin\caddy\caddy.exe" "$Bin\caddy.exe"
  foreach ($s in 'Msg', 'Bak') { Copy-Item "$Spike\bin\WinSW-x64.exe" "$Bin\$($Svc[$s]).exe" }

  $msgXml = @"
<service>
  <id>$($Svc.Msg)</id>
  <name>$($Svc.Msg)</name>
  <description>Folio messenger phase 0 spike (temporary)</description>
  <executable>$Bin\folio-p0-probe.exe</executable>
  <arguments>serve "$DMsg"</arguments>
  <env name="PROBE_PORT" value="18787"/>
  <env name="PROBE_TARGETS" value="1.1.1.1:443,8.8.8.8:53"/>
  <env name="PROBE_FORBIDDEN_DIRS" value="$DBak;$DCaddy"/>
  <env name="PROBE_WATCH_PARENT" value="1"/>
  <startmode>Automatic</startmode>
  <delayedAutoStart/>
  <onfailure action="restart" delay="5 sec"/>
  <onfailure action="restart" delay="30 sec"/>
  <onfailure action="restart" delay="60 sec"/>
  <resetfailure>1 day</resetfailure>
  <stoptimeout>10 sec</stoptimeout>
  <logpath>$DMsg</logpath>
  <log mode="roll"/>
</service>
"@
  $bakXml = $msgXml.Replace($Svc.Msg, $Svc.Bak).Replace("serve `"$DMsg`"", "serve `"$DBak`"").Replace('18787', '18788').Replace("$DBak;$DCaddy", "$DMsg;$DCaddy").Replace("<logpath>$DMsg</logpath>", "<logpath>$DBak</logpath>")
  Set-Content -Encoding utf8 "$Bin\$($Svc.Msg).xml" $msgXml
  Set-Content -Encoding utf8 "$Bin\$($Svc.Bak).xml" $bakXml

  $caddyfile = @"
{
	admin off
	skip_install_trust
	storage file_system $($DCaddy.Replace('\','/'))/storage
	default_sni $PublicIp
	auto_https disable_redirects
	http_port 18080
	https_port $TlsPort
	pki {
		ca local {
			name "Folio Messenger Spike CA"
		}
	}
	log {
		output file $($DCaddy.Replace('\','/'))/caddy.log
	}
}
https://${PublicIp}:$TlsPort {
	bind 127.0.0.1
	tls {
		issuer internal {
			lifetime 72h
		}
	}
	reverse_proxy 127.0.0.1:18787 {
		header_up X-Folio-Proxy-Secret spike-only
		header_up X-Real-IP {remote_host}
	}
}
"@
  Set-Content -Encoding utf8 "$Conf\Caddyfile" $caddyfile

  # install: WinSW for the two Node services, Caddy's native Windows service support for Caddy
  foreach ($s in 'Msg', 'Bak') {
    $o = & "$Bin\$($Svc[$s]).exe" install 2>&1 | Out-String
    Write-Result "winsw.install.$($Svc[$s])" ($LASTEXITCODE -eq 0) @{ out = $o.Trim() }
  }
  $o = & sc.exe create $Svc.Caddy binPath= "`"$Bin\caddy.exe`" run --config `"$Conf\Caddyfile`" --adapter caddyfile" obj= "NT SERVICE\$($Svc.Caddy)" start= delayed-auto 2>&1 | Out-String
  Write-Result 'caddy.native_service.create' ($LASTEXITCODE -eq 0) @{ out = $o.Trim() }
  # Virtual account set with sc.exe (no password, nothing prompted). WinSW's own
  # <serviceaccount> element is not used: it is built around user/password accounts.
  foreach ($s in 'Msg', 'Bak') {
    $o = & sc.exe config $Svc[$s] obj= "NT SERVICE\$($Svc[$s])" 2>&1 | Out-String
    Write-Result "sc.config_virtual_account.$($Svc[$s])" ($LASTEXITCODE -eq 0) @{ out = $o.Trim() }
  }
  & sc.exe failure $Svc.Caddy reset= 86400 actions= restart/5000/restart/30000/restart/60000 | Out-Null
  foreach ($n in $Svc.Values) { & sc.exe failureflag $n 1 | Out-Null }

  $accounts = @{}
  foreach ($n in $Svc.Values) {
    $c = Get-CimInstance Win32_Service -Filter "Name='$n'"
    $sid = ((& sc.exe showsid $n) -match 'SID:' | Select-Object -First 1) -replace '.*SID:\s*', ''
    $accounts[$n] = @{ startName = $c.StartName; startMode = $c.StartMode; delayed = $c.DelayedAutoStart; sid = $sid.Trim() }
  }
  $qf = & sc.exe qfailure $Svc.Msg | Out-String
  Write-Result 'service.accounts' (($accounts.Values | Where-Object { $_.startName -notlike 'NT SERVICE\*' }).Count -eq 0) @{ accounts = $accounts; qfailureMsg = $qf.Trim() }

  # ACLs: no inheritance; only SYSTEM, Administrators and the owning service account
  & icacls $Root /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
  & icacls $Bin /grant "NT SERVICE\$($Svc.Msg):(OI)(CI)RX" "NT SERVICE\$($Svc.Bak):(OI)(CI)RX" "NT SERVICE\$($Svc.Caddy):(OI)(CI)RX" | Out-Null
  & icacls $Conf /grant "NT SERVICE\$($Svc.Caddy):(OI)(CI)R" | Out-Null
  & icacls $Root /grant "NT SERVICE\$($Svc.Msg):RX" "NT SERVICE\$($Svc.Bak):RX" "NT SERVICE\$($Svc.Caddy):RX" | Out-Null
  & icacls $Data /grant "NT SERVICE\$($Svc.Msg):RX" "NT SERVICE\$($Svc.Bak):RX" "NT SERVICE\$($Svc.Caddy):RX" | Out-Null
  & icacls $DMsg /grant "NT SERVICE\$($Svc.Msg):(OI)(CI)M" "NT SERVICE\$($Svc.Bak):(OI)(CI)RX" | Out-Null
  & icacls $DBak /grant "NT SERVICE\$($Svc.Bak):(OI)(CI)M" | Out-Null
  & icacls $DCaddy /grant "NT SERVICE\$($Svc.Caddy):(OI)(CI)M" | Out-Null
  Write-Result 'acl.applied' $true @{ data = (& icacls $Data | Out-String).Trim(); msg = (& icacls $DMsg | Out-String).Trim() }

  # ---------- gate 1: services come up under virtual accounts ----------
  $t0 = Get-Date
  Start-Service $Svc.Msg
  $up = Wait-Until { (Get-SvcLog $DMsg | Where-Object { $_.event -eq 'listening' }).Count -ge 1 } 40
  $start = Get-SvcLog $DMsg | Where-Object event -eq 'start' | Select-Object -First 1
  $checks = Get-SvcLog $DMsg | Where-Object event -eq 'checks' | Select-Object -First 1
  Write-Result 'gate1.messenger_up_virtual_account' ($up -and $start.whoami -like '*NT SERVICE\FolioP0Messenger*') @{ whoami = $start.whoami; sea = $start.sea; secs = ((Get-Date) - $t0).TotalSeconds }
  Write-Result 'gate4.sqlite_age_inside_sea_as_service' ([bool]($checks -and -not ($checks.results | Where-Object { -not $_.ok }))) @{ results = $checks.results }
  $fd = Get-SvcLog $DMsg | Where-Object event -eq 'forbidden_dir'
  Write-Result 'gate7.messenger_cannot_touch_backup_or_caddy' (-not ($fd | Where-Object { $_.write -eq 'WROTE' -or $_.list -eq 'LISTED' })) @{ results = $fd }

  Start-Service $Svc.Bak
  $upB = Wait-Until { (Get-SvcLog $DBak | Where-Object { $_.event -eq 'listening' }).Count -ge 1 } 40
  $fdB = Get-SvcLog $DBak | Where-Object event -eq 'forbidden_dir'
  Write-Result 'gate1.backup_up_virtual_account' $upB @{ whoami = (Get-SvcLog $DBak | Where-Object event -eq 'start' | Select-Object -First 1).whoami; forbidden = $fdB }

  Start-Service $Svc.Caddy
  $rootCrt = "$DCaddy\storage\pki\authorities\local\root.crt"
  $upC = Wait-Until { Test-Path $rootCrt } 40
  Start-Sleep 2
  $nodeCheck = @"
const tls=require('tls'),fs=require('fs');
const s=tls.connect({host:'127.0.0.1',port:$TlsPort,ca:fs.readFileSync(process.argv[2]),checkServerIdentity:(h,c)=>tls.checkServerIdentity('$PublicIp',c)},()=>{
 s.write('GET / HTTP/1.1\r\nHost: ${PublicIp}:$TlsPort\r\nConnection: close\r\n\r\n');let b='';s.on('data',d=>b+=d);s.on('end',()=>{console.log(JSON.stringify({authorized:s.authorized,status:b.split('\r\n')[0],body:b.split('\r\n\r\n')[1]}))});});
s.on('error',e=>{console.log(JSON.stringify({error:e.message}))});
"@
  Set-Content -Encoding utf8 "$Out\tlscheck.cjs" $nodeCheck
  $tlsOut = if ($upC) { & node "$Out\tlscheck.cjs" $rootCrt } else { '{"error":"no root"}' }
  $caddyProc = Get-CimInstance Win32_Process -Filter "ProcessId=$(Get-SvcPid $Svc.Caddy)"
  $caddyOwner = if ($caddyProc) { (Invoke-CimMethod -InputObject $caddyProc -MethodName GetOwner) } else { $null }
  Write-Result 'gate1.caddy_native_service_tls' ($upC -and $tlsOut -match '"authorized":true' -and $tlsOut -match '200') @{ tls = $tlsOut; owner = "$($caddyOwner.Domain)\$($caddyOwner.User)"; log = (Get-Content "$DCaddy\caddy.log" -ErrorAction SilentlyContinue | Select-Object -Last 3) }

  # ---------- gate 7 / 4.5: outbound block per service ----------
  $baseAt = Get-Date
  Wait-Until { Get-LastOutbound $DMsg $baseAt } 15 | Out-Null
  $base = Get-LastOutbound $DMsg $baseAt
  Write-Result 'fw.baseline_outbound' $true @{ messenger = $base.targets }

  $msgSid = $accounts[$Svc.Msg].sid
  $variants = @(
    @{ name = 'service'; make = { New-NetFirewallRule -Group $FwGroup -DisplayName 'FolioP0-Out-Block-Service' -Direction Outbound -Action Block -Service $Svc.Msg -Profile Any } },
    @{ name = 'localuser_sddl'; make = { New-NetFirewallRule -Group $FwGroup -DisplayName 'FolioP0-Out-Block-LocalUser' -Direction Outbound -Action Block -LocalUser "D:(A;;CC;;;$msgSid)" -Profile Any } },
    @{ name = 'program'; make = { New-NetFirewallRule -Group $FwGroup -DisplayName 'FolioP0-Out-Block-Program' -Direction Outbound -Action Block -Program "$Bin\folio-p0-probe.exe" -Profile Any } }
  )
  foreach ($v in $variants) {
    $rule = & $v.make
    Start-Sleep 2
    $at = Get-Date
    Wait-Until { (Get-LastOutbound $DMsg $at) -and (Get-LastOutbound $DBak $at) } 15 | Out-Null
    $msgRes = Get-LastOutbound $DMsg $at
    $bakRes = Get-LastOutbound $DBak $at
    $blocked = $msgRes -and -not ($msgRes.targets.PSObject.Properties.Value -contains 'connected')
    $otherUnaffected = $bakRes -and ($bakRes.targets.PSObject.Properties.Value -contains 'connected')
    # a program rule cannot tell two services apart when they run the same exe
    $ok = if ($v.name -eq 'program') { $blocked } else { $blocked -and $otherUnaffected }
    Write-Result "fw.block_$($v.name)" $ok @{ messenger = $msgRes.targets; backup = $bakRes.targets }
    $rule | Remove-NetFirewallRule
    Start-Sleep 1
  }
  # The Backup service rule too (design: both services blocked); service-based variant only
  New-NetFirewallRule -Group $FwGroup -DisplayName 'FolioP0-Out-Block-Service2' -Direction Outbound -Action Block -Service $Svc.Msg -Profile Any | Out-Null
  New-NetFirewallRule -Group $FwGroup -DisplayName 'FolioP0-Out-Block-Service3' -Direction Outbound -Action Block -Service $Svc.Bak -Profile Any | Out-Null
  Start-Sleep 2; $at = Get-Date
  Wait-Until { (Get-LastOutbound $DMsg $at) -and (Get-LastOutbound $DBak $at) } 15 | Out-Null
  $tlsWhileBlocked = & node "$Out\tlscheck.cjs" $rootCrt
  Write-Result 'fw.both_blocked_loopback_still_works' ($tlsWhileBlocked -match '200') @{ messenger = (Get-LastOutbound $DMsg $at).targets; backup = (Get-LastOutbound $DBak $at).targets; tlsThroughCaddy = $tlsWhileBlocked }
  Get-NetFirewallRule -Group $FwGroup | Remove-NetFirewallRule

  # ---------- gate 1: crash restart ----------
  $childPid = (Get-SvcLog $DMsg | Where-Object event -eq 'start' | Select-Object -Last 1).pid
  $wrapperPid = Get-SvcPid $Svc.Msg
  Stop-Process -Id $childPid -Force
  $t = Get-Date
  $restarted = Wait-Until { (Get-SvcLog $DMsg | Where-Object { $_.event -eq 'listening' -and ([datetime]$_.t).ToUniversalTime() -gt $t.ToUniversalTime() }).Count -ge 1 } 60
  Write-Result 'gate1.kill_child_restarts' $restarted @{ killedChild = $childPid; wrapperBefore = $wrapperPid; wrapperAfter = (Get-SvcPid $Svc.Msg); secs = ((Get-Date) - $t).TotalSeconds }

  $wrapperPid = Get-SvcPid $Svc.Msg
  $childBefore = (Get-SvcLog $DMsg | Where-Object event -eq 'start' | Select-Object -Last 1).pid
  Stop-Process -Id $wrapperPid -Force
  $t = Get-Date
  $restarted2 = Wait-Until { (Get-SvcLog $DMsg | Where-Object { $_.event -eq 'listening' -and ([datetime]$_.t).ToUniversalTime() -gt $t.ToUniversalTime() }).Count -ge 1 } 60
  $orphan = Get-Process -Id $childBefore -ErrorAction SilentlyContinue
  $startErr = Get-SvcLog $DMsg | Where-Object { ([datetime]$_.t).ToUniversalTime() -gt $t.ToUniversalTime() } | Select-Object -First 4
  $gone = Get-SvcLog $DMsg | Where-Object { $_.event -eq 'parent_gone' -and ([datetime]$_.t).ToUniversalTime() -gt $t.ToUniversalTime() } | Select-Object -First 1
  Write-Result 'gate1.kill_wrapper_restarts' ($restarted2 -and -not $orphan) @{ childExitedOnParentGone = [bool]$gone; killedWrapper = $wrapperPid; oldChildStillAlive = [bool]$orphan; wrapperAfter = (Get-SvcPid $Svc.Msg); events = $startErr; secs = ((Get-Date) - $t).TotalSeconds }
  if ($orphan) { Stop-Process -Id $childBefore -Force -ErrorAction SilentlyContinue }

  $caddyPid = Get-SvcPid $Svc.Caddy
  Stop-Process -Id $caddyPid -Force
  $t = Get-Date
  $restarted3 = Wait-Until { $p = Get-SvcPid $Svc.Caddy; $p -and $p -ne $caddyPid } 60
  Write-Result 'gate1.kill_caddy_restarts' $restarted3 @{ before = $caddyPid; after = (Get-SvcPid $Svc.Caddy); secs = ((Get-Date) - $t).TotalSeconds }

  # ---------- gate 5: Defender, replace exe and run again as a service ----------
  # Messenger and backup run the same exe (design 3.3), so both must stop before replacing it.
  Stop-Service $Svc.Msg, $Svc.Bak
  $locked = -not (Wait-Until { -not (Get-Process folio-p0-probe -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq "$Bin\folio-p0-probe.exe" }) } 20)
  Start-Sleep 1
  Copy-Item "$Spike\out\v1.exe" "$Bin\folio-p0-probe.exe" -Force
  $t = Get-Date
  Start-Service $Svc.Msg, $Svc.Bak
  $up2 = Wait-Until { (Get-SvcLog $DMsg | Where-Object { $_.event -eq 'listening' -and ([datetime]$_.t).ToUniversalTime() -gt $t.ToUniversalTime() }).Count -ge 1 } 40
  $det = Get-MpThreatDetection -ErrorAction SilentlyContinue | Where-Object { $_.InitialDetectionTime -gt (Get-Date).AddHours(-3) }
  $mpScan = & "$env:ProgramData\Microsoft\Windows Defender\Platform\CurrentVersion\MpCmdRun.exe" -Scan -ScanType 3 -File "$Bin\folio-p0-probe.exe" -DisableRemediation 2>&1 | Out-String
  Write-Result 'gate5.defender_replaced_exe_runs_as_service' ($up2 -and -not $det -and (Test-Path "$Bin\folio-p0-probe.exe")) @{ childStillRunningAfterStop = $locked; detectionsLast3h = @($det | ForEach-Object { "$($_.InitialDetectionTime) $($_.Resources)" }); scan = $mpScan.Trim() }

  # ---------- hold for standard-user checks from the non-elevated session ----------
  Set-Content -Encoding utf8 "$Out\ready.flag" (Get-Date).ToString('o')
  Write-Host "HOLD: waiting up to $HoldMinutes min for $Out\continue.flag"
  Wait-Until { Test-Path "$Out\continue.flag" } ($HoldMinutes * 60) | Out-Null
}
catch {
  Write-Result 'script.error' $false @{ error = $_.ToString(); at = $_.InvocationInfo.PositionMessage }
}
finally {
  # ---------- cleanup: everything this script created ----------
  foreach ($d in $DMsg, $DBak, $DCaddy) {
    if (Test-Path $d) {
      $name = Split-Path $d -Leaf
      Get-ChildItem $d -Filter *.log -ErrorAction SilentlyContinue | ForEach-Object { Copy-Item $_.FullName "$Out\$name-$($_.Name)" -ErrorAction SilentlyContinue }
    }
  }
  Get-NetFirewallRule -Group $FwGroup -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  foreach ($n in $Svc.Values) {
    if (Get-Service $n -ErrorAction SilentlyContinue) {
      Stop-Service $n -Force -ErrorAction SilentlyContinue
      & sc.exe delete $n | Out-Null
    }
  }
  Get-Process folio-p0-probe, FolioP0Messenger, FolioP0Backup -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$Root\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process caddy -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$Root\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep 2
  # virtual-account profiles Windows created on first start of each service account
  $plist = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
  foreach ($k in Get-ChildItem $plist) {
    $img = (Get-ItemProperty $k.PSPath).ProfileImagePath
    if ($img -like '*\ServiceProfiles\FolioP0*') {
      $prof = Get-CimInstance Win32_UserProfile -Filter "SID='$($k.PSChildName)'" -ErrorAction SilentlyContinue
      if ($prof) { try { $prof | Remove-CimInstance -ErrorAction Stop } catch { Write-Result 'cleanup.profile_cim' $false @{ sid = $k.PSChildName; error = $_.ToString() } } }
      if (Test-Path $k.PSPath) { Remove-Item $k.PSPath -Recurse -Force -ErrorAction SilentlyContinue }
      if (Test-Path $img) { & takeown /f $img /r /d y 2>&1 | Out-Null; & icacls $img /reset /t /q 2>&1 | Out-Null; Remove-Item $img -Recurse -Force -ErrorAction SilentlyContinue }
    }
  }
  & takeown /f $Root /r /d y 2>&1 | Out-Null
  & icacls $Root /reset /t /q 2>&1 | Out-Null
  Remove-Item $Root -Recurse -Force -ErrorAction SilentlyContinue
  $left = @{
    services = @($Svc.Values | Where-Object { Get-Service $_ -ErrorAction SilentlyContinue })
    fwRules = @(Get-NetFirewallRule -Group $FwGroup -ErrorAction SilentlyContinue).Count
    folder = Test-Path $Root
    serviceProfiles = @($Svc.Values | Where-Object { Test-Path "C:\Windows\ServiceProfiles\$_" })
  }
  Write-Result 'cleanup' (($left.services.Count -eq 0) -and ($left.fwRules -eq 0) -and -not $left.folder -and $left.serviceProfiles.Count -eq 0) $left
  Set-Content -Encoding utf8 "$Out\done.flag" (Get-Date).ToString('o')
}
