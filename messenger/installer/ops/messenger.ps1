# messenger.ps1 — Folio 메신저 서버 제어 (설계 12.3~12.9)
# messenger.bat이 관리자 권한을 얻은 뒤 부른다. 명령 없이 부르면 메뉴를 보인다.
#
# 명령: status | start | stop | restart | logs | verify | backup | restore | update | rollback | config | uninstall
# 선택 인자:
#   --yes                    Y/N 확인을 Y로(복구·되돌리기·제거의 낱말 확인은 대신하지 않는다)
#   --confirm <낱말>         낱말 확인(복구/RESTORE, 되돌리기/ROLLBACK, 제거/UNINSTALL)
#   logs --no-follow | --open
#   restore --date <날짜>
#   update <zip> [--sig <minisig>]
#   config show | config set 키=값 ...
#   uninstall --purge [--workspace <이름>]
# 종료 코드: 0 성공, 1 실패, 2 취소·잘못된 사용

# 인자는 PowerShell 매개변수 바인딩을 쓰지 않고 직접 읽는다(--yes, /purge 같은 글자를 그대로 받기 위해).
#   --root <폴더>        설치 폴더(기본: 이 스크립트의 위 폴더)
#   --non-interactive    묻지 않는다(기본값·인자만 쓴다)
$Command = $null
$InstallRoot = $null
$NonInteractive = $false
$Rest = @()
for ($ai = 0; $ai -lt $args.Count; $ai++) {
    $x = [string]$args[$ai]
    if ($x -eq '--root') { $ai++; $InstallRoot = [string]$args[$ai]; continue }
    if ($x -eq '--non-interactive' -or $x -eq '-NonInteractive') { $NonInteractive = $true; continue }
    if (-not $Command -and $x -notmatch '^(-|/)') { $Command = $x; continue }
    $Rest += $x
}

. (Join-Path $PSScriptRoot 'fm-core.ps1')
. (Join-Path $PSScriptRoot 'fm-spec.ps1')
. (Join-Path $PSScriptRoot 'fm-system.ps1')
. (Join-Path $PSScriptRoot 'fm-ops.ps1')
. (Join-Path $PSScriptRoot 'fm-checks.ps1')

Initialize-FmConsole
if (-not $InstallRoot) {
    # 보통은 C:\FolioMessenger\ops\messenger.ps1로 실행된다. 압축을 푼 폴더에서 실행했으면 설치된 곳을 쓴다.
    $InstallRoot = Split-Path -Parent $PSScriptRoot
    if (-not (Test-Path -LiteralPath (Join-Path $InstallRoot 'config\config.json')) -and (Test-Path -LiteralPath 'C:\FolioMessenger\config\config.json')) { $InstallRoot = 'C:\FolioMessenger' }
}
$ctx = New-FmContext -InstallRoot $InstallRoot -NonInteractive:([bool]$NonInteractive)
$P = $ctx.Paths
if ($ctx.Mode -ne 'dryrun' -and (Test-Path -LiteralPath $P.Root)) { New-Item -ItemType Directory -Path $P.Logs -Force | Out-Null }
Start-FmLog ("ops-$((Get-Date).ToString('yyyyMMdd')).log")
# 음성(LiveKit)은 bin\livekit-server.exe가 있을 때만 서비스 목록에 든다.
Set-FmVoiceEnabled (Test-Path -LiteralPath $P.LivekitExe)
# Folio 서버는 bin\postgrest.exe가 있거나 Folio 서비스가 등록돼 있으면 서비스 목록에 든다.
Sync-FmFolio | Out-Null

# ---------------------------------------------------------------- 인자

$script:Opt = @{ Yes = $false; Confirm = $null; NoFollow = $false; Open = $false; Date = $null; Sig = $null; Purge = $false; Workspace = $null; Source = $null; Positional = @() }
$restList = @($Rest | Where-Object { $null -ne $_ })
for ($i = 0; $i -lt $restList.Count; $i++) {
    $a = $restList[$i]
    switch -Regex ($a) {
        '^(--elevated|/elevated)$' { continue }
        '^(--yes|/y|-y)$' { $script:Opt.Yes = $true; continue }
        '^--confirm$' { $i++; $script:Opt.Confirm = $restList[$i]; continue }
        '^--no-follow$' { $script:Opt.NoFollow = $true; continue }
        '^--open$' { $script:Opt.Open = $true; continue }
        '^--date$' { $i++; $script:Opt.Date = $restList[$i]; continue }
        '^--sig$' { $i++; $script:Opt.Sig = $restList[$i]; continue }
        '^(--purge|/purge)$' { $script:Opt.Purge = $true; continue }
        '^--workspace$' { $i++; $script:Opt.Workspace = $restList[$i]; continue }
        '^--source$' { $i++; $script:Opt.Source = $restList[$i]; continue }
        default { $script:Opt.Positional += $a }
    }
}

function Get-ConfigOrFail {
    $c = Read-FmConfig
    if (-not $c) { throw "설정이 없습니다: $($P.ConfigJson). 먼저 install.bat을 실행하세요." }
    return $c
}

# ---------------------------------------------------------------- status

function Invoke-Status {
    $cfg = Get-ConfigOrFail
    Write-FmStep '상태'
    $allRunning = $true
    foreach ($n in $script:FmServiceNames) {
        $i = Get-FmServiceInfo $n
        if (-not $i) { Write-Host ("  {0,-22} 없음" -f $n) -ForegroundColor Red; $allRunning = $false; continue }
        $color = if ($i.Status -eq 'Running') { 'Green' } else { 'Red'; $allRunning = $false }
        if ($i.Status -ne 'Running') { $allRunning = $false }
        $up = ''
        if ($i.Started) { try { $span = (Get-Date) - [datetime]$i.Started; $up = ' · 가동 {0}일 {1}시간 {2}분' -f $span.Days, $span.Hours, $span.Minutes } catch { } }
        Write-Host ("  {0,-22} {1}{2}" -f $n, $i.Status, $up) -ForegroundColor $color
    }
    Write-Host "  버전: $(Get-FmInstalledVersion)"
    $rs = Get-FmRunStatus $cfg
    $d = Get-FmDataPaths $cfg.data_dir
    if ($rs) {
        Write-Host ("  연결 수: {0} (기록 {1})" -f (Get-FmValue $rs 'connections' '?'), (Get-FmValue $rs 'updated_at' '?'))
        Write-Host ("  DB: {0} · 파일: {1}" -f (Format-FmBytes ([double](Get-FmValue $rs 'db_bytes' 0))), (Format-FmBytes ([double](Get-FmValue $rs 'files_bytes' 0))))
    } else {
        $dbBytes = 0
        foreach ($f in @(Get-ChildItem -LiteralPath $d.Db -File -ErrorAction SilentlyContinue)) { $dbBytes += $f.Length }
        Write-Host "  DB: $(Format-FmBytes $dbBytes) (연결 수는 서버가 실행 중일 때 보입니다)"
    }
    Write-Host "  디스크 여유: $(Format-FmBytes (Get-FmFreeBytes $cfg.data_dir)) ($([System.IO.Path]::GetPathRoot($cfg.data_dir)))"
    $lb = Get-FmLastBackup $cfg
    if ($lb) { Write-Host ("  마지막 백업: {0} ({1})" -f (Get-FmValue $lb 'finished_at' '?'), $(if ([bool](Get-FmValue $lb 'ok' $false)) { '성공' } else { '실패: ' + (Get-FmValue $lb 'error' '') })) }
    else { Write-Host '  마지막 백업: 기록 없음' -ForegroundColor Yellow }
    $caddy = Get-FmServiceInfo 'FolioMessengerCaddy'
    if ($caddy -and $caddy.Status -eq 'Running') {
        $pr = Invoke-FmTlsProbe -Address '127.0.0.1' -Port ([int]$cfg.server_port) -RootPems (Get-FmRootPems $cfg) -ExpectIp $cfg.public_ip -PublicTrust:($cfg.tls_mode -ne 'pinned')
        if ($pr.NotAfter) { Write-Host "  인증서 만료: $($pr.NotAfter.ToString('yyyy-MM-dd HH:mm')) (Caddy가 자동 갱신)$(if ($pr.RootNotAfter) { ' · 루트 ' + $pr.RootNotAfter.ToString('yyyy-MM-dd') })" }
    }
    $ep = Read-FmJson $P.Endpoint
    if ($ep) { Write-Host "  등록할 주소: $(@($ep.urls) -join ', ') ($($P.Endpoint))" }
    else { Write-Host "  등록할 주소: https://$($cfg.public_ip):$($cfg.external_port) (endpoint.json 없음: install.bat을 다시 실행)" }
    if ($allRunning) { return 0 } else { return 1 }
}

# ---------------------------------------------------------------- start / stop / restart

function Invoke-Start { Write-FmStep '시작 (메신저 → Caddy → 백업)'; Start-FmAllServices; Write-FmOk '시작했습니다.'; return 0 }
function Invoke-Stop {
    Write-FmStep '중지 (백업 → 메신저 → Caddy)'
    Write-FmInfo '  접속자에게 재시작 알림을 보낸 뒤 멈춥니다. 팀원 앱은 다시 켜지면 스스로 붙습니다.'
    Stop-FmAllServices; Write-FmOk '멈췄습니다.'; return 0
}
function Invoke-Restart { Invoke-Stop | Out-Null; return (Invoke-Start) }

# ---------------------------------------------------------------- logs

function Invoke-Logs {
    if ($script:Opt.Open) {
        if ($ctx.Mode -eq 'real') { Start-Process -FilePath 'explorer.exe' -ArgumentList $P.Logs }
        Write-FmInfo "로그 폴더: $($P.Logs)"
        return 0
    }
    $file = Get-ChildItem -LiteralPath $P.LogsMessenger -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $file) { Write-FmWarn "메신저 로그가 아직 없습니다: $($P.LogsMessenger)"; return 0 }
    Write-FmInfo "로그: $($file.FullName) (대화 내용은 로그에 없습니다)"
    if ($script:Opt.NoFollow -or $ctx.NonInteractive) {
        # 화면으로 바로 보낸다. 파이프라인으로 내보내면 명령의 반환값(종료 코드)에 섞여 버려지고 아무것도 보이지 않았다
        Get-Content -LiteralPath $file.FullName -Tail 100 -Encoding UTF8 | Out-Host
    } else {
        Write-Host '  이어서 따라갑니다. 멈추려면 Ctrl+C.'
        Get-Content -LiteralPath $file.FullName -Tail 100 -Wait -Encoding UTF8 | Out-Host
    }
    return 0
}

# ---------------------------------------------------------------- verify

function Invoke-Verify {
    $cfg = Get-ConfigOrFail
    Write-FmStep '점검'
    $res = Invoke-FmVerify -Config $cfg -Extended
    $text = Write-FmResults $res "점검 결과 ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))"
    Write-FmTextFile -Path (Join-Path $P.Logs ("verify-$($ctx.Stamp).txt")) -Content $text
    if (@($res | Where-Object { $_.Status -eq 'fail' }).Count) { return 1 }
    return 0
}

# ---------------------------------------------------------------- backup

function Invoke-Backup {
    $cfg = Get-ConfigOrFail
    Write-FmStep '지금 백업'
    $svc = Get-FmServiceInfo 'FolioMessengerBackup'
    if ((-not $svc -or $svc.Status -ne 'Running') -and $ctx.Mode -ne 'test') { Write-FmErr '백업 서비스가 실행 중이 아닙니다. messenger.bat start 뒤 다시 하세요.'; return 1 }
    Write-FmInfo '  백업 서비스에 요청했습니다. 끝날 때까지 기다립니다(최대 30분).'
    $lb = Request-FmBackupNow -Config $cfg -TimeoutSec 1800
    if (-not $lb) { Write-FmErr '백업 서비스가 답하지 않았습니다. logs\backup을 보세요.'; return 1 }
    if ([bool](Get-FmValue $lb 'ok' $false)) {
        Write-FmOk ("백업 완료: {0} · DB {1} · 새 첨부 {2}개" -f (Get-FmValue $lb 'finished_at' ''), (Get-FmValue $lb 'db_snapshot' ''), (Get-FmValue $lb 'files_added' 0))
        Write-FmInfo "  클라우드 폴더: $(Get-FmCloudDir $cfg) (동기화 프로그램이 올립니다)"
        return 0
    }
    Write-FmErr ("백업 실패: " + (Get-FmValue $lb 'error' '')); return 1
}

# ---------------------------------------------------------------- restore (설계 12.6)

function Invoke-Restore {
    $cfg = Get-ConfigOrFail
    Write-FmStep '복구'
    $list = Invoke-FmExe -Arguments @('backup-list', '--config', $P.ConfigJson)
    $dates = @($list.dates)
    if (-not $dates.Count) { Write-FmErr "클라우드 폴더에 백업이 없습니다: $(Get-FmCloudDir $cfg)"; return 1 }
    $date = $script:Opt.Date
    if (-not $date) {
        Write-Host '  고를 수 있는 백업(최근 것부터):'
        $show = @($dates | Sort-Object -Descending | Select-Object -First 15)
        foreach ($x in $show) { Write-Host "    $x" }
        $date = Read-FmAnswer -Prompt '복구할 날짜' -Default $show[0] -Key 'date' -Validate { param($v) if ($dates -notcontains $v) { '목록에 있는 날짜를 넣어 주세요.' } }
    }
    if ($dates -notcontains $date) { Write-FmErr "그 날짜의 백업이 없습니다: $date"; return 2 }
    Write-FmWarn "복구하면 $date 백업 시점 뒤의 메시지는 없어집니다. 지금 데이터는 지우지 않고 옆으로 옮겨 둡니다."
    if (-not (Read-FmConfirmWord -Word '복구' -Alias 'RESTORE' -Given $script:Opt.Confirm)) { Write-FmInfo '취소했습니다.'; return 2 }
    $pw = Read-FmBackupPassword

    $d = Get-FmDataPaths $cfg.data_dir
    $old = "$($d.Root).old-$($ctx.Stamp)"
    $staging = "$($d.Root).restore-$($ctx.Stamp)"
    $folioOn = Test-FmFolioEnabled
    $oldPg = Join-Path $old 'folio\pg'
    $pgMoved = $false
    $folioDbDone = $null
    Stop-FmAllServices
    $moved = $false
    try {
        Write-FmInfo "  풀기 → manifest 해시 대조 → DB 무결성 검사 → 세션·티켓 비우기 → instance_epoch 새로"
        New-FmDirectory $staging
        # 풀어 낸 평문 DB가 상위 폴더(예: D:\)의 넓은 권한을 물려받지 않도록 먼저 SYSTEM·관리자만 남긴다.
        Set-FmAcl ([pscustomobject]@{ Path = $staging; Protected = $true; Kind = 'Dir'; Aces = @((New-FmAce $script:SidSystem 'Full'), (New-FmAce $script:SidAdmins 'Full')) })
        $r = Invoke-FmExe -Arguments @('restore', '--config', $P.ConfigJson, '--date', $date, '--target', $staging, '--caddy-data', $P.CaddyData, '--passphrase-stdin') -StdinText $pw -Mutating -TimeoutSec 7200
        $rh = ConvertTo-FmHashtable $r
        Write-FmOk ("풀기와 대조: 파일 {0}개, DB 무결성 통과, 사설 CA {1}개" -f (Get-FmValue $rh 'files' '?'), (Get-FmValue $rh 'caddy_files' '?'))
        # 복구한 CA는 caddy\data\pki\authorities\local에 놓였다. 아래 Set-FmAllAcls가 Caddy(물려받음)·백업(읽기) 권한을 다시 맞추고,
        # 서버 인증서는 지워졌으므로 Caddy가 시작하면서 복구한 CA로 새로 낸다.
        Invoke-FmChange "지금 데이터 옮기기: $($d.Root) → $old" { Move-Item -LiteralPath $d.Root -Destination $old } | Out-Null
        $moved = $true
        Invoke-FmChange "복구한 데이터 놓기: $staging → $($d.Root)" { Move-Item -LiteralPath $staging -Destination $d.Root } | Out-Null
        if ($folioOn) {
            # Folio DB 클러스터는 백업에 파일로 들지 않는다(덤프로 되살린다). 옮겨 둔 이전 데이터에서 클러스터 폴더를 다시 가져온다.
            if (Test-Path -LiteralPath $oldPg) {
                New-FmDirectory $d.Folio
                Invoke-FmChange "Folio DB 클러스터 되돌려 놓기: $oldPg → $($d.FolioPg)" { Move-Item -LiteralPath $oldPg -Destination $d.FolioPg } | Out-Null
                $pgMoved = $true
            }
            # 풀어 낸 Folio 설정(JWT 비밀, 티켓 키 등 평문)은 관리자만 읽는 state 폴더로 옮긴다. 지금 설정은 그대로 쓴다(DB 비밀번호가 지금 클러스터와 맞다).
            $restoredCfg = Join-Path $d.Folio 'config'
            if (Test-Path -LiteralPath $restoredCfg) {
                $keep = Join-Path $P.State "folio-restored-config-$($ctx.Stamp)"
                Invoke-FmChange "되살린 Folio 설정 보관: $keep" { Move-Item -LiteralPath $restoredCfg -Destination $keep } | Out-Null
                $rk = Join-Path $keep 'messenger-ticket.pem'
                if ((Test-Path -LiteralPath $rk) -and -not (Test-Path -LiteralPath $P.FolioTicketKey)) {
                    Invoke-FmChange "메신저 티켓 키를 백업에서 가져오기: $($P.FolioTicketKey)" { Copy-Item -LiteralPath $rk -Destination $P.FolioTicketKey } | Out-Null
                }
            }
        }
        foreach ($dir in (Get-FmDataSubdirs $cfg.data_dir)) { New-FmDirectory $dir }
        Set-FmAllAcls $cfg
        $dump = Join-Path $d.Folio 'folio.dump'
        if ($folioOn -and (Test-Path -LiteralPath $dump)) {
            # 빈 새 DB → 부트스트랩(역할) → pg_restore → 이름 바꾸기. 이전 DB는 folio_before_<시각>으로 남는다.
            Write-FmInfo '  Folio DB 되살리기: 새 DB → 부트스트랩 → pg_restore → 바꿔 넣기(이전 DB는 남긴다)'
            Start-FmFolioDb
            $fr = Invoke-FmExe -Arguments @('folio-restore-db', '--admin-url-file', $P.FolioAdminUrl, '--pg-bin', $P.PgBin, '--dump', $dump, '--bootstrap', $P.FolioBootstrap, '--db', $script:FmFolioDb) -Mutating -TimeoutSec 7200
            $folioDbDone = [string](Get-FmValue (ConvertTo-FmHashtable $fr) 'previous' '')
            Invoke-FmChange "평문 DB 덤프 지우기: $dump" { Remove-Item -LiteralPath $dump -Force } | Out-Null
            Write-FmOk ("Folio DB를 되살렸습니다(계정 {0}명){1}" -f (Get-FmValue $fr 'profiles' '?'), $(if ($folioDbDone) { ", 이전 DB: $folioDbDone" } else { '' }))
            # 백업 뒤 업데이트로 생긴 마이그레이션이 있으면 맞춘다.
            Invoke-FmFolioMigrate | Out-Null
        } elseif ($folioOn) {
            Write-FmWarn '이 백업에는 Folio 서버가 들어 있지 않습니다. Folio DB와 첨부는 지금 것을 그대로 둡니다.'
        }
        Start-FmAllServices
    } catch {
        Write-FmErr ("복구 실패: " + $_.Exception.Message)
        if ($moved -and (Test-Path -LiteralPath $old)) {
            # 되돌린다: 복구한 데이터를 옆으로 치우고 옮겨 둔 데이터를 제자리에 둔다(Folio DB 클러스터 폴더도).
            try {
                Stop-FmAllServices
                if ($pgMoved -and (Test-Path -LiteralPath $d.FolioPg)) { Move-Item -LiteralPath $d.FolioPg -Destination $oldPg }
                if (Test-Path -LiteralPath $d.Root) { Move-Item -LiteralPath $d.Root -Destination "$($d.Root).failed-$($ctx.Stamp)" }
                Move-Item -LiteralPath $old -Destination $d.Root
                Write-FmWarn "데이터를 복구 전으로 되돌렸습니다. 실패한 복구본: $($d.Root).failed-$($ctx.Stamp)"
                if ($folioDbDone -ne $null) { Write-FmWarn "Folio DB는 되살린 상태입니다. 복구 전 DB: $folioDbDone (관리자에게 알리세요)" }
            } catch { Write-FmWarn "자동으로 되돌리지 못했습니다: $($_.Exception.Message). 옮겨 둔 데이터: $old" }
        } elseif ($moved) { Write-FmWarn "옮겨 둔 데이터: $old" }
        if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue }
        try { Start-FmAllServices } catch { }
        return 1
    } finally { $pw = $null }
    Write-FmOk "복구했습니다. 이전 데이터: $old"
    Write-FmInfo '  팀원 앱은 다시 붙으면서 전체를 다시 맞춥니다.'
    $res = Invoke-FmVerify -Config $cfg -SkipBackupRun
    Write-FmResults $res '복구 뒤 점검' | Out-Null
    if (@($res | Where-Object { $_.Status -eq 'fail' }).Count) { return 1 }
    return 0
}

# ---------------------------------------------------------------- Folio 데이터 가져오기 (folio-server-design 6.2)

function Invoke-FolioImport {
    # 개발 PC에서 만든 이전 묶음(클라우드 데이터, 오너 백업 공개 키로 암호화)을 새로 설치한 빈 Folio 서버에 넣는다.
    # 순서: 묶음 확인 → 확인 낱말 → 백업 암호 → FolioServer·PostgREST 멈춤 → folio-import(풀기·해시·되살리기·첨부·점검)
    #       → 마이그레이션 → 권한 → 모두 시작 → 점검. 이미 계정이나 첨부가 있으면 아무것도 바꾸지 않고 멈춘다.
    $cfg = Get-ConfigOrFail
    Write-FmStep 'Folio 데이터 가져오기'
    if (-not (Test-FmFolioEnabled)) { Write-FmErr 'Folio 서버가 설치되어 있지 않습니다. 먼저 Folio 서버가 든 릴리스로 설치·업데이트하세요.'; return 2 }
    $bundleOk = { param($v) if (-not (Test-Path -LiteralPath (Join-Path $v 'manifest.json.age'))) { '이전 묶음 폴더가 아닙니다(manifest.json.age가 없습니다).' } }
    $bundle = $script:Opt.Source
    if (-not $bundle -and @($script:Opt.Positional).Count) { $bundle = [string]$script:Opt.Positional[0] }
    if (-not $bundle) { $bundle = Read-FmAnswer -Prompt '이전 묶음 폴더 경로' -Key 'folio_bundle' -Validate $bundleOk }
    $bad = & $bundleOk $bundle
    if ($bad) { Write-FmErr $bad; return 2 }
    $recovery = Join-Path (Get-FmCloudDir $cfg) 'recovery-key.age'
    if (-not (Test-Path -LiteralPath $recovery)) { Write-FmErr "복구 키 파일이 없습니다: $recovery"; return 2 }
    Write-FmWarn '빈 Folio 서버에만 넣습니다. 이미 계정이나 첨부가 있으면 아무것도 바꾸지 않고 멈춥니다.'
    Write-FmInfo '  가져오는 동안 Folio 앱 접속이 잠시 끊깁니다(메신저는 계속 됩니다).'
    if (-not (Read-FmConfirmWord -Word '가져오기' -Alias 'IMPORT' -Given $script:Opt.Confirm)) { Write-FmInfo '취소했습니다.'; return 2 }
    $pw = Read-FmBackupPassword
    $d = Get-FmDataPaths $cfg.data_dir
    $work = Join-Path $P.State "folio-import-$($ctx.Stamp)"
    $imported = $false
    # 단계별 걸린 시간(다운타임 추정용, 설계 6.3의 5번)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $lap = { param($what) Write-FmInfo ("  ({0}: {1}초)" -f $what, [int]$sw.Elapsed.TotalSeconds); $sw.Restart() }
    try {
        Stop-FmService $script:FmFolioService
        Stop-FmService $script:FmFolioRestService
        Start-FmFolioDb
        & $lap '서비스 멈춤'
        New-FmDirectory $work
        # 풀어 낸 평문(덤프, 첨부)은 SYSTEM·관리자만 읽는다
        Set-FmAcl ([pscustomobject]@{ Path = $work; Protected = $true; Kind = 'Dir'; Aces = @((New-FmAce $script:SidSystem 'Full'), (New-FmAce $script:SidAdmins 'Full')) })
        Write-FmInfo '  묶음 풀기 → 해시 대조 → 새 DB에 되살리기 → 첨부 넣기 → 행 수·첨부·구조·권한 점검'
        $r = Invoke-FmExe -Arguments @('folio-import', '--bundle', $bundle, '--recovery', $recovery, '--passphrase-stdin', '--admin-url-file', $P.FolioAdminUrl,
            '--pg-bin', $P.PgBin, '--bootstrap', $P.FolioBootstrap, '--storage-dir', $d.FolioStorage, '--work', $work, '--db', $script:FmFolioDb) -StdinText $pw -Mutating -AllowFailure -TimeoutSec 7200
        $rh = ConvertTo-FmHashtable $r
        & $lap '풀기·되살리기·점검'
        if ([int](Get-FmValue $rh 'exit_code' 0) -eq 5) {
            $imported = $true
            foreach ($p in @(Get-FmValue $rh 'problems' @()) | Select-Object -First 10) { Write-FmErr "  $p" }
            throw '넣은 데이터가 묶음과 맞지 않습니다.'
        }
        if ([int](Get-FmValue $rh 'exit_code' 0) -ne 0) { throw ("가져오지 못했습니다: " + (Protect-FmText ([string](Get-FmValue $rh 'error' '')))) }
        $imported = $true
        Write-FmOk ("가져왔습니다: 표 {0}개, 행 {1}개, 첨부 {2}개(원본 {3})" -f (Get-FmValue $rh 'tables' '?'), (Get-FmValue $rh 'rows' '?'), (Get-FmValue $rh 'files' '?'), (Get-FmValue $rh 'source_host' '?'))
        # 이 릴리스에 묶음보다 새 마이그레이션이 있으면 맞춘다
        Invoke-FmFolioMigrate | Out-Null
        & $lap '마이그레이션'
        Set-FmAllAcls $cfg
        & $lap '폴더 권한'
        Start-FmAllServices
        & $lap '서비스 시작'
    } catch {
        Write-FmErr ("Folio 데이터 가져오기 실패: " + $_.Exception.Message)
        if ($imported) { Write-FmWarn 'DB에는 넣었지만 점검을 통과하지 못했습니다. 관리자에게 알리고, 다시 하려면 Folio 서버를 지우고 새로 설치하세요.' }
        else { Write-FmInfo '  DB와 첨부는 바꾸지 않았습니다.' }
        try { Start-FmAllServices } catch { }
        return 1
    } finally {
        $pw = $null
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    }
    $sw.Restart()
    $res = Invoke-FmVerify -Config $cfg -SkipBackupRun
    & $lap '점검'
    Write-FmResults $res '가져온 뒤 점검' | Out-Null
    if (@($res | Where-Object { $_.Status -eq 'fail' }).Count) { return 1 }
    Write-FmInfo '  다음: Folio 앱 0.8.0으로 로그인·화면을 확인하세요(설계 6.3의 6번).'
    return 0
}

# ---------------------------------------------------------------- update (설계 12.8)

function Get-LatestReleaseAssets($Cfg) {
    $repo = Get-FmValue $Cfg 'release_repo' 'FREVIQ-Studio/PlanningTool'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $rels = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases?per_page=50" -Headers @{ 'User-Agent' = 'folio-messenger-ops' } -UseBasicParsing
    $best = $null
    foreach ($r in @($rels)) {
        if ($r.tag_name -notlike 'messenger-v*' -or $r.draft) { continue }
        if (-not $best -or (Compare-FmVersion ($r.tag_name -replace '^messenger-v', '') ($best.tag_name -replace '^messenger-v', '')) -gt 0) { $best = $r }
    }
    if (-not $best) { throw "messenger-v* 릴리스를 찾지 못했습니다($repo)." }
    $zip = $best.assets | Where-Object { $_.name -like 'folio-messenger-server-*-win-x64.zip' } | Select-Object -First 1
    $sig = $best.assets | Where-Object { $_.name -eq "$($zip.name).minisig" } | Select-Object -First 1
    if (-not $zip -or -not $sig) { throw "릴리스 $($best.tag_name)에 zip 또는 서명 파일이 없습니다." }
    return [pscustomobject]@{ Version = ($best.tag_name -replace '^messenger-v', ''); Zip = $zip; Sig = $sig }
}

function Invoke-Update {
    $cfg = Get-ConfigOrFail
    Write-FmStep '업데이트'
    $current = Get-FmInstalledVersion
    $zip = @($script:Opt.Positional) | Select-Object -First 1
    $sig = $script:Opt.Sig
    $work = Join-Path $P.State "update-$($ctx.Stamp)"
    New-FmDirectory $work
    if (-not $zip) {
        Write-FmInfo '  messenger-v* 릴리스를 찾습니다.'
        try { $a = Get-LatestReleaseAssets $cfg } catch { Write-FmErr ($_.Exception.Message + ' 받은 파일로 하려면: messenger.bat update <zip 경로>'); return 1 }
        if ($current -and (Compare-FmVersion $a.Version $current) -le 0) { Write-FmOk "이미 최신입니다($current)."; return 0 }
        $zip = Join-Path $work $a.Zip.name; $sig = Join-Path $work $a.Sig.name
        Invoke-WebRequest -Uri $a.Zip.browser_download_url -OutFile $zip -UseBasicParsing
        Invoke-WebRequest -Uri $a.Sig.browser_download_url -OutFile $sig -UseBasicParsing
    }
    $zip = Resolve-FmFullPath $zip
    if (-not $sig) { $sig = "$zip.minisig" }
    if (-not (Test-Path -LiteralPath $zip) -or -not (Test-Path -LiteralPath $sig)) { Write-FmErr "zip 또는 서명 파일이 없습니다: $zip / $sig"; return 2 }

    # 1. 서명 검증: 지금 설치된 실행 파일로
    $v = Invoke-FmExe -Arguments @('verify-release', '--zip', $zip, '--sig', $sig) -AllowFailure
    if ($v.exit_code -ne 0 -or -not [bool]$v.ok) { Write-FmErr '서명이 맞지 않습니다. 공식 릴리스에서 받은 파일인지 확인하세요.'; return 1 }
    Write-FmOk '서명 검증(설치된 folio-messenger.exe verify-release)'
    $src = Join-Path $work 'release'
    Invoke-FmChange "풀기: $src" { Expand-Archive -LiteralPath $zip -DestinationPath $src -Force } | Out-Null
    $inner = Get-ChildItem -LiteralPath $src -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'bin\versions.json') } | Select-Object -First 1
    if (-not (Test-Path -LiteralPath (Join-Path $src 'bin\versions.json')) -and $inner) { $src = $inner.FullName }
    $bad = @(Test-FmReleaseHashes $src)
    if ($bad.Count) { Write-FmErr "풀어 낸 파일의 해시가 맞지 않습니다: $($bad -join ', ')"; return 1 }
    $newVersion = Get-FmReleaseVersion $src
    Write-Host "  지금 버전: $current → 새 버전: $newVersion"
    Write-Host '  수십 초 동안 끊깁니다. 실패하면 스스로 이전 버전으로 되돌립니다.'
    if (-not (Read-FmYes '업데이트할까요?' -AssumeYes:$script:Opt.Yes)) { Write-FmInfo '취소했습니다.'; return 2 }

    # 2~7은 새 배포물의 스크립트로 한다(운영 스크립트 자신도 바뀔 수 있다).
    $newScript = Join-Path $src 'ops\messenger.ps1'
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $newScript, 'update-apply', '--root', $ctx.InstallRoot, '--source', $src)
    if ($ctx.NonInteractive) { $argList += '--non-interactive' }
    $r = Invoke-FmProcess -FilePath (Join-Path $PSHOME 'powershell.exe') -Arguments $argList -TimeoutSec 3600
    Write-Host $r.StdOut
    if ($r.StdErr) { Write-Host $r.StdErr -ForegroundColor Red }
    Invoke-FmChange "임시 폴더 지우기: $work" { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue } | Out-Null
    return $r.ExitCode
}

function Invoke-UpdateApply {
    # 새 배포물의 스크립트가 실행한다. 이 함수가 바뀌면 다음 업데이트부터 적용된다.
    $cfg = Get-ConfigOrFail
    $src = Resolve-FmFullPath $script:Opt.Source
    $d = Get-FmDataPaths $cfg.data_dir
    $from = Get-FmInstalledVersion
    $to = Get-FmReleaseVersion $src
    $schemaBefore = $null
    try { $schemaBefore = (Invoke-FmExe -Arguments @('version')).schema } catch { }

    # 2. 멈춘다(종료 때 WAL을 비운다)
    Write-FmStep "업데이트 적용: $from → $to"
    Stop-FmAllServices
    # 3. DB 사본(멈춘 상태의 파일 복사)
    $snap = Join-Path $d.Update $ctx.Stamp
    New-FmDirectory $snap
    foreach ($suffix in @('', '-wal', '-shm')) {
        $f = $d.DbFile + $suffix
        if (Test-Path -LiteralPath $f) { Invoke-FmChange "DB 사본: $f" { Copy-Item -LiteralPath $f -Destination $snap -Force } | Out-Null }
    }
    Write-FmOk "DB 사본: $snap"
    # 3b. Folio DB 사본(pg_dump -Fc). 마이그레이션이 실패하거나 점검이 실패하면 이 사본으로 되돌린다.
    $folioSnap = $null
    if (Test-FmFolioEnabled) {
        Start-FmFolioDb
        $folioSnap = Join-Path $snap 'folio.dump'
        Invoke-FmExe -Arguments @('folio-dump-db', '--admin-url-file', $P.FolioAdminUrl, '--pg-bin', $P.PgBin, '--out', $folioSnap, '--db', $script:FmFolioDb) -Mutating -TimeoutSec 3600 | Out-Null
        Stop-FmService $script:FmFolioPgService
        Write-FmOk "Folio DB 사본: $folioSnap"
    }
    # 4. 이전 버전 보관 후 바꾸기
    Save-FmPreviousVersion
    Copy-FmRelease -SourceDir $src -TargetRoot $ctx.InstallRoot
    Unblock-FmTree $ctx.InstallRoot
    $defaults = Get-FmDefaults $ctx.InstallRoot
    $cfg['ticket'] = [ordered]@{ aud = $defaults.ticket_aud; public_keys = @($defaults.ticket_public_keys) }
    # 새 배포물에 LiveKit이 들어왔으면 음성 서비스·설정·규칙을 더한다(빠졌으면 지운다). Folio는 새로 들어왔을 때 켠다(빠져도 지우지 않는다).
    Sync-FmVoice | Out-Null
    Sync-FmFolio | Out-Null
    Initialize-FmFolders $cfg
    Write-FmConfig $cfg
    Update-FmVoiceFiles $cfg | Out-Null
    Update-FmFolioFiles $cfg | Out-Null
    Install-FmAllServices $cfg
    Update-FmCaddyfile $cfg | Out-Null
    Set-FmAllFirewallRules $cfg
    Set-FmAllAcls $cfg
    $schemaAfter = $null
    try { $schemaAfter = (Invoke-FmExe -Arguments @('version')).schema } catch { }
    $state = [ordered]@{
        from_version = $from; to_version = $to; at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        db_snapshot_dir = $snap; schema_before = $schemaBefore; schema_after = $schemaAfter
        # Folio: 마이그레이션을 시작하면 true(실패해도 일부가 들어갔을 수 있다). 끝나고 새로 넣은 것이 없으면 false.
        folio_snapshot = $folioSnap; folio_migrated = $false
    }
    Write-FmJson $P.UpdateState $state
    # 5. Folio DB 마이그레이션 → 시작(메신저 스키마 마이그레이션은 서버가 시작하며 한다) 6. 검증
    $ok = $true
    try {
        if (Test-FmFolioEnabled) {
            Initialize-FmFolioCluster $cfg | Out-Null
            Set-FmAllAcls $cfg
            Start-FmFolioDb
            $state.folio_migrated = [bool]$folioSnap
            Write-FmJson $P.UpdateState $state
            $m = Invoke-FmFolioMigrate
            $state.folio_migrated = ($folioSnap -and @(Get-FmValue $m 'applied' @()).Count -gt 0)
            Write-FmJson $P.UpdateState $state
            Set-FmAllAcls $cfg
        }
        Start-FmAllServices
        Wait-FmUntil { (Invoke-FmTlsProbe -Address '127.0.0.1' -Port ([int]$cfg.server_port) -RootPems (Get-FmRootPems $cfg) -ExpectIp $cfg.public_ip -PublicTrust:($cfg.tls_mode -ne 'pinned')).Status -eq 200 } -TimeoutSec 90 -IntervalMs 2000 | Out-Null
        $res = Invoke-FmVerify -Config $cfg -SkipBackupRun
        Write-FmResults $res '업데이트 뒤 점검' | Out-Null
        if (@($res | Where-Object { $_.Status -eq 'fail' }).Count) { $ok = $false }
    } catch { Write-FmErr $_.Exception.Message; $ok = $false }
    if ($ok) { Write-FmOk "업데이트했습니다: $to. 문제가 보이면 messenger.bat rollback."; return 0 }
    # 7. 자동 되돌리기
    Write-FmErr '업데이트 뒤 점검이 실패했습니다. 이전 버전으로 되돌립니다.'
    Invoke-RollbackCore -State $state -RestoreDb $true
    return 1
}

function Save-FmPreviousVersion {
    $prev = $P.BinPrevious
    if (Test-Path -LiteralPath $prev) { Invoke-FmChange "이전 보관 비우기: $prev" { Remove-Item -LiteralPath $prev -Recurse -Force } | Out-Null }
    New-FmDirectory $prev
    Invoke-FmChange "지금 버전 보관: $prev" {
        foreach ($f in @(Get-ChildItem -LiteralPath $P.Bin -File)) { Copy-Item -LiteralPath $f.FullName -Destination $prev -Force }
        Copy-Item -LiteralPath $P.Ops -Destination (Join-Path $prev 'ops') -Recurse -Force
        foreach ($f in @($P.MessengerBat, $P.InstallBat, (Join-Path $P.Root 'defaults.json'))) { if (Test-Path -LiteralPath $f) { Copy-Item -LiteralPath $f -Destination $prev -Force } }
        # Folio 부트스트랩·마이그레이션 파일(되돌릴 때 새 마이그레이션 파일이 남지 않게 통째로 보관한다)
        if (Test-Path -LiteralPath $P.Folio) { Copy-Item -LiteralPath $P.Folio -Destination (Join-Path $prev 'folio') -Recurse -Force }
    } | Out-Null
}

function Invoke-RollbackCore {
    param($State, [bool] $RestoreDb)
    $cfg = Get-ConfigOrFail
    $d = Get-FmDataPaths $cfg.data_dir
    $prev = $P.BinPrevious
    if (-not (Test-Path -LiteralPath (Join-Path $prev 'folio-messenger.exe'))) { throw "이전 버전이 없습니다: $prev" }
    Stop-FmAllServices
    if ($RestoreDb) {
        $snap = $State.db_snapshot_dir
        if (-not (Test-Path -LiteralPath (Join-Path $snap 'messenger.db'))) { throw "DB 사본이 없습니다: $snap" }
        Invoke-FmChange 'DB 되돌리기(WAL·SHM 삭제 → 사본 복사)' {
            foreach ($suffix in @('-wal', '-shm')) { $f = $d.DbFile + $suffix; if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force } }
            foreach ($suffix in @('', '-wal', '-shm')) {
                $f = Join-Path $snap ('messenger.db' + $suffix)
                if (Test-Path -LiteralPath $f) { Copy-Item -LiteralPath $f -Destination ($d.DbFile + $suffix) -Force }
            }
        } | Out-Null
        Write-FmOk "DB를 업데이트 직전 사본으로 되돌림: $snap"
    }
    if (Test-FmFolioEnabled) { Stop-FmService $script:FmFolioPgService }
    Invoke-FmChange "이전 실행 파일·스크립트로 바꾸기" {
        foreach ($f in @(Get-ChildItem -LiteralPath $prev -File)) {
            $dest = if ($f.Name -like '*.bat' -or $f.Name -eq 'defaults.json') { $P.Root } else { $P.Bin }
            Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
        }
        if (Test-Path -LiteralPath (Join-Path $prev 'ops')) {
            Get-ChildItem -LiteralPath (Join-Path $prev 'ops') -File -Recurse | ForEach-Object {
                $rel = $_.FullName.Substring((Join-Path $prev 'ops').Length).TrimStart('\')
                $to = Join-Path $P.Ops $rel
                New-Item -ItemType Directory -Path (Split-Path -Parent $to) -Force | Out-Null
                Copy-Item -LiteralPath $_.FullName -Destination $to -Force
            }
        }
        $prevFolio = Join-Path $prev 'folio'
        if (Test-Path -LiteralPath $prevFolio) {
            if (Test-Path -LiteralPath $P.Folio) { Remove-Item -LiteralPath $P.Folio -Recurse -Force }
            Copy-Item -LiteralPath $prevFolio -Destination $P.Folio -Recurse -Force
        }
    } | Out-Null
    Sync-FmVoice | Out-Null
    Sync-FmFolio | Out-Null
    Write-FmConfig $cfg
    Update-FmVoiceFiles $cfg | Out-Null
    Update-FmFolioFiles $cfg | Out-Null
    Install-FmAllServices $cfg
    Update-FmCaddyfile $cfg | Out-Null
    Set-FmAllAcls $cfg
    # Folio DB: 업데이트에서 마이그레이션을 시작했으면 업데이트 직전 사본으로 되살린다(이전 DB는 folio_before_<시각>으로 남는다).
    $fsnap = [string](Get-FmValue $State 'folio_snapshot' '')
    if ((Test-FmFolioEnabled) -and [bool](Get-FmValue $State 'folio_migrated' $false) -and $fsnap) {
        if (-not (Test-Path -LiteralPath $fsnap)) { throw "Folio DB 사본이 없습니다: $fsnap" }
        Start-FmFolioDb
        $fr = Invoke-FmExe -Arguments @('folio-restore-db', '--admin-url-file', $P.FolioAdminUrl, '--pg-bin', $P.PgBin, '--dump', $fsnap, '--bootstrap', $P.FolioBootstrap, '--db', $script:FmFolioDb) -Mutating -TimeoutSec 7200
        Write-FmOk "Folio DB를 업데이트 직전 사본으로 되돌림: $fsnap (되돌리기 전 DB: $([string](Get-FmValue (ConvertTo-FmHashtable $fr) 'previous' '')))"
    }
    Start-FmAllServices
    if (Test-Path -LiteralPath $P.UpdateState) { Invoke-FmChange '업데이트 기록 지우기' { Remove-Item -LiteralPath $P.UpdateState -Force } | Out-Null }
    Write-FmOk "이전 버전으로 되돌렸습니다: $(Get-FmInstalledVersion)"
}

function Invoke-Rollback {
    $cfg = Get-ConfigOrFail
    Write-FmStep '되돌리기'
    $state = Read-FmJson $P.UpdateState
    if (-not $state -or -not (Test-Path -LiteralPath (Join-Path $P.BinPrevious 'folio-messenger.exe'))) { Write-FmErr '되돌릴 업데이트 기록이 없습니다.'; return 2 }
    $snapDb = Join-Path $state.db_snapshot_dir 'messenger.db'
    $info = Invoke-FmExe -Arguments @('rollback-info', '--config', $P.ConfigJson, '--snapshot', $snapDb) -AllowFailure
    $infoH = ConvertTo-FmHashtable $info
    $schemaChanged = [bool](Get-FmValue $infoH 'schema_changed' ($state.schema_before -ne $state.schema_after))
    Write-Host "  지금 $($state.to_version) → 이전 $($state.from_version) (업데이트 시각 $($state.at))"
    if ($schemaChanged) {
        $n = Get-FmValue $infoH 'messages_since' '?'
        Write-FmWarn "스키마가 바뀐 업데이트라 DB도 업데이트 직전으로 돌아갑니다. 업데이트 뒤에 쓴 메시지 $n 건이 사라집니다."
    } else {
        Write-FmInfo '  스키마가 그대로라 실행 파일만 되돌립니다. 메시지는 잃지 않습니다.'
    }
    if ([bool](Get-FmValue $state 'folio_migrated' $false)) {
        Write-FmWarn 'Folio DB 마이그레이션이 있었던 업데이트라 Folio DB도 업데이트 직전으로 돌아갑니다. 업데이트 뒤 Folio에서 바뀐 내용(문서·첨부 기록)이 사라집니다.'
    }
    if (-not (Read-FmConfirmWord -Word '되돌리기' -Alias 'ROLLBACK' -Given $script:Opt.Confirm)) { Write-FmInfo '취소했습니다.'; return 2 }
    Invoke-RollbackCore -State $state -RestoreDb $schemaChanged
    $res = Invoke-FmVerify -Config $cfg -SkipBackupRun
    Write-FmResults $res '되돌린 뒤 점검' | Out-Null
    if (@($res | Where-Object { $_.Status -eq 'fail' }).Count) { return 1 }
    return 0
}

# ---------------------------------------------------------------- config

$script:EditableKeys = [ordered]@{
    public_ip      = '공인 IP 주소'
    external_port  = '외부 포트'
    server_port    = '서버 PC 쪽 포트'
    lan_ip         = '같은 망용 내부 주소(없으면 -)'
    cloud_dir      = '클라우드 백업 폴더'
    storage_max_gb = '첨부 전체 상한(GB)'
    reverify_hours = '재확인 기한(사람, 2~4시간)'
}

function Test-ConfigValue([string] $Key, [string] $Value, $Cfg) {
    switch ($Key) {
        'public_ip' { return (Test-FmPublicIPText $Value) }
        'external_port' { return (Test-FmPortText $Value) }
        'server_port' {
            $e = Test-FmPortText $Value; if ($e) { return $e }
            $busy = @(Get-FmPortConflict ([int]$Value) @($P.CaddyExe, $P.Exe))
            if ($busy.Count) { return "포트 $Value 는 다른 프로그램($(($busy | ForEach-Object { $_.Name }) -join ', '))이 씁니다. 그 프로그램은 건드리지 않습니다." }
            return $null
        }
        'lan_ip' { if ($Value -eq '-' -or $Value -eq '') { return $null }; $e = Test-FmIPv4Text $Value; if ($e) { return $e }; if (-not (Test-FmPrivateIPv4 $Value)) { return '내부(사설) 주소를 넣어 주세요.' }; return $null }
        'cloud_dir' {
            $e = Test-FmDirText $Value; if ($e) { return $e }
            if ($ctx.Mode -ne 'test' -and (Test-FmStreamDrivePath $Value)) { return 'Google Drive 스트리밍 드라이브는 백업 서비스가 보지 못합니다. 미러링 폴더를 고르세요.' }
            if (-not (Test-Path -LiteralPath $Value -PathType Container)) { return '폴더가 없습니다.' }
            return $null
        }
        'storage_max_gb' { $n = 0; if (-not [int]::TryParse($Value, [ref]$n) -or $n -lt 1) { return '1 이상의 숫자' }; return $null }
        'reverify_hours' { $n = 0; if (-not [int]::TryParse($Value, [ref]$n) -or $n -lt 2 -or $n -gt 4) { return '2~4 사이(설계 결정)' }; return $null }
    }
    return "바꿀 수 없는 값입니다: $Key"
}

function Get-ConfigValue($Cfg, [string] $Key) {
    if ($Key -eq 'storage_max_gb') { return [string](Get-FmValue $Cfg.limits $Key '') }
    return [string](Get-FmValue $Cfg $Key '')
}

function Set-ConfigValue($Cfg, [string] $Key, [string] $Value) {
    switch ($Key) {
        { $_ -in @('external_port', 'server_port', 'reverify_hours') } { $Cfg[$Key] = [int]$Value; return }
        'storage_max_gb' { $Cfg.limits[$Key] = [int]$Value; return }
        'lan_ip' { $Cfg[$Key] = $(if ($Value -eq '-' -or $Value -eq '') { $null } else { $Value }); return }
        'cloud_dir' { $Cfg[$Key] = (Resolve-FmFullPath $Value); return }
        default { $Cfg[$Key] = $Value }
    }
}

function Invoke-Config {
    $cfg = Get-ConfigOrFail
    $sub = @($script:Opt.Positional) | Select-Object -First 1
    if ($sub -eq 'show') {
        Write-FmStep '지금 설정(비밀 제외)'
        Write-Host (ConvertTo-FmJsonText (Get-FmConfigForDisplay $cfg))
        Write-Host "  프록시 비밀: $($P.ProxySecret) (내용은 보이지 않습니다)"
        return 0
    }
    Write-FmStep '설정 변경'
    $changes = [ordered]@{}
    if ($sub -eq 'set') {
        foreach ($kv in @($script:Opt.Positional | Select-Object -Skip 1)) {
            if ($kv -notmatch '^([a-z_]+)=(.*)$') { Write-FmErr "키=값 형식이 아닙니다: $kv"; return 2 }
            $k = $Matches[1]; $v = $Matches[2]
            $e = Test-ConfigValue $k $v $cfg
            if ($e) { Write-FmErr "$k : $e"; return 2 }
            $changes[$k] = $v
        }
    } else {
        Write-Host '  Enter를 누르면 그대로 둡니다.'
        foreach ($k in $script:EditableKeys.Keys) {
            $cur = Get-ConfigValue $cfg $k
            $v = Read-FmAnswer -Prompt "$($script:EditableKeys[$k])" -Default $(if ($cur) { $cur } else { '-' }) -Key $k -Validate ([scriptblock]::Create("param(`$v) Test-ConfigValue '$k' `$v `$null"))
            if ($v -ne $(if ($cur) { $cur } else { '-' })) { $changes[$k] = $v }
        }
    }
    if (-not $changes.Count) { Write-FmInfo '바뀐 값이 없습니다.'; return 0 }
    Write-Host '  바뀔 값:'
    foreach ($k in $changes.Keys) { Write-Host "    $k : $(Get-ConfigValue $cfg $k) → $($changes[$k])" }
    if (-not (Read-FmYes '바꿀까요?' -AssumeYes:$script:Opt.Yes)) { Write-FmInfo '취소했습니다.'; return 2 }

    $oldCloud = Get-FmCloudDir $cfg
    foreach ($k in $changes.Keys) { Set-ConfigValue $cfg $k $changes[$k] }
    Write-FmConfig $cfg
    if ($changes.Contains('cloud_dir')) {
        $newCloud = Get-FmCloudDir $cfg
        New-FmDirectory $newCloud
        $rk = Join-Path $oldCloud 'recovery-key.age'
        $rkNew = Join-Path $newCloud 'recovery-key.age'
        if ((Test-Path -LiteralPath $rk) -and -not (Test-Path -LiteralPath $rkNew)) { Invoke-FmChange "recovery-key.age 복사: $rkNew" { Copy-Item -LiteralPath $rk -Destination $rkNew } | Out-Null }
        Write-FmCloudReadme $cfg
        Write-FmWarn "예전 백업은 $oldCloud 에 그대로 있습니다. 새 폴더에는 다음 백업부터 쌓입니다."
    }
    Update-FmVoiceFiles $cfg | Out-Null
    Set-FmAllAcls $cfg
    Update-FmCaddyfile $cfg | Out-Null
    Set-FmAllFirewallRules $cfg
    Stop-FmAllServices
    Start-FmAllServices
    Write-FmOk '설정을 바꾸고 서비스를 다시 시작했습니다.'
    if ($ctx.Mode -ne 'dryrun') {
        Wait-FmUntil { Test-Path -LiteralPath $P.CaddyRoot } -TimeoutSec 30 | Out-Null
        if (Update-FmEndpointFile $cfg) {
            Write-FmWarn '서버 주소나 인증서가 바뀌었습니다. 새 endpoint.json을 Folio에 다시 등록해야 팀원이 붙습니다.'
            Show-FmRegisterHelp
        }
    }
    return 0
}

# ---------------------------------------------------------------- uninstall (설계 12.9)

function Invoke-Uninstall {
    $cfg = Read-FmConfig
    Write-FmStep '제거'
    Write-Host '  메신저 서비스(음성·Folio 서버 포함)와 방화벽 규칙, 프로그램 파일을 지웁니다.'
    if (-not $script:Opt.Purge -and (Test-FmFolioEnabled)) { Write-Host '  Folio DB(데이터 폴더의 folio\pg)와 DB 비밀번호(config\folio-db)도 남깁니다.' }
    if ($script:Opt.Purge) { Write-FmWarn '데이터 폴더도 지웁니다(/purge). 클라우드 폴더의 백업은 이 명령으로도 지우지 않습니다.' }
    else { Write-Host '  데이터 폴더, 클라우드 백업, 설정·인증서(config\, caddy\)는 남깁니다. 다시 install.bat을 실행하면 이어집니다.' }
    if (-not (Read-FmConfirmWord -Word '제거' -Alias 'UNINSTALL' -Given $script:Opt.Confirm)) { Write-FmInfo '취소했습니다.'; return 2 }
    if ($script:Opt.Purge) {
        $ws = if ($cfg) { [string](Get-FmValue $cfg 'workspace' '') } else { '' }
        $given = $script:Opt.Workspace
        if (-not $given -and -not $ctx.NonInteractive) { $given = Read-Host "데이터까지 지우려면 워크스페이스 이름($ws)을 입력하세요" }
        if (-not $ws -or $given -cne $ws) { Write-FmErr '워크스페이스 이름이 맞지 않아 취소했습니다.'; return 2 }
    }
    # 음성 실행 파일이 이미 없어도 예전 음성 서비스가 남아 있으면 그 규칙까지 지운다.
    if (Get-FmServiceInfo $script:FmVoiceService) { Set-FmVoiceEnabled $true }
    if (@($script:FmFolioServices | Where-Object { Get-FmServiceInfo $_ }).Count) { Set-FmFolioEnabled $true }
    foreach ($n in $script:FmStopOrder) { Remove-FmService $n }
    foreach ($rn in $script:FmRuleNames) { Remove-FmFirewallRule $rn }
    Write-FmOk '서비스와 방화벽 규칙을 지웠습니다.'
    $profilesLeft = @(Remove-FmServiceProfiles)
    if ($profilesLeft.Count) {
        Write-FmWarn '서비스 계정 프로필 일부가 아직 쓰이고 있어 지우지 못했습니다. PC를 다시 시작한 뒤 관리자 PowerShell에서 지우세요:'
        foreach ($x in $profilesLeft) { Write-Host "    Remove-Item -LiteralPath '$x' -Recurse -Force" }
    }
    $remove = @($P.Bin, $P.Ops, $P.Services, $P.State, $P.Endpoint, $P.Report, $P.InstallBat, (Join-Path $P.Root 'defaults.json'), (Join-Path $P.Root 'messenger-operator-guide.md'), $P.Pgsql, $P.Folio)
    if ($script:Opt.Purge) { $remove += @($P.Config, $P.Caddy) }
    foreach ($x in $remove) {
        if (Test-Path -LiteralPath $x) { Invoke-FmChange "지우기: $x" { Remove-Item -LiteralPath $x -Recurse -Force } | Out-Null }
    }
    if ($script:Opt.Purge -and $cfg) {
        if (Test-Path -LiteralPath $cfg.data_dir) { Invoke-FmChange "데이터 폴더 지우기: $($cfg.data_dir)" { Remove-Item -LiteralPath $cfg.data_dir -Recurse -Force } | Out-Null }
        Write-FmOk '프로그램과 데이터를 지웠습니다.'
    } elseif ($cfg) {
        Write-FmOk '프로그램을 지웠습니다. 남은 것:'
        Write-Host "    데이터 폴더: $($cfg.data_dir)"
        Write-Host "    설정·인증서: $($P.Config), $($P.Caddy)"
        Write-Host "    로그: $($P.Logs)"
    }
    if ($cfg) { Write-Host "    클라우드 백업: $(Get-FmCloudDir $cfg) (오너가 직접 지웁니다)" }
    # messenger.bat은 아직 실행 중이므로 끝난 뒤 지운다.
    if ($ctx.Mode -eq 'real') {
        $cmd = 'ping -n 3 127.0.0.1 >nul & del /f /q "' + $P.MessengerBat + '"'
        if ($script:Opt.Purge) { $cmd += ' & rmdir /s /q "' + $P.Root + '"' }
        # 작업 폴더를 설치 폴더 밖으로 둔다. 물려받은 작업 폴더(C:\FolioMessenger)는 rmdir로 지울 수 없어 빈 폴더가 남았다.
        Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') -ArgumentList @('/c', $cmd) -WindowStyle Hidden -WorkingDirectory $env:SystemRoot
    }
    return 0
}

# ---------------------------------------------------------------- 메뉴

$script:Menu = @(
    @('1', 'status', '상태'), @('2', 'start', '시작'), @('3', 'stop', '중지'), @('4', 'restart', '다시 시작'),
    @('5', 'logs', '로그'), @('6', 'verify', '점검'), @('7', 'backup', '지금 백업'), @('8', 'restore', '복구'),
    @('9', 'update', '업데이트'), @('10', 'rollback', '되돌리기'), @('11', 'config', '설정 변경'), @('12', 'uninstall', '제거'),
    @('13', 'folio-import', 'Folio 데이터 가져오기')
)

function Invoke-FmCommand([string] $Name) {
    switch ($Name) {
        'status' { return (Invoke-Status) }
        'start' { return (Invoke-Start) }
        'stop' { return (Invoke-Stop) }
        'restart' { return (Invoke-Restart) }
        'logs' { return (Invoke-Logs) }
        'verify' { return (Invoke-Verify) }
        'backup' { return (Invoke-Backup) }
        'restore' { return (Invoke-Restore) }
        'update' { return (Invoke-Update) }
        'update-apply' { return (Invoke-UpdateApply) }
        'rollback' { return (Invoke-Rollback) }
        'config' { return (Invoke-Config) }
        'uninstall' { return (Invoke-Uninstall) }
        'folio-import' { return (Invoke-FolioImport) }
        default { Write-FmErr "알 수 없는 명령: $Name"; Write-Host "  명령: $(($script:Menu | ForEach-Object { $_[1] }) -join ', ')"; return 2 }
    }
}

function Invoke-SafeCommand([string] $Name) {
    Write-FmLog "명령: $Name $((@($Rest) | Where-Object { $_ -notmatch 'password' }) -join ' ')"
    try {
        $code = Invoke-FmCommand $Name
        $code = @($code)[-1]
        if ($null -eq $code -or -not ($code -is [int])) { $code = 0 }
    } catch {
        Write-FmErr $_.Exception.Message
        Write-FmLog $_.ScriptStackTrace 'DEBUG'
        $code = 1
    }
    Write-FmLog "명령 끝: $Name → $code"
    return $code
}

if ($Command) {
    $code = Invoke-SafeCommand $Command.ToLowerInvariant()
    exit $code
}

# 메뉴(더블클릭)
while ($true) {
    Write-Host ''
    Write-Host '=== Folio 메신저 서버 ===' -ForegroundColor Cyan
    foreach ($m in $script:Menu) { Write-Host ("  {0,2}. {1}" -f $m[0], $m[2]) }
    Write-Host '   0. 끝내기'
    $choice = Read-Host '번호'
    if ($choice -eq '0' -or $choice -eq '') { break }
    $hit = $script:Menu | Where-Object { $_[0] -eq $choice.Trim() } | Select-Object -First 1
    if (-not $hit) { Write-Host '  목록의 번호를 넣어 주세요.' -ForegroundColor Yellow; continue }
    $script:Opt.Positional = @()
    Invoke-SafeCommand $hit[1] | Out-Null
    if ($hit[1] -eq 'uninstall') { break }
}
exit 0
