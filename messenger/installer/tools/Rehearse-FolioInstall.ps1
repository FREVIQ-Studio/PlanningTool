# Rehearse-FolioInstall.ps1 — 개발 PC에서 Folio 서버 설치·이전을 실제 모드로 한 바퀴 돌려 본다(설계 6.3 리허설).
#
# 관리자 PowerShell에서 실행한다. 진짜 서비스·방화벽 규칙을 만들고, 끝나면 모두 지운다.
#   powershell -NoProfile -ExecutionPolicy Bypass -File <키트>\Rehearse-FolioInstall.ps1
#   ... -Keep         끝나도 지우지 않는다(직접 볼 때). 나중에 -CleanupOnly로 지운다.
#   ... -CleanupOnly  지우기만 한다(중간에 멈췄을 때).
#
# 키트 폴더(-Kit, 기본: 이 스크립트가 있는 폴더):
#   release-1\folio-messenger-server-*\   처음 설치할 배포물(pgsql 포함)
#   release-2\folio-messenger-server-*\   업데이트로 넣을 배포물(버전만 다름)
#   bundle\                               이전 묶음(folio-make-bundle 결과, recovery-key.age의 공개 키로 암호화)
#   recovery-key.age, passphrase.txt      리허설용 백업 키와 그 암호(운영 키가 아니다)
#   ticket-key.pem                        리허설용 메신저 티켓 키(defaults.json의 공개 키와 짝)
#   info.json                             묶음의 행 수·첨부 해시(점검용)
#
# 만드는 것(모두 지운다): 서비스 FolioMessenger·FolioMessengerCaddy·FolioMessengerBackup·FolioLiveKit·
#   FolioPostgres·FolioPostgREST·FolioServer, 방화벽 규칙, 폴더 C:\FolioRehearsal, C:\FolioRehearsal-data, C:\FolioRehearsal-cloud,
#   서비스 계정 프로필(C:\Windows\ServiceProfiles\<서비스 이름>).
# 이미 같은 이름의 서비스가 있으면(진짜 메신저가 깔린 PC) 아무것도 하지 않고 멈춘다.
param(
    [string] $Kit = $PSScriptRoot,
    [string] $Root = 'C:\FolioRehearsal',
    [string] $DataDir = 'C:\FolioRehearsal-data',
    [string] $CloudDir = 'C:\FolioRehearsal-cloud',
    [int] $Port = 18443,
    [string] $Repo = 'C:\Users\minsung\orca\workspaces\PlanningTool\messenger-integration',
    [string] $EnvDir = 'C:\Users\minsung\Documents\PlanningTool',
    [switch] $Keep,
    [switch] $CleanupOnly
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding

$services = @('FolioMessenger', 'FolioMessengerCaddy', 'FolioMessengerBackup', 'FolioLiveKit', 'FolioPostgres', 'FolioPostgREST', 'FolioServer')
$rules = @('FolioMessenger-In', 'FolioMessenger-Out-Block', 'FolioMessengerBackup-Out-Block', 'FolioLiveKit-In-TCP', 'FolioLiveKit-In-UDP')
$ps51 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$logDir = Join-Path $Kit 'logs'
$work = Join-Path $Kit 'work'
New-Item -ItemType Directory -Path $logDir, $work -Force | Out-Null
$log = Join-Path $logDir "rehearsal-$stamp.log"
Start-Transcript -LiteralPath $log | Out-Null
$results = New-Object System.Collections.Generic.List[object]
$started = $false   # 설치를 시작한 뒤에만 지운다(사전 점검에서 멈추면 아무것도 지우지 않는다)
$t0 = Get-Date

function Add-Result([string] $Step, [bool] $Ok, [string] $Detail, [datetime] $Since) {
    $sec = [int]((Get-Date) - $Since).TotalSeconds
    $results.Add([pscustomobject]@{ 단계 = $Step; 결과 = $(if ($Ok) { 'OK' } else { '실패' }); 초 = $sec; 내용 = $Detail })
    $color = if ($Ok) { 'Green' } else { 'Red' }
    Write-Host ("[{0}] {1} ({2}초) {3}" -f $(if ($Ok) { 'OK' } else { '실패' }), $Step, $sec, $Detail) -ForegroundColor $color
}

function Invoke-Child([string] $Script, [string[]] $Arguments) {
    # 운영 스크립트는 Windows PowerShell 5.1에서 돈다. PowerShell 7의 모듈 경로를 물려주지 않는다(messenger.bat과 같게).
    # Windows PowerShell 5.1은 EAP=Stop에서 네이티브 stderr(2>&1)를 오류로 던진다: 여기서는 Continue로 받는다.
    $saved = $env:PSModulePath
    $env:PSModulePath = $null
    $ErrorActionPreference = 'Continue'
    try {
        & $ps51 -NoProfile -ExecutionPolicy Bypass -File $Script @Arguments 2>&1 | ForEach-Object { Write-Host $_ }
        return $LASTEXITCODE
    } finally { $env:PSModulePath = $saved }
}

function Get-Layout([string] $Name) {
    $d = Get-ChildItem -LiteralPath (Join-Path $Kit $Name) -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'bin\versions.json') } | Select-Object -First 1
    if (-not $d) { throw "키트에 배포물이 없습니다: $Kit\$Name" }
    return $d.FullName
}

function Get-InstalledVersion {
    $f = Join-Path $Root 'bin\versions.json'
    if (-not (Test-Path -LiteralPath $f)) { return $null }
    return [string]((Get-Content -LiteralPath $f -Raw -Encoding UTF8 | ConvertFrom-Json).server_version)
}

function Invoke-Smoke([string] $Label) {
    $s = Get-Date
    $anonFile = Join-Path $work 'anon.txt'
    $folioJson = Get-Content -LiteralPath (Join-Path $Root 'config\folio\folio.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    [System.IO.File]::WriteAllText($anonFile, [string]$folioJson.anon_key)
    Push-Location $Repo
    $ErrorActionPreference = 'Continue'
    try {
        $out = & node scripts/folio/smoke.mjs --base 'http://127.0.0.1:8090' --anon-key-file $anonFile --info (Join-Path $Kit 'info.json') --env-dir $EnvDir 2>&1
        $rc = $LASTEXITCODE
    } finally { Pop-Location }
    $out | ForEach-Object { Write-Host $_ }
    Add-Result "점검(supabase-js): $Label" ($rc -eq 0) "종료 코드 $rc" $s
    return ($rc -eq 0)
}

function Invoke-Cleanup {
    $s = Get-Date
    $ops = $null
    $cands = @((Join-Path $Root 'ops\messenger.ps1'))
    try { $cands += (Join-Path (Get-Layout 'release-1') 'ops\messenger.ps1') } catch { }
    foreach ($c in $cands) { if (Test-Path -LiteralPath $c) { $ops = $c; break } }
    $cfgFile = Join-Path $Root 'config\config.json'
    if ($ops -and (Test-Path -LiteralPath $cfgFile)) {
        $ws = [string]((Get-Content -LiteralPath $cfgFile -Raw -Encoding UTF8 | ConvertFrom-Json).workspace)
        $rc = Invoke-Child $ops @('uninstall', '--root', $Root, '--purge', '--confirm', 'UNINSTALL', '--workspace', $ws, '--non-interactive')
        Write-Host "uninstall 종료 코드 $rc"
        # 설치 폴더는 uninstall이 끝난 뒤 따로 뜬 cmd가 지운다
        for ($i = 0; $i -lt 20 -and (Test-Path -LiteralPath $Root); $i++) { Start-Sleep -Seconds 1 }
    }
    # 설정이 없어 uninstall이 돌지 못한 경우를 대비해 남은 서비스를 지운다. 실행 파일이 리허설 폴더 안에 있는 서비스만(진짜 설치는 건드리지 않는다).
    foreach ($n in $services) {
        $svc = Get-CimInstance Win32_Service -Filter "Name='$n'" -ErrorAction SilentlyContinue
        if ($svc -and ([string]$svc.PathName).IndexOf($Root, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            Write-Host "남은 서비스 지우기: $n"
            & sc.exe stop $n | Out-Null
            Start-Sleep -Seconds 2
            & sc.exe delete $n | Out-Null
        }
    }
    foreach ($d in @($Root, $DataDir, $CloudDir)) {
        if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    }
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    $left = @()
    $left += @($services | Where-Object { Get-Service -Name $_ -ErrorAction SilentlyContinue } | ForEach-Object { "서비스 $_" })
    $left += @($rules | Where-Object { Get-NetFirewallRule -Name $_ -ErrorAction SilentlyContinue } | ForEach-Object { "방화벽 규칙 $_" })
    $left += @(@($Root, $DataDir, $CloudDir) | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { "폴더 $_" })
    # 가상 서비스 계정 프로필은 Windows가 재부팅 전까지 잡고 있어 바로 지우지 못한다(0단계 결과). 지울 수 있으면 지우고, 남으면 경고로 둔다.
    $profiles = @()
    foreach ($n in $services) {
        $sid = $null
        try { $sid = (New-Object System.Security.Principal.NTAccount("NT SERVICE\$n")).Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { }
        $up = if ($sid) { Get-CimInstance Win32_UserProfile -Filter "SID='$sid'" -ErrorAction SilentlyContinue } else { $null }
        if ($up -and -not $up.Loaded) { try { $up | Remove-CimInstance -ErrorAction Stop } catch { } }
        $dir = Join-Path $env:SystemRoot "ServiceProfiles\$n"
        if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $dir) { $profiles += $dir }
    }
    Add-Result '지우기' ($left.Count -eq 0) $(if ($left.Count) { '남은 것: ' + ($left -join ', ') } else { '서비스·방화벽 규칙·폴더 모두 지움' }) $s
    if ($profiles.Count) {
        $results.Add([pscustomobject]@{ 단계 = '서비스 계정 프로필'; 결과 = '경고'; 초 = 0; 내용 = "Windows가 잡고 있어 남음($($profiles.Count)개). PC를 다시 시작한 뒤 -CleanupOnly로 지운다. Folio 데이터는 없다" })
        Write-Host "[경고] 서비스 계정 프로필 $($profiles.Count)개는 PC를 다시 시작한 뒤 -CleanupOnly로 지웁니다." -ForegroundColor Yellow
    }
}

try {
    # ---------------------------------------------------------------- 0. 사전 점검
    $s = Get-Date
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '관리자 PowerShell에서 실행하세요.' }
    if ($CleanupOnly) { Invoke-Cleanup; return }
    $existing = @($services | Where-Object { Get-Service -Name $_ -ErrorAction SilentlyContinue })
    $existing += @($rules | Where-Object { Get-NetFirewallRule -Name $_ -ErrorAction SilentlyContinue } | ForEach-Object { "방화벽 규칙 $_" })
    if ($existing.Count) { throw "이미 있는 서비스: $($existing -join ', '). 진짜 설치가 있는 PC에서는 리허설하지 않습니다. 지난 리허설이 남은 것이면 -CleanupOnly로 지우세요." }
    foreach ($d in @($Root, $DataDir, $CloudDir)) { if (Test-Path -LiteralPath $d) { throw "폴더가 이미 있습니다: $d (지난 리허설이면 -CleanupOnly)" } }
    $busy = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { @($Port, 5432, 3000, 8090, 7880, 7881) -contains $_.LocalPort } | ForEach-Object { $_.LocalPort } | Sort-Object -Unique)
    $busy += @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq 7882 } | ForEach-Object { 'udp 7882' })
    if ($busy.Count) { throw "이미 쓰는 포트: $($busy -join ', ')" }
    foreach ($f in @('bundle\manifest.json.age', 'recovery-key.age', 'passphrase.txt', 'ticket-key.pem', 'info.json')) { if (-not (Test-Path -LiteralPath (Join-Path $Kit $f))) { throw "키트에 없습니다: $f" } }
    if (-not (Test-Path -LiteralPath (Join-Path $Repo 'node_modules\@supabase\supabase-js'))) { throw "저장소에 node_modules가 없습니다: $Repo" }
    if (-not (Test-Path -LiteralPath (Join-Path $EnvDir '.env.local'))) { throw "점검 계정 파일이 없습니다: $EnvDir\.env.local" }
    $rel1 = Get-Layout 'release-1'
    $rel2 = Get-Layout 'release-2'
    Add-Result '사전 점검' $true "서비스·폴더·포트 비어 있음. 배포물 $(Split-Path -Leaf $rel1) → $(Split-Path -Leaf $rel2)" $s

    # ---------------------------------------------------------------- 1. 설치(실제 모드, 응답 파일)
    $s = Get-Date
    # 클라우드 폴더에 리허설용 복구 키를 먼저 둔다: 설치는 이 키를 백업 암호로 열어 공개 키를 쓴다(묶음이 이 키로 암호화됨).
    $started = $true
    New-Item -ItemType Directory -Path (Join-Path $CloudDir 'FolioMessenger') -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $Kit 'recovery-key.age') -Destination (Join-Path $CloudDir 'FolioMessenger\recovery-key.age')
    $answers = [ordered]@{
        public_ip = '203.0.113.10'; external_port = "$Port"; server_port = "$Port"
        data_dir = $DataDir; cloud_dir = $CloudDir
        folio_ticket_key_file = (Join-Path $Kit 'ticket-key.pem'); folio_ticket_kid = 'rehearsal-1'
    }
    $answersFile = Join-Path $work 'answers.json'
    [System.IO.File]::WriteAllText($answersFile, ($answers | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
    $env:FM_BACKUP_PASSWORD = [System.IO.File]::ReadAllText((Join-Path $Kit 'passphrase.txt'))
    $rc = Invoke-Child (Join-Path $rel1 'ops\install.ps1') @('--source', $rel1, '--root', $Root, '--answers', $answersFile, '--non-interactive')
    Add-Result '설치(install.ps1)' ($rc -eq 0) "종료 코드 $rc, 버전 $(Get-InstalledVersion)" $s
    if ($rc -ne 0) { throw '설치가 실패해 멈춥니다.' }

    # ---------------------------------------------------------------- 2. 가져오기
    $s = Get-Date
    $rc = Invoke-Child (Join-Path $Root 'ops\messenger.ps1') @('folio-import', '--root', $Root, '--source', (Join-Path $Kit 'bundle'), '--confirm', 'IMPORT', '--non-interactive')
    Add-Result '가져오기(messenger folio-import)' ($rc -eq 0) "종료 코드 $rc" $s
    if ($rc -ne 0) { throw '가져오기가 실패해 멈춥니다.' }
    if (-not (Invoke-Smoke '가져온 뒤')) { throw '가져온 뒤 점검이 실패해 멈춥니다.' }

    # ---------------------------------------------------------------- 3. 두 번 가져오기는 거절
    $s = Get-Date
    $rc = Invoke-Child (Join-Path $Root 'ops\messenger.ps1') @('folio-import', '--root', $Root, '--source', (Join-Path $Kit 'bundle'), '--confirm', 'IMPORT', '--non-interactive')
    Add-Result '다시 가져오기는 거절' ($rc -ne 0) "종료 코드 $rc(0이 아니어야 함)" $s
    Invoke-Smoke '거절 뒤 그대로' | Out-Null

    # ---------------------------------------------------------------- 4. 점검·백업
    $s = Get-Date
    $rc = Invoke-Child (Join-Path $Root 'ops\messenger.ps1') @('verify', '--root', $Root, '--non-interactive')
    Add-Result '점검(messenger verify)' ($rc -eq 0) "종료 코드 $rc" $s
    $s = Get-Date
    $rc = Invoke-Child (Join-Path $Root 'ops\messenger.ps1') @('backup', '--root', $Root, '--non-interactive')
    $files = @(Get-ChildItem -LiteralPath (Join-Path $CloudDir 'FolioMessenger') -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'recovery-key.age' })
    Add-Result '지금 백업(messenger backup)' ($rc -eq 0 -and $files.Count -gt 0) "종료 코드 $rc, 클라우드 폴더 파일 $($files.Count)개" $s

    # ---------------------------------------------------------------- 5. 업데이트(서명 검증 다음 단계부터: update-apply)
    $s = Get-Date
    $rc = Invoke-Child (Join-Path $rel2 'ops\messenger.ps1') @('update-apply', '--root', $Root, '--source', $rel2, '--non-interactive')
    $v = Get-InstalledVersion
    Add-Result '업데이트(update-apply)' ($rc -eq 0 -and $v -like '*rehearsal.2') "종료 코드 $rc, 버전 $v" $s
    Invoke-Smoke '업데이트 뒤' | Out-Null

    # ---------------------------------------------------------------- 6. 되돌리기
    $s = Get-Date
    $rc = Invoke-Child (Join-Path $Root 'ops\messenger.ps1') @('rollback', '--root', $Root, '--confirm', 'ROLLBACK', '--non-interactive')
    $v = Get-InstalledVersion
    Add-Result '되돌리기(messenger rollback)' ($rc -eq 0 -and $v -like '*rehearsal.1') "종료 코드 $rc, 버전 $v" $s
    Invoke-Smoke '되돌린 뒤' | Out-Null
} catch {
    Write-Host "멈춤: $($_.Exception.Message)" -ForegroundColor Red
    $results.Add([pscustomobject]@{ 단계 = '멈춤'; 결과 = '실패'; 초 = 0; 내용 = $_.Exception.Message })
} finally {
    Remove-Item Env:\FM_BACKUP_PASSWORD -ErrorAction SilentlyContinue
    if (-not $CleanupOnly -and $started) {
        if ($Keep) { Write-Host "-Keep: 지우지 않았습니다. 다 보면: powershell -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -CleanupOnly" -ForegroundColor Yellow }
        else { try { Invoke-Cleanup } catch { Add-Result '지우기' $false $_.Exception.Message (Get-Date) } }
    }
    $total = [int]((Get-Date) - $t0).TotalMinutes
    Write-Host ''
    Write-Host "===== 리허설 결과 (전체 약 $total 분) =====" -ForegroundColor Cyan
    $results | Format-Table -AutoSize -Wrap | Out-String -Width 200 | Write-Host
    $bad = @($results | Where-Object { $_.결과 -eq '실패' }).Count
    $summary = Join-Path $logDir "rehearsal-$stamp.json"
    [System.IO.File]::WriteAllText($summary, (@{ ok = ($bad -eq 0); minutes = $total; results = $results } | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "기록: $log"
    Write-Host "요약: $summary"
    Stop-Transcript | Out-Null
    if ($bad) { exit 1 }
}
