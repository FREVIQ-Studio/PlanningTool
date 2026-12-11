# New-ReleaseLayout.ps1 — 서버 배포물(설계 12.1)의 폴더 구조를 만든다.
#
#   진짜 릴리스:  -ServerExe <folio-messenger.exe> -CaddyExe <caddy.exe> -WinswExe <winsw.exe> -Defaults <defaults.json>
#   시험용:       -Stub   (tools\stub의 가짜 실행 파일을 컴파일해 세 자리에 넣는다. Windows PowerShell 5.1 필요)
#   음성:         -LivekitExe <livekit-server.exe>  (있으면 설치가 음성 서비스까지 만든다. 시험용은 -Stub -StubVoice)
#   Folio 서버:   -PostgrestExe <postgrest.exe> [-PgsqlDir <PostgreSQL 17 폴더(bin·lib·share)>]
#                 있으면 설치가 Folio 서버(PostgreSQL, PostgREST, FolioServer)까지 만든다. 시험용은 -Stub -StubFolio.
#                 pgsql\는 크기가 커서 처음 설치용 배포물에만 넣는다(업데이트 배포물에는 빼도 된다).
#
#   -Zip        folio-messenger-server-<버전>-win-x64.zip도 만든다
#   -StubSign   시험용 서명 파일(<zip>.minisig, 내용 "stub-signature <sha256>")을 만든다. 진짜 서명은 오너가 minisign으로 한다.
#
# 이 스크립트는 저장소의 messenger/installer와 docs/design/messenger-operator-guide.md에서 파일을 모은다.
param(
    [Parameter(Mandatory)] [string] $OutDir,
    [string] $Version = '0.0.0-dev',
    [int] $Schema = 1,
    [string] $ServerExe,
    [string] $CaddyExe,
    [string] $WinswExe,
    [string] $Defaults,
    [string] $LivekitExe,
    [string] $PostgrestExe,
    [string] $PgsqlDir,
    [switch] $Stub,
    [switch] $StubVoice,
    [switch] $StubFolio,
    [switch] $StubNoPgsql,
    [switch] $Zip,
    [switch] $StubSign
)
$ErrorActionPreference = 'Stop'
function Get-Sha256Hex([byte[]] $Bytes) { $h = [System.Security.Cryptography.SHA256]::Create(); try { return (-join ($h.ComputeHash($Bytes) | ForEach-Object { $_.ToString('x2') })) } finally { $h.Dispose() } }
function Get-FileSha256Hex([string] $Path) { return (Get-Sha256Hex ([System.IO.File]::ReadAllBytes($Path))) }
$installer = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent (Split-Path -Parent $installer)
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
$layout = Join-Path $OutDir "folio-messenger-server-$Version"
if (Test-Path -LiteralPath $layout) { Remove-Item -LiteralPath $layout -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $layout 'bin') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $layout 'ops') -Force | Out-Null

Copy-Item -LiteralPath (Join-Path $installer 'install.bat') -Destination $layout
Copy-Item -LiteralPath (Join-Path $installer 'messenger.bat') -Destination $layout
Copy-Item -Path (Join-Path $installer 'ops\*.ps1') -Destination (Join-Path $layout 'ops')
Copy-Item -LiteralPath (Join-Path $repo 'docs\design\messenger-operator-guide.md') -Destination $layout

function Copy-FolioPayload {
    # Folio 서버: 부트스트랩과 마이그레이션(저장소의 supabase/migrations 전부)
    $db = Join-Path $layout 'folio\db'
    $mig = Join-Path $layout 'folio\migrations'
    New-Item -ItemType Directory -Path $db, $mig -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $repo 'messenger\folio\db\bootstrap.sql') -Destination $db
    Copy-Item -Path (Join-Path $repo 'supabase\migrations\*.sql') -Destination $mig
}

$bin = Join-Path $layout 'bin'
if ($Stub) {
    if ($PSVersionTable.PSEdition -eq 'Core') { throw '가짜 실행 파일 컴파일은 Windows PowerShell 5.1에서 합니다(powershell.exe).' }
    $src = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'stub\FolioMessengerStub.cs'))
    $cache = Join-Path ([System.IO.Path]::GetTempPath()) 'folio-messenger-stub'
    New-Item -ItemType Directory -Path $cache -Force | Out-Null
    $hash = (Get-Sha256Hex ([System.Text.Encoding]::UTF8.GetBytes($src))).Substring(0, 16)
    $built = Join-Path $cache "stub-$hash.exe"
    if (-not (Test-Path -LiteralPath $built)) {
        Add-Type -TypeDefinition $src -Language CSharp -OutputAssembly $built -OutputType ConsoleApplication -ReferencedAssemblies @('System.Web.Extensions', 'System.Core')
    }
    foreach ($n in @('folio-messenger.exe', 'caddy.exe', 'winsw.exe')) { Copy-Item -LiteralPath $built -Destination (Join-Path $bin $n) }
    if ($StubVoice) { Copy-Item -LiteralPath $built -Destination (Join-Path $bin 'livekit-server.exe') }
    if ($StubFolio) {
        Copy-Item -LiteralPath $built -Destination (Join-Path $bin 'postgrest.exe')
        Copy-FolioPayload
        if (-not $StubNoPgsql) {
            $pgb = Join-Path $layout 'pgsql\bin'
            New-Item -ItemType Directory -Path $pgb -Force | Out-Null
            foreach ($n in @('initdb.exe', 'pg_ctl.exe', 'postgres.exe', 'pg_dump.exe', 'pg_restore.exe')) { Copy-Item -LiteralPath $built -Destination (Join-Path $pgb $n) }
        }
    }
    $defaultsObj = [ordered]@{
        ticket_aud         = 'folio-messenger:test'
        ticket_public_keys = @([ordered]@{ kid = 'test-1'; alg = 'Ed25519'; key = 'MCowBQYDK2VwAyEAstubstubstubstubstubstubstubstubstubstubstub=' })
        workspace          = 'test'
        release_repo       = 'FREVIQ-Studio/PlanningTool'
    }
    [System.IO.File]::WriteAllText((Join-Path $layout 'defaults.json'), ($defaultsObj | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))
} else {
    foreach ($pair in @(@($ServerExe, 'folio-messenger.exe'), @($CaddyExe, 'caddy.exe'), @($WinswExe, 'winsw.exe'))) {
        if (-not $pair[0] -or -not (Test-Path -LiteralPath $pair[0])) { throw "실행 파일이 필요합니다: $($pair[1]) (-Stub으로 시험용을 만들 수 있습니다)" }
        Copy-Item -LiteralPath $pair[0] -Destination (Join-Path $bin $pair[1])
    }
    if (-not $Defaults -or -not (Test-Path -LiteralPath $Defaults)) { throw '-Defaults <defaults.json>이 필요합니다(티켓 공개 키와 aud).' }
    Copy-Item -LiteralPath $Defaults -Destination (Join-Path $layout 'defaults.json')
    if ($LivekitExe) {
        if (-not (Test-Path -LiteralPath $LivekitExe)) { throw "livekit-server.exe가 없습니다: $LivekitExe" }
        Copy-Item -LiteralPath $LivekitExe -Destination (Join-Path $bin 'livekit-server.exe')
    }
    if ($PostgrestExe) {
        if (-not (Test-Path -LiteralPath $PostgrestExe)) { throw "postgrest.exe가 없습니다: $PostgrestExe" }
        Copy-Item -LiteralPath $PostgrestExe -Destination (Join-Path $bin 'postgrest.exe')
        Copy-FolioPayload
    }
    if ($PgsqlDir) {
        if (-not $PostgrestExe) { throw '-PgsqlDir는 -PostgrestExe와 함께 씁니다.' }
        foreach ($sub in @('bin', 'lib', 'share')) {
            $from = Join-Path $PgsqlDir $sub
            if (-not (Test-Path -LiteralPath $from)) { throw "PostgreSQL 폴더에 $sub 이(가) 없습니다: $PgsqlDir" }
            Copy-Item -LiteralPath $from -Destination (Join-Path $layout "pgsql\$sub") -Recurse
        }
        if (-not (Test-Path -LiteralPath (Join-Path $layout 'pgsql\bin\initdb.exe'))) { throw "initdb.exe가 없습니다: $PgsqlDir\bin" }
    }
}

# versions.json: 배포물 안 파일별 sha256 (versions.json 자신은 빼고)
$files = [ordered]@{}
foreach ($f in (Get-ChildItem -LiteralPath $layout -Recurse -File | Sort-Object FullName)) {
    $rel = $f.FullName.Substring($layout.Length + 1)
    if ($rel -eq 'bin\versions.json') { continue }
    $files[$rel] = [ordered]@{ sha256 = (Get-FileSha256Hex $f.FullName) }
}
$versions = [ordered]@{ server_version = $Version; schema = $Schema; built_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); stub = [bool]$Stub; files = $files }
[System.IO.File]::WriteAllText((Join-Path $bin 'versions.json'), ($versions | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))

$result = [ordered]@{ Layout = $layout; Zip = $null; Sig = $null }
if ($Zip) {
    $zipPath = Join-Path $OutDir "folio-messenger-server-$Version-win-x64.zip"
    if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
    Compress-Archive -Path (Join-Path $layout '*') -DestinationPath $zipPath
    $result.Zip = $zipPath
    if ($StubSign) {
        $sigPath = "$zipPath.minisig"
        [System.IO.File]::WriteAllText($sigPath, 'stub-signature ' + (Get-FileSha256Hex $zipPath))
        $result.Sig = $sigPath
    }
}
[pscustomobject]$result
