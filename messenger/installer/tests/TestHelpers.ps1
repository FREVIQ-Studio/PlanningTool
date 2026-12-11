# 시험 도우미. Pester 3.4(Windows 기본)와 Pester 5에서 함께 돌도록 Should 대신 Assert-* 를 쓴다.
$ErrorActionPreference = 'Stop'
$script:InstallerDir = Split-Path -Parent $PSScriptRoot
$script:OpsDir = Join-Path $script:InstallerDir 'ops'
$script:Utf8 = New-Object System.Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $script:Utf8 } catch { }

function Assert-True($Condition, [string] $Message = 'expected true') { if (-not $Condition) { throw "Assert-True 실패: $Message" } }
function Assert-False($Condition, [string] $Message = 'expected false') { if ($Condition) { throw "Assert-False 실패: $Message" } }
function Assert-Equal($Expected, $Actual, [string] $Message = '') { if ($Expected -ne $Actual) { throw "Assert-Equal 실패: 기대 [$Expected], 실제 [$Actual] $Message" } }
function Assert-Match([string] $Text, [string] $Pattern, [string] $Message = '') { if ($Text -notmatch $Pattern) { throw "Assert-Match 실패: /$Pattern/ 없음 $Message`n---`n$Text" } }
function Assert-NotMatch([string] $Text, [string] $Pattern, [string] $Message = '') { if ($Text -match $Pattern) { throw "Assert-NotMatch 실패: /$Pattern/ 있음 $Message" } }

# 운영 스크립트 라이브러리. 함수 안에서 dot-source하면 그 함수 범위에만 남으므로 BeforeAll에서 직접 한다:
#   foreach ($f in $script:FmLibFiles) { . $f }
$script:FmLibFiles = @('fm-core.ps1', 'fm-spec.ps1', 'fm-system.ps1', 'fm-ops.ps1', 'fm-checks.ps1') | ForEach-Object { Join-Path $script:OpsDir $_ }

function New-FmTempDir([string] $Name) {
    $d = Join-Path ([System.IO.Path]::GetTempPath()) ("fm-test-" + $Name + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $d -Force | Out-Null
    return $d
}

function Get-FmStubRelease([string] $Version, [int] $Schema = 1, [switch] $Voice, [switch] $Folio, [switch] $NoPgsql) {
    # 시험용 배포물(가짜 실행 파일). 같은 실행에서는 한 번만 만든다.
    $base = Join-Path ([System.IO.Path]::GetTempPath()) 'fm-test-releases'
    $layout = Join-Path $base "folio-messenger-server-$Version"
    $zip = Join-Path $base "folio-messenger-server-$Version-win-x64.zip"
    if (-not (Get-Variable -Name BuiltReleases -Scope Script -ErrorAction SilentlyContinue) -or -not $script:BuiltReleases) { $script:BuiltReleases = @{} }
    if (-not $script:BuiltReleases.ContainsKey($Version)) {
        $tool = Join-Path $script:InstallerDir 'tools\New-ReleaseLayout.ps1'
        $extra = @(); if ($Voice) { $extra += '-StubVoice' }; if ($Folio) { $extra += '-StubFolio' }; if ($NoPgsql) { $extra += '-StubNoPgsql' }
        $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $tool -OutDir $base -Version $Version -Schema $Schema -Stub -Zip -StubSign @extra 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0 -and -not (Test-Path -LiteralPath $zip)) { throw "배포물 만들기 실패: $out" }
        $script:BuiltReleases[$Version] = $true
    }
    return [pscustomobject]@{ Layout = $layout; Zip = $zip; Sig = "$zip.minisig" }
}

function New-FmTestEnv {
    # 한글·공백이 든 폴더에 배포물을 풀어 둔 시험 환경.
    param([string] $Version = '0.1.0', [switch] $Voice, [switch] $Folio, [switch] $NoPgsql)
    $root = New-FmTempDir 'env'
    $rel = Get-FmStubRelease $Version -Voice:$Voice -Folio:$Folio -NoPgsql:$NoPgsql
    $src = Join-Path $root '받은 파일\folio messenger'
    New-Item -ItemType Directory -Path (Split-Path -Parent $src) -Force | Out-Null
    Copy-Item -LiteralPath $rel.Layout -Destination $src -Recurse
    $cloud = Join-Path $root 'cloud\내 드라이브\Folio 백업'
    New-Item -ItemType Directory -Path $cloud -Force | Out-Null
    $answers = Join-Path $root 'answers.json'
    $a = [ordered]@{ public_ip = '203.0.113.10'; external_port = '8443'; data_dir = (Join-Path $root 'data folder'); cloud_dir = $cloud }
    [System.IO.File]::WriteAllText($answers, ($a | ConvertTo-Json), $script:Utf8)
    return [pscustomobject]@{
        Root = $root; Source = $src; InstallRoot = (Join-Path $root 'FolioMessenger'); Data = (Join-Path $root 'data folder')
        Cloud = $cloud; CloudBackup = (Join-Path $cloud 'FolioMessenger'); Answers = $answers; Fake = (Join-Path $root 'fake.json')
        Password = 'correct horse battery staple 2026'
    }
}

function Invoke-FmChild {
    # 자식 Windows PowerShell 5.1을 test 방식으로 띄운다. 돌려주는 것: { Code, Out }
    param($Env, [string] $Script, [string[]] $Arguments, [hashtable] $ExtraEnv = @{})
    $saved = @{}
    $vars = @{ FM_MODE = 'test'; FM_FAKE_STATE = $Env.Fake; PSModulePath = '' }
    foreach ($k in $ExtraEnv.Keys) { $vars[$k] = $ExtraEnv[$k] }
    foreach ($k in $vars.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k); [Environment]::SetEnvironmentVariable($k, $vars[$k]) }
    try {
        $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Script @Arguments 2>&1 | Out-String
        $code = $LASTEXITCODE
    } finally {
        foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
    }
    return [pscustomobject]@{ Code = $code; Out = $out }
}

function Invoke-FmInstall {
    param($Env, [string[]] $More = @(), [switch] $WithPassword, [hashtable] $ExtraEnv = @{})
    $e = @{} + $ExtraEnv
    if ($WithPassword) { $e['FM_BACKUP_PASSWORD'] = $Env.Password }
    $args2 = @('--root', $Env.InstallRoot, '--answers', $Env.Answers, '--non-interactive') + $More
    return (Invoke-FmChild -Env $Env -Script (Join-Path $Env.Source 'ops\install.ps1') -Arguments $args2 -ExtraEnv $e)
}

function Invoke-FmMessenger {
    param($Env, [string[]] $Arguments, [hashtable] $ExtraEnv = @{})
    return (Invoke-FmChild -Env $Env -Script (Join-Path $Env.InstallRoot 'ops\messenger.ps1') -Arguments ($Arguments + @('--non-interactive')) -ExtraEnv $ExtraEnv)
}

function Read-FmFakeState($Env) { return ([System.IO.File]::ReadAllText($Env.Fake) | ConvertFrom-Json) }

function Get-FmFileHashHex([string] $Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return (-join ($sha.ComputeHash([System.IO.File]::ReadAllBytes($Path)) | ForEach-Object { $_.ToString('x2') })) } finally { $sha.Dispose() }
}

function Remove-FmTestDir([string] $Path) {
    if ($Path -and (Test-Path -LiteralPath $Path) -and $Path.StartsWith([System.IO.Path]::GetTempPath())) { Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue }
}
