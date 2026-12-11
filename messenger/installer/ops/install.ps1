# install.ps1 — Folio 메신저 서버 설치·수리 (설계 12.2)
# install.bat이 관리자 권한을 얻은 뒤 부른다. 직접 실행하지 않는다.
# 다시 실행하면 수리다: 설정이 있으면 묻지 않고, 비밀·키는 없을 때만 만들고, 데이터는 건드리지 않는다.
#
# 종료 코드: 0 성공(경고는 있을 수 있음), 1 검증 실패, 2 사전 점검·입력 실패, 3 단계 실행 오류

# 인자(직접 읽는다):
#   /reconfigure         설정이 있어도 다시 묻는다
#   --dry-run            아무것도 바꾸지 않고 계획만 보인다
#   --answers <파일>     응답 파일(JSON: public_ip, external_port, server_port, data_dir, cloud_dir, lan_ip,
#                        Folio: folio_ticket_key_file(메신저 티켓 개인 키 PEM), folio_ticket_kid)
#   --non-interactive    묻지 않는다. 백업 암호는 FM_BACKUP_PASSWORD 환경 변수로만(시험·자동화용)
#   --source <폴더>      배포물 폴더(기본: 이 스크립트의 위 폴더)
#   --root <폴더>        설치 폴더(기본 C:\FolioMessenger)
#   --elevated           install.bat이 권한을 올려 다시 띄웠다는 표시(무시)
$SourceDir = $null
$InstallRoot = 'C:\FolioMessenger'
$Reconfigure = $false
$DryRun = $false
$AnswersFile = $null
$NonInteractive = $false
for ($ai = 0; $ai -lt $args.Count; $ai++) {
    $x = [string]$args[$ai]
    switch -Regex ($x) {
        '^(/reconfigure|--reconfigure)$' { $Reconfigure = $true; continue }
        '^(/dryrun|--dry-run)$' { $DryRun = $true; continue }
        '^--answers$' { $ai++; $AnswersFile = [string]$args[$ai]; continue }
        '^(--non-interactive|-NonInteractive)$' { $NonInteractive = $true; continue }
        '^--source$' { $ai++; $SourceDir = [string]$args[$ai]; continue }
        '^--root$' { $ai++; $InstallRoot = [string]$args[$ai]; continue }
        '^(--elevated|/elevated)$' { continue }
        default { Write-Host "알 수 없는 인자: $x" -ForegroundColor Yellow }
    }
}

. (Join-Path $PSScriptRoot 'fm-core.ps1')
. (Join-Path $PSScriptRoot 'fm-spec.ps1')
. (Join-Path $PSScriptRoot 'fm-system.ps1')
. (Join-Path $PSScriptRoot 'fm-ops.ps1')
. (Join-Path $PSScriptRoot 'fm-checks.ps1')

Initialize-FmConsole
if (-not $SourceDir) { $SourceDir = Split-Path -Parent $PSScriptRoot }
$SourceDir = Resolve-FmFullPath $SourceDir
$mode = if ($DryRun) { 'dryrun' } else { 'real' }
$ctx = New-FmContext -InstallRoot $InstallRoot -Mode $mode -NonInteractive:([bool]$NonInteractive)
$P = $ctx.Paths
if ($ctx.Mode -ne 'dryrun') { New-Item -ItemType Directory -Path $P.Logs -Force | Out-Null }
Start-FmLog ("install-$($ctx.Stamp).log")
# 배포물에 LiveKit(livekit-server.exe)이 있으면 음성 서비스까지 설치한다.
Set-FmVoiceEnabled ((Test-Path -LiteralPath (Join-Path $SourceDir 'bin\livekit-server.exe')) -or (Test-Path -LiteralPath $P.LivekitExe))
# 배포물에 PostgREST(postgrest.exe)가 있으면 Folio 서버(PostgreSQL, PostgREST, FolioServer)까지 설치한다.
Sync-FmFolio -SourceDir $SourceDir | Out-Null

$answers = $null
if ($AnswersFile) { $answers = Read-FmJson $AnswersFile; if (-not $answers) { Write-FmErr "응답 파일을 읽지 못했습니다: $AnswersFile"; exit 2 } }

$script:Password = $null
$script:Changed = $false
$script:CurrentStep = ''

function Invoke-Step([string] $Title, [scriptblock] $Body) {
    $script:CurrentStep = $Title
    Write-FmStep $Title
    & $Body
}

function Get-DefaultDataDir {
    $d = Get-PSDrive -Name D -PSProvider FileSystem -ErrorAction SilentlyContinue
    $fixed = $false
    if ($d) { try { $fixed = ((New-Object System.IO.DriveInfo('D:\')).DriveType -eq 'Fixed') } catch { } }
    if ($fixed) { return 'D:\FolioMessengerData' }
    return 'C:\FolioMessengerData'
}

function Get-DefaultCloudDir {
    if ($ctx.Mode -eq 'test') { return $null }
    $gd = Get-FmGoogleDriveInfo
    if ($gd.Mirror.Count -gt 0) { return (Join-Path $gd.Mirror[0] 'Folio 백업') }
    return $null
}

function Test-CloudDirAnswer([string] $v) {
    $e = Test-FmDirText $v
    if ($e) { return $e }
    if ($ctx.Mode -ne 'test' -and (Test-FmStreamDrivePath $v)) {
        return 'Google Drive 스트리밍 드라이브입니다. 백업 서비스는 이 드라이브를 보지 못합니다. Google Drive 설정 → 내 드라이브 → "파일 미러링"으로 바꾼 뒤, 미러링 폴더(예: C:\Users\<이름>\My Drive\Folio 백업)를 넣어 주세요.'
    }
    if (-not (Test-Path -LiteralPath $v -PathType Container)) {
        $parent = Split-Path -Parent $v
        if (-not $parent -or -not (Test-Path -LiteralPath $parent -PathType Container)) { return '폴더가 없습니다. 클라우드 드라이브가 동기화하는 폴더 안의 경로를 넣어 주세요.' }
        if ($ctx.Mode -eq 'dryrun') { return $null }
        New-Item -ItemType Directory -Path $v -Force | Out-Null
    }
    if ($ctx.Mode -ne 'dryrun' -and -not (Test-FmWritableDir $v)) { return '그 폴더에 쓸 수 없습니다.' }
    return $null
}

function Test-ServerPortAnswer([string] $v) {
    $e = Test-FmPortText $v
    if ($e) { return $e }
    $busy = @(Get-FmPortConflict ([int]$v) @($P.CaddyExe, $P.Exe))
    if ($busy.Count) { return "포트 $v 는 다른 프로그램($(($busy | ForEach-Object { $_.Name }) -join ', '))이 쓰고 있습니다. 메신저는 그 프로그램을 멈추지 않습니다. 비어 있는 포트를 고르세요." }
    return $null
}

function Read-InstallAnswers($Existing, $Defaults) {
    $ex = if ($Existing) { $Existing } else { [ordered]@{} }
    Write-Host ''
    Write-Host '설치에 필요한 값을 묻습니다. [ ] 안은 기본값이며 Enter로 고릅니다.' -ForegroundColor Cyan
    $ip = Read-FmAnswer -Prompt '1) 공인 IP 주소(팀원이 밖에서 접속할 주소)' -Default (Get-FmValue $ex 'public_ip' '') -Answers $answers -Key 'public_ip' -Validate { param($v) Test-FmPublicIPText $v }
    $ext = Read-FmAnswer -Prompt '2) 외부 포트(공유기에 포워딩된 포트)' -Default ([string](Get-FmValue $ex 'external_port' $script:FmDefaultPort)) -Answers $answers -Key 'external_port' -Validate { param($v) Test-FmPortText $v }
    $srv = Read-FmAnswer -Prompt '   서버 PC 쪽 포트(공유기가 넘겨 주는 포트)' -Default ([string](Get-FmValue $ex 'server_port' $ext)) -Answers $answers -Key 'server_port' -Validate { param($v) Test-ServerPortAnswer $v }
    $data = Read-FmAnswer -Prompt '3) 데이터 폴더' -Default (Get-FmValue $ex 'data_dir' (Get-DefaultDataDir)) -Answers $answers -Key 'data_dir' -Validate { param($v) Test-FmDataDirText $v $ctx.InstallRoot }
    if (-not (Get-FmValue $ex 'cloud_dir') -and -not ($answers -and $answers.Contains('cloud_dir'))) {
        Write-Host '4) 백업을 둘 클라우드 드라이브 폴더' -ForegroundColor Cyan
        Write-Host '   Google Drive for desktop이면 "미러링" 방식의 로컬 폴더를 고릅니다(예: C:\Users\<이름>\My Drive\Folio 백업).'
        Write-Host '   스트리밍 드라이브(G: 같은 가상 드라이브)는 서비스가 보지 못해 쓸 수 없습니다.'
    }
    $cloud = Read-FmAnswer -Prompt '4) 클라우드 백업 폴더' -Default (Get-FmValue $ex 'cloud_dir' (Get-DefaultCloudDir)) -Answers $answers -Key 'cloud_dir' -Validate { param($v) Test-CloudDirAnswer $v }
    $tls = Get-FmValue $ex 'tls_mode' 'pinned'
    if ([int]$srv -eq 443) {
        $tls = Read-FmAnswer -Prompt '6) TLS 방식: pinned(사설 CA, 권장) 또는 public(Let''s Encrypt IP 인증서)' -Default $tls -Answers $answers -Key 'tls_mode' -Validate { param($v) if (@('pinned', 'public') -notcontains $v) { 'pinned 또는 public' } }
    } elseif ($answers -and $answers.Contains('tls_mode') -and $answers['tls_mode'] -ne 'pinned') {
        throw 'public TLS 방식은 서버 PC 쪽 포트가 443일 때만 고를 수 있습니다(설계 4.4).'
    } else { $tls = 'pinned' }
    $lan = Get-FmValue $ex 'lan_ip'
    if ($answers -and $answers.Contains('lan_ip')) { $lan = $answers['lan_ip'] }
    Write-Host '7) 서버 주소 등록: 연결 파일 방식(endpoint.json). 설치 끝에 방법을 보입니다.'

    $internal = [int](Get-FmValue $ex 'internal_port' $script:FmDefaultInternalPort)
    if (@(Get-FmPortConflict $internal @($P.CaddyExe, $P.Exe)).Count) {
        $new = Find-FmFreePort ($internal + 1) @($P.CaddyExe, $P.Exe)
        Write-FmWarn "내부 포트 $internal 을 다른 프로그램이 써서 $new 을 씁니다."
        $internal = $new
    }

    $cfg = [ordered]@{
        schema          = 1
        public_ip       = $ip
        external_port   = [int]$ext
        server_port     = [int]$srv
        lan_ip          = $lan
        internal_port   = $internal
        data_dir        = (Resolve-FmFullPath $data)
        cloud_dir       = (Resolve-FmFullPath $cloud)
        tls_mode        = $tls
        ticket          = [ordered]@{}
        backup          = (Get-FmValue $ex 'backup' ([ordered]@{ public_key = $null; daily_at = '03:30'; local_keep = 24 }))
        limits          = (Get-FmValue $ex 'limits' ([ordered]@{ storage_max_gb = 50 }))
        reverify_hours  = (Get-FmValue $ex 'reverify_hours' 2)
        created_at      = (Get-FmValue $ex 'created_at' (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    }
    return $cfg
}

function Complete-Config($Cfg, $Defaults) {
    # 릴리스에서 오는 공개 값과 경로를 매번 맞춘다.
    $Cfg['ticket'] = [ordered]@{ aud = $Defaults.ticket_aud; public_keys = @($Defaults.ticket_public_keys) }
    $Cfg['workspace'] = Get-FmValue $Defaults 'workspace' (([string]$Defaults.ticket_aud) -replace '^folio-messenger:', '')
    $Cfg['release_repo'] = Get-FmValue $Defaults 'release_repo' 'FREVIQ-Studio/PlanningTool'
    $Cfg['install_root'] = $ctx.InstallRoot
    $Cfg['proxy_secret_file'] = $P.ProxySecret
    $Cfg['log_dir'] = $P.LogsMessenger
    $Cfg['backup_log_dir'] = $P.LogsBackup
    $Cfg['caddy_data_dir'] = $P.CaddyData
    if (-not $Cfg.Contains('backup') -or -not $Cfg['backup']) { $Cfg['backup'] = [ordered]@{ public_key = $null; daily_at = '03:30'; local_keep = 24 } }
    if ($answers -and $answers.Contains('folio_ticket_kid') -and $answers['folio_ticket_kid']) { $Cfg['folio_ticket_kid'] = [string]$answers['folio_ticket_kid'] }
    Set-FmServerKeys $Cfg
    return $Cfg
}

$results = @()
$exitCode = 0
try {
    Write-Host ''
    Write-Host '=== Folio 메신저 서버 설치 ===' -ForegroundColor Cyan
    Write-Host "  배포물: $SourceDir"
    Write-Host "  설치 위치: $($ctx.InstallRoot)"
    if ($ctx.Mode -ne 'real') { Write-Host "  실행 방식: $($ctx.Mode) (이 PC의 서비스·방화벽을 바꾸지 않습니다)" -ForegroundColor Yellow }

    $defaults = Get-FmDefaults $SourceDir
    $existing = Read-FmConfig
    $releaseVersion = Get-FmReleaseVersion $SourceDir

    # ------------------------------------------------------------ 0
    $pre = $null
    Invoke-Step '0. 사전 점검' {
        $script:pre = Invoke-FmPrecheck -Config $existing
        Write-FmResults $script:pre '사전 점검' | Out-Null
    }
    $fatal = @($script:pre | Where-Object { $_.Status -eq 'fail' -and $_.Id -ne '0.4' })
    if ($fatal.Count) { Write-FmErr '사전 점검에서 막혔습니다. 위의 "다음에 할 일"을 한 뒤 다시 실행하세요.'; exit 2 }
    if ($existing -and -not $Reconfigure -and @($script:pre | Where-Object { $_.Status -eq 'fail' -and $_.Id -eq '0.4' }).Count) {
        Write-FmErr '포트가 다른 프로그램과 겹칩니다. install.bat /reconfigure 또는 messenger.bat config로 포트를 바꾸세요.'; exit 2
    }

    # ------------------------------------------------------------ 1
    $cfg = $null
    Invoke-Step '1. 입력과 설정 쓰기' {
        $cmp = ConvertTo-FmHashtable $existing
        if ($cmp) { $cmp.Remove('updated_at') | Out-Null }
        if ($existing -and -not $Reconfigure) {
            Write-FmInfo '  설정이 있어 묻지 않습니다(다시 묻게 하려면 install.bat /reconfigure).'
            $c = ConvertTo-FmHashtable $existing
        } else {
            $c = Read-InstallAnswers $existing $defaults
        }
        $c = Complete-Config $c $defaults
        New-FmDirectory $P.Config
        $c.Remove('updated_at') | Out-Null
        if (-not $cmp -or (ConvertTo-FmJsonText $cmp) -ne (ConvertTo-FmJsonText $c)) {
            Write-FmConfig $c
            $script:Changed = $true
            Write-FmInfo "  설정 파일: $($P.ConfigJson)"
        } else {
            $c['updated_at'] = $existing['updated_at']
        }
        $script:cfg = $c
    }
    $cfg = $script:cfg

    # 백업 암호가 필요한지 지금 정한다(키 쌍이 없을 때만). 중간에 멈추지 않도록 미리 받는다.
    $cloudBackup = Get-FmCloudDir $cfg
    $recovery = Join-Path $cloudBackup 'recovery-key.age'
    $needPassword = -not ((Get-FmValue $cfg.backup 'public_key') -and (Test-Path -LiteralPath $recovery))
    if ($needPassword -and $ctx.Mode -ne 'dryrun') {
        Write-Host ''
        if (Test-Path -LiteralPath $recovery) {
            Write-Host '5) 백업 암호: 클라우드 폴더에 이미 recovery-key.age가 있습니다. 그때 정한 백업 암호를 넣어 주세요.' -ForegroundColor Cyan
            $script:Password = Read-FmBackupPassword
        } else {
            Write-Host '5) 백업 암호를 정합니다. 이 암호는 PC 어디에도 저장되지 않습니다. 잃으면 백업을 풀 수 없습니다.' -ForegroundColor Cyan
            Write-Host '   비밀번호 관리자에 넣고 종이에도 적어 두세요.'
            $script:Password = Read-FmBackupPassword -Confirm
        }
    }

    # ------------------------------------------------------------ 2
    Invoke-Step '2. 파일 배치' {
        if ($SourceDir -ieq $ctx.InstallRoot) {
            Write-FmInfo '  설치 폴더에서 실행했습니다. 복사하지 않습니다.'
        } else {
            $bad = @(Test-FmReleaseHashes $SourceDir)
            if ($bad.Count) { throw "배포물 해시가 맞지 않습니다: $($bad -join ', '). 공식 릴리스에서 다시 받으세요." }
            Write-FmOk "배포물 해시 대조(버전 $releaseVersion)"
            if ((Test-FmReleaseDiffers $SourceDir $ctx.InstallRoot)) {
                Write-FmWarn '설치된 실행 파일과 다릅니다. 서비스를 멈추고 바꿉니다(버전을 올리려면 messenger.bat update를 권합니다).'
                Stop-FmAllServices
                $script:Changed = $true
            }
            Copy-FmRelease -SourceDir $SourceDir -TargetRoot $ctx.InstallRoot
            Write-FmOk "프로그램 복사: $($ctx.InstallRoot)"
        }
        Unblock-FmTree $ctx.InstallRoot
        if ($ctx.Mode -ne 'dryrun') {
            # 처음 실행으로 Defender 검사를 미리 받는다(0단계 결과). 잡히면 경고만 한다.
            $since = (Get-Date).AddMinutes(-1)
            Invoke-FmExe -Arguments @('version') -AllowFailure | Out-Null
            $threats = @(Get-FmRecentThreats @($ctx.InstallRoot) $since)
            foreach ($t in $threats) { Write-FmWarn "Defender가 파일을 잡았습니다: $($t.Resource) ($($t.Name)). 공식 릴리스인지 확인하고 Defender 기록을 보세요." }
        }
    }

    # ------------------------------------------------------------ 3
    Invoke-Step '3. 폴더와 권한' {
        Initialize-FmFolders $cfg
        Set-FmAllAcls $cfg
        Write-FmOk 'SYSTEM·관리자·해당 서비스 계정만(SID로 건다). 클라우드 폴더에 백업 서비스 쓰기 권한'
    }

    # ------------------------------------------------------------ 4
    Invoke-Step '4. 서비스 등록' {
        Install-FmAllServices $cfg
        Write-FmOk "서비스 $($script:FmServiceNames.Count)개: $($script:FmServiceNames -join ', ') (가상 서비스 계정, 자동(지연), 실패 시 재시작)"
    }

    # ------------------------------------------------------------ 4b
    if (Test-FmFolioEnabled) {
        Invoke-Step '4b. Folio 서버(DB·설정)' {
            # 메신저 티켓 개인 키: 응답 파일이나 대화형으로 받은 경로를 config\folio로 복사한다(있으면 그대로).
            $keyFrom = if ($answers -and $answers.Contains('folio_ticket_key_file')) { [string]$answers['folio_ticket_key_file'] } else { $null }
            if (-not $keyFrom -and -not (Test-Path -LiteralPath $P.FolioTicketKey) -and -not $ctx.NonInteractive -and $ctx.Mode -ne 'dryrun') {
                Write-Host '   메신저 티켓 개인 키(PEM) 파일 경로를 넣어 주세요. 지금 클라우드 함수가 쓰는 키와 같은 파일입니다. 없으면 Enter.' -ForegroundColor Cyan
                $keyFrom = (Read-Host '   키 파일').Trim().Trim('"')
            }
            if (Import-FmFolioTicketKey $keyFrom) { Write-FmOk "메신저 티켓 키: $($P.FolioTicketKey)" }
            $script:FolioChanged = Update-FmFolioFiles $cfg
            $pgChanged = Initialize-FmFolioCluster $cfg
            Set-FmAllAcls $cfg
            $pgSvc = Get-FmServiceInfo $script:FmFolioPgService
            if ($pgChanged -and $pgSvc -and $pgSvc.Status -eq 'Running') { Stop-FmService $script:FmFolioPgService }
            Start-FmFolioDb
            Invoke-FmFolioMigrate | Out-Null
            # 역할 비밀번호·접속 주소 파일이 방금 생겼을 수 있다: 서비스마다 자기 파일만 읽게 다시 맞춘다.
            Set-FmAllAcls $cfg
            if ($ctx.Mode -ne 'dryrun') {
                $fc = Invoke-FmExe -Arguments @('folio-check-config', '--config', $P.FolioJson) -AllowFailure
                if ($fc.exit_code -ne 0) { throw "Folio 설정 검증 실패: $([string](Get-FmValue (ConvertTo-FmHashtable $fc) 'error' $fc.raw))" }
                Write-FmOk 'Folio 설정 검증(folio-messenger.exe folio-check-config)'
                if (-not [bool](Get-FmValue (ConvertTo-FmHashtable $fc) 'ticket' $false)) {
                    Write-FmWarn "메신저 티켓 키가 없습니다: $($P.FolioTicketKey). Folio에서 메신저 로그인 티켓을 내지 못합니다. 키 파일을 받아 install.bat을 다시 실행하세요."
                }
            }
            if ($script:FolioChanged) {
                foreach ($n in @($script:FmFolioService, $script:FmFolioRestService)) {
                    $i = Get-FmServiceInfo $n
                    if ($i -and $i.Status -eq 'Running') { Stop-FmService $n }
                }
            }
            Write-FmOk "Folio 서버: DB 127.0.0.1:$($script:FmFolioPgPort), PostgREST 127.0.0.1:$($script:FmFolioRestPort), FolioServer 127.0.0.1:$($script:FmFolioPort) (바깥은 Caddy 경로로만)"
            Write-FmInfo "  앱 빌드에 넣을 공개 키(anon_key, 비밀 아님): $($P.FolioJson)"
        }
    }

    # ------------------------------------------------------------ 5
    Invoke-Step '5. TLS' {
        $caddyChanged = Update-FmCaddyfile $cfg
        # 음성 비밀·LiveKit 설정도 서버 설정 검사(아래) 전에 만든다: 검사가 음성 비밀 파일까지 읽는다.
        $voiceChanged = Update-FmVoiceFiles $cfg
        if (-not (Test-FmCaddyfileValid)) { throw 'Caddyfile 검증 실패. logs 폴더의 설치 로그를 보세요.' }
        # 서버 설정 검사는 프록시 비밀 파일까지 읽는다. 그 파일은 위에서(3단계 권한을 건 config 폴더 안에) 처음 만들어지므로 여기서 한다.
        if ($ctx.Mode -ne 'dryrun') {
            $v = Invoke-FmExe -Arguments @('check-config', '--config', $P.ConfigJson) -AllowFailure
            if ($v.exit_code -ne 0) { throw "설정 검증 실패: $([string](Get-FmValue (ConvertTo-FmHashtable $v) 'error' $v.raw))" }
            Write-FmOk '설정 검증(folio-messenger.exe check-config)'
        }
        # 프록시 비밀은 새 설치에서 여기서 처음 만들어진다. 3단계 때는 파일이 없어 config 폴더 권한을 물려받았으므로 다시 맞춘다.
        Set-FmAllAcls $cfg
        $caddy = Get-FmServiceInfo 'FolioMessengerCaddy'
        if ($caddyChanged -and $caddy -and $caddy.Status -eq 'Running') { Stop-FmService 'FolioMessengerCaddy' }
        if ($voiceChanged) {
            $lk = Get-FmServiceInfo $script:FmVoiceService
            if ($lk -and $lk.Status -eq 'Running') { Stop-FmService $script:FmVoiceService }
            Write-FmOk "음성(LiveKit): $($P.LivekitYaml), 비밀은 livekit-secret(메신저만)·livekit.yaml(LiveKit만)"
        }
        Start-FmService 'FolioMessengerCaddy'
        if ($ctx.Mode -ne 'dryrun' -and $cfg.tls_mode -eq 'pinned') {
            if (-not (Wait-FmUntil { Test-Path -LiteralPath $P.CaddyRoot } -TimeoutSec 60)) { throw 'Caddy가 사설 CA를 만들지 않았습니다. logs\caddy를 보세요.' }
            Write-FmOk "사설 CA 루트: $($P.CaddyRoot)"
            # Caddy가 방금 만든 사설 CA 폴더에 백업 서비스 읽기 권한을 건다(매일 백업에 CA를 넣는다).
            Set-FmAllAcls $cfg
        }
        Write-FmOk 'Caddyfile: admin off, skip_install_trust, 기본 인증서 지정, 프록시 비밀 헤더'
    }

    # ------------------------------------------------------------ 6
    Invoke-Step '6. 방화벽' {
        Set-FmAllFirewallRules $cfg
        Write-FmOk "$($script:FmRuleIn) (caddy.exe + TCP $($cfg.server_port)), $($script:FmRuleOut)·$($script:FmRuleOutBackup) (두 서비스의 나가는 연결 차단)"
        if (Test-FmFolioEnabled) { Write-FmOk "$($script:FmFolioRules -join '·') (Folio 서비스 셋의 나가는 연결 차단, 받는 포트 없음)" }
        if (Test-FmVoiceEnabled) {
            Write-FmOk "$($script:FmRuleVoiceTcp)·$($script:FmRuleVoiceUdp) (livekit-server.exe + TCP $($script:FmVoiceTcpPort)·UDP $($script:FmVoiceUdpPort))"
            Write-FmWarn "음성: 공유기에서 TCP $($script:FmVoiceTcpPort)·UDP $($script:FmVoiceUdpPort)도 이 PC로 넘겨 주세요(포트 포워딩). 같은 망 팀원은 없어도 됩니다."
        }
    }

    # ------------------------------------------------------------ 7
    Invoke-Step '7. 백업 준비' {
        if ((Get-FmValue $cfg.backup 'public_key') -and (Test-Path -LiteralPath $recovery)) {
            Write-FmOk '백업 키 쌍이 이미 있습니다(바꾸지 않음).'
        } elseif ((Test-Path -LiteralPath $recovery) -and $ctx.Mode -eq 'dryrun') {
            # dry-run은 백업 암호를 묻지 않고 실행 파일도 복사하지 않는다. 계획만 보인다(새 PC·다시 설치에서 dry-run이 멈췄다).
            Write-FmPlan "기존 recovery-key.age를 백업 암호로 열어 공개 키 가져오기: $recovery"
        } elseif (Test-Path -LiteralPath $recovery) {
            $info = Invoke-FmExe -Arguments @('backup-key-info', '--recovery', $recovery, '--passphrase-stdin') -StdinText $script:Password -AllowFailure
            if ($info.exit_code -ne 0) { throw '백업 암호가 recovery-key.age와 맞지 않습니다. 처음 정한 암호를 넣으세요.' }
            $cfg.backup['public_key'] = [string]$info.public_key
            Write-FmConfig $cfg
            $script:Changed = $true
            Write-FmOk '기존 recovery-key.age를 열어 공개 키를 가져왔습니다.'
        } else {
            $gen = Invoke-FmExe -Arguments @('backup-keygen', '--recovery-out', $recovery, '--passphrase-stdin') -StdinText $script:Password -Mutating
            if ($ctx.Mode -ne 'dryrun') {
                $cfg.backup['public_key'] = [string]$gen.public_key
                Write-FmConfig $cfg
            }
            $script:Changed = $true
            Write-FmOk "백업 키 쌍을 만들고 개인 키를 암호로 잠가 저장: $recovery"
            Write-FmWarn 'recovery-key.age를 USB 등에 한 부 더 보관하세요. 이 파일과 백업 암호가 둘 다 있어야 복구됩니다.'
        }
        Write-FmCloudReadme $cfg
    }

    # ------------------------------------------------------------ 8
    Invoke-Step '8. 시작과 검증' {
        if ($script:Changed) {
            foreach ($n in @('FolioMessengerBackup', 'FolioMessenger')) {
                $i = Get-FmServiceInfo $n
                if ($i -and $i.Status -eq 'Running') { Stop-FmService $n }
            }
        }
        Start-FmAllServices
        if ($ctx.Mode -eq 'dryrun') { Write-FmInfo '  dryrun: 검증을 건너뜁니다.'; return }
        Wait-FmUntil { (Invoke-FmTlsProbe -Address '127.0.0.1' -Port ([int]$cfg.server_port) -RootPems (Get-FmRootPems $cfg) -ExpectIp $cfg.public_ip -PublicTrust:($cfg.tls_mode -ne 'pinned')).Status -eq 200 } -TimeoutSec 60 -IntervalMs 2000 | Out-Null
        $script:results = Invoke-FmVerify -Config $cfg -Password $script:Password
    }

    # ------------------------------------------------------------ 9
    Invoke-Step '9. 연결 정보' {
        if ($ctx.Mode -eq 'dryrun') { Write-FmPlan "연결 정보 쓰기: $($P.Endpoint)"; return }
        $epChanged = Update-FmEndpointFile $cfg
        Write-FmOk "연결 정보: $($P.Endpoint)$(if ($epChanged) { ' (새로 만들었거나 바뀌었습니다)' } else { ' (그대로)' })"
        Show-FmRegisterHelp
        if (-not $epChanged) { Write-Host '  주소와 인증서가 그대로라 이미 등록했다면 다시 할 일은 없습니다.' }
    }

    $results = @($script:results)
    if ($results.Count) {
        Write-Host ''
        $text = Write-FmResults $results "점검 결과 ($(Get-Date -Format 'yyyy-MM-dd HH:mm'), 버전 $releaseVersion)"
        $report = @("Folio 메신저 설치 보고서", "설치 위치: $($ctx.InstallRoot)", "실행 방식: $($ctx.Mode)", '', $text, '', "자세한 기록: $($ctx.LogFile)") -join "`r`n"
        Write-FmTextFile -Path $P.Report -Content $report
        Write-Host "보고서: $($P.Report)"
        if (@($results | Where-Object { $_.Status -eq 'fail' }).Count) { $exitCode = 1 }
    }
    if ($ctx.Mode -eq 'dryrun') {
        Write-Host ''
        Write-Host "dryrun: 계획 $($ctx.Plan.Count)건. 이 PC는 바뀌지 않았습니다." -ForegroundColor Yellow
    }
    if ($exitCode -eq 0) { Write-Host ''; Write-Host '설치가 끝났습니다.' -ForegroundColor Green }
    else { Write-Host ''; Write-Host '실패 항목이 있습니다. "다음에 할 일"을 한 뒤 install.bat을 다시 실행하세요(다시 실행해도 안전합니다).' -ForegroundColor Red }
} catch {
    Write-FmErr ("$($script:CurrentStep) 단계에서 멈췄습니다: " + $_.Exception.Message)
    Write-FmLog ($_.ScriptStackTrace) 'DEBUG'
    Write-Host 'install.bat을 다시 실행하면 이어서 진행합니다.' -ForegroundColor Yellow
    $exitCode = 3
} finally {
    $script:Password = $null
    [GC]::Collect()
    Write-FmLog "=== 끝: 종료 코드 $exitCode"
}
exit $exitCode
