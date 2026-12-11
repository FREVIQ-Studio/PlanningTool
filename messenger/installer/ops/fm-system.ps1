# fm-system.ps1 — 이 PC를 보고 바꾸는 일
# 서비스, 방화벽, 폴더 권한, 포트, TLS·HTTP 시험, 환경 점검.
# real: 실제 PC. dryrun: 조회는 실제로 하고 변경은 계획만 보인다. test: 가짜 상태 파일(FM_FAKE_STATE)을 쓴다.
# 이 스크립트는 메신저 것(FolioMessenger 접두어)만 만들고 고치고 지운다. 다른 서비스·규칙(예: SVN)은 건드리지 않는다.

# ---------------------------------------------------------------- 가짜 상태 (test 방식)

function Read-FmFake {
    $s = Read-FmJson $env:FM_FAKE_STATE
    if (-not $s) { $s = [ordered]@{} }
    foreach ($k in @('services', 'firewall', 'acl', 'listeners')) { if (-not $s.Contains($k) -or $null -eq $s[$k]) { $s[$k] = [ordered]@{} } }
    if (-not $s.Contains('log') -or $null -eq $s['log']) { $s['log'] = @() }
    return $s
}

function Save-FmFake($State) {
    [System.IO.File]::WriteAllText($env:FM_FAKE_STATE, (ConvertTo-FmJsonText $State), (New-Object System.Text.UTF8Encoding($false)))
}

function Add-FmFakeLog([string] $Entry) {
    $s = Read-FmFake
    $s['log'] = @($s['log']) + @($Entry)
    Save-FmFake $s
}

# ---------------------------------------------------------------- 서비스

function Get-FmServiceInfo([string] $Name) {
    if (Test-FmTestMode) {
        $s = Read-FmFake
        if (-not $s.services.Contains($Name)) { return $null }
        $v = $s.services[$Name]
        return [pscustomobject]@{ Name = $Name; Status = $v.status; StartMode = $v.start_mode; Delayed = [bool]$v.delayed; Account = $v.account; PathName = $v.path; ProcessId = 0; Started = $v.started }
    }
    $svc = Get-CimInstance -ClassName Win32_Service -Filter "Name='$Name'" -ErrorAction SilentlyContinue
    if (-not $svc) { return $null }
    $delayed = $false
    if ($svc.PSObject.Properties['DelayedAutoStart']) { $delayed = [bool]$svc.DelayedAutoStart }
    else {
        $reg = Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$Name" -Name DelayedAutostart -ErrorAction SilentlyContinue
        if ($reg) { $delayed = ($reg.DelayedAutostart -eq 1) }
    }
    $started = $null
    if ($svc.ProcessId) {
        $p = Get-Process -Id $svc.ProcessId -ErrorAction SilentlyContinue
        if ($p) { try { $started = $p.StartTime } catch { } }
    }
    return [pscustomobject]@{ Name = $Name; Status = [string]$svc.State; StartMode = [string]$svc.StartMode; Delayed = $delayed; Account = [string]$svc.StartName; PathName = [string]$svc.PathName; ProcessId = [int]$svc.ProcessId; Started = $started }
}

function Invoke-FmSc([string[]] $Arguments) {
    $r = Invoke-FmProcess -FilePath (Join-Path $env:SystemRoot 'System32\sc.exe') -Arguments $Arguments -TimeoutSec 60
    if ($r.ExitCode -ne 0) { throw "sc.exe $($Arguments[0]) $($Arguments[1]) 실패($($r.ExitCode)): $($r.StdOut.Trim())" }
}

function Get-FmServiceBinPath($Spec) {
    # native 서비스(Caddy)의 binPath: 실행 파일은 늘 따옴표로 감싼다(경로에 공백·한글이 있어도 된다).
    return ('"' + $Spec.Exe + '" ' + (ConvertTo-FmArgString $Spec.Arguments))
}

function Test-FmOwnedServicePath([string] $Name, [string] $PathName) {
    # 메신저가 만든 서비스인지: WinSW 래퍼는 <이름>.exe, Caddy는 caddy.exe를 실행한다.
    if (-not $PathName) { return $true }
    $marker = if ($Name -eq 'FolioMessengerCaddy') { 'caddy.exe' } elseif ($Name -eq $script:FmFolioPgService) { 'pg_ctl.exe' } else { "$Name.exe" }   # FolioLiveKit·FolioServer도 WinSW 래퍼(<이름>.exe)
    return ($PathName -like "*$marker*")
}

function Install-FmService($Spec) {
    # winsw: services\<이름>\<이름>.exe + <이름>.xml. native(Caddy): sc.exe create로 caddy.exe를 직접 등록한다(0단계 결과).
    # 이름으로 찾아 맞춘다(같은 것이 둘 생기지 않는다).
    $p = $script:Ctx.Paths
    $native = ($Spec.Kind -eq 'native')
    if ($native) {
        $binPath = Get-FmServiceBinPath $Spec
        $pathForRecord = $binPath
    } else {
        $dir = Join-Path $p.Services $Spec.Name
        $wrapper = Join-Path $dir ($Spec.Name + '.exe')
        $xmlPath = Join-Path $dir ($Spec.Name + '.xml')
        New-FmDirectory $dir
        $xml = New-FmWinswXml $Spec
        if (-not (Test-FmFileContent $xmlPath $xml)) { Write-FmTextFile $xmlPath $xml }
        if (-not (Test-Path -LiteralPath $wrapper) -or ((Get-FmFileSha256 $wrapper) -ne (Get-FmFileSha256 $p.WinswExe))) {
            Invoke-FmChange "래퍼 복사: $wrapper" { Copy-Item -LiteralPath $p.WinswExe -Destination $wrapper -Force } | Out-Null
        }
        $pathForRecord = $wrapper
    }

    $info = Get-FmServiceInfo $Spec.Name
    $deps = @(); if ($Spec.PSObject.Properties['Depends']) { $deps = @($Spec.Depends | Where-Object { $_ }) }
    $account = "NT SERVICE\$($Spec.Name)"
    if ($info -and -not (Test-FmOwnedServicePath $Spec.Name $info.PathName)) {
        throw "같은 이름의 다른 서비스가 있습니다: $($Spec.Name) ($($info.PathName)). 메신저가 아닌 서비스는 건드리지 않습니다."
    }
    $pathDiffers = ($native -and $info -and $info.PathName -and ($info.PathName -ne $binPath))
    if (Test-FmDryRun) {
        if (-not $info) { Write-FmPlan "서비스 등록: $($Spec.Name) (계정 $account, 자동(지연), 실패 시 5·30·60초 뒤 재시작)" }
        elseif ($pathDiffers -or $info.Account -ne $account -or -not $info.Delayed -or $info.StartMode -ne 'Auto') { Write-FmPlan "서비스 설정 맞추기: $($Spec.Name)" }
        return
    }
    if (Test-FmTestMode) {
        $s = Read-FmFake
        $existing = if ($s.services.Contains($Spec.Name)) { $s.services[$Spec.Name] } else { $null }
        $status = if ($existing) { $existing.status } else { 'Stopped' }
        $s.services[$Spec.Name] = [ordered]@{ status = $status; start_mode = 'Auto'; delayed = $true; account = $account; path = $pathForRecord; kind = $Spec.Kind
            failure = 'restart/5000/restart/30000/restart/60000'; failureflag = 1; sidtype = 'unrestricted'; started = $null; depends = @($deps) }
        $s['log'] = @($s['log']) + @("service-ensure $($Spec.Name)")
        Save-FmFake $s
        return
    }
    if ($native) {
        if (-not $info) {
            Write-FmLog "서비스 등록: $($Spec.Name)"
            Invoke-FmSc @('create', $Spec.Name, 'binPath=', $binPath, 'obj=', $account, 'start=', 'delayed-auto', 'DisplayName=', $Spec.Display)
            Invoke-FmSc @('description', $Spec.Name, $Spec.Description)
        } else {
            Invoke-FmSc @('config', $Spec.Name, 'binPath=', $binPath, 'obj=', $account, 'start=', 'delayed-auto')
        }
    } else {
        if (-not $info) {
            Write-FmLog "서비스 등록: $($Spec.Name)"
            $r = Invoke-FmProcess -FilePath $wrapper -Arguments @('install') -TimeoutSec 60
            if ($r.ExitCode -ne 0) { throw "서비스 등록 실패: $($Spec.Name): $($r.StdOut) $($r.StdErr)" }
        }
        Invoke-FmSc @('config', $Spec.Name, 'obj=', $account, 'start=', 'delayed-auto')
    }
    Invoke-FmSc @('failure', $Spec.Name, 'reset=', '86400', 'actions=', 'restart/5000/restart/30000/restart/60000')
    # 0이 아닌 종료 코드로 끝나도 복구 동작을 하게 한다.
    Invoke-FmSc @('failureflag', $Spec.Name, '1')
    Invoke-FmSc @('sidtype', $Spec.Name, 'unrestricted')
    # 의존 서비스(Folio: DB가 먼저 뜬다). 없으면 '/'로 비운다.
    Invoke-FmSc @('config', $Spec.Name, 'depend=', $(if ($deps.Count) { $deps -join '/' } else { '/' }))
}

function Start-FmService([string] $Name, [int] $TimeoutSec = 60) {
    $info = Get-FmServiceInfo $Name
    if (-not $info) {
        if (Test-FmDryRun) { Write-FmPlan "서비스 시작(등록 뒤): $Name"; return }
        throw "서비스가 없습니다: $Name"
    }
    if ($info.Status -eq 'Running') { return }
    if (Test-FmDryRun) { Write-FmPlan "서비스 시작: $Name"; return }
    Write-FmLog "서비스 시작: $Name"
    if (Test-FmTestMode) {
        $s = Read-FmFake
        $s.services[$Name].status = 'Running'
        $s.services[$Name].started = (Get-Date).ToString('o')
        $s['log'] = @($s['log']) + @("start $Name")
        Save-FmFake $s
        Invoke-FmFakeServiceStart $Name
        return
    }
    Start-Service -Name $Name
    $ok = Wait-FmUntil { (Get-FmServiceInfo $Name).Status -eq 'Running' } -TimeoutSec $TimeoutSec
    if (-not $ok) { throw "서비스가 시작되지 않습니다: $Name. logs 폴더를 보세요." }
}

function Stop-FmService([string] $Name, [int] $TimeoutSec = 90) {
    $info = Get-FmServiceInfo $Name
    if (-not $info -or $info.Status -eq 'Stopped') { return }
    if (Test-FmDryRun) { Write-FmPlan "서비스 중지: $Name"; return }
    Write-FmLog "서비스 중지: $Name"
    if (Test-FmTestMode) {
        $s = Read-FmFake
        $s.services[$Name].status = 'Stopped'
        $s['log'] = @($s['log']) + @("stop $Name")
        Save-FmFake $s
        return
    }
    Stop-Service -Name $Name -Force
    $ok = Wait-FmUntil { (Get-FmServiceInfo $Name).Status -eq 'Stopped' } -TimeoutSec $TimeoutSec
    if (-not $ok) { throw "서비스가 멈추지 않습니다: $Name" }
}

function Remove-FmService([string] $Name) {
    $info = Get-FmServiceInfo $Name
    if (-not $info) { return }
    if (-not (Test-FmOwnedServicePath $Name $info.PathName)) { throw "메신저가 만든 서비스가 아니어서 지우지 않습니다: $Name" }
    Stop-FmService $Name
    if (Test-FmDryRun) { Write-FmPlan "서비스 삭제: $Name"; return }
    if (Test-FmTestMode) {
        $s = Read-FmFake; $s.services.Remove($Name); $s['log'] = @($s['log']) + @("remove $Name"); Save-FmFake $s; return
    }
    Invoke-FmSc @('delete', $Name)
}

function Start-FmAllServices { foreach ($n in $script:FmStartOrder) { Start-FmService $n } }
function Stop-FmAllServices { foreach ($n in $script:FmStopOrder) { Stop-FmService $n } }

function Invoke-FmFakeServiceStart([string] $Name) {
    # test 방식에서 Caddy가 처음 뜨면 사설 CA 루트 파일이 생기는 것을 흉내 낸다.
    if ($Name -ne 'FolioMessengerCaddy') { return }
    $root = $script:Ctx.Paths.CaddyRoot
    if (Test-Path -LiteralPath $root) { return }
    New-Item -ItemType Directory -Path (Split-Path -Parent $root) -Force | Out-Null
    $pem = "-----BEGIN CERTIFICATE-----`nRkFLRS1GT0xJTy1NRVNTRU5HRVItVEVTVC1ST09U`n-----END CERTIFICATE-----`n"
    [System.IO.File]::WriteAllText($root, $pem)
}

# ---------------------------------------------------------------- 방화벽 (설계 4.5)

function Get-FmFirewallSpecs($Config) {
    $p = $script:Ctx.Paths
    return @(
        [pscustomobject]@{ Name = $script:FmRuleIn; Direction = 'Inbound'; Action = 'Allow'; Program = $p.CaddyExe; Service = ''; Protocol = 'TCP'; LocalPort = [string]$Config.server_port
            Description = 'Folio 메신저: Caddy가 이 포트 하나로만 받는다.' },
        # 나가는 연결 차단은 프로그램이 아니라 서비스 SID로 건다(0단계 결과: 두 서비스가 같은 exe를 쓴다).
        [pscustomobject]@{ Name = $script:FmRuleOut; Direction = 'Outbound'; Action = 'Block'; Program = ''; Service = 'FolioMessenger'; Protocol = 'Any'; LocalPort = 'Any'
            Description = 'Folio 메신저: 메신저 서비스의 나가는 연결 차단.' },
        [pscustomobject]@{ Name = $script:FmRuleOutBackup; Direction = 'Outbound'; Action = 'Block'; Program = ''; Service = 'FolioMessengerBackup'; Protocol = 'Any'; LocalPort = 'Any'
            Description = 'Folio 메신저: 백업 서비스의 나가는 연결 차단(백업은 로컬 클라우드 동기화 폴더에만 쓴다).' }
    ) + @(Get-FmVoiceFirewallSpecs) + @(Get-FmFolioFirewallSpecs)
}

function Get-FmFolioFirewallSpecs {
    # Folio 서비스 셋은 127.0.0.1에서만 듣고 바깥으로 나갈 일이 없다. 받는 규칙은 두지 않고 나가는 연결만 막는다(같은 PC 안 연결은 막히지 않는다).
    if (-not (Test-FmFolioEnabled)) { return @() }
    $out = @()
    for ($i = 0; $i -lt $script:FmFolioServices.Count; $i++) {
        $svc = $script:FmFolioServices[$i]
        $out += [pscustomobject]@{ Name = $script:FmFolioRules[$i]; Direction = 'Outbound'; Action = 'Block'; Program = ''; Service = $svc; Protocol = 'Any'; LocalPort = 'Any'
            Description = "Folio 서버: $svc 서비스의 나가는 연결 차단." }
    }
    return $out
}

function Get-FmVoiceFirewallSpecs {
    # 음성 미디어(WebRTC): livekit-server.exe만 TCP 7881·UDP 7882를 받는다. 신호(/rtc)는 Caddy 포트로 들어오므로 7880은 열지 않는다.
    # LiveKit은 바깥으로 STUN 응답·미디어를 보내야 하므로 나가는 연결은 막지 않는다.
    if (-not (Test-FmVoiceEnabled)) { return @() }
    $p = $script:Ctx.Paths
    return @(
        [pscustomobject]@{ Name = $script:FmRuleVoiceTcp; Direction = 'Inbound'; Action = 'Allow'; Program = $p.LivekitExe; Service = ''; Protocol = 'TCP'; LocalPort = [string]$script:FmVoiceTcpPort
            Description = 'Folio 메신저 음성: LiveKit WebRTC TCP.' },
        [pscustomobject]@{ Name = $script:FmRuleVoiceUdp; Direction = 'Inbound'; Action = 'Allow'; Program = $p.LivekitExe; Service = ''; Protocol = 'UDP'; LocalPort = [string]$script:FmVoiceUdpPort
            Description = 'Folio 메신저 음성: LiveKit WebRTC UDP.' }
    )
}

function Get-FmFirewallRuleInfo([string] $Name) {
    if (Test-FmTestMode) {
        $s = Read-FmFake
        if (-not $s.firewall.Contains($Name)) { return $null }
        return [pscustomobject]$s.firewall[$Name]
    }
    $rule = Get-NetFirewallRule -Name $Name -ErrorAction SilentlyContinue
    if (-not $rule) { return $null }
    $app = $rule | Get-NetFirewallApplicationFilter
    $svc = $rule | Get-NetFirewallServiceFilter
    $port = $rule | Get-NetFirewallPortFilter
    $program = [string]$app.Program; if ($program -eq 'Any') { $program = '' }
    $service = [string]$svc.Service; if ($service -eq 'Any') { $service = '' }
    return [pscustomobject]@{
        Name = $Name; Direction = [string]$rule.Direction; Action = [string]$rule.Action; Enabled = ([string]$rule.Enabled -eq 'True')
        Program = $program; Service = $service; Protocol = [string]$port.Protocol; LocalPort = (@($port.LocalPort) -join ',')
    }
}

function Test-FmFirewallRuleMatches($Info, $Spec) {
    if (-not $Info) { return $false }
    return ($Info.Enabled -and $Info.Direction -eq $Spec.Direction -and $Info.Action -eq $Spec.Action -and
        [string]$Info.Program -ieq $Spec.Program -and [string]$Info.Service -ieq $Spec.Service -and $Info.Protocol -eq $Spec.Protocol -and $Info.LocalPort -eq $Spec.LocalPort)
}

function Set-FmFirewallRule($Spec) {
    $info = Get-FmFirewallRuleInfo $Spec.Name
    if (Test-FmFirewallRuleMatches $info $Spec) { return }
    if (Test-FmDryRun) { Write-FmPlan "방화벽 규칙 맞추기: $($Spec.Name) ($($Spec.Direction) $($Spec.Action) $($Spec.Program)$($Spec.Service) $($Spec.LocalPort))"; return }
    Write-FmLog "방화벽 규칙 맞추기: $($Spec.Name)"
    if (Test-FmTestMode) {
        $s = Read-FmFake
        $s.firewall[$Spec.Name] = [ordered]@{ Name = $Spec.Name; Direction = $Spec.Direction; Action = $Spec.Action; Enabled = $true; Program = $Spec.Program; Service = $Spec.Service; Protocol = $Spec.Protocol; LocalPort = $Spec.LocalPort }
        $s['log'] = @($s['log']) + @("firewall $($Spec.Name)")
        Save-FmFake $s
        return
    }
    if ($info) { Remove-NetFirewallRule -Name $Spec.Name }
    $ruleArgs = @{
        Name = $Spec.Name; DisplayName = $Spec.Name; Description = $Spec.Description; Group = 'Folio Messenger'
        Direction = $Spec.Direction; Action = $Spec.Action; Profile = 'Any'; Enabled = 'True'
    }
    if ($Spec.Program) { $ruleArgs.Program = $Spec.Program }
    if ($Spec.Service) { $ruleArgs.Service = $Spec.Service }
    if ($Spec.Protocol -ne 'Any') { $ruleArgs.Protocol = $Spec.Protocol; $ruleArgs.LocalPort = $Spec.LocalPort }
    New-NetFirewallRule @ruleArgs | Out-Null
}

function Remove-FmFirewallRule([string] $Name) {
    if (-not (Get-FmFirewallRuleInfo $Name)) { return }
    if (Test-FmDryRun) { Write-FmPlan "방화벽 규칙 삭제: $Name"; return }
    if (Test-FmTestMode) { $s = Read-FmFake; $s.firewall.Remove($Name); $s['log'] = @($s['log']) + @("firewall-remove $Name"); Save-FmFake $s; return }
    Remove-NetFirewallRule -Name $Name
}

# ---------------------------------------------------------------- 폴더 권한 (SID로 건다)

function Get-FmFsRights([string] $Rights) {
    $R = [System.Security.AccessControl.FileSystemRights]
    switch ($Rights) {
        'Full' { return $R::FullControl }
        'Modify' { return ($R::Modify -bor $R::Synchronize) }
        'ReadExecute' { return ($R::ReadAndExecute -bor $R::Synchronize) }
        'Read' { return ($R::Read -bor $R::Synchronize) }
        'DenyWrite' { return ($R::Write -bor $R::Delete -bor $R::DeleteSubdirectoriesAndFiles) }
    }
    throw "알 수 없는 권한: $Rights"
}

function Get-FmInheritFlags($Ace, [string] $Kind) {
    $I = [System.Security.AccessControl.InheritanceFlags]
    $P = [System.Security.AccessControl.PropagationFlags]
    if ($Kind -eq 'File') { return @($I::None, $P::None) }
    switch ($Ace.Scope) {
        'All' { return @(($I::ContainerInherit -bor $I::ObjectInherit), $P::None) }
        'This' { return @($I::None, $P::None) }
        'ThisAndFiles' { return @($I::ObjectInherit, $P::NoPropagateInherit) }
    }
    throw "알 수 없는 범위: $($Ace.Scope)"
}

function Get-FmSecurity([string] $Path, [string] $Kind) {
    if ($Kind -eq 'File') { return [System.IO.File]::GetAccessControl($Path) }
    return [System.IO.Directory]::GetAccessControl($Path)
}

function Set-FmAclReal($Item) {
    $sec = Get-FmSecurity $Item.Path $Item.Kind
    $sidType = [System.Security.Principal.SecurityIdentifier]
    $planned = @($Item.Aces | ForEach-Object { $_.Sid })
    if ($Item.Protected) { $sec.SetAccessRuleProtection($true, $false) }
    foreach ($rule in @($sec.GetAccessRules($true, $false, $sidType))) {
        if ($Item.Protected -or $planned -contains $rule.IdentityReference.Value) { [void]$sec.RemoveAccessRuleSpecific($rule) }
    }
    foreach ($ace in $Item.Aces) {
        $flags = Get-FmInheritFlags $ace $Item.Kind
        $type = if ($ace.Type -eq 'Deny') { [System.Security.AccessControl.AccessControlType]::Deny } else { [System.Security.AccessControl.AccessControlType]::Allow }
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($ace.Sid)), (Get-FmFsRights $ace.Rights), $flags[0], $flags[1], $type)
        $sec.AddAccessRule($rule)
    }
    if ($Item.Kind -eq 'File') { [System.IO.File]::SetAccessControl($Item.Path, $sec) } else { [System.IO.Directory]::SetAccessControl($Item.Path, $sec) }
}

function Get-FmAclProblemsReal($Item) {
    # 계획과 다른 점을 문장 목록으로 돌려준다. 없으면 빈 목록.
    $problems = New-Object System.Collections.Generic.List[string]
    if (-not (Test-Path -LiteralPath $Item.Path)) { $problems.Add("없음: $($Item.Path)"); return $problems }
    $sec = Get-FmSecurity $Item.Path $Item.Kind
    $sidType = [System.Security.Principal.SecurityIdentifier]
    if ($Item.Protected -and -not $sec.AreAccessRulesProtected) { $problems.Add("상속이 끊기지 않음: $($Item.Path)") }
    $rules = @($sec.GetAccessRules($true, $true, $sidType))
    foreach ($ace in $Item.Aces) {
        $want = [int](Get-FmFsRights $ace.Rights)
        $flags = Get-FmInheritFlags $ace $Item.Kind
        $hit = $rules | Where-Object {
            $_.IdentityReference.Value -eq $ace.Sid -and [string]$_.AccessControlType -eq $(if ($ace.Type -eq 'Deny') { 'Deny' } else { 'Allow' }) -and
            (([int]$_.FileSystemRights -band $want) -eq $want) -and
            ($_.IsInherited -or ($_.InheritanceFlags -eq $flags[0] -and $_.PropagationFlags -eq $flags[1]))
        }
        if (-not $hit) { $problems.Add("권한 없음: $($ace.Sid) $($ace.Rights) @ $($Item.Path)") }
    }
    if ($Item.Protected) {
        $allowed = @($Item.Aces | ForEach-Object { $_.Sid })
        foreach ($r in $rules) {
            if ($allowed -notcontains $r.IdentityReference.Value -and -not $r.IsInherited) { $problems.Add("계획에 없는 권한: $($r.IdentityReference.Value) @ $($Item.Path)") }
        }
    }
    return $problems
}

function Get-FmBroadAccessReal([string] $Path) {
    # 다른 사용자 그룹(Users, Authenticated Users, Everyone, Interactive)의 허용 ACE를 찾는다.
    $sec = [System.IO.Directory]::GetAccessControl($Path)
    $rules = @($sec.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
    return @($rules | Where-Object { $script:SidBroadSet -contains $_.IdentityReference.Value -and [string]$_.AccessControlType -eq 'Allow' } | ForEach-Object { $_.IdentityReference.Value })
}

function Set-FmAcl($Item) {
    if (Test-FmTestMode) {
        $s = Read-FmFake
        $s.acl[$Item.Path] = [ordered]@{ protected = $Item.Protected; aces = @($Item.Aces | ForEach-Object { "$($_.Type):$($_.Sid):$($_.Rights):$($_.Scope)" }) }
        Save-FmFake $s
        return
    }
    if (-not (Test-Path -LiteralPath $Item.Path)) {
        if (Test-FmDryRun) { Write-FmPlan "권한 맞추기(만든 뒤): $($Item.Path)"; return }
        throw "권한을 걸 경로가 없습니다: $($Item.Path)"
    }
    $problems = Get-FmAclProblemsReal $Item
    if ($problems.Count -eq 0) { return }
    if (Test-FmDryRun) { Write-FmPlan "권한 맞추기: $($Item.Path)"; return }
    Write-FmLog "권한 맞추기: $($Item.Path)"
    Set-FmAclReal $Item
}

function Get-FmAclProblems($Item) {
    if (Test-FmTestMode) {
        $s = Read-FmFake
        if (-not $s.acl.Contains($Item.Path)) { return @("권한이 걸리지 않음: $($Item.Path)") }
        $want = @($Item.Aces | ForEach-Object { "$($_.Type):$($_.Sid):$($_.Rights):$($_.Scope)" })
        $have = @($s.acl[$Item.Path].aces)
        if (($want -join '|') -ne ($have -join '|') -or [bool]$s.acl[$Item.Path].protected -ne [bool]$Item.Protected) { return @("계획과 다름: $($Item.Path)") }
        return @()
    }
    return @(Get-FmAclProblemsReal $Item)
}

function Get-FmBroadAccess([string] $Path) {
    if (Test-FmTestMode) { return @() }
    return @(Get-FmBroadAccessReal $Path)
}

# ---------------------------------------------------------------- 포트

function Get-FmPortListeners([int] $Port) {
    # 그 포트에서 듣고 있는 프로세스. [{ Pid, Name, Path, Address }]
    if (Test-FmTestMode) {
        $s = Read-FmFake
        $k = [string]$Port
        if (-not $s.listeners.Contains($k)) { return @() }
        return @($s.listeners[$k] | ForEach-Object { [pscustomobject]$_ })
    }
    $conns = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
    $out = @()
    foreach ($c in $conns) {
        $proc = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        $path = $null
        if ($proc) { try { $path = $proc.Path } catch { } }
        $out += [pscustomobject]@{ Pid = $c.OwningProcess; Name = $(if ($proc) { $proc.ProcessName } else { '?' }); Path = $path; Address = $c.LocalAddress }
    }
    return $out
}

function Get-FmPortConflict([int] $Port, [string[]] $OwnPaths) {
    # 메신저 것이 아닌 프로세스가 그 포트를 쓰면 그 목록을 돌려준다.
    $others = @()
    foreach ($l in (Get-FmPortListeners $Port)) {
        $mine = $false
        foreach ($own in $OwnPaths) { if ($l.Path -and $l.Path -ieq $own) { $mine = $true } }
        if (-not $mine) { $others += $l }
    }
    return $others
}

function Find-FmFreePort([int] $Start, [string[]] $OwnPaths, [int] $Tries = 50) {
    for ($p = $Start; $p -lt $Start + $Tries; $p++) {
        if ($script:FmReservedPorts -contains $p) { continue }
        if (@(Get-FmPortConflict $p $OwnPaths).Count -eq 0) { return $p }
    }
    throw "$Start 부터 빈 포트를 찾지 못했습니다."
}

# ---------------------------------------------------------------- TLS·HTTP 시험

function ConvertFrom-FmPem([string] $Pem) {
    $b64 = ($Pem -replace '-----[A-Z ]+-----', '' -replace '\s', '')
    return New-Object System.Security.Cryptography.X509Certificates.X509Certificate2(, [Convert]::FromBase64String($b64))
}

function Get-FmCertIpAddresses($Cert) {
    # SAN 확장의 IP 주소. Format()은 언어마다 글이 달라서 DER을 직접 읽는다(GeneralName [7]).
    $ext = $Cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' }
    if (-not $ext) { return @() }
    $d = $ext.RawData
    $ips = @()
    $i = 0
    if ($d[$i] -ne 0x30) { return @() }
    $i++
    $len = $d[$i]; $i++
    if ($len -band 0x80) { $n = $len -band 0x7f; $i += $n }
    while ($i -lt $d.Length) {
        $tag = $d[$i]; $i++
        $l = $d[$i]; $i++
        if ($l -band 0x80) { $n = $l -band 0x7f; $l = 0; for ($k = 0; $k -lt $n; $k++) { $l = ($l * 256) + $d[$i]; $i++ } }
        if ($tag -eq 0x87 -and $l -eq 4) { $ips += ('{0}.{1}.{2}.{3}' -f $d[$i], $d[$i + 1], $d[$i + 2], $d[$i + 3]) }
        $i += $l
    }
    return $ips
}

function Test-FmCertChain($Cert, $RootCerts, $Intermediates = @()) {
    # 고정한 루트로 표준 검증을 한다: 체인, 유효 기간. 신뢰 루트만 등록된 것으로 바꾼다.
    # Intermediates: 서버가 TLS로 보낸 중간 인증서(Caddy 사설 CA는 잎 + 중간을 보낸다). 없으면 PartialChain이 된다.
    $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
    $chain.ChainPolicy.RevocationMode = 'NoCheck'
    $chain.ChainPolicy.VerificationFlags = 'AllowUnknownCertificateAuthority'
    foreach ($r in $RootCerts) { [void]$chain.ChainPolicy.ExtraStore.Add($r) }
    foreach ($i in @($Intermediates)) { if ($i) { [void]$chain.ChainPolicy.ExtraStore.Add($i) } }
    $built = $chain.Build($Cert)
    $last = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate
    $pinned = @($RootCerts | ForEach-Object { $_.Thumbprint })
    $bad = @($chain.ChainStatus | Where-Object { [string]$_.Status -ne 'UntrustedRoot' -and [string]$_.Status -ne 'NoError' })
    return [pscustomobject]@{ Ok = ($built -or $bad.Count -eq 0) -and ($pinned -contains $last.Thumbprint) -and $bad.Count -eq 0; Root = $last; Problems = @($bad | ForEach-Object { [string]$_.Status }) }
}

function Invoke-FmTlsProbe {
    # TLS로 붙어 고정 루트로 검증한 뒤, 맞을 때만 GET을 보낸다.
    param([string] $Address, [int] $Port, [string[]] $RootPems, [string] $ExpectIp, [string] $Path = '/healthz', [int] $TimeoutMs = 8000, [switch] $PublicTrust)
    if (Test-FmTestMode) { return (Get-FmFakeProbe 'tls' $Address $Port) }
    $res = [ordered]@{ Connected = $false; ChainOk = $false; IpMatch = $false; NotAfter = $null; RootNotAfter = $null; Status = 0; Body = ''; Error = '' }
    $tcp = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $tcp.BeginConnect($Address, $Port, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs)) { throw "연결 시간 초과 ${Address}:$Port" }
        $tcp.EndConnect($iar)
        $res.Connected = $true
        $tcp.ReceiveTimeout = $TimeoutMs; $tcp.SendTimeout = $TimeoutMs
        # 검증은 아래에서 고정 루트로 한다. 여기서는 서버가 보낸 중간 인증서만 모은다(시스템이 만든 체인의 잎 다음 요소들).
        $peer = New-Object System.Collections.ArrayList
        $cb = [System.Net.Security.RemoteCertificateValidationCallback] {
            param($s, $c, $ch, $e)
            if ($ch) { for ($k = 1; $k -lt $ch.ChainElements.Count; $k++) { [void]$peer.Add((New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ch.ChainElements[$k].Certificate))) } }
            return $true
        }.GetNewClosure()
        $ssl = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false, $cb)
        $protocols = [System.Security.Authentication.SslProtocols]::Tls12
        try { $protocols = $protocols -bor [System.Security.Authentication.SslProtocols]'Tls13' } catch { }
        try { $ssl.AuthenticateAsClient($ExpectIp, $null, $protocols, $false) }
        catch { $ssl.Dispose(); $ssl = New-Object System.Net.Security.SslStream($tcp.GetStream(), $false, $cb); $ssl.AuthenticateAsClient($ExpectIp, $null, [System.Security.Authentication.SslProtocols]::Tls12, $false) }
        $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($ssl.RemoteCertificate)
        $res.NotAfter = $cert.NotAfter
        $res.IpMatch = (Get-FmCertIpAddresses $cert) -contains $ExpectIp
        if ($PublicTrust) {
            $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
            $res.ChainOk = $chain.Build($cert)
        } else {
            $roots = @($RootPems | ForEach-Object { ConvertFrom-FmPem $_ })
            $v = Test-FmCertChain $cert $roots @($peer)
            $res.ChainOk = $v.Ok
            $res.RootNotAfter = $v.Root.NotAfter
            if (-not $v.Ok) { $res.Error = '등록될 루트로 검증되지 않음: ' + ($v.Problems -join ',') }
        }
        if ($res.ChainOk -and $res.IpMatch -and (Get-Date) -lt $cert.NotAfter) {
            $req = "GET $Path HTTP/1.1`r`nHost: ${ExpectIp}:$Port`r`nUser-Agent: folio-messenger-ops`r`nConnection: close`r`n`r`n"
            $bytes = [System.Text.Encoding]::ASCII.GetBytes($req)
            $ssl.Write($bytes, 0, $bytes.Length); $ssl.Flush()
            $reader = New-Object System.IO.StreamReader($ssl, [System.Text.Encoding]::UTF8)
            $text = $reader.ReadToEnd()
            if ($text -match '^HTTP/1\.[01] (\d{3})') { $res.Status = [int]$Matches[1] }
            $idx = $text.IndexOf("`r`n`r`n")
            if ($idx -ge 0) { $res.Body = $text.Substring($idx + 4) }
        }
        $ssl.Dispose()
    } catch {
        $res.Error = $_.Exception.Message
    } finally { $tcp.Close() }
    return [pscustomobject]$res
}

function Test-FmTcpPort([int] $Port, [int] $TimeoutMs = 1000) {
    # 127.0.0.1:<포트>에 TCP로 붙는지(PostgreSQL이 준비됐는지). test 방식은 서비스 상태로 대신한다.
    if (Test-FmTestMode) {
        $s = Read-FmFake
        return ($s.services.Contains($script:FmFolioPgService) -and $s.services[$script:FmFolioPgService].status -eq 'Running')
    }
    $c = New-Object System.Net.Sockets.TcpClient
    try {
        $t = $c.ConnectAsync('127.0.0.1', $Port)
        return ($t.Wait($TimeoutMs) -and $c.Connected)
    } catch { return $false } finally { $c.Dispose() }
}

function Invoke-FmLocalHttp {
    # 127.0.0.1의 내부 포트로 바로 보낸다(프록시 비밀 없이). 거부(401/403)되어야 맞다.
    param([int] $Port, [string] $Path = '/healthz', [int] $TimeoutMs = 5000, [string] $FakeKind = 'direct')
    if (Test-FmTestMode) { return (Get-FmFakeProbe $FakeKind '127.0.0.1' $Port) }
    $res = [ordered]@{ Status = 0; Error = '' }
    try {
        $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$Port$Path")
        $req.Proxy = $null; $req.Timeout = $TimeoutMs; $req.Method = 'GET'
        $resp = $req.GetResponse()
        $res.Status = [int]$resp.StatusCode
        $resp.Close()
    } catch [System.Net.WebException] {
        if ($_.Exception.Response) { $res.Status = [int]$_.Exception.Response.StatusCode } else { $res.Error = $_.Exception.Message }
    } catch { $res.Error = $_.Exception.Message }
    return [pscustomobject]$res
}

function Get-FmFakeProbe([string] $Kind, [string] $Address, [int] $Port) {
    $s = Read-FmFake
    $running = ($s.services.Contains('FolioMessenger') -and $s.services['FolioMessenger'].status -eq 'Running')
    $caddy = ($s.services.Contains('FolioMessengerCaddy') -and $s.services['FolioMessengerCaddy'].status -eq 'Running')
    $failVersion = $env:FM_FAKE_HEALTHZ_FAIL_VERSION
    $version = ''
    $vj = Read-FmJson $script:Ctx.Paths.Versions
    if ($vj) { $version = [string]$vj.server_version }
    $broken = ($failVersion -and $failVersion -eq $version)
    if ($Kind -eq 'direct') {
        if (-not $running) { return [pscustomobject]@{ Status = 0; Error = 'connection refused' } }
        return [pscustomobject]@{ Status = 403; Error = '' }
    }
    if ($Kind -eq 'folio' -or $Kind -eq 'rest') {
        # Folio 서버(/healthz)·PostgREST(/): 서비스가 돌면 200. FM_FAKE_FOLIO_FAIL_VERSION이 지금 버전이면 Folio 서버가 응답하지 않는다(업데이트 되돌리기 시험).
        $svc = if ($Kind -eq 'folio') { $script:FmFolioService } else { $script:FmFolioRestService }
        $up = ($s.services.Contains($svc) -and $s.services[$svc].status -eq 'Running')
        if ($Kind -eq 'folio' -and $env:FM_FAKE_FOLIO_FAIL_VERSION -and $env:FM_FAKE_FOLIO_FAIL_VERSION -eq $version) { $up = $false }
        if (-not $up) { return [pscustomobject]@{ Status = 0; Error = 'connection refused' } }
        return [pscustomobject]@{ Status = 200; Error = '' }
    }
    $ok = $running -and $caddy -and -not $broken
    if ($env:FM_FAKE_PUBLIC_UNREACHABLE -eq '1' -and $Address -ne '127.0.0.1') { $ok = $false }
    return [pscustomobject]@{
        Connected = $ok; ChainOk = $ok; IpMatch = $ok; NotAfter = (Get-Date).AddDays(7); RootNotAfter = (Get-Date).AddYears(10)
        Status = $(if ($ok) { 200 } else { 0 }); Body = $(if ($ok) { "{`"ok`":true,`"version`":`"$version`"}" } else { '' }); Error = $(if ($ok) { '' } else { 'fake: not reachable' })
    }
}

# ---------------------------------------------------------------- 환경 점검 (읽기만 한다. 바꾸지 않는다: 16.2 N-4)

function Get-FmOsInfo {
    $v = [Environment]::OSVersion.Version
    $caption = ''
    try { $caption = (Get-CimInstance Win32_OperatingSystem).Caption } catch { }
    return [pscustomobject]@{ Build = $v.Build; Major = $v.Major; Is64 = [Environment]::Is64BitOperatingSystem; Caption = $caption }
}

function Get-FmFreeBytes([string] $Path) {
    $root = [System.IO.Path]::GetPathRoot($Path)
    try { return (New-Object System.IO.DriveInfo($root)).AvailableFreeSpace } catch { return -1 }
}

function Get-FmTimeSyncState {
    $svc = Get-Service -Name W32Time -ErrorAction SilentlyContinue
    $type = (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\W32Time\Parameters' -Name Type -ErrorAction SilentlyContinue).Type
    return [pscustomobject]@{ Running = ($svc -and $svc.Status -eq 'Running'); Type = $type; Ok = ($svc -and $svc.Status -eq 'Running' -and $type -and $type -ne 'NoSync') }
}

function Get-FmPowerSetting([string] $Alias) {
    # powercfg 출력의 문구는 언어마다 다르지만 16진수 값의 순서는 같다: 마지막 둘이 AC·DC 현재 값.
    try {
        $out = & powercfg.exe /query SCHEME_CURRENT SUB_SLEEP $Alias 2>$null
        $hex = @([regex]::Matches(($out -join "`n"), '0x[0-9a-fA-F]{8}') | ForEach-Object { [Convert]::ToInt64($_.Value, 16) })
        if ($hex.Count -ge 2) { return [pscustomobject]@{ Ac = $hex[$hex.Count - 2]; Dc = $hex[$hex.Count - 1] } }
    } catch { }
    return $null
}

function Get-FmDefenderState {
    try {
        $st = Get-MpComputerStatus -ErrorAction Stop
        $pref = Get-MpPreference -ErrorAction SilentlyContinue
        return [pscustomobject]@{ Known = $true; RealTime = [bool]$st.RealTimeProtectionEnabled; ControlledFolders = $(if ($pref) { [int]$pref.EnableControlledFolderAccess } else { -1 }) }
    } catch { return [pscustomobject]@{ Known = $false; RealTime = $false; ControlledFolders = -1 } }
}

function Get-FmRecentThreats([string[]] $PathPrefixes, [datetime] $Since) {
    # Defender가 설치 폴더의 파일을 잡았는지(0단계 결과: 처음 실행할 때 검사). 조회만 한다.
    if (Test-FmTestMode) {
        if ($env:FM_FAKE_DEFENDER_THREAT) { return @([pscustomobject]@{ Resource = $env:FM_FAKE_DEFENDER_THREAT; Name = 'Test:Fake' }) }
        return @()
    }
    $out = @()
    try {
        $names = @{}
        foreach ($t in @(Get-MpThreat -ErrorAction Stop)) { $names[[string]$t.ThreatID] = [string]$t.ThreatName }
        foreach ($d in @(Get-MpThreatDetection -ErrorAction Stop)) {
            if ($d.InitialDetectionTime -lt $Since) { continue }
            foreach ($res in @($d.Resources)) {
                $path = ([string]$res) -replace '^[a-z]+:_', ''
                foreach ($pre in $PathPrefixes) {
                    if ($path -like "$pre*") { $out += [pscustomobject]@{ Resource = $path; Name = $names[[string]$d.ThreatID] } }
                }
            }
        }
    } catch { }
    return $out
}

function Remove-FmServiceProfiles {
    # 가상 서비스 계정의 프로필(ProfileList 항목과 C:\Windows\ServiceProfiles\<이름>)은 서비스를 지워도 남는다(0단계 결과).
    # 지울 수 있으면 지우고, 쓰는 중이면 다시 시작한 뒤 지울 경로를 알려 준다. 돌려주는 것: 남은 경로 목록.
    $left = @()
    foreach ($n in $script:FmServiceNames) {
        $sid = Get-FmServiceSid $n
        $key = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid"
        $dir = Join-Path $env:SystemRoot "ServiceProfiles\$n"
        if (Test-FmTestMode) { Add-FmFakeLog "profile-remove $n"; continue }
        foreach ($item in @($key, $dir)) {
            if (-not (Test-Path -LiteralPath $item)) { continue }
            if (Test-FmDryRun) { Write-FmPlan "서비스 계정 프로필 지우기: $item"; continue }
            try { Remove-Item -LiteralPath $item -Recurse -Force -ErrorAction Stop; Write-FmLog "프로필 지움: $item" }
            catch { $left += $item }
        }
    }
    return $left
}

$script:FmSyncProcesses = @(
    @{ Name = 'GoogleDriveFS'; Label = 'Google Drive' },
    @{ Name = 'OneDrive'; Label = 'OneDrive' },
    @{ Name = 'Dropbox'; Label = 'Dropbox' },
    @{ Name = 'NDrive'; Label = '네이버 MYBOX' }
)

function Get-FmSyncClients {
    $found = @()
    foreach ($p in $script:FmSyncProcesses) {
        if (Get-Process -Name $p.Name -ErrorAction SilentlyContinue) { $found += $p.Label }
    }
    return $found
}

function Get-FmGoogleDriveInfo {
    # Google Drive for desktop: 스트리밍(가상 드라이브, 예: G:)과 미러링(로컬 폴더) 두 방식이 있다.
    # 스트리밍 드라이브는 로그인한 사용자 세션에만 보여서 백업 서비스(가상 서비스 계정)가 쓰지 못한다.
    # 그래서 미러링 폴더를 권한다. 후보 폴더와 스트리밍 드라이브를 찾는다.
    $mirror = @()
    $users = Join-Path $env:SystemDrive 'Users'
    foreach ($u in @(Get-ChildItem -LiteralPath $users -Directory -ErrorAction SilentlyContinue)) {
        foreach ($n in @('My Drive', '내 드라이브', 'Google Drive')) {
            $c = Join-Path $u.FullName $n
            if (Test-Path -LiteralPath $c -PathType Container) { $mirror += $c }
        }
    }
    $stream = @()
    try {
        foreach ($d in @(Get-CimInstance Win32_LogicalDisk -ErrorAction Stop)) {
            if ($d.VolumeName -eq 'Google Drive') { $stream += ($d.DeviceID + '\') }
        }
    } catch { }
    return [pscustomobject]@{ Mirror = $mirror; Stream = $stream; Running = [bool](Get-Process -Name GoogleDriveFS -ErrorAction SilentlyContinue) }
}

function Test-FmStreamDrivePath([string] $Path) {
    $info = Get-FmGoogleDriveInfo
    foreach ($s in $info.Stream) { if ($Path.StartsWith($s, [StringComparison]::OrdinalIgnoreCase)) { return $true } }
    return $false
}

function Test-FmWritableDir([string] $Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return $false }
    $probe = Join-Path $Path ('.fm-write-test-' + [guid]::NewGuid().ToString('N'))
    try { [System.IO.File]::WriteAllText($probe, 'x'); Remove-Item -LiteralPath $probe -Force; return $true } catch { return $false }
}
