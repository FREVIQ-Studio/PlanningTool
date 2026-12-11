# fm-checks.ps1 — 사전 점검(설치 0단계)과 검증 목록(설치 8단계, messenger.bat verify)

# ---------------------------------------------------------------- 사전 점검

function Invoke-FmPrecheck {
    # 결과 목록을 돌려준다. PC 전체 설정은 바꾸지 않고 검사해서 경고만 한다(16.2 N-4).
    param($Config)
    $r = New-Object System.Collections.Generic.List[object]

    if (Test-FmTestMode) { $r.Add((New-FmResult '0.1' '관리자 권한' 'skip' 'test 방식')) }
    elseif (Test-FmIsAdmin) { $r.Add((New-FmResult '0.1' '관리자 권한' 'pass')) }
    elseif (Test-FmDryRun) { $r.Add((New-FmResult '0.1' '관리자 권한' 'warn' 'dryrun: 관리자 권한 없이 계획만 봅니다. 일부 상태(서비스 경로, 포트의 프로그램)는 덜 보일 수 있습니다.')) }
    else { $r.Add((New-FmResult '0.1' '관리자 권한' 'fail' '관리자 권한이 아닙니다.' 'install.bat을 더블클릭해서 실행하세요(스스로 권한을 요청합니다).')) }

    $os = Get-FmOsInfo
    if (-not $os.Is64) { $r.Add((New-FmResult '0.2' 'Windows 버전' 'fail' "64비트가 아닙니다: $($os.Caption)" '64비트 Windows 10 22H2 이상에 설치합니다.')) }
    elseif ($os.Major -lt 10 -or $os.Build -lt 19045) { $r.Add((New-FmResult '0.2' 'Windows 버전' 'warn' "빌드 $($os.Build): Windows 10 22H2(19045) 이상을 권합니다." 'Windows 업데이트로 올리세요.')) }
    else { $r.Add((New-FmResult '0.2' 'Windows 버전' 'pass' "$($os.Caption) (빌드 $($os.Build))")) }

    if ($Config) {
        $free = Get-FmFreeBytes $Config.data_dir
        if ($free -ge 0 -and $free -lt 1GB) { $r.Add((New-FmResult '0.3' '디스크 여유' 'fail' "데이터 드라이브 여유 $(Format-FmBytes $free)" '공간을 비우거나 다른 드라이브를 데이터 폴더로 고르세요.')) }
        elseif ($free -ge 0 -and $free -lt 10GB) { $r.Add((New-FmResult '0.3' '디스크 여유' 'warn' "데이터 드라이브 여유 $(Format-FmBytes $free). 첨부 한도(50GB)를 생각하면 부족할 수 있습니다." '여유 공간을 늘리세요.')) }
        elseif ($free -ge 0) { $r.Add((New-FmResult '0.3' '디스크 여유' 'pass' (Format-FmBytes $free))) }
        foreach ($pr in (Test-FmPortsForConfig $Config)) { $r.Add($pr) }
    }

    $t = Get-FmTimeSyncState
    if ($t.Ok) { $r.Add((New-FmResult '0.5' '시간 동기화' 'pass' "W32Time 실행 중($($t.Type))")) }
    else { $r.Add((New-FmResult '0.5' '시간 동기화' 'warn' 'Windows 시간 동기화가 꺼져 있습니다. 시계가 60초 넘게 틀리면 로그인이 실패합니다.' '설정 → 시간 및 언어 → 날짜 및 시간 → "자동으로 시간 설정"을 켜세요.')) }

    foreach ($fp in (Test-FmFolioPorts)) { $r.Add($fp) }

    $installed = Test-Path -LiteralPath $script:Ctx.Paths.ConfigJson
    $r.Add((New-FmResult '0.6' '기존 설치' 'pass' $(if ($installed) { '설정이 있습니다. 수리로 진행합니다.' } else { '새로 설치합니다.' })))

    foreach ($pw in (Get-FmPowerResults '0.7')) { $r.Add($pw) }

    $def = Get-FmDefenderState
    if (-not $def.Known) { $r.Add((New-FmResult '0.8' 'Defender 실시간 보호' 'warn' '상태를 읽지 못했습니다(다른 백신을 쓰는 경우).' '첨부 검사는 실시간 보호에 기댑니다. 쓰는 백신의 실시간 보호를 켜 두세요.')) }
    elseif ($def.RealTime) { $r.Add((New-FmResult '0.8' 'Defender 실시간 보호' 'pass' '켜져 있음')) }
    else { $r.Add((New-FmResult '0.8' 'Defender 실시간 보호' 'warn' '꺼져 있습니다. 첨부 검사가 실시간 보호에 기댑니다(설계 11.4).' 'Windows 보안 → 바이러스 및 위협 방지에서 켜세요. 설치는 이 설정을 바꾸지 않습니다.')) }
    return $r
}

function Get-FmPowerResults([string] $Id) {
    $out = @()
    $sleep = Get-FmPowerSetting 'STANDBYIDLE'
    $hib = Get-FmPowerSetting 'HIBERNATEIDLE'
    if (-not $sleep) { $out += (New-FmResult $Id '절전 설정' 'warn' '전원 설정을 읽지 못했습니다.' '제어판 → 전원 옵션에서 절전 안 함을 확인하세요.') }
    elseif ($sleep.Ac -ne 0 -or ($hib -and $hib.Ac -ne 0)) {
        $out += (New-FmResult $Id '절전 설정' 'warn' "전원 연결 상태에서 절전 $([int]($sleep.Ac/60))분 뒤, 최대 절전 $(if ($hib) { [int]($hib.Ac/60) } else { '?' })분 뒤로 되어 있습니다. 서버가 멈춥니다." 'PC 주인과 상의해 전원 옵션에서 "절전 모드 사용 안 함"으로 바꾸세요. 설치는 이 설정을 바꾸지 않습니다.')
    } else { $out += (New-FmResult $Id '절전 설정' 'pass' '전원 연결 상태에서 절전하지 않음') }
    return $out
}

function Test-FmPortsForConfig($Config) {
    $p = $script:Ctx.Paths
    $own = @($p.CaddyExe, $p.Exe)
    $out = @()
    $port = [int]$Config.server_port
    $e = Test-FmPortText ([string]$port)
    $busy = @(Get-FmPortConflict $port $own)
    if ($e) { $out += (New-FmResult '0.4' "서버 PC 쪽 포트 $port" 'fail' $e 'messenger.bat config로 다른 포트(예: 8443)로 바꾸고 공유기 포워딩을 맞추세요.') }
    elseif ($busy.Count) {
        $who = ($busy | ForEach-Object { "$($_.Name)(PID $($_.Pid))" }) -join ', '
        $out += (New-FmResult '0.4' "서버 PC 쪽 포트 $port" 'fail' "다른 프로그램이 쓰고 있습니다: $who. 메신저는 그 프로그램을 멈추거나 바꾸지 않습니다." '비어 있는 다른 포트를 고르세요(예: 8443). 공유기 포워딩도 그 포트로 맞춥니다.')
    } else { $out += (New-FmResult '0.4' "서버 PC 쪽 포트 $port" 'pass' '비어 있거나 메신저(Caddy)가 쓰고 있음') }
    $ip = [int]$Config.internal_port
    $busy2 = @(Get-FmPortConflict $ip $own)
    if ($busy2.Count) { $out += (New-FmResult '0.4' "내부 포트 $ip" 'warn' '다른 프로그램이 쓰고 있어 다른 번호를 고릅니다.') }
    else { $out += (New-FmResult '0.4' "내부 포트 $ip" 'pass') }
    return $out
}

function Test-FmFolioPorts {
    # Folio 서비스 셋은 정한 포트(127.0.0.1)를 쓴다. 다른 프로그램(예: 다른 PostgreSQL)이 쓰면 설치를 멈춘다(새 설치·수리 모두).
    $p = $script:Ctx.Paths
    $out = @()
    if (Test-FmFolioEnabled) {
        foreach ($f in @(@($script:FmFolioPgPort, 'PostgreSQL', @((Join-Path $p.PgBin 'postgres.exe'), $p.PgCtl)), @($script:FmFolioRestPort, 'PostgREST', @($p.PostgrestExe)), @($script:FmFolioPort, 'FolioServer', @($p.Exe)))) {
            $busy3 = @(Get-FmPortConflict ([int]$f[0]) @($f[2]))
            if ($busy3.Count) {
                $who = ($busy3 | ForEach-Object { "$($_.Name)(PID $($_.Pid))" }) -join ', '
                $out += (New-FmResult '0.9' "Folio $($f[1]) 포트 $($f[0])" 'fail' "다른 프로그램이 쓰고 있습니다: $who. 설치는 그 프로그램을 멈추지 않습니다." '그 프로그램을 끄거나 다른 포트로 옮긴 뒤 다시 실행하세요.')
            } else { $out += (New-FmResult '0.9' "Folio $($f[1]) 포트 $($f[0])" 'pass' '비어 있거나 Folio 서버가 쓰고 있음') }
        }
    }
    return $out
}

# ---------------------------------------------------------------- 검증 목록 (설계 12.2, 8항목)

function Invoke-FmVerify {
    # -Password: 설치 중이라 메모리에 있는 백업 암호. 있으면 7번에서 백업 한 바퀴를 풀어 대조한다.
    # -Extended: messenger.bat verify가 더 보는 것(절전, 시간 동기화, 클라우드 동기화 프로그램, 디스크).
    param($Config, [string] $Password, [switch] $Extended, [switch] $SkipBackupRun)
    $p = $script:Ctx.Paths
    $r = New-Object System.Collections.Generic.List[object]
    $pinned = ((Get-FmValue $Config 'tls_mode' 'pinned') -eq 'pinned')

    # 1. 서비스
    $bad = @()
    foreach ($n in $script:FmServiceNames) {
        $i = Get-FmServiceInfo $n
        if (-not $i) { $bad += "$n 없음"; continue }
        if ($i.Status -ne 'Running') { $bad += "$n $($i.Status)" }
        if ($i.StartMode -ne 'Auto' -or -not $i.Delayed) { $bad += "$n 시작 유형이 자동(지연)이 아님" }
        if ($i.Account -ne "NT SERVICE\$n") { $bad += "$n 계정 $($i.Account)" }
    }
    if ($bad.Count) { $r.Add((New-FmResult '1' '서비스 실행·자동 시작' 'fail' ($bad -join '; ') 'messenger.bat start, 안 되면 install.bat 다시 실행. logs\messenger 폴더를 보세요.')) }
    else { $r.Add((New-FmResult '1' '서비스 실행·자동 시작' 'pass')) }

    # 2·3. Caddy를 거친 /healthz, 인증서
    $pems = @(Get-FmRootPems $Config)
    $probe = Invoke-FmTlsProbe -Address '127.0.0.1' -Port ([int]$Config.server_port) -RootPems $pems -ExpectIp $Config.public_ip -PublicTrust:(-not $pinned)
    if ($probe.Status -eq 200) { $r.Add((New-FmResult '2' 'Caddy를 거친 /healthz' 'pass' "127.0.0.1:$($Config.server_port), 등록될 루트로 검증")) }
    else { $r.Add((New-FmResult '2' 'Caddy를 거친 /healthz' 'fail' ("응답 없음: " + $probe.Error) 'messenger.bat status로 서비스를 보고, logs\caddy와 logs\messenger를 보세요.')) }

    if (-not $probe.Connected -or -not $probe.NotAfter) {
        $r.Add((New-FmResult '3' '인증서 IP·남은 기간' 'fail' '인증서를 받지 못했습니다.' '2번을 먼저 해결하세요.'))
    } else {
        $left = ($probe.NotAfter - (Get-Date))
        $minLeft = if ($pinned) { [TimeSpan]::FromHours(2) } else { [TimeSpan]::FromHours(24) }
        if (-not $probe.IpMatch) { $r.Add((New-FmResult '3' '인증서 IP·남은 기간' 'fail' "인증서에 $($Config.public_ip)가 없습니다." 'messenger.bat config로 공인 IP를 확인한 뒤 다시 시작하세요.')) }
        elseif (-not $probe.ChainOk) { $r.Add((New-FmResult '3' '인증서 IP·남은 기간' 'fail' '등록될 루트로 검증되지 않습니다.' 'messenger.bat restart 뒤 다시 점검하세요.')) }
        elseif ($left -lt $minLeft) { $r.Add((New-FmResult '3' '인증서 IP·남은 기간' 'fail' "남은 기간 $([int]$left.TotalHours)시간" 'Caddy가 갱신하지 못하고 있습니다. logs\caddy를 보세요.')) }
        elseif ($pinned -and $probe.RootNotAfter -and ($probe.RootNotAfter - (Get-Date)).TotalDays -lt 365) {
            $r.Add((New-FmResult '3' '인증서 IP·남은 기간' 'warn' "사설 CA 루트가 $($probe.RootNotAfter.ToString('yyyy-MM-dd'))에 만료됩니다." '루트 교체 절차(설계 4.4)를 준비하세요.'))
        } else { $r.Add((New-FmResult '3' '인증서 IP·남은 기간' 'pass' "만료 $($probe.NotAfter.ToString('yyyy-MM-dd HH:mm'))")) }
    }

    # 4. 프록시 비밀 없이 내부 포트로 직접
    $direct = Invoke-FmLocalHttp -Port ([int]$Config.internal_port)
    if ($direct.Status -eq 401 -or $direct.Status -eq 403) { $r.Add((New-FmResult '4' '내부 포트 직접 요청 거부' 'pass' "응답 $($direct.Status)")) }
    elseif ($direct.Status -ge 200 -and $direct.Status -lt 400) { $r.Add((New-FmResult '4' '내부 포트 직접 요청 거부' 'fail' "프록시 비밀 없이 응답 $($direct.Status)" '서버 설정의 proxy_secret_file을 확인하세요. 같은 PC의 다른 프로그램이 Caddy를 건너뛸 수 있습니다.')) }
    else { $r.Add((New-FmResult '4' '내부 포트 직접 요청 거부' 'fail' ("메신저가 응답하지 않음: " + $direct.Error + " " + $direct.Status) 'messenger.bat status로 서비스를 보세요.')) }

    # 5. 폴더 권한
    $plan = Get-FmAclPlan -Paths $p -DataDir $Config.data_dir -CloudBackupDir (Get-FmCloudDir $Config)
    $problems = @()
    foreach ($item in $plan) {
        if (($item.Kind -eq 'File' -or $item.Optional) -and -not (Test-Path -LiteralPath $item.Path) -and -not (Test-FmTestMode)) { continue }
        $problems += @(Get-FmAclProblems $item)
    }
    $broad = @(Get-FmBroadAccess $Config.data_dir)
    if ($broad.Count) { $problems += "데이터 폴더에 다른 사용자 그룹 권한: $($broad -join ',')" }
    if ($problems.Count) { $r.Add((New-FmResult '5' '폴더 권한(ACL)' 'fail' (($problems | Select-Object -First 4) -join '; ') 'install.bat을 다시 실행하면 권한을 다시 맞춥니다.')) }
    else { $r.Add((New-FmResult '5' '폴더 권한(ACL)' 'pass' "$($plan.Count)곳이 설계 3.4의 표와 같음")) }

    # 6. 방화벽
    $fw = @()
    foreach ($spec in (Get-FmFirewallSpecs $Config)) {
        if (-not (Test-FmFirewallRuleMatches (Get-FmFirewallRuleInfo $spec.Name) $spec)) { $fw += $spec.Name }
    }
    if ($fw.Count) { $r.Add((New-FmResult '6' '방화벽 규칙' 'fail' "없거나 다름: $($fw -join ', ')" 'install.bat을 다시 실행하세요.')) }
    else { $r.Add((New-FmResult '6' '방화벽 규칙' 'pass' ($script:FmRuleNames -join ', '))) }

    # 7. 백업 한 바퀴
    $r.Add((Test-FmBackupRound $Config $Password -SkipRun:$SkipBackupRun))

    # 8. 공인 IP로 붙어 보기 (같은 망에서는 공유기에 따라 실패할 수 있다 → 경고)
    $pub = Invoke-FmTlsProbe -Address $Config.public_ip -Port ([int]$Config.external_port) -RootPems $pems -ExpectIp $Config.public_ip -PublicTrust:(-not $pinned)
    if ($pub.Status -eq 200) { $r.Add((New-FmResult '8' '공인 IP로 접속' 'pass' "$($Config.public_ip):$($Config.external_port)")) }
    else { $r.Add((New-FmResult '8' '공인 IP로 접속' 'warn' ("같은 망에서는 공유기(헤어핀 NAT)에 따라 실패할 수 있습니다: " + $pub.Error) '서버 주소를 Folio에 등록한 뒤 앱의 접속 시험으로 확인하세요. 계속 실패하면 공유기 포워딩(외부 포트 → 이 PC의 서버 포트)을 보세요.')) }

    # 13. Folio 서버: FolioServer(/healthz)와 PostgREST가 127.0.0.1에서 답한다(바깥 경로는 2번과 같은 Caddy를 거친다)
    if (Test-FmFolioEnabled) {
        $fh = Invoke-FmLocalHttp -Port $script:FmFolioPort -Path '/healthz' -FakeKind 'folio'
        $rh = Invoke-FmLocalHttp -Port $script:FmFolioRestPort -Path '/' -FakeKind 'rest'
        if ($fh.Status -eq 200 -and $rh.Status -ge 200 -and $rh.Status -lt 500) { $r.Add((New-FmResult '13' 'Folio 서버' 'pass' "FolioServer 127.0.0.1:$($script:FmFolioPort), PostgREST 127.0.0.1:$($script:FmFolioRestPort)")) }
        else {
            $why = @()
            if ($fh.Status -ne 200) { $why += "FolioServer 응답 $($fh.Status) $($fh.Error)".Trim() }
            if (-not ($rh.Status -ge 200 -and $rh.Status -lt 500)) { $why += "PostgREST 응답 $($rh.Status) $($rh.Error)".Trim() }
            $r.Add((New-FmResult '13' 'Folio 서버' 'fail' ($why -join '; ') 'messenger.bat status로 Folio 서비스를 보고 logs\folio, logs\postgrest, logs\postgres를 보세요.'))
        }
    }

    if ($Extended) {
        foreach ($pw in (Get-FmPowerResults '9')) { $r.Add($pw) }
        $t = Get-FmTimeSyncState
        if ($t.Ok) { $r.Add((New-FmResult '10' '시간 동기화' 'pass')) } else { $r.Add((New-FmResult '10' '시간 동기화' 'warn' 'Windows 시간 동기화가 꺼져 있습니다.' '"자동으로 시간 설정"을 켜세요.')) }
        $sync = @(Get-FmSyncClients)
        $gd = Get-FmGoogleDriveInfo
        if ($sync.Count) { $r.Add((New-FmResult '11' '클라우드 동기화 프로그램' 'pass' ($sync -join ', '))) }
        else { $r.Add((New-FmResult '11' '클라우드 동기화 프로그램' 'warn' '실행 중인 동기화 프로그램이 없습니다. 백업이 폴더에만 쌓이고 클라우드로 올라가지 않습니다.' 'Google Drive for desktop을 켜고, 이 PC의 Windows 사용자가 로그인된 채로 두세요.')) }
        if ((Get-FmValue $Config 'cloud_dir') -and (Test-FmStreamDrivePath $Config.cloud_dir)) {
            $r.Add((New-FmResult '11b' '백업 폴더 방식' 'fail' "백업 폴더가 Google Drive 스트리밍 드라이브($($Config.cloud_dir))에 있습니다. 서비스 계정은 이 드라이브를 보지 못합니다." 'Google Drive 설정에서 "내 드라이브"를 미러링으로 바꾸고 messenger.bat config로 미러링 폴더를 고르세요.'))
        }
        $free = Get-FmFreeBytes $Config.data_dir
        if ($free -ge 0 -and $free -lt 5GB) { $r.Add((New-FmResult '12' '디스크 여유' 'warn' (Format-FmBytes $free) '공간을 비우세요.')) }
        elseif ($free -ge 0) { $r.Add((New-FmResult '12' '디스크 여유' 'pass' (Format-FmBytes $free))) }
    }
    return $r
}

function Get-FmBackupCaWarning($Config, $Lb) {
    # 사설 CA 모드에서 마지막 백업에 CA가 빠졌으면 까닭을 돌려준다(복구하면 팀원 앱이 새 루트를 다시 받아야 한다).
    if ((Get-FmValue $Config 'tls_mode' 'pinned') -ne 'pinned') { return $null }
    $n = Get-FmValue $Lb 'caddy_files' $null
    if ($null -eq $n -or [int]$n -gt 0) { return $null }
    $why = [string](Get-FmValue $Lb 'caddy_warning' '사설 CA 파일이 없습니다')
    return "백업에 사설 CA가 빠졌습니다: $why"
}

function Test-FmBackupRound($Config, [string] $Password, [switch] $SkipRun) {
    $name = '백업 한 바퀴'
    $caFix = 'install.bat을 다시 실행하면 사설 CA 폴더 권한(백업 서비스 읽기)을 다시 맞춥니다.'
    if ($Password -and -not $SkipRun) {
        $lb = Request-FmBackupNow -Config $Config -TimeoutSec 300
        if (-not $lb) { return (New-FmResult '7' $name 'fail' '백업 서비스가 5분 안에 답하지 않았습니다.' 'logs\backup을 보고 클라우드 폴더에 백업 서비스 계정의 쓰기 권한이 있는지 보세요.') }
        if (-not [bool](Get-FmValue $lb 'ok' $false)) { return (New-FmResult '7' $name 'fail' ("백업 실패: " + (Get-FmValue $lb 'error' '')) 'logs\backup을 보세요.') }
        $v = Invoke-FmExe -Arguments @('backup-verify', '--config', $script:Ctx.Paths.ConfigJson, '--latest', '--passphrase-stdin') -StdinText $Password -AllowFailure
        if ($v.exit_code -eq 0 -and [bool]$v.ok) {
            $ca = Get-FmBackupCaWarning $Config $lb
            if ($ca) { return (New-FmResult '7' $name 'warn' $ca $caFix) }
            return (New-FmResult '7' $name 'pass' "백업을 만들고 암호로 풀어 대조함($([string](Get-FmValue (ConvertTo-FmHashtable $v) 'checked' '?'))개, 사설 CA $([string](Get-FmValue $lb 'caddy_files' '?'))개)")
        }
        return (New-FmResult '7' $name 'fail' ("풀어서 대조하지 못함: " + [string](Get-FmValue (ConvertTo-FmHashtable $v) 'error' '')) '백업 암호가 맞는지, recovery-key.age가 그대로인지 확인하세요.')
    }
    $lb = Get-FmLastBackup $Config
    if (-not $lb) { return (New-FmResult '7' $name 'warn' '아직 백업 기록이 없습니다(첫 백업은 새벽 3시 30분).' 'messenger.bat backup으로 지금 백업하세요.') }
    if (-not [bool](Get-FmValue $lb 'ok' $false)) { return (New-FmResult '7' $name 'fail' ("마지막 백업 실패: " + (Get-FmValue $lb 'error' '')) 'logs\backup을 보고 messenger.bat backup으로 다시 해 보세요.') }
    $at = [datetime]::MinValue
    [void][datetime]::TryParse([string](Get-FmValue $lb 'finished_at' ''), [ref]$at)
    $age = (Get-Date) - $at
    if ($age.TotalHours -gt 26) { return (New-FmResult '7' $name 'warn' "마지막 백업이 $([int]$age.TotalHours)시간 전입니다." 'messenger.bat backup으로 지금 백업하고 logs\backup을 보세요.') }
    $ca = Get-FmBackupCaWarning $Config $lb
    if ($ca) { return (New-FmResult '7' $name 'warn' $ca $caFix) }
    return (New-FmResult '7' $name 'pass' "마지막 백업 $($at.ToString('yyyy-MM-dd HH:mm')) (풀어 보는 대조는 복구 예행에서)")
}
