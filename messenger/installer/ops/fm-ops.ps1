# fm-ops.ps1 — 설치와 운영 명령이 함께 쓰는 단계
# "지금 상태를 본다 → 다르면 맞춘다"로 쓴다. 여러 번 실행해도 결과가 같다.

# ---------------------------------------------------------------- 배포물

function Get-FmDefaults([string] $Dir) {
    $d = Read-FmJson (Join-Path $Dir 'defaults.json')
    if (-not $d) { throw "defaults.json이 없습니다: $Dir" }
    foreach ($k in @('ticket_aud', 'ticket_public_keys')) {
        if (-not $d.Contains($k) -or -not $d[$k]) { throw "defaults.json에 $k 값이 없습니다. 릴리스를 만들 때 채워야 합니다." }
    }
    return $d
}

function Test-FmReleaseHashes([string] $Dir) {
    # versions.json의 sha256과 대조한다. 다른 파일 목록을 돌려준다.
    $v = Read-FmJson (Join-Path $Dir 'bin\versions.json')
    if (-not $v -or -not $v.Contains('files')) { throw "bin\versions.json이 없거나 형식이 다릅니다: $Dir" }
    $bad = @()
    foreach ($rel in $v.files.Keys) {
        $path = Join-Path $Dir $rel
        if (-not (Test-Path -LiteralPath $path)) { $bad += "$rel (없음)"; continue }
        $want = [string]$v.files[$rel].sha256
        if ((Get-FmFileSha256 $path) -ne $want.ToLowerInvariant()) { $bad += "$rel (해시 다름)" }
    }
    return $bad
}

function Get-FmReleaseVersion([string] $Dir) {
    $v = Read-FmJson (Join-Path $Dir 'bin\versions.json')
    if ($v) { return [string]$v.server_version }
    return ''
}

# folio\: Folio 서버 부트스트랩·마이그레이션. pgsql\: PostgreSQL 바이너리(크기가 커서 처음 설치용 배포물에만 든다).
$script:FmReleaseItems = @('bin', 'ops', 'folio', 'pgsql', 'install.bat', 'messenger.bat', 'messenger-operator-guide.md', 'defaults.json')

function Copy-FmRelease {
    # 배포물을 프로그램 폴더로 복사한다. bin\previous는 건드리지 않는다.
    param([string] $SourceDir, [string] $TargetRoot)
    foreach ($item in $script:FmReleaseItems) {
        $src = Join-Path $SourceDir $item
        if (-not (Test-Path -LiteralPath $src)) { continue }
        $dst = Join-Path $TargetRoot $item
        if (Test-Path -LiteralPath $src -PathType Container) {
            New-FmDirectory $dst
            foreach ($f in @(Get-ChildItem -LiteralPath $src -File -Recurse)) {
                $rel = $f.FullName.Substring($src.Length).TrimStart('\')
                $to = Join-Path $dst $rel
                if ((Test-Path -LiteralPath $to) -and (Get-FmFileSha256 $to) -eq (Get-FmFileSha256 $f.FullName)) { continue }
                Invoke-FmChange "복사: $item\$rel" {
                    New-Item -ItemType Directory -Path (Split-Path -Parent $to) -Force | Out-Null
                    Copy-Item -LiteralPath $f.FullName -Destination $to -Force
                } | Out-Null
            }
        } else {
            if ((Test-Path -LiteralPath $dst) -and (Get-FmFileSha256 $dst) -eq (Get-FmFileSha256 $src)) { continue }
            Invoke-FmChange "복사: $item" { Copy-Item -LiteralPath $src -Destination $dst -Force } | Out-Null
        }
    }
}

function Unblock-FmTree([string] $Dir) {
    # 인터넷에서 받은 파일의 차단 표시(Zone.Identifier)를 푼다.
    if (Test-FmDryRun) { Write-FmPlan "차단 표시 해제: $Dir"; return }
    Get-ChildItem -LiteralPath $Dir -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
}

function Test-FmReleaseDiffers([string] $SourceDir, [string] $TargetRoot) {
    foreach ($exe in @('bin\folio-messenger.exe', 'bin\caddy.exe', 'bin\winsw.exe', 'bin\livekit-server.exe', 'bin\postgrest.exe')) {
        $a = Join-Path $SourceDir $exe; $b = Join-Path $TargetRoot $exe
        if ((Test-Path -LiteralPath $b) -and (Test-Path -LiteralPath $a) -and (Get-FmFileSha256 $a) -ne (Get-FmFileSha256 $b)) { return $true }
    }
    return $false
}

# ---------------------------------------------------------------- 폴더와 권한

function Initialize-FmFolders($Config) {
    $p = $script:Ctx.Paths
    foreach ($dir in @($p.Root, $p.Bin, $p.Ops, $p.Services, $p.Config, $p.Caddy, $p.CaddyData, $p.CaddyConfig, $p.Logs, $p.LogsMessenger, $p.LogsCaddy, $p.LogsBackup, $p.State)) {
        New-FmDirectory $dir
    }
    # WinSW로 감싸는 두 서비스만 services\ 아래에 폴더를 둔다(Caddy는 sc.exe에 직접 등록).
    foreach ($s in @('FolioMessenger', 'FolioMessengerBackup')) { New-FmDirectory (Join-Path $p.Services $s) }
    if (Test-FmVoiceEnabled) {
        New-FmDirectory $p.LogsLivekit
        New-FmDirectory (Join-Path $p.Services $script:FmVoiceService)
    }
    if (Test-FmFolioEnabled) {
        foreach ($dir in @($p.FolioConfig, $p.FolioDbSecrets, $p.LogsFolio, $p.LogsPostgrest, $p.LogsPostgres)) { New-FmDirectory $dir }
        foreach ($s in @($script:FmFolioRestService, $script:FmFolioService)) { New-FmDirectory (Join-Path $p.Services $s) }
    }
    foreach ($dir in (Get-FmDataSubdirs $Config.data_dir)) { New-FmDirectory $dir }
    New-FmDirectory (Get-FmCloudDir $Config)
}

function Set-FmAllAcls($Config) {
    $plan = Get-FmAclPlan -Paths $script:Ctx.Paths -DataDir $Config.data_dir -CloudBackupDir (Get-FmCloudDir $Config)
    foreach ($item in $plan) {
        if (($item.Kind -eq 'File' -or $item.Optional) -and -not (Test-Path -LiteralPath $item.Path) -and -not (Test-FmTestMode)) { continue }
        Set-FmAcl $item
    }
}

# ---------------------------------------------------------------- 비밀과 Caddy

function Get-FmProxySecret {
    # 프록시 비밀: 없을 때만 만든다. 다시 실행해도 바뀌지 않는다.
    $path = $script:Ctx.Paths.ProxySecret
    if (Test-Path -LiteralPath $path) {
        $v = ([System.IO.File]::ReadAllText($path)).Trim()
        if ($v) { Add-FmSecret $v; return $v }
    }
    $v = Get-FmRandomSecret 32
    Add-FmSecret $v
    Write-FmTextFile -Path $path -Content $v -Secret
    if (Test-FmDryRun) { return 'DRYRUN-PROXY-SECRET' }
    return $v
}

function Update-FmCaddyfile($Config) {
    # 내용이 같으면 쓰지 않는다. 바뀌었으면 $true.
    $secret = Get-FmProxySecret
    $text = New-FmCaddyfile -Config $Config -Paths $script:Ctx.Paths -ProxySecret $secret
    if (Test-FmFileContent $script:Ctx.Paths.Caddyfile $text) { return $false }
    Write-FmTextFile -Path $script:Ctx.Paths.Caddyfile -Content $text -Secret
    return $true
}

function Sync-FmVoice {
    # 설치된 bin에 livekit-server.exe가 있으면 음성을 켠다. 없는데 예전 음성 서비스·규칙이 남아 있으면 지운다.
    param([string] $SourceDir)
    $p = $script:Ctx.Paths
    $on = (Test-Path -LiteralPath $p.LivekitExe)
    if (-not $on -and $SourceDir) { $on = (Test-Path -LiteralPath (Join-Path $SourceDir 'bin\livekit-server.exe')) }
    if (-not $on -and (Get-FmServiceInfo $script:FmVoiceService)) {
        Remove-FmService $script:FmVoiceService
        foreach ($rn in @($script:FmRuleVoiceTcp, $script:FmRuleVoiceUdp)) { Remove-FmFirewallRule $rn }
    }
    Set-FmVoiceEnabled $on
    return $on
}

function Update-FmVoiceFiles($Config) {
    # 음성 비밀(없을 때만 만든다)과 LiveKit 설정. 하나라도 바뀌었으면 $true(LiveKit을 다시 시작해야 한다).
    if (-not (Test-FmVoiceEnabled)) { return $false }
    $p = $script:Ctx.Paths
    $changed = $false
    $secret = $null
    if (Test-Path -LiteralPath $p.LivekitSecret) { $secret = ([System.IO.File]::ReadAllText($p.LivekitSecret)).Trim() }
    if (-not $secret) {
        $secret = Get-FmRandomSecret 32
        Write-FmTextFile -Path $p.LivekitSecret -Content $secret -Secret
        $changed = $true
    }
    Add-FmSecret $secret
    $yaml = New-FmLivekitYaml -Config $Config -Paths $p -Secret $secret
    if (-not (Test-FmFileContent $p.LivekitYaml $yaml)) { Write-FmTextFile -Path $p.LivekitYaml -Content $yaml -Secret; $changed = $true }
    return $changed
}

# ---------------------------------------------------------------- Folio 서버 (설계 3, 5)

function Sync-FmFolio {
    # 설치된 bin(또는 새 배포물)에 postgrest.exe가 있으면 Folio를 켠다. 한 번 켠 Folio는 배포물에서 빠져도 지우지 않는다(데이터가 있다).
    param([string] $SourceDir)
    $p = $script:Ctx.Paths
    $on = (Test-Path -LiteralPath $p.PostgrestExe) -or ($null -ne (Get-FmServiceInfo $script:FmFolioService))
    if (-not $on -and $SourceDir) { $on = (Test-Path -LiteralPath (Join-Path $SourceDir 'bin\postgrest.exe')) }
    Set-FmFolioEnabled $on
    return $on
}

function Read-FmSecretFile([string] $Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $v = ([System.IO.File]::ReadAllText($Path)).Trim()
    if ($v) { Add-FmSecret $v; return $v }
    return $null
}

function Get-FmFolioTicket($Config) {
    # 메신저 티켓 서명 키(지금 클라우드 함수가 쓰는 Ed25519 개인 키를 그대로 쓴다). 파일이 있을 때만 켠다.
    $p = $script:Ctx.Paths
    if (-not (Test-Path -LiteralPath $p.FolioTicketKey)) { return $null }
    $ticket = Get-FmValue $Config 'ticket' $null
    $keys = @(Get-FmValue $ticket 'public_keys' @())
    # kid: 설정의 folio_ticket_kid, 없으면 공개 키가 하나뿐일 때 그 kid. 여럿이면 어느 것인지 알 수 없으므로 멈춘다.
    $kid = [string](Get-FmValue $Config 'folio_ticket_kid' '')
    if (-not $kid -and $keys.Count -eq 1) { $kid = [string](Get-FmValue $keys[0] 'kid' '') }
    if (-not $kid) { throw "메신저 티켓 키의 kid를 정할 수 없습니다(공개 키 $($keys.Count)개). 응답 파일이나 messenger.bat config에 folio_ticket_kid를 넣으세요." }
    if (@($keys | Where-Object { [string](Get-FmValue $_ 'kid' '') -eq $kid }).Count -eq 0) { throw "folio_ticket_kid($kid)가 defaults.json의 공개 키 목록에 없습니다." }
    return [ordered]@{ private_key_file = $p.FolioTicketKey; kid = $kid; aud = [string](Get-FmValue $ticket 'aud' '') }
}

function Import-FmFolioTicketKey([string] $From) {
    # 오너가 준 티켓 개인 키 파일을 config\folio로 복사한다. 이미 있으면 바꾸지 않는다(바꾸려면 파일을 지우고 다시 설치).
    $p = $script:Ctx.Paths
    if (-not $From -or $From -eq '-') { return $false }
    if (Test-Path -LiteralPath $p.FolioTicketKey) { Write-FmInfo "  메신저 티켓 키가 이미 있습니다(바꾸지 않음): $($p.FolioTicketKey)"; return $false }
    if (-not (Test-Path -LiteralPath $From -PathType Leaf)) { throw "메신저 티켓 키 파일이 없습니다: $From" }
    $text = [System.IO.File]::ReadAllText($From)
    if ($text -notmatch '-----BEGIN PRIVATE KEY-----') { throw '메신저 티켓 키는 PKCS#8 PEM(-----BEGIN PRIVATE KEY-----)이어야 합니다.' }
    Write-FmTextFile -Path $p.FolioTicketKey -Content $text -Secret
    return $true
}

function Update-FmFolioFiles($Config) {
    # 비밀(없을 때만 만든다)과 설정 파일. FolioServer·PostgREST를 다시 시작해야 하면 $true.
    if (-not (Test-FmFolioEnabled)) { return $false }
    $p = $script:Ctx.Paths
    $changed = $false
    $jwt = Read-FmSecretFile $p.FolioJwtSecret
    if (-not $jwt) {
        $jwt = Get-FmRandomSecret 48
        Add-FmSecret $jwt
        Write-FmTextFile -Path $p.FolioJwtSecret -Content $jwt -Secret
        $changed = $true
    }
    # DB 슈퍼유저 비밀번호와 접속 주소: 설치·업데이트·복구만 쓴다(관리자만 읽는다).
    $adminPw = Read-FmSecretFile $p.FolioAdminPw
    if (-not $adminPw) {
        $adminPw = Get-FmRandomSecret 32
        Add-FmSecret $adminPw
        Write-FmTextFile -Path $p.FolioAdminPw -Content $adminPw -Secret
    }
    $adminUrl = "postgres://$($script:FmFolioAdminRole):$adminPw@127.0.0.1:$($script:FmFolioPgPort)/postgres"
    if (-not (Test-FmFileContent $p.FolioAdminUrl $adminUrl)) { Write-FmTextFile -Path $p.FolioAdminUrl -Content $adminUrl -Secret }
    if (Test-FmDryRun) { $jwt = 'DRYRUN-JWT-SECRET-0123456789abcdef0123456789' }
    $json = ConvertTo-FmJsonText (New-FmFolioJson -Config $Config -Paths $p -AnonKey (New-FmAnonKey $jwt) -Ticket (Get-FmFolioTicket $Config))
    if (-not (Test-FmFileContent $p.FolioJson $json)) { Write-FmTextFile -Path $p.FolioJson -Content $json; $changed = $true }
    $conf = New-FmPostgrestConf $p
    if (-not (Test-FmFileContent $p.PostgrestConf $conf)) { Write-FmTextFile -Path $p.PostgrestConf -Content $conf; $changed = $true }
    return $changed
}

function Get-FmFolioAnonKey {
    # 앱 빌드에 넣는 공개 키(비밀이 아니다). 설정 파일에서 읽는다.
    $j = Read-FmJson $script:Ctx.Paths.FolioJson
    return [string](Get-FmValue $j 'anon_key' '')
}

function Initialize-FmFolioCluster($Config) {
    # PostgreSQL 클러스터: 없을 때만 initdb(UTF8, 로케일 C, scram). 설정(127.0.0.1만, 로그 폴더)과 접속 규칙은 매번 맞춘다.
    # 바뀌었으면 $true(PostgreSQL을 다시 시작해야 한다).
    if (-not (Test-FmFolioEnabled)) { return $false }
    $p = $script:Ctx.Paths
    $d = Get-FmDataPaths $Config.data_dir
    $changed = $false
    $pgVersion = Join-Path $d.FolioPg 'PG_VERSION'
    if (-not (Test-Path -LiteralPath $pgVersion)) {
        if (-not (Test-FmDryRun) -and -not (Test-Path -LiteralPath $p.Initdb)) { throw "PostgreSQL 바이너리가 없습니다: $($p.Pgsql). 처음 설치에는 pgsql 폴더가 든 배포물이 필요합니다." }
        if ((Test-Path -LiteralPath $d.FolioPg) -and @(Get-ChildItem -LiteralPath $d.FolioPg -Force).Count) { throw "DB 폴더가 비어 있지 않은데 PG_VERSION이 없습니다: $($d.FolioPg). 손으로 확인하세요(지우지 않습니다)." }
        New-FmDirectory $d.FolioPg
        # initdb는 관리자 권한을 버린 제한 토큰으로 돈다: 지금 사용자에게 이 폴더 쓰기를 잠시 준다(아래 Set-FmAllAcls가 PostgreSQL 서비스만 남긴다).
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        Set-FmAcl ([pscustomobject]@{ Path = $d.FolioPg; Protected = $true; Kind = 'Dir'; Aces = @((New-FmAce $script:SidSystem 'Full'), (New-FmAce $script:SidAdmins 'Full'), (New-FmAce $me 'Full')) })
        $adminPw = Read-FmSecretFile $p.FolioAdminPw
        if (Test-FmDryRun) { Write-FmPlan "initdb: $($d.FolioPg) (슈퍼유저 $($script:FmFolioAdminRole), UTF8, 로케일 C, scram)" }
        else {
            # 비밀번호 파일은 지금 사용자의 임시 폴더에 잠시 두고 지운다(제한 토큰의 initdb가 읽을 수 있는 곳).
            $pwFile = Join-Path ([System.IO.Path]::GetTempPath()) ('folio-initdb-' + [guid]::NewGuid().ToString('N'))
            try {
                [System.IO.File]::WriteAllText($pwFile, $adminPw, (New-Object System.Text.UTF8Encoding($false)))
                Write-FmLog "initdb: $($d.FolioPg)"
                $r = Invoke-FmProcess -FilePath $p.Initdb -Arguments @('-D', $d.FolioPg, '-U', $script:FmFolioAdminRole, "--pwfile=$pwFile", '-E', 'UTF8', '--locale=C', '--auth-host=scram-sha-256', '--auth-local=scram-sha-256') -TimeoutSec 600
                if ($r.ExitCode -ne 0) { throw "initdb 실패($($r.ExitCode)): $(Protect-FmText ($r.StdErr + ' ' + $r.StdOut).Trim())" }
            } finally { Remove-Item -LiteralPath $pwFile -Force -ErrorAction SilentlyContinue }
        }
        $changed = $true
        Write-FmOk "DB 클러스터를 만들었습니다: $($d.FolioPg)"
    }
    $conf = New-FmPgConf $p
    $confFile = Join-Path $d.FolioPg 'postgresql.folio.conf'
    if (-not (Test-FmFileContent $confFile $conf)) { Write-FmTextFile -Path $confFile -Content $conf; $changed = $true }
    $hba = New-FmPgHba
    $hbaFile = Join-Path $d.FolioPg 'pg_hba.conf'
    if (-not (Test-FmFileContent $hbaFile $hba)) { Write-FmTextFile -Path $hbaFile -Content $hba; $changed = $true }
    $main = Join-Path $d.FolioPg 'postgresql.conf'
    $line = "include = 'postgresql.folio.conf'"
    $text = if (Test-Path -LiteralPath $main) { [System.IO.File]::ReadAllText($main) } else { '' }
    if (-not (Test-FmDryRun) -and -not ($text -split "`r?`n" -contains $line)) {
        Write-FmTextFile -Path $main -Content ($text.TrimEnd() + "`r`n`r`n# Folio 서버 설정(install.bat)`r`n$line`r`n")
        $changed = $true
    }
    return $changed
}

function Start-FmFolioDb {
    # PostgreSQL만 켜고 접속을 받을 때까지 기다린다(설치·업데이트·복구의 DB 작업 앞).
    Start-FmService $script:FmFolioPgService
    if (Test-FmDryRun) { return }
    if (-not (Wait-FmUntil { Test-FmTcpPort $script:FmFolioPgPort } -TimeoutSec 60)) { throw "Folio DB가 127.0.0.1:$($script:FmFolioPgPort)에서 응답하지 않습니다. logs\postgres를 보세요." }
}

function Invoke-FmFolioMigrate {
    # 역할 비밀번호(없으면 만든다) → 부트스트랩·마이그레이션. 마이그레이션은 하나씩 트랜잭션이다. 결과를 돌려준다.
    $p = $script:Ctx.Paths
    $pw = Invoke-FmExe -Arguments @('folio-db-passwords', '--admin-url-file', $p.FolioAdminUrl, '--secrets-dir', $p.FolioDbSecrets, '--bootstrap', $p.FolioBootstrap, '--db', $script:FmFolioDb) -Mutating -TimeoutSec 600
    if (@(Get-FmValue $pw 'created' @()).Count) { Write-FmOk "DB 역할 비밀번호를 만들었습니다: $(@($pw.created) -join ', ')" }
    $m = Invoke-FmExe -Arguments @('folio-db-migrate', '--admin-url-file', $p.FolioAdminUrl, '--owner-url-file', $p.FolioOwnerUrl, '--bootstrap', $p.FolioBootstrap, '--migrations', $p.FolioMigrations, '--db', $script:FmFolioDb) -Mutating -TimeoutSec 1800
    if (-not (Test-FmDryRun)) { Write-FmOk "Folio DB 마이그레이션: 새로 $(@(Get-FmValue $m 'applied' @()).Count)개, 이미 $(Get-FmValue $m 'skipped' 0)개" }
    return $m
}

function Test-FmCaddyfileValid {
    if ((Test-FmDryRun) -or (Test-FmTestMode)) { return $true }
    $r = Invoke-FmProcess -FilePath $script:Ctx.Paths.CaddyExe -Arguments @('validate', '--config', $script:Ctx.Paths.Caddyfile, '--adapter', 'caddyfile') -TimeoutSec 60
    if ($r.ExitCode -ne 0) { Write-FmLog ("caddy validate: " + (Protect-FmText ($r.StdErr + $r.StdOut))) 'ERROR'; return $false }
    return $true
}

function Get-FmRootPems($Config) {
    $pems = @()
    $root = $script:Ctx.Paths.CaddyRoot
    if (Test-Path -LiteralPath $root) { $pems += ([System.IO.File]::ReadAllText($root)).Trim() + "`n" }
    # 루트 교체 때 새 루트를 먼저 등록하려고 둘째 값을 설정에 둘 수 있다(설계 4.4: ca_pem은 둘까지).
    $extra = Get-FmValue $Config 'extra_ca_pem'
    if ($extra) { $pems += $extra }
    return $pems
}

# ---------------------------------------------------------------- 서비스와 방화벽

function Install-FmAllServices($Config) {
    if (-not $Config) { $Config = Read-FmConfig }
    $dataDir = if ($Config) { [string]$Config['data_dir'] } else { '' }
    foreach ($spec in (Get-FmServiceSpecs $script:Ctx.Paths $dataDir)) { Install-FmService $spec }
}

function Set-FmAllFirewallRules($Config) {
    foreach ($spec in (Get-FmFirewallSpecs $Config)) { Set-FmFirewallRule $spec }
}

# ---------------------------------------------------------------- 연결 정보

function Update-FmEndpointFile($Config) {
    # 내용(주소·루트)이 같으면 그대로 둔다. 바뀌었으면 $true(다시 등록해야 한다).
    $pems = Get-FmRootPems $Config
    if ((Get-FmValue $Config 'tls_mode' 'pinned') -eq 'pinned' -and $pems.Count -eq 0) { throw '사설 CA 루트 인증서가 아직 없습니다. Caddy 서비스가 시작됐는지 보세요.' }
    $new = New-FmEndpoint $Config $pems
    $old = Read-FmJson $script:Ctx.Paths.Endpoint
    if (Test-FmEndpointSame $old $new) { return $false }
    Write-FmJson $script:Ctx.Paths.Endpoint $new
    return $true
}

function Show-FmRegisterHelp {
    $ep = $script:Ctx.Paths.Endpoint
    Write-Host ''
    Write-Host '== 서버 주소를 Folio에 등록하세요 (약 1분)' -ForegroundColor Cyan
    Write-Host "  1. 이 파일을 자기 PC로 가져갑니다(비밀이 아닙니다): $ep"
    Write-Host '  2. 자기 PC의 Folio 앱에 관리자로 로그인합니다.'
    Write-Host '  3. 관리 → 운영 → 메신저 서버 → 연결 파일 넣기에서 그 파일을 고릅니다.'
    Write-Host '  4. 앱이 접속을 시험합니다. "연결됨"이 나오면 끝입니다.'
    Write-Host '  명령줄: pt admin messenger set --file endpoint.json'
}

# ---------------------------------------------------------------- 백업

function Get-FmLastBackup($Config) {
    $d = Get-FmDataPaths $Config.data_dir
    return (Read-FmJson $d.LastBackup)
}

function Request-FmBackupNow {
    # 백업 서비스에 지금 실행을 요청하고 결과를 기다린다(계약: backups\run-now.json → backups\last_backup.json).
    param($Config, [int] $TimeoutSec = 300)
    $d = Get-FmDataPaths $Config.data_dir
    $id = [guid]::NewGuid().ToString('N')
    $req = [ordered]@{ request_id = $id; requested_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); requested_by = 'messenger.bat' }
    if (Test-FmDryRun) { Write-FmPlan "백업 요청: $($d.RunNow)"; return $null }
    Write-FmJson $d.RunNow $req
    if (Test-FmTestMode) {
        # 가짜 PC에는 백업 서비스 프로세스가 없으므로 같은 일을 한 번 실행으로 흉내 낸다.
        Invoke-FmExe -Arguments @('backup-service', '--config', $script:Ctx.Paths.ConfigJson, '--once') -Mutating | Out-Null
    }
    $ok = Wait-FmUntil {
        $lb = Read-FmJson $d.LastBackup
        return ($lb -and [string](Get-FmValue $lb 'request_id') -eq $id)
    } -TimeoutSec $TimeoutSec -IntervalMs 2000
    if (-not $ok) { return $null }
    return (Read-FmJson $d.LastBackup)
}

function Write-FmCloudReadme($Config) {
    $path = Join-Path (Get-FmCloudDir $Config) 'README.txt'
    if (Test-Path -LiteralPath $path) { return }
    $text = @"
Folio 메신저 백업 폴더
======================

이 폴더는 Folio 메신저 서버의 암호화된 백업이다. 서버 PC의 백업 서비스가 매일 새벽 쓴다.
파일을 고치거나 지우지 않는다. 한 번 쓴 파일은 덮어쓰지 않는다.

  recovery-key.age   백업 암호로 잠근 개인 키. 이 파일과 백업 암호가 둘 다 있어야 복구할 수 있다.
  db\                날짜별 DB 스냅샷(암호화)
  files\             첨부 원본(암호화, 내용이 같으면 한 번만)
  manifest\          날짜별 목록과 해시(암호화)

복구: 서버 PC(또는 새 PC)에서 install.bat으로 설치한 뒤 C:\FolioMessenger\messenger.bat restore.
백업 암호를 잃으면 복구할 수 없다. 비밀번호 관리자와 종이 사본 두 곳에 둔다.
"@
    Write-FmTextFile -Path $path -Content ($text -replace "`r?`n", "`r`n")
}

# ---------------------------------------------------------------- 상태 읽기

function Get-FmRunStatus($Config) {
    $d = Get-FmDataPaths $Config.data_dir
    return (Read-FmJson $d.RunStatus)
}

function Get-FmInstalledVersion {
    $v = Read-FmJson $script:Ctx.Paths.Versions
    if ($v) { return [string]$v.server_version }
    return ''
}
