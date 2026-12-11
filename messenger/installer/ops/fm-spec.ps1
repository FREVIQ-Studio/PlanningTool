# fm-spec.ps1 — 시스템을 건드리지 않는 순수 함수
# 값 검증, 서비스 SID, 폴더 권한 계획, Caddyfile, WinSW 설정, endpoint.json, 결과 표.
# 모두 입력만으로 결과가 정해지므로 Pester로 시험한다.

# ---------------------------------------------------------------- 잘 알려진 SID (언어와 무관)

$script:SidSystem = 'S-1-5-18'
$script:SidAdmins = 'S-1-5-32-544'
$script:SidUsers = 'S-1-5-32-545'
$script:SidAuthUsers = 'S-1-5-11'
$script:SidEveryone = 'S-1-1-0'
$script:SidInteractive = 'S-1-5-4'
$script:SidBroadSet = @($script:SidUsers, $script:SidAuthUsers, $script:SidEveryone, $script:SidInteractive)

function Get-FmServiceSid([string] $ServiceName) {
    # NT SERVICE\<이름>의 SID는 이름에서 정해진다: S-1-5-80- + SHA1(대문자 이름, UTF-16LE)의 32비트 다섯 개.
    # 서비스를 만들기 전에도 계산되고, 계정 이름을 번역하지 않으므로 Windows 언어와 무관하다.
    $bytes = [System.Text.Encoding]::Unicode.GetBytes($ServiceName.ToUpperInvariant())
    $sha = [System.Security.Cryptography.SHA1]::Create()
    try { $h = $sha.ComputeHash($bytes) } finally { $sha.Dispose() }
    $parts = for ($i = 0; $i -lt 20; $i += 4) { [BitConverter]::ToUInt32($h, $i) }
    return ('S-1-5-80-' + ($parts -join '-'))
}

function Get-FmSids {
    return [pscustomobject]@{
        Messenger = Get-FmServiceSid 'FolioMessenger'
        Caddy     = Get-FmServiceSid 'FolioMessengerCaddy'
        Backup    = Get-FmServiceSid 'FolioMessengerBackup'
        LiveKit   = Get-FmServiceSid $script:FmVoiceService
        Pg        = Get-FmServiceSid $script:FmFolioPgService
        Rest      = Get-FmServiceSid $script:FmFolioRestService
        Folio     = Get-FmServiceSid $script:FmFolioService
    }
}

# ---------------------------------------------------------------- 값 검증 (오류 문장을 돌려준다. 맞으면 $null)

function Test-FmIPv4Text([string] $Value) {
    $ip = $null
    if ($Value -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { return 'IPv4 주소 형식(예: 203.0.113.10)으로 넣어 주세요.' }
    if (-not [System.Net.IPAddress]::TryParse($Value, [ref]$ip)) { return '올바른 IP 주소가 아닙니다.' }
    $b = $ip.GetAddressBytes()
    if ($b[0] -eq 0 -or $b[0] -eq 127 -or $b[0] -ge 224) { return '이 주소는 쓸 수 없습니다(0.x, 127.x, 멀티캐스트).' }
    return $null
}

function Test-FmPrivateIPv4([string] $Value) {
    $ip = [System.Net.IPAddress]::Parse($Value)
    $b = $ip.GetAddressBytes()
    return ($b[0] -eq 10 -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168) -or ($b[0] -eq 169 -and $b[1] -eq 254) -or ($b[0] -eq 100 -and $b[1] -ge 64 -and $b[1] -le 127))
}

function Test-FmPublicIPText([string] $Value) {
    $e = Test-FmIPv4Text $Value
    if ($e) { return $e }
    if (Test-FmPrivateIPv4 $Value) { return '내부(사설) 주소입니다. 공유기 바깥에서 보이는 공인 IP를 넣어 주세요.' }
    return $null
}

function Test-FmPortText([string] $Value, [switch] $AllowReserved) {
    $n = 0
    if (-not [int]::TryParse($Value, [ref]$n) -or $n -lt 1 -or $n -gt 65535) { return '1~65535 사이의 숫자로 넣어 주세요.' }
    if (-not $AllowReserved -and $script:FmReservedPorts -contains $n) {
        return "$n 번 포트는 이 PC에서 다른 서비스(SVN)가 씁니다. 메신저는 다른 포트(예: $($script:FmDefaultPort))를 씁니다."
    }
    return $null
}

function Test-FmDirText([string] $Value) {
    if (-not $Value) { return '경로를 넣어 주세요.' }
    if (-not [System.IO.Path]::IsPathRooted($Value) -or $Value -notmatch '^[A-Za-z]:\\') { return '드라이브 문자로 시작하는 전체 경로(예: D:\FolioMessengerData)로 넣어 주세요.' }
    if ($Value.IndexOfAny([System.IO.Path]::GetInvalidPathChars()) -ge 0) { return '경로에 쓸 수 없는 글자가 있습니다.' }
    if ($Value -match '^[A-Za-z]:\\?$') { return '드라이브의 맨 위가 아니라 폴더를 정해 주세요.' }
    return $null
}

function Test-FmDataDirText([string] $Value, [string] $InstallRoot) {
    $e = Test-FmDirText $Value
    if ($e) { return $e }
    $full = Resolve-FmFullPath $Value
    if ($InstallRoot -and ($full -ieq $InstallRoot -or $full.StartsWith($InstallRoot + '\', [StringComparison]::OrdinalIgnoreCase))) {
        return '데이터 폴더는 프로그램 폴더 밖에 둡니다.'
    }
    return $null
}

# ---------------------------------------------------------------- 폴더 권한 계획 (설계 3.4)

# Rights: 'Full' | 'Modify' | 'ReadExecute' | 'Read' | 'DenyWrite'
# Scope:  'All'(이 폴더·하위 폴더·파일) | 'This'(이 폴더만) | 'ThisAndFiles'(이 폴더와 바로 아래 파일)
function New-FmAce([string] $Sid, [string] $Rights, [string] $Scope = 'All', [string] $Type = 'Allow') {
    return [pscustomobject]@{ Sid = $Sid; Rights = $Rights; Scope = $Scope; Type = $Type }
}

function Get-FmAclPlan {
    # 돌려주는 것: 경로마다 { Path, Protected(상속 끊기), Kind('Dir'|'File'), Aces, Optional }.
    # Optional: 다른 프로그램이 나중에 만드는 폴더(Caddy 사설 CA). 아직 없으면 건너뛰고, 생긴 뒤 다시 맞춘다.
    # Protected 폴더는 이 ACE만 남긴다. Protected가 아닌 폴더는 위에서 물려받은 것에 ACE를 더한다.
    param($Paths, [string] $DataDir, [string] $CloudBackupDir)
    $s = Get-FmSids
    $admin = @((New-FmAce $script:SidSystem 'Full'), (New-FmAce $script:SidAdmins 'Full'))
    $d = Get-FmDataPaths $DataDir
    $plan = New-Object System.Collections.Generic.List[object]
    function Add-Plan($Path, [bool] $Protected, $Aces, $Kind = 'Dir', [bool] $Optional = $false) {
        $plan.Add([pscustomobject]@{ Path = $Path; Protected = $Protected; Kind = $Kind; Aces = @($Aces); Optional = $Optional })
    }

    # 프로그램 폴더: SYSTEM·관리자만 물려준다. 서비스 계정은 지나가기만(이 폴더만 읽기).
    Add-Plan $Paths.Root $true ($admin + @(
            (New-FmAce $s.Messenger 'ReadExecute' 'This'), (New-FmAce $s.Caddy 'ReadExecute' 'This'), (New-FmAce $s.Backup 'ReadExecute' 'This')))
    Add-Plan $Paths.Bin $false @((New-FmAce $s.Messenger 'ReadExecute'), (New-FmAce $s.Caddy 'ReadExecute'), (New-FmAce $s.Backup 'ReadExecute'))
    Add-Plan $Paths.Services $false @((New-FmAce $s.Messenger 'ReadExecute' 'This'), (New-FmAce $s.Backup 'ReadExecute' 'This'))
    Add-Plan (Join-Path $Paths.Services 'FolioMessenger') $false @((New-FmAce $s.Messenger 'ReadExecute'))
    Add-Plan (Join-Path $Paths.Services 'FolioMessengerBackup') $false @((New-FmAce $s.Backup 'ReadExecute'))
    # 설정: 메신저·백업이 읽는다. 프록시 비밀은 메신저만(Caddy는 자기 Caddyfile에서 읽는다).
    Add-Plan $Paths.Config $false @((New-FmAce $s.Messenger 'ReadExecute'), (New-FmAce $s.Backup 'ReadExecute'))
    Add-Plan $Paths.ProxySecret $true ($admin + @((New-FmAce $s.Messenger 'Read'))) 'File'
    # Caddy 폴더: Caddy만(사설 CA 개인 키, 프록시 비밀이 든 Caddyfile).
    Add-Plan $Paths.Caddy $true ($admin + @((New-FmAce $s.Caddy 'Modify')))
    # 사설 CA 폴더(루트·중간 인증서와 키)만 백업 서비스가 읽는다: 매일 암호화 백업에 넣어 복구 때 같은 루트를 되살린다(설계 12.5).
    # 읽기만 준다(쓰기·지우기 없음). 이 폴더는 Caddy가 처음 시작할 때 만들므로 설치 5단계에서 CA가 생긴 뒤 건다.
    Add-Plan $Paths.CaddyPki $false @((New-FmAce $s.Backup 'Read')) 'Dir' $true
    # 로그: 서비스마다 자기 폴더만 쓴다.
    Add-Plan $Paths.Logs $false @((New-FmAce $s.Messenger 'ReadExecute' 'This'), (New-FmAce $s.Caddy 'ReadExecute' 'This'), (New-FmAce $s.Backup 'ReadExecute' 'This'))
    Add-Plan $Paths.LogsMessenger $false @((New-FmAce $s.Messenger 'Modify'))
    Add-Plan $Paths.LogsCaddy $false @((New-FmAce $s.Caddy 'Modify'))
    Add-Plan $Paths.LogsBackup $false @((New-FmAce $s.Backup 'Modify'))

    # 데이터 폴더: 상속을 끊는다. 다른 사용자 그룹에 권한이 없다. 백업 서비스는 전체를 읽는다.
    # 메신저는 맨 위에 messenger.lock(중복 실행 방지)을 만든다: 이 폴더와 바로 아래 파일만 쓴다(하위 폴더로 퍼지지 않음).
    Add-Plan $d.Root $true ($admin + @((New-FmAce $s.Messenger 'Modify' 'ThisAndFiles'), (New-FmAce $s.Backup 'ReadExecute')))
    foreach ($sub in @($d.Db, $d.Files, $d.Tmp, $d.Run)) { Add-Plan $sub $false @((New-FmAce $s.Messenger 'Modify')) }
    # backups\: 백업 서비스가 쓴다. 메신저는 last_backup.json·backup.lock만 읽고(이 폴더와 바로 아래 파일), local\에만 쓴다.
    Add-Plan $d.Backups $false @((New-FmAce $s.Backup 'Modify'), (New-FmAce $s.Messenger 'Read' 'ThisAndFiles'))
    Add-Plan $d.Local $false @((New-FmAce $s.Messenger 'Modify'))
    # update\: 업데이트 직전 DB 사본. 관리자만.
    Add-Plan $d.Update $true $admin

    # 음성(LiveKit): 자기 실행 파일·설정·키 파일·로그만. 데이터 폴더와 Caddy 폴더에는 권한이 없다.
    # livekit-secret(메신저가 토큰을 서명한다)은 메신저만, livekit.yaml(같은 비밀을 keys에 담는다)은 LiveKit만 읽는다.
    # LiveKit의 key_file은 Windows에서 쓸 수 없다(파일 권한 비트 검사가 늘 실패한다: 0단계 확인). 그래서 설정 파일 자체를 비밀로 다룬다.
    if (Test-FmVoiceEnabled) {
        $lk = $s.LiveKit
        $plan[0].Aces = @($plan[0].Aces) + @((New-FmAce $lk 'ReadExecute' 'This'))
        foreach ($i in $plan) {
            if ($i.Path -eq $Paths.Bin) { $i.Aces = @($i.Aces) + @((New-FmAce $lk 'ReadExecute')) }
            if ($i.Path -eq $Paths.Services) { $i.Aces = @($i.Aces) + @((New-FmAce $lk 'ReadExecute' 'This')) }
            if ($i.Path -eq $Paths.Config) { $i.Aces = @($i.Aces) + @((New-FmAce $lk 'ReadExecute' 'This')) }
            if ($i.Path -eq $Paths.Logs) { $i.Aces = @($i.Aces) + @((New-FmAce $lk 'ReadExecute' 'This')) }
        }
        Add-Plan (Join-Path $Paths.Services $script:FmVoiceService) $false @((New-FmAce $lk 'ReadExecute'))
        Add-Plan $Paths.LivekitYaml $true ($admin + @((New-FmAce $lk 'Read'))) 'File'
        Add-Plan $Paths.LivekitSecret $true ($admin + @((New-FmAce $s.Messenger 'Read'))) 'File'
        Add-Plan $Paths.LogsLivekit $false @((New-FmAce $lk 'Modify'))
    }

    # Folio 서버(설계 3.1): 서비스마다 자기 실행 파일·설정·로그·데이터만. 메신저 서비스는 Folio 설정·DB·첨부에 권한이 없다.
    if (Test-FmFolioEnabled) {
        $pg = $s.Pg; $rest = $s.Rest; $fo = $s.Folio
        $plan[0].Aces = @($plan[0].Aces) + @((New-FmAce $pg 'ReadExecute' 'This'), (New-FmAce $rest 'ReadExecute' 'This'), (New-FmAce $fo 'ReadExecute' 'This'))
        foreach ($i in $plan) {
            if ($i.Path -eq $Paths.Bin) { $i.Aces = @($i.Aces) + @((New-FmAce $rest 'ReadExecute'), (New-FmAce $fo 'ReadExecute')) }
            if ($i.Path -eq $Paths.Services) { $i.Aces = @($i.Aces) + @((New-FmAce $rest 'ReadExecute' 'This'), (New-FmAce $fo 'ReadExecute' 'This')) }
            if ($i.Path -eq $Paths.Config) { $i.Aces = @($i.Aces) + @((New-FmAce $rest 'ReadExecute' 'This'), (New-FmAce $fo 'ReadExecute' 'This')) }
            if ($i.Path -eq $Paths.Logs) { $i.Aces = @($i.Aces) + @((New-FmAce $pg 'ReadExecute' 'This'), (New-FmAce $rest 'ReadExecute' 'This'), (New-FmAce $fo 'ReadExecute' 'This')) }
            if ($i.Path -eq $d.Root) { $i.Aces = @($i.Aces) + @((New-FmAce $pg 'ReadExecute' 'This'), (New-FmAce $fo 'ReadExecute' 'This')) }
        }
        # PostgreSQL 바이너리: DB 서비스, PostgREST(libpq.dll), 백업 서비스(pg_dump)가 읽는다.
        # 사용자 그룹 읽기도 둔다: initdb·pg_ctl은 관리자 권한을 버린 제한 토큰으로 자기를 다시 실행하므로 관리자 권한만으로는 자기 파일을 못 읽는다.
        Add-Plan $Paths.Pgsql $false @((New-FmAce $pg 'ReadExecute'), (New-FmAce $rest 'ReadExecute'), (New-FmAce $s.Backup 'ReadExecute'), (New-FmAce $script:SidUsers 'ReadExecute'))
        Add-Plan (Join-Path $Paths.Services $script:FmFolioRestService) $false @((New-FmAce $rest 'ReadExecute'))
        Add-Plan (Join-Path $Paths.Services $script:FmFolioService) $false @((New-FmAce $fo 'ReadExecute'))
        # config\folio: 백업에 담는 설정. 메신저는 못 읽는다(상속을 끊는다). 파일마다 쓰는 서비스만 더한다.
        Add-Plan $Paths.FolioConfig $true ($admin + @((New-FmAce $s.Backup 'ReadExecute'), (New-FmAce $rest 'ReadExecute' 'This'), (New-FmAce $fo 'ReadExecute' 'This')))
        Add-Plan $Paths.FolioJson $false @((New-FmAce $fo 'Read')) 'File'
        Add-Plan $Paths.FolioJwtSecret $false @((New-FmAce $fo 'Read'), (New-FmAce $rest 'Read')) 'File'
        Add-Plan $Paths.PostgrestConf $false @((New-FmAce $rest 'Read')) 'File'
        Add-Plan $Paths.FolioTicketKey $false @((New-FmAce $fo 'Read')) 'File' $true
        # config\folio-db: DB 비밀번호·접속 주소. 백업에 넣지 않는다. 접속 주소는 그 역할을 쓰는 서비스 하나만 읽는다.
        Add-Plan $Paths.FolioDbSecrets $true ($admin + @((New-FmAce $rest 'ReadExecute' 'This'), (New-FmAce $fo 'ReadExecute' 'This'), (New-FmAce $s.Backup 'ReadExecute' 'This')))
        Add-Plan $Paths.FolioRestUrl $true ($admin + @((New-FmAce $rest 'Read'))) 'File'
        Add-Plan $Paths.FolioServerUrl $true ($admin + @((New-FmAce $fo 'Read'))) 'File'
        Add-Plan $Paths.FolioBackupUrl $true ($admin + @((New-FmAce $s.Backup 'Read'))) 'File'
        Add-Plan $Paths.LogsPostgres $false @((New-FmAce $pg 'Modify'))
        Add-Plan $Paths.LogsPostgrest $false @((New-FmAce $rest 'Modify'))
        Add-Plan $Paths.LogsFolio $false @((New-FmAce $fo 'Modify'))
        # 데이터: DB 클러스터는 PostgreSQL 서비스만(백업은 pg_dump로 한다). 첨부는 FolioServer가 쓰고 백업 서비스는 물려받은 읽기.
        Add-Plan $d.Folio $false @((New-FmAce $pg 'ReadExecute' 'This'), (New-FmAce $fo 'ReadExecute' 'This'))
        Add-Plan $d.FolioPg $true ($admin + @((New-FmAce $pg 'Modify'))) 'Dir' $true
        Add-Plan $d.FolioStorage $false @((New-FmAce $fo 'Modify'))
    }

    # 클라우드 폴더: 사용자 권한(동기화 프로그램이 읽어야 한다)은 그대로 두고 백업 서비스 쓰기만 더한다.
    # 메신저 서비스는 명시적으로 쓰기·지우기를 막는다.
    if ($CloudBackupDir) {
        Add-Plan $CloudBackupDir $false @((New-FmAce $s.Backup 'Modify'), (New-FmAce $s.Messenger 'DenyWrite' 'All' 'Deny'))
    }
    return $plan
}

function Get-FmDataSubdirs([string] $DataDir) {
    $d = Get-FmDataPaths $DataDir
    $dirs = @($d.Root, $d.Db, $d.Files, $d.Tmp, $d.Run, $d.Backups, $d.Local, $d.Staging, $d.Update)
    # Folio DB 클러스터 폴더(folio\pg)는 initdb가 만든다.
    if (Test-FmFolioEnabled) { $dirs += @($d.Folio, $d.FolioStorage) }
    return $dirs
}

# ---------------------------------------------------------------- Caddyfile (설계 4.4, 4.5)

function ConvertTo-FmCaddyPath([string] $Path) { return ('"' + $Path.Replace('\', '/') + '"') }

function New-FmCaddyfile {
    param($Config, $Paths, [string] $ProxySecret)
    $ip = $Config.public_ip
    $port = [int]$Config.server_port
    # 인증서는 공인 IP 하나로만 낸다. 같은 망용 내부 주소(lan_ip)는 endpoint.json의 둘째 주소로만 쓴다.
    # IP로 붙으면 SNI가 없어서, 내부 IP용 인증서를 따로 두면 공유기 너머 접속(이 PC에서는 내부 IP로 들어온다)에
    # 그 인증서가 나갈 수 있다. 그래서 둘째 주소로 붙는 클라이언트는 인증서 이름과 Host를 공인 IP로 검증·전송한다.
    $hosts = @("https://${ip}:$port")
    $maxMb = 26   # 파일 한 개 25MB(설계 O-6) + 요청 머리
    $mode = Get-FmValue $Config 'tls_mode' 'pinned'
    $nl = "`r`n"
    $lines = @(
        '# Folio 메신저 Caddy 설정. install.bat / messenger.bat config가 만든다. 손으로 고치지 않는다.',
        '{',
        "`tadmin off",
        "`tpersist_config off",
        "`tauto_https disable_redirects",
        "`thttps_port $port",
        "`tstorage file_system $(ConvertTo-FmCaddyPath $Paths.CaddyData)",
        "`tdefault_sni $ip"
    )
    if ($mode -eq 'pinned') { $lines += "`tskip_install_trust" }
    $lines += @(
        "`tservers {",
        "`t`tmax_header_size 16KB",
        "`t`ttimeouts {",
        "`t`t`tread_header 10s",
        "`t`t`tidle 5m",
        "`t`t}",
        "`t}",
        "`tlog {",
        "`t`toutput file $(ConvertTo-FmCaddyPath (Join-Path $Paths.LogsCaddy 'caddy.log')) {",
        "`t`t`troll_size 10MiB",
        "`t`t`troll_keep 30",
        "`t`t}",
        "`t`tformat json",
        "`t}",
        '}',
        '',
        (($hosts -join ', ') + ' {')
    )
    if ($mode -eq 'pinned') {
        # 잎 수명은 중간 인증서(기본 7일)보다 짧아야 한다. 72시간(0단계 결과 4.3)
        $lines += @("`ttls {", "`t`tprotocols tls1.2 tls1.3", "`t`tissuer internal {", "`t`t`tlifetime 72h", "`t`t}", "`t}")
    } else {
        $lines += @("`ttls {", "`t`tprotocols tls1.2 tls1.3", "`t`tissuer acme {", "`t`t`tprofile shortlived", "`t`t}", "`t}")
    }
    $body = @(
        "request_body {",
        # MiB: Caddy의 MB는 1000*1000이라 26MB(26,000,000)는 25MiB 파일(26,214,400)보다 작다(실제 설치 시험에서 25MB 첨부가 끊겼다)
        "`tmax_size ${maxMb}MiB",
        "}",
        "reverse_proxy 127.0.0.1:$([int]$Config.internal_port) {",
        "`theader_up X-Folio-Proxy-Secret `"$ProxySecret`"",
        "`theader_up X-Real-IP {remote_host}",
        "`theader_up -X-Forwarded-For",
        "}"
    )
    if (Test-FmFolioEnabled) {
        # Folio 서버(설계 3.1): 같은 포트에서 경로로 나눈다. Caddy는 바깥에서 온 X-Forwarded-For를 믿지 않고 접속 주소로 다시 쓴다.
        # 프록시 비밀은 보내지 않는다(FolioServer는 apikey와 JWT로 막는다). 본문 한도는 버킷 기본 한도(50MB)와 multipart 머리.
        $lines += @(
            "`t@folio path /rest/v1* /auth/v1* /storage/v1* /realtime/v1* /functions/v1*",
            "`thandle @folio {",
            "`t`trequest_body {",
            "`t`t`tmax_size 60MiB",
            "`t`t}",
            "`t`treverse_proxy 127.0.0.1:$($script:FmFolioPort) {",
            "`t`t`theader_up X-Forwarded-For {remote_host}",
            "`t`t`theader_up -X-Real-IP",
            "`t`t}",
            "`t}"
        )
    }
    if (Test-FmVoiceEnabled) {
        # 음성(설계 selfhost-voice 3장): 같은 포트에서 경로로 나눈다.
        # /rtc는 LiveKit 신호(WebSocket). 웹훅은 LiveKit이 127.0.0.1로 직접 부르므로 바깥에서는 404.
        $lines += @(
            "`thandle /v1/voice/webhook* {",
            "`t`trespond 404",
            "`t}",
            "`thandle /rtc* {",
            "`t`treverse_proxy 127.0.0.1:$($script:FmVoiceHttpPort) {",
            "`t`t`theader_up X-Real-IP {remote_host}",
            "`t`t`theader_up -X-Forwarded-For",
            "`t`t}",
            "`t}"
        )
    }
    if ((Test-FmVoiceEnabled) -or (Test-FmFolioEnabled)) {
        $lines += "`thandle {"
        $lines += @($body | ForEach-Object { "`t`t" + $_ })
        $lines += "`t}"
    } else {
        $lines += @($body | ForEach-Object { "`t" + $_ })
    }
    $lines += @('}', '')
    return ($lines -join $nl)
}

# ---------------------------------------------------------------- WinSW 서비스 설정

function ConvertTo-FmXmlText([string] $Value) { return [System.Security.SecurityElement]::Escape($Value) }

function Get-FmServiceSpecs($Paths, [string] $DataDir) {
    $cfg = $Paths.ConfigJson
    return @(
        # 메신저·백업: WinSW로 감싼다. 감싸개가 강제 종료되면 Node가 고아로 남으므로 --exit-with-parent(0단계 결과 6.1)
        [pscustomobject]@{
            Name = 'FolioMessenger'; Display = 'Folio Messenger'; Kind = 'winsw'
            Description = 'Folio 팀 메신저 서버(127.0.0.1에서만 듣는다).'
            Exe = $Paths.Exe; Arguments = @('serve', '--config', $cfg, '--exit-with-parent'); LogDir = $Paths.LogsMessenger; Env = @{}
        },
        # Caddy: WinSW 없이 Caddy의 Windows 서비스 지원으로 sc.exe에 직접 등록한다(0단계 결과 6.1)
        [pscustomobject]@{
            Name = 'FolioMessengerCaddy'; Display = 'Folio Messenger TLS (Caddy)'; Kind = 'native'
            Description = 'Folio 메신저 TLS 종료와 역방향 프록시.'
            Exe = $Paths.CaddyExe; Arguments = @('run', '--config', $Paths.Caddyfile, '--adapter', 'caddyfile'); LogDir = $Paths.LogsCaddy; Env = @{}
        },
        [pscustomobject]@{
            Name = 'FolioMessengerBackup'; Display = 'Folio Messenger Backup'; Kind = 'winsw'
            Description = 'Folio 메신저 백업: 공개 키로 암호화해 클라우드 드라이브 폴더에 쓴다.'
            Exe = $Paths.Exe; Arguments = @('backup-service', '--config', $cfg, '--exit-with-parent'); LogDir = $Paths.LogsBackup; Env = @{}
        }
    ) + @(Get-FmVoiceServiceSpecs $Paths) + @(Get-FmFolioServiceSpecs $Paths $DataDir)
}

function Get-FmFolioServiceSpecs($Paths, [string] $DataDir) {
    if (-not (Test-FmFolioEnabled)) { return @() }
    if (-not $DataDir) { throw 'Folio 서비스 설정에는 데이터 폴더가 필요합니다.' }
    $d = Get-FmDataPaths $DataDir
    $sys = $env:SystemRoot; if (-not $sys) { $sys = 'C:\Windows' }
    return @(
        # PostgreSQL: pg_ctl의 Windows 서비스 모드로 sc.exe에 직접 등록한다(pg_ctl register가 만드는 것과 같은 binPath).
        # 서비스를 멈추면 pg_ctl이 빠른 종료(fast)를 보낸다.
        [pscustomobject]@{
            Name = $script:FmFolioPgService; Display = 'Folio Server DB (PostgreSQL)'; Kind = 'native'
            Description = 'Folio 서버 DB(PostgreSQL, 127.0.0.1에서만 듣는다).'
            Exe = $Paths.PgCtl; Arguments = @('runservice', '-N', $script:FmFolioPgService, '-D', $d.FolioPg, '-w'); LogDir = $Paths.LogsPostgres; Env = @{}; Depends = @()
        },
        # PostgREST: libpq.dll을 pgsql\bin에서 찾는다(PATH). 비밀은 설정 파일이 @파일로 읽는다.
        [pscustomobject]@{
            Name = $script:FmFolioRestService; Display = 'Folio Server REST (PostgREST)'; Kind = 'winsw'
            Description = 'Folio 서버 REST(PostgREST, 127.0.0.1에서만 듣는다).'
            Exe = $Paths.PostgrestExe; Arguments = @($Paths.PostgrestConf); LogDir = $Paths.LogsPostgrest
            Env = [ordered]@{ PATH = "$($Paths.PgBin);$sys\System32;$sys" }; Depends = @($script:FmFolioPgService)
        },
        [pscustomobject]@{
            Name = $script:FmFolioService; Display = 'Folio Server'; Kind = 'winsw'
            Description = 'Folio 서버: 로그인, 파일, 실시간, REST 앞단(127.0.0.1에서만 듣는다).'
            Exe = $Paths.Exe; Arguments = @('folio-serve', '--config', $Paths.FolioJson, '--exit-with-parent'); LogDir = $Paths.LogsFolio; Env = @{}; Depends = @($script:FmFolioPgService)
        }
    )
}

# ---------------------------------------------------------------- Folio 서버 설정 (설계 4)

function ConvertTo-FmBase64Url([byte[]] $Bytes) { return ([Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')) }

function New-FmAnonKey([string] $JwtSecret) {
    # 앱에 넣는 공개 키(anon JWT, HS256). 같은 비밀이면 늘 같은 값이다(만료 없음: 앱 빌드에 들어간다).
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $head = ConvertTo-FmBase64Url ($utf8.GetBytes('{"alg":"HS256","typ":"JWT"}'))
    $body = ConvertTo-FmBase64Url ($utf8.GetBytes('{"iss":"folio","role":"anon"}'))
    $h = New-Object System.Security.Cryptography.HMACSHA256 (, $utf8.GetBytes($JwtSecret))
    try { $sig = ConvertTo-FmBase64Url ($h.ComputeHash($utf8.GetBytes("$head.$body"))) } finally { $h.Dispose() }
    return "$head.$body.$sig"
}

function ConvertTo-FmConfPath([string] $Path) { return $Path.Replace('\', '/') }

function New-FmPostgrestConf($Paths) {
    # 비밀(DB 접속 주소, JWT 비밀)은 @파일로 읽는다. 이 파일 자체에는 비밀이 없다.
    $nl = "`r`n"
    return ((@(
                '# Folio 서버 PostgREST 설정. install.bat이 만든다. 손으로 고치지 않는다.',
                "db-uri = `"@$(ConvertTo-FmConfPath $Paths.FolioRestUrl)`"",
                'db-schemas = "public"',
                'db-anon-role = "anon"',
                'db-pool = 10',
                "jwt-secret = `"@$(ConvertTo-FmConfPath $Paths.FolioJwtSecret)`"",
                'jwt-aud = "authenticated"',
                'server-host = "127.0.0.1"',
                "server-port = $($script:FmFolioRestPort)",
                'log-level = "warn"',
                ''
            )) -join $nl)
}

function New-FmFolioJson($Config, $Paths, [string] $AnonKey, $Ticket) {
    # FolioServer 설정(messenger/folio/src/config.ts). 비밀은 파일 경로만 둔다.
    $d = Get-FmDataPaths $Config.data_dir
    return [ordered]@{
        listen          = [ordered]@{ host = '127.0.0.1'; port = $script:FmFolioPort }
        anon_key        = $AnonKey
        jwt_secret_file = $Paths.FolioJwtSecret
        db_url_file     = $Paths.FolioServerUrl
        postgrest_url   = "http://127.0.0.1:$($script:FmFolioRestPort)"
        issuer          = 'folio'
        storage_dir     = $d.FolioStorage
        functions       = [ordered]@{ messenger_ticket = $Ticket }
        log_dir         = $Paths.LogsFolio
    }
}

function New-FmPgConf($Paths) {
    # initdb가 만든 postgresql.conf 끝에서 include로 읽는다. 127.0.0.1에서만 듣는다.
    $nl = "`r`n"
    return ((@(
                '# Folio 서버 PostgreSQL 설정. install.bat이 만든다. 손으로 고치지 않는다.',
                "listen_addresses = '127.0.0.1'",
                "port = $($script:FmFolioPgPort)",
                'max_connections = 100',
                "password_encryption = 'scram-sha-256'",
                'logging_collector = on',
                "log_directory = '$(ConvertTo-FmConfPath $Paths.LogsPostgres)'",
                "log_filename = 'postgresql-%a.log'",
                'log_truncate_on_rotation = on',
                'log_rotation_age = 1d',
                'log_rotation_size = 0',
                "log_line_prefix = '%m [%p] %q%u@%d '",
                ''
            )) -join $nl)
}

function New-FmPgHba {
    $nl = "`r`n"
    return ((@(
                '# Folio 서버 접속 규칙. install.bat이 만든다. 127.0.0.1(과 ::1)에서 비밀번호(scram)로만 붙는다.',
                '# TYPE  DATABASE  USER  ADDRESS       METHOD',
                'host    all       all   127.0.0.1/32  scram-sha-256',
                'host    all       all   ::1/128       scram-sha-256',
                ''
            )) -join $nl)
}

function Get-FmVoiceServiceSpecs($Paths) {
    if (-not (Test-FmVoiceEnabled)) { return @() }
    # LiveKit: WinSW로 감싼다. 신호는 127.0.0.1:7880(Caddy가 /rtc를 넘긴다), 미디어는 TCP 7881·UDP 7882.
    return @([pscustomobject]@{
            Name = $script:FmVoiceService; Display = 'Folio Messenger Voice (LiveKit)'; Kind = 'winsw'
            Description = 'Folio 메신저 음성 채널 미디어 서버(LiveKit).'
            Exe = $Paths.LivekitExe; Arguments = @('--config', $Paths.LivekitYaml); LogDir = $Paths.LogsLivekit; Env = @{}
        })
}

function ConvertTo-FmYamlString([string] $Value) {
    # 작은따옴표 YAML 문자열: 작은따옴표만 두 번 쓴다(경로의 \는 그대로).
    return ("'" + $Value.Replace("'", "''") + "'")
}

function New-FmLivekitYaml {
    # LiveKit 설정. API 비밀이 keys에 들어 있으므로 비밀 파일로 쓴다(LiveKit 서비스만 읽는다).
    param($Config, $Paths, [string] $Secret)
    $nl = "`r`n"
    $lines = @(
        '# Folio 메신저 음성(LiveKit) 설정. install.bat / messenger.bat config가 만든다. 손으로 고치지 않는다.',
        "port: $($script:FmVoiceHttpPort)",
        'bind_addresses:',
        "  - 127.0.0.1",
        'rtc:',
        "  tcp_port: $($script:FmVoiceTcpPort)",
        "  udp_port: $($script:FmVoiceUdpPort)",
        '  use_external_ip: false',
        # 공유기 바깥 팀원에게 알릴 주소. 같은 망 팀원은 LiveKit이 함께 알리는 내부 주소로 바로 붙는다.
        "  node_ip: $($Config.public_ip)",
        'keys:',
        "  $($script:FmVoiceApiKey): $(ConvertTo-FmYamlString $Secret)",
        'room:',
        '  empty_timeout: 300',
        '  departure_timeout: 20',
        'webhook:',
        "  api_key: $($script:FmVoiceApiKey)",
        '  urls:',
        "    - http://127.0.0.1:$([int]$Config.internal_port)/v1/voice/webhook",
        'logging:',
        '  level: info',
        '  json: true',
        ''
    )
    return ($lines -join $nl)
}

function New-FmWinswXml($Spec) {
    $x = New-Object System.Collections.Generic.List[string]
    $x.Add('<?xml version="1.0" encoding="utf-8"?>')
    $x.Add('<!-- install.bat가 만든다. 손으로 고치지 않는다. 계정·시작 유형·복구 옵션은 sc.exe로 맞춘다. -->')
    $x.Add('<service>')
    $x.Add("  <id>$($Spec.Name)</id>")
    $x.Add("  <name>$(ConvertTo-FmXmlText $Spec.Display)</name>")
    $x.Add("  <description>$(ConvertTo-FmXmlText $Spec.Description)</description>")
    $x.Add("  <executable>$(ConvertTo-FmXmlText $Spec.Exe)</executable>")
    $x.Add("  <arguments>$(ConvertTo-FmXmlText (ConvertTo-FmArgString $Spec.Arguments))</arguments>")
    $x.Add("  <workingdirectory>$(ConvertTo-FmXmlText (Split-Path -Parent $Spec.Exe))</workingdirectory>")
    $x.Add('  <startmode>Automatic</startmode>')
    $x.Add('  <delayedAutoStart>true</delayedAutoStart>')
    $x.Add('  <stoptimeout>30 sec</stoptimeout>')
    $x.Add('  <onfailure action="restart" delay="5 sec"/>')
    $x.Add('  <onfailure action="restart" delay="30 sec"/>')
    $x.Add('  <onfailure action="restart" delay="60 sec"/>')
    $x.Add('  <resetfailure>1 day</resetfailure>')
    $x.Add("  <logpath>$(ConvertTo-FmXmlText $Spec.LogDir)</logpath>")
    $x.Add('  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>8</keepFiles></log>')
    foreach ($k in $Spec.Env.Keys) { $x.Add("  <env name=`"$k`" value=`"$(ConvertTo-FmXmlText $Spec.Env[$k])`"/>") }
    if ($Spec.PSObject.Properties['Depends']) { foreach ($dep in @($Spec.Depends)) { $x.Add("  <depend>$(ConvertTo-FmXmlText $dep)</depend>") } }
    $x.Add('</service>')
    return (($x -join "`r`n") + "`r`n")
}

# ---------------------------------------------------------------- 연결 정보 (설계 4.3)

function New-FmEndpoint($Config, [string[]] $RootPems) {
    $urls = @("https://$($Config.public_ip):$($Config.external_port)")
    $lan = Get-FmValue $Config 'lan_ip'
    if ($lan) { $urls += "https://${lan}:$($Config.server_port)" }
    $mode = Get-FmValue $Config 'tls_mode' 'pinned'
    $tls = if ($mode -eq 'pinned') { [ordered]@{ mode = 'pinned'; ca_pem = @($RootPems) } } else { [ordered]@{ mode = 'public' } }
    return [ordered]@{
        urls       = @($urls)
        tls        = $tls
        updated_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    }
}

function Test-FmEndpointSame($A, $B) {
    if (-not $A -or -not $B) { return $false }
    $a = ConvertTo-FmHashtable $A; $b = ConvertTo-FmHashtable $B
    $a.Remove('updated_at'); $b.Remove('updated_at')
    return ((ConvertTo-FmJsonText $a) -eq (ConvertTo-FmJsonText $b))
}

# ---------------------------------------------------------------- 결과 표

function New-FmResult([string] $Id, [string] $Name, [string] $Status, [string] $Detail = '', [string] $Next = '') {
    # Status: pass | warn | fail | skip
    return [pscustomobject]@{ Id = $Id; Name = $Name; Status = $Status; Detail = $Detail; Next = $Next }
}

function Format-FmResults($Results, [string] $Title) {
    $label = @{ pass = '통과'; warn = '경고'; fail = '실패'; skip = '건너뜀' }
    $out = New-Object System.Collections.Generic.List[string]
    $out.Add($Title)
    $out.Add(('-' * 60))
    foreach ($r in $Results) {
        $out.Add(('{0,-4} [{1}] {2}' -f $r.Id, $label[$r.Status], $r.Name))
        if ($r.Detail) { $out.Add("       $($r.Detail)") }
        if ($r.Status -ne 'pass' -and $r.Next) { $out.Add("       다음에 할 일: $($r.Next)") }
    }
    $c = @{ pass = 0; warn = 0; fail = 0; skip = 0 }
    foreach ($r in $Results) { $c[$r.Status]++ }
    $out.Add(('-' * 60))
    $out.Add(("통과 {0} · 경고 {1} · 실패 {2} · 건너뜀 {3}" -f $c.pass, $c.warn, $c.fail, $c.skip))
    return ($out -join "`r`n")
}

function Write-FmResults($Results, [string] $Title) {
    $text = Format-FmResults $Results $Title
    foreach ($line in ($text -split "`r`n")) {
        $color = 'Gray'
        if ($line -match '\[통과\]') { $color = 'Green' } elseif ($line -match '\[경고\]') { $color = 'Yellow' } elseif ($line -match '\[실패\]') { $color = 'Red' }
        Write-Host $line -ForegroundColor $color
    }
    Write-FmLog $text
    return $text
}

# ---------------------------------------------------------------- 버전

function Compare-FmVersion([string] $A, [string] $B) {
    $va = [version](($A -replace '^v', '') -replace '-.*$', '')
    $vb = [version](($B -replace '^v', '') -replace '-.*$', '')
    return $va.CompareTo($vb)
}
