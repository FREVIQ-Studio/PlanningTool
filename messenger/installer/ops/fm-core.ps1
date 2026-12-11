# fm-core.ps1 — Folio 메신저 운영 스크립트 공통부
# 인코딩, 실행 방식(real/dryrun/test), 로그, 경로, 설정 읽기·쓰기, 입력, 외부 프로그램 호출.
# Windows PowerShell 5.1에서 돈다. 이 파일은 UTF-8(BOM)으로 저장한다(설계 12.2).

Set-StrictMode -Version 1
$ErrorActionPreference = 'Stop'

$script:FmServiceNames = @('FolioMessenger', 'FolioMessengerCaddy', 'FolioMessengerBackup')
$script:FmStartOrder = @('FolioMessenger', 'FolioMessengerCaddy', 'FolioMessengerBackup')
# 메신저를 Caddy보다 먼저 멈춘다: 메신저가 Caddy를 거쳐 접속자에게 재시작 알림(닫기 1012)을 보내야 앱이 바로 다시 붙는다.
# Caddy를 먼저 멈추면 접속자는 Caddy의 1001만 받았다(실제 설치 시험에서 발견).
$script:FmStopOrder = @('FolioMessengerBackup', 'FolioMessenger', 'FolioMessengerCaddy')
$script:FmRuleIn = 'FolioMessenger-In'
$script:FmRuleOut = 'FolioMessenger-Out-Block'
$script:FmRuleOutBackup = 'FolioMessengerBackup-Out-Block'
$script:FmRuleNames = @($script:FmRuleIn, $script:FmRuleOut, $script:FmRuleOutBackup)
# 음성(LiveKit): bin\livekit-server.exe가 배포물에 있을 때만 켠다(Set-FmVoiceEnabled). 켜면 서비스 하나와 받는 규칙 둘(TCP·UDP)이 는다.
$script:FmVoiceService = 'FolioLiveKit'
$script:FmRuleVoiceTcp = 'FolioLiveKit-In-TCP'
$script:FmRuleVoiceUdp = 'FolioLiveKit-In-UDP'
$script:FmVoiceApiKey = 'folio'
$script:FmVoiceHttpPort = 7880   # 127.0.0.1에서만 듣는다. 신호(/rtc)는 Caddy가 이 포트로 넘긴다.
$script:FmVoiceTcpPort = 7881    # WebRTC TCP(UDP가 막힌 망의 대안)
$script:FmVoiceUdpPort = 7882    # WebRTC UDP(한 포트로 여러 참가자를 받는다)
$script:FmVoice = $false
# Folio 서버(docs/design/folio-server-design.md 3, 5): bin\postgrest.exe가 배포물에 있을 때만 켠다(Set-FmFolioEnabled).
# 켜면 서비스 셋(PostgreSQL, PostgREST, FolioServer)과 나가는 연결 차단 규칙 셋이 는다. 셋 다 127.0.0.1에서만 듣는다.
$script:FmFolioPgService = 'FolioPostgres'
$script:FmFolioRestService = 'FolioPostgREST'
$script:FmFolioService = 'FolioServer'
$script:FmFolioServices = @($script:FmFolioPgService, $script:FmFolioRestService, $script:FmFolioService)
$script:FmFolioRules = @('FolioPostgres-Out-Block', 'FolioPostgREST-Out-Block', 'FolioServer-Out-Block')
$script:FmFolioPgPort = 5432
$script:FmFolioRestPort = 3000
$script:FmFolioPort = 8090
$script:FmFolioAdminRole = 'folio_admin'   # initdb 슈퍼유저. postgres는 부트스트랩이 만드는 일반 소유자 역할이다
$script:FmFolioDb = 'folio'
$script:FmFolio = $false
$script:FmDefaultPort = 8443
$script:FmDefaultInternalPort = 8787
$script:FmReservedPorts = @(443)   # 서버 PC의 443은 SVN이 쓴다(오너 확인). 메신저가 잡지 않는다.

$script:Ctx = $null

function Set-FmVoiceEnabled([bool] $On) {
    # 서비스·규칙 목록을 음성 여부에 맞춰 다시 만든다(여러 번 불러도 같다).
    $script:FmVoice = $On
    Update-FmServiceLists
}

function Set-FmFolioEnabled([bool] $On) {
    $script:FmFolio = $On
    Update-FmServiceLists
}

function Update-FmServiceLists {
    $script:FmServiceNames = @('FolioMessenger', 'FolioMessengerCaddy', 'FolioMessengerBackup')
    $script:FmStartOrder = @('FolioMessenger', 'FolioMessengerCaddy', 'FolioMessengerBackup')
    $script:FmStopOrder = @('FolioMessengerBackup', 'FolioMessenger', 'FolioMessengerCaddy')
    $script:FmRuleNames = @($script:FmRuleIn, $script:FmRuleOut, $script:FmRuleOutBackup)
    if ($script:FmVoice) {
        # LiveKit은 메신저 다음, Caddy 앞에 켠다(메신저가 방 목록을 맞추고, Caddy가 /rtc를 넘긴다). 멈출 때는 메신저 다음.
        $script:FmServiceNames += $script:FmVoiceService
        $script:FmStartOrder = @('FolioMessenger', $script:FmVoiceService, 'FolioMessengerCaddy', 'FolioMessengerBackup')
        $script:FmStopOrder = @('FolioMessengerBackup', 'FolioMessenger', $script:FmVoiceService, 'FolioMessengerCaddy')
        $script:FmRuleNames += @($script:FmRuleVoiceTcp, $script:FmRuleVoiceUdp)
    }
    if ($script:FmFolio) {
        # Folio: DB → PostgREST → FolioServer를 맨 앞에 켠다(Caddy가 열리기 전에 준비). 멈출 때는 메신저 쪽 다음, Caddy 앞에 서버들, DB는 맨 끝.
        $script:FmServiceNames += $script:FmFolioServices
        $script:FmStartOrder = @($script:FmFolioServices) + @($script:FmStartOrder)
        $caddyAt = [array]::IndexOf($script:FmStopOrder, 'FolioMessengerCaddy')
        $script:FmStopOrder = @($script:FmStopOrder[0..($caddyAt - 1)]) + @($script:FmFolioService, $script:FmFolioRestService, 'FolioMessengerCaddy', $script:FmFolioPgService)
        $script:FmRuleNames += $script:FmFolioRules
    }
}

function Test-FmVoiceEnabled { return [bool]$script:FmVoice }
function Test-FmFolioEnabled { return [bool]$script:FmFolio }

# ---------------------------------------------------------------- 콘솔·인코딩

function Initialize-FmConsole {
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    try { [Console]::OutputEncoding = $utf8 } catch { }
    try { if (-not [Console]::IsInputRedirected) { [Console]::InputEncoding = $utf8 } } catch { }
    $global:OutputEncoding = $utf8
}

# ---------------------------------------------------------------- 실행 방식과 문맥

# Mode: real   — 이 PC를 실제로 바꾼다.
#       dryrun — 아무것도 바꾸지 않는다. 바꿀 일을 "[계획]"으로 보인다. 읽기 전용 조회는 실제로 한다.
#       test   — 파일은 지정한 임시 폴더에 실제로 쓰고, 서비스·방화벽·ACL·네트워크 시험은
#                가짜 상태 파일(FM_FAKE_STATE)에 기록한다. 관리자 권한이 필요 없다.
function New-FmContext {
    param(
        [Parameter(Mandatory)] [string] $InstallRoot,
        [string] $Mode = 'real',
        [string] $LogPrefix = 'ops',
        [switch] $NonInteractive
    )
    if ($env:FM_MODE -and $Mode -eq 'real') { $Mode = $env:FM_MODE }
    if (@('real', 'dryrun', 'test') -notcontains $Mode) { throw "알 수 없는 실행 방식: $Mode" }
    if ($Mode -eq 'test') {
        if (-not $env:FM_FAKE_STATE) { throw 'test 방식에는 FM_FAKE_STATE(가짜 상태 파일 경로)가 필요합니다.' }
        if ((Resolve-FmFullPath $InstallRoot) -ieq 'C:\FolioMessenger') { throw 'test 방식은 C:\FolioMessenger를 쓰지 않습니다. 임시 폴더를 지정하세요.' }
    }
    $root = Resolve-FmFullPath $InstallRoot
    $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
    $script:Ctx = [pscustomobject]@{
        Mode           = $Mode
        InstallRoot    = $root
        Paths          = (Get-FmPaths $root)
        LogFile        = $null
        LogPrefix      = $LogPrefix
        Stamp          = $stamp
        Secrets        = New-Object System.Collections.Generic.List[string]
        NonInteractive = [bool]($NonInteractive -or $env:FM_NONINTERACTIVE -eq '1')
        Plan           = New-Object System.Collections.Generic.List[string]
    }
    return $script:Ctx
}

function Test-FmDryRun { return ($script:Ctx.Mode -eq 'dryrun') }
function Test-FmTestMode { return ($script:Ctx.Mode -eq 'test') }

function Resolve-FmFullPath([string] $Path) {
    if (-not $Path) { return $Path }
    return [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
}

# ---------------------------------------------------------------- 경로

function Get-FmPaths([string] $Root) {
    $p = [ordered]@{
        Root          = $Root
        Bin           = Join-Path $Root 'bin'
        BinPrevious   = Join-Path $Root 'bin\previous'
        Exe           = Join-Path $Root 'bin\folio-messenger.exe'
        CaddyExe      = Join-Path $Root 'bin\caddy.exe'
        WinswExe      = Join-Path $Root 'bin\winsw.exe'
        LivekitExe    = Join-Path $Root 'bin\livekit-server.exe'
        LivekitYaml   = Join-Path $Root 'config\livekit.yaml'
        LivekitSecret = Join-Path $Root 'config\livekit-secret'
        Versions      = Join-Path $Root 'bin\versions.json'
        Ops           = Join-Path $Root 'ops'
        Services      = Join-Path $Root 'services'
        Config        = Join-Path $Root 'config'
        ConfigJson    = Join-Path $Root 'config\config.json'
        ProxySecret   = Join-Path $Root 'config\proxy-secret'
        Caddy         = Join-Path $Root 'caddy'
        Caddyfile     = Join-Path $Root 'caddy\Caddyfile'
        CaddyData     = Join-Path $Root 'caddy\data'
        CaddyConfig   = Join-Path $Root 'caddy\config'
        CaddyPki      = Join-Path $Root 'caddy\data\pki\authorities\local'
        CaddyRoot     = Join-Path $Root 'caddy\data\pki\authorities\local\root.crt'
        Logs          = Join-Path $Root 'logs'
        LogsMessenger = Join-Path $Root 'logs\messenger'
        LogsCaddy     = Join-Path $Root 'logs\caddy'
        LogsBackup    = Join-Path $Root 'logs\backup'
        LogsLivekit   = Join-Path $Root 'logs\livekit'
        # Folio 서버: PostgreSQL 바이너리(처음 설치 때만 배포물에 든다), PostgREST, 부트스트랩·마이그레이션
        Pgsql         = Join-Path $Root 'pgsql'
        PgBin         = Join-Path $Root 'pgsql\bin'
        PgCtl         = Join-Path $Root 'pgsql\bin\pg_ctl.exe'
        Initdb        = Join-Path $Root 'pgsql\bin\initdb.exe'
        PostgrestExe  = Join-Path $Root 'bin\postgrest.exe'
        Folio         = Join-Path $Root 'folio'
        FolioBootstrap = Join-Path $Root 'folio\db\bootstrap.sql'
        FolioMigrations = Join-Path $Root 'folio\migrations'
        # config\folio: 백업에 들어가는 설정(설정, JWT 비밀, PostgREST 설정, 메신저 티켓 키). 백업 서비스가 읽는다.
        FolioConfig   = Join-Path $Root 'config\folio'
        FolioJson     = Join-Path $Root 'config\folio\folio.json'
        FolioJwtSecret = Join-Path $Root 'config\folio\jwt-secret'
        PostgrestConf = Join-Path $Root 'config\folio\postgrest.conf'
        FolioTicketKey = Join-Path $Root 'config\folio\messenger-ticket.pem'
        # config\folio-db: DB 비밀번호와 접속 주소. 백업에 넣지 않는다(역할마다 자기 파일만 읽는다).
        FolioDbSecrets = Join-Path $Root 'config\folio-db'
        FolioAdminUrl = Join-Path $Root 'config\folio-db\admin.url'
        FolioAdminPw  = Join-Path $Root 'config\folio-db\admin.password'
        FolioOwnerUrl = Join-Path $Root 'config\folio-db\postgres.url'
        FolioRestUrl  = Join-Path $Root 'config\folio-db\authenticator.url'
        FolioServerUrl = Join-Path $Root 'config\folio-db\folio_server.url'
        FolioBackupUrl = Join-Path $Root 'config\folio-db\folio_backup.url'
        LogsFolio     = Join-Path $Root 'logs\folio'
        LogsPostgrest = Join-Path $Root 'logs\postgrest'
        LogsPostgres  = Join-Path $Root 'logs\postgres'
        State         = Join-Path $Root 'state'
        UpdateState   = Join-Path $Root 'state\update.json'
        Endpoint      = Join-Path $Root 'endpoint.json'
        Report        = Join-Path $Root 'install-report.txt'
        MessengerBat  = Join-Path $Root 'messenger.bat'
        InstallBat    = Join-Path $Root 'install.bat'
    }
    return [pscustomobject]$p
}

function Get-FmDataPaths([string] $DataDir) {
    $d = Resolve-FmFullPath $DataDir
    return [pscustomobject]([ordered]@{
            Root        = $d
            Db          = Join-Path $d 'db'
            DbFile      = Join-Path $d 'db\messenger.db'
            Files       = Join-Path $d 'files'
            Tmp         = Join-Path $d 'tmp'
            Run         = Join-Path $d 'run'
            RunStatus   = Join-Path $d 'run\status.json'
            Backups     = Join-Path $d 'backups'
            Local       = Join-Path $d 'backups\local'
            Staging     = Join-Path $d 'backups\staging'
            LastBackup  = Join-Path $d 'backups\last_backup.json'
            RunNow      = Join-Path $d 'backups\run-now.json'
            Update      = Join-Path $d 'update'
            # Folio: PostgreSQL 클러스터(PostgreSQL 서비스만), 첨부(FolioServer만 쓴다)
            Folio       = Join-Path $d 'folio'
            FolioPg     = Join-Path $d 'folio\pg'
            FolioStorage = Join-Path $d 'folio\storage'
        })
}

function Get-FmCloudDir($Config) {
    # 설정의 cloud_dir은 사용자가 고른 클라우드 폴더다. 백업은 그 안의 FolioMessenger 폴더에 쓴다.
    return (Join-Path $Config.cloud_dir 'FolioMessenger')
}

# ---------------------------------------------------------------- 로그

function Add-FmSecret([string] $Value) {
    if ($Value -and $Value.Length -ge 4 -and $script:Ctx) { $script:Ctx.Secrets.Add($Value) }
}

function Protect-FmText([string] $Text) {
    if (-not $Text -or -not $script:Ctx) { return $Text }
    $t = $Text
    foreach ($s in $script:Ctx.Secrets) { $t = $t.Replace($s, '***') }
    $t = [regex]::Replace($t, 'fm_sess_[A-Za-z0-9_\-]+', 'fm_sess_***')
    return $t
}

function Start-FmLog {
    param([string] $Name)
    $dir = $script:Ctx.Paths.Logs
    if (Test-FmDryRun) {
        $dir = Join-Path ([System.IO.Path]::GetTempPath()) 'FolioMessenger-dryrun'
    }
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $script:Ctx.LogFile = Join-Path $dir $Name
    Write-FmLog "=== 시작: $Name (방식: $($script:Ctx.Mode), 사용자: $([Environment]::UserName))"
}

function Write-FmLog([string] $Message, [string] $Level = 'INFO') {
    if (-not $script:Ctx -or -not $script:Ctx.LogFile) { return }
    $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Level, (Protect-FmText $Message)
    try {
        [System.IO.File]::AppendAllText($script:Ctx.LogFile, $line + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

function Write-FmInfo([string] $Message) { Write-Host (Protect-FmText $Message); Write-FmLog $Message }
function Write-FmOk([string] $Message) { Write-Host ('  [통과] ' + (Protect-FmText $Message)) -ForegroundColor Green; Write-FmLog $Message 'OK' }
function Write-FmWarn([string] $Message) { Write-Host ('  [경고] ' + (Protect-FmText $Message)) -ForegroundColor Yellow; Write-FmLog $Message 'WARN' }
function Write-FmErr([string] $Message) { Write-Host ('  [실패] ' + (Protect-FmText $Message)) -ForegroundColor Red; Write-FmLog $Message 'ERROR' }
function Write-FmStep([string] $Message) { Write-Host ''; Write-Host ('== ' + $Message) -ForegroundColor Cyan; Write-FmLog "== $Message" }
function Write-FmPlan([string] $Message) {
    $script:Ctx.Plan.Add($Message)
    Write-Host ('  [계획] ' + (Protect-FmText $Message)) -ForegroundColor DarkCyan
    Write-FmLog "[계획] $Message" 'PLAN'
}

# ---------------------------------------------------------------- 파일 쓰기 (dryrun이면 건너뜀)

function Invoke-FmChange {
    # 파일 시스템을 바꾸는 일. real·test에서는 실행하고 dryrun에서는 계획만 보인다.
    param([Parameter(Mandatory)] [string] $What, [Parameter(Mandatory)] [scriptblock] $Do)
    if (Test-FmDryRun) { Write-FmPlan $What; return $null }
    Write-FmLog "변경: $What"
    return (& $Do)
}

function New-FmDirectory([string] $Path) {
    if (Test-Path -LiteralPath $Path -PathType Container) { return }
    Invoke-FmChange "폴더 만들기: $Path" { New-Item -ItemType Directory -Path $Path -Force | Out-Null } | Out-Null
}

function Write-FmTextFile {
    # UTF-8(BOM 없음)으로 원자적으로 쓴다: 임시 파일 → 바꿔치기.
    param([string] $Path, [string] $Content, [switch] $Secret)
    $what = if ($Secret) { "비밀 파일 쓰기: $Path" } else { "파일 쓰기: $Path" }
    Invoke-FmChange $what {
        $dir = Split-Path -Parent $Path
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $tmp = $Path + '.tmp-' + [guid]::NewGuid().ToString('N')
        [System.IO.File]::WriteAllText($tmp, $Content, (New-Object System.Text.UTF8Encoding($false)))
        if (Test-Path -LiteralPath $Path) {
            [System.IO.File]::Replace($tmp, $Path, [NullString]::Value)
        } else {
            [System.IO.File]::Move($tmp, $Path)
        }
    } | Out-Null
}

function Test-FmFileContent([string] $Path, [string] $Content) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    return ([System.IO.File]::ReadAllText($Path) -ceq $Content)
}

# ---------------------------------------------------------------- JSON

function ConvertTo-FmHashtable($Object) {
    if ($null -eq $Object) { return $null }
    if ($Object -is [System.Collections.IDictionary]) {
        $h = [ordered]@{}
        foreach ($k in $Object.Keys) { $h[$k] = ConvertTo-FmHashtable $Object[$k] }
        return $h
    }
    if ($Object -is [pscustomobject]) {
        $h = [ordered]@{}
        foreach ($p in $Object.PSObject.Properties) { $h[$p.Name] = ConvertTo-FmHashtable $p.Value }
        return $h
    }
    if ($Object -is [System.Collections.IEnumerable] -and -not ($Object -is [string])) {
        $list = @()
        foreach ($i in $Object) { $list += , (ConvertTo-FmHashtable $i) }
        return , $list
    }
    return $Object
}

function Read-FmJson([string] $Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    if (-not $text.Trim()) { return $null }
    return (ConvertTo-FmHashtable ($text | ConvertFrom-Json))
}

function ConvertTo-FmJsonText($Object) {
    return ($Object | ConvertTo-Json -Depth 12)
}

function Write-FmJson([string] $Path, $Object, [switch] $Secret) {
    Write-FmTextFile -Path $Path -Content (ConvertTo-FmJsonText $Object) -Secret:$Secret
}

function Get-FmValue($Table, [string] $Key, $Default = $null) {
    if ($null -eq $Table) { return $Default }
    if ($Table -is [System.Collections.IDictionary]) {
        if ($Table.Contains($Key) -and $null -ne $Table[$Key]) { return $Table[$Key] }
        return $Default
    }
    $p = $Table.PSObject.Properties[$Key]
    if ($p -and $null -ne $p.Value) { return $p.Value }
    return $Default
}

# ---------------------------------------------------------------- 설정

function Read-FmConfig {
    $cfg = Read-FmJson $script:Ctx.Paths.ConfigJson
    return $cfg
}

function Set-FmServerKeys($Config) {
    # 서버(folio-messenger.exe)가 읽는 키를 설치 쪽 키에서 만든다. 서버 설정 검사(zod)는 모르는 키를 무시한다.
    # listen·aud·ticket_public_keys·workspace_name·limits.files_total_bytes는 매번 다시 계산한다(손으로 고치지 않는다).
    $Config['listen'] = [ordered]@{ host = '127.0.0.1'; port = [int]$Config['internal_port'] }
    $ticket = Get-FmValue $Config 'ticket' $null
    if ($ticket) {
        $Config['aud'] = [string](Get-FmValue $ticket 'aud' '')
        $Config['ticket_public_keys'] = @(@(Get-FmValue $ticket 'public_keys' @()) | ForEach-Object {
            [ordered]@{ kid = [string](Get-FmValue $_ 'kid' ''); key = [string](Get-FmValue $_ 'key' '') } })
    }
    $ws = [string](Get-FmValue $Config 'workspace' '')
    $Config['workspace_name'] = $(if ($ws) { $ws } else { 'Folio' })
    $limits = Get-FmValue $Config 'limits' $null
    if (-not $limits) { $limits = [ordered]@{}; $Config['limits'] = $limits }
    $gb = [int](Get-FmValue $limits 'storage_max_gb' 50)
    $limits['storage_max_gb'] = $gb
    $limits['files_total_bytes'] = [long]$gb * 1GB
    if ($limits.Contains('file_max_mb')) { $limits.Remove('file_max_mb') }
    # 음성: LiveKit이 깔렸을 때만 둔다. 비밀은 파일(livekit-secret)에만 있고 설정에는 경로만 쓴다.
    if (Test-FmVoiceEnabled) {
        $Config['voice'] = [ordered]@{
            livekit_url     = "http://127.0.0.1:$($script:FmVoiceHttpPort)"
            api_key         = $script:FmVoiceApiKey
            api_secret_file = $script:Ctx.Paths.LivekitSecret
            token_ttl_s     = 600
        }
    } elseif ($Config.Contains('voice')) { $Config.Remove('voice') }
    # Folio: 있으면 백업 서비스가 Folio DB(pg_dump, 백업 역할)·첨부·설정 폴더를 함께 담는다. 비밀은 파일 경로만.
    if (Test-FmFolioEnabled) {
        $p = $script:Ctx.Paths
        $Config['folio'] = [ordered]@{
            pg_bin             = $p.PgBin
            backup_db_url_file = $p.FolioBackupUrl
            storage_dir        = (Get-FmDataPaths $Config['data_dir']).FolioStorage
            config_dir         = $p.FolioConfig
        }
    } elseif ($Config.Contains('folio')) { $Config.Remove('folio') }
}

function Write-FmConfig($Config) {
    Set-FmServerKeys $Config
    $Config['updated_at'] = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    Write-FmJson $script:Ctx.Paths.ConfigJson $Config
}

function Get-FmConfigForDisplay($Config) {
    # 설정 파일에는 비밀이 없지만(비밀은 proxy-secret 파일) 혹시 모를 값을 가린다.
    $copy = ConvertTo-FmHashtable $Config
    foreach ($k in @('proxy_secret', 'password', 'passphrase')) { if ($copy.Contains($k)) { $copy[$k] = '***' } }
    return $copy
}

# ---------------------------------------------------------------- 입력

function Read-FmAnswer {
    # 대화형 입력. NonInteractive이면 Answers의 값이나 기본값을 쓴다.
    param([string] $Prompt, [string] $Default, $Answers, [string] $Key, [scriptblock] $Validate)
    if ($Answers -and $Key -and $Answers.Contains($Key) -and $null -ne $Answers[$Key]) {
        $v = [string]$Answers[$Key]
        if ($Validate) { $err = & $Validate $v; if ($err) { throw "응답 파일의 $Key 값이 잘못됐습니다: $err" } }
        return $v
    }
    if ($script:Ctx.NonInteractive) {
        if ($null -ne $Default -and $Default -ne '') {
            if ($Validate) { $err = & $Validate $Default; if ($err) { throw "기본값을 쓸 수 없습니다($Key=$Default): $err" } }
            return $Default
        }
        throw "입력이 필요합니다($Key). 대화형으로 실행하거나 응답 파일에 넣으세요."
    }
    while ($true) {
        $label = if ($Default) { "$Prompt [$Default]" } else { $Prompt }
        $v = Read-Host $label
        if (-not $v) { $v = $Default }
        if (-not $v) { Write-Host '  값을 넣어 주세요.' -ForegroundColor Yellow; continue }
        $v = $v.Trim().Trim('"')
        if ($Validate) {
            $err = & $Validate $v
            if ($err) { Write-Host "  $err" -ForegroundColor Yellow; continue }
        }
        return $v
    }
}

function Read-FmYes([string] $Prompt, [switch] $AssumeYes) {
    if ($AssumeYes) { return $true }
    if ($script:Ctx.NonInteractive) { return $false }
    $v = Read-Host "$Prompt (Y/N)"
    return ($v -match '^\s*(y|yes|예|ㅛ)\s*$')
}

function Read-FmConfirmWord {
    # 되돌릴 수 없는 일: 낱말을 그대로 입력해야 진행한다(설계 12.3).
    # 한글 입력이 어려운 콘솔을 위해 영문 낱말도 받는다.
    param([string] $Word, [string] $Alias, [string] $Given)
    if ($Given) { return ($Given -ceq $Word -or $Given -ceq $Alias) }
    if ($script:Ctx.NonInteractive) { return $false }
    $v = Read-Host "진행하려면 '$Word'(또는 $Alias)를 입력하세요"
    return ($v -and ($v.Trim() -ceq $Word -or $v.Trim() -ceq $Alias))
}

function Read-FmSecretOnce([string] $Prompt) {
    $sec = Read-Host -AsSecureString $Prompt
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

function Read-FmBackupPassword {
    # 백업 암호. 화면에 보이지 않고 저장하지 않는다(설계 12.5). 확인용으로 두 번 받는다.
    param([switch] $Confirm)
    if ($script:Ctx.NonInteractive) {
        if ($env:FM_BACKUP_PASSWORD) { $p = $env:FM_BACKUP_PASSWORD; Add-FmSecret $p; return $p }
        throw '백업 암호가 필요합니다. 대화형으로 실행하세요.'
    }
    while ($true) {
        $a = Read-FmSecretOnce '백업 암호(화면에 보이지 않음)'
        if ($a.Length -lt 12) { Write-Host '  12자 이상으로 정하세요. 낱말 네댓 개를 이어 쓰기를 권합니다.' -ForegroundColor Yellow; continue }
        if ($Confirm) {
            $b = Read-FmSecretOnce '백업 암호 확인(한 번 더)'
            if ($a -cne $b) { Write-Host '  두 번 넣은 값이 다릅니다. 다시 넣어 주세요.' -ForegroundColor Yellow; continue }
        }
        Add-FmSecret $a
        return $a
    }
}

# ---------------------------------------------------------------- 외부 프로그램

function ConvertTo-FmArgString([string[]] $Arguments) {
    # Windows 명령줄 인용 규칙(CommandLineToArgvW). 경로를 이어 붙여 명령을 만들지 않고 인자마다 인용한다.
    $parts = foreach ($a in $Arguments) {
        if ($null -eq $a) { $a = '' }
        if ($a -ne '' -and $a -notmatch '[\s"]') { $a; continue }
        $sb = New-Object System.Text.StringBuilder
        [void]$sb.Append('"')
        $bs = 0
        foreach ($ch in $a.ToCharArray()) {
            if ($ch -eq [char]92) { $bs++; continue }
            if ($ch -eq [char]34) { [void]$sb.Append([char]92, 2 * $bs + 1); [void]$sb.Append('"'); $bs = 0; continue }
            if ($bs) { [void]$sb.Append([char]92, $bs); $bs = 0 }
            [void]$sb.Append($ch)
        }
        if ($bs) { [void]$sb.Append([char]92, 2 * $bs) }
        [void]$sb.Append('"')
        $sb.ToString()
    }
    return ($parts -join ' ')
}

function Invoke-FmProcess {
    # 프로그램을 실행하고 표준 출력·오류·종료 코드를 돌려준다. 비밀은 StdinText로만 넘긴다(argv에 두지 않는다).
    param([Parameter(Mandatory)] [string] $FilePath, [string[]] $Arguments = @(), [string] $StdinText, [int] $TimeoutSec = 600)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = ConvertTo-FmArgString $Arguments
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $proc = [System.Diagnostics.Process]::Start($psi)
    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    if ($StdinText) {
        $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($StdinText + "`n")
        $proc.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        $proc.StandardInput.BaseStream.Flush()
    }
    $proc.StandardInput.Close()
    if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
        try { $proc.Kill() } catch { }
        throw "시간 초과: $(Split-Path -Leaf $FilePath)"
    }
    $proc.WaitForExit()
    return [pscustomobject]@{ ExitCode = $proc.ExitCode; StdOut = $outTask.Result; StdErr = $errTask.Result }
}

function Invoke-FmExe {
    # 서버 실행 파일의 하위 명령(계약: messenger/installer/README.md "실행 파일 하위 명령").
    # 표준 출력은 JSON 객체 한 개다. -Mutating인 명령은 dryrun에서 실행하지 않는다.
    param(
        [Parameter(Mandatory)] [string[]] $Arguments,
        [string] $Exe,
        [string] $StdinText,
        [switch] $Mutating,
        [switch] $AllowFailure,
        [int] $TimeoutSec = 900
    )
    if (-not $Exe) { $Exe = $script:Ctx.Paths.Exe }
    $name = Split-Path -Leaf $Exe
    $shown = "$name $($Arguments -join ' ')"
    if ($Mutating -and (Test-FmDryRun)) { Write-FmPlan "실행: $shown"; return [pscustomobject]@{ ok = $true; dryrun = $true } }
    if (-not (Test-Path -LiteralPath $Exe)) { throw "실행 파일이 없습니다: $Exe" }
    Write-FmLog "실행: $shown"
    $r = Invoke-FmProcess -FilePath $Exe -Arguments $Arguments -StdinText $StdinText -TimeoutSec $TimeoutSec
    $json = $null
    $text = ($r.StdOut | Out-String).Trim()
    if ($text) {
        try { $json = $text | ConvertFrom-Json } catch { $json = $null }
    }
    if ($r.StdErr) { Write-FmLog ("stderr: " + $r.StdErr.Trim()) 'DEBUG' }
    if ($r.ExitCode -ne 0 -and -not $AllowFailure) {
        $msg = if ($json -and $json.PSObject.Properties['error']) { [string]$json.error } else { ($r.StdErr + ' ' + $text).Trim() }
        throw "$name $($Arguments[0]) 실패(종료 코드 $($r.ExitCode)): $(Protect-FmText $msg)"
    }
    if ($null -eq $json) { $json = [pscustomobject]@{ ok = ($r.ExitCode -eq 0); raw = $text } }
    $json | Add-Member -NotePropertyName exit_code -NotePropertyValue $r.ExitCode -Force
    return $json
}

# ---------------------------------------------------------------- 그 밖

function Get-FmRandomSecret([int] $Bytes = 32) {
    $buf = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buf) } finally { $rng.Dispose() }
    return ([Convert]::ToBase64String($buf).TrimEnd('=').Replace('+', '-').Replace('/', '_'))
}

function Get-FmFileSha256([string] $Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $fs = [System.IO.File]::OpenRead($Path)
    try { return (-join ($sha.ComputeHash($fs) | ForEach-Object { $_.ToString('x2') })) }
    finally { $fs.Dispose(); $sha.Dispose() }
}

function Test-FmIsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Format-FmBytes([double] $Bytes) {
    if ($Bytes -ge 1GB) { return ('{0:N1} GB' -f ($Bytes / 1GB)) }
    if ($Bytes -ge 1MB) { return ('{0:N1} MB' -f ($Bytes / 1MB)) }
    if ($Bytes -ge 1KB) { return ('{0:N0} KB' -f ($Bytes / 1KB)) }
    return ('{0:N0} B' -f $Bytes)
}

function Wait-FmUntil {
    param([scriptblock] $Condition, [int] $TimeoutSec = 60, [int] $IntervalMs = 1000)
    # test 방식은 가짜 상태라 오래 기다릴 일이 없다(실패 경로 시험을 빠르게).
    if ($env:FM_MODE -eq 'test') { $TimeoutSec = [Math]::Min($TimeoutSec, 4); $IntervalMs = [Math]::Min($IntervalMs, 500) }
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (& $Condition) { return $true }
        Start-Sleep -Milliseconds $IntervalMs
    }
    return [bool](& $Condition)
}
