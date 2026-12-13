#requires -Version 5.1
<#
  복구 리허설(운영 서버 PC, 관리자 PowerShell). 운영 데이터는 건드리지 않는다(끝에 결과 한 줄만 적는다).
    1. 지금 백업(messenger.bat backup)
    2. 최신 백업 검사(backup-verify --latest): 암호 해제와 해시
    3. 최신 백업을 빈 임시 폴더에 풀기(restore --target <임시> --caddy-data <임시>): 메신저 DB 무결성, 첨부 해시, Folio 덤프·첨부
    4. Folio DB를 별도 이름(folio_drill_<시각>)으로 되살리기(folio-restore-db). 운영 DB 'folio'는 그대로다
    5. 대조: 표 목록, 표별 행 수(운영 DB와), 첨부 파일 수 = storage.objects 수, 되살린 사설 루트 CA = 지금 루트 CA
    6. 임시 DB와 임시 폴더를 지우고 결과를 logs\restore-drill-<시각>.txt에 남긴다
    7. 결과 요약(시각, 시험한 백업, 대조 수치, 실패한 점검 이름)을 운영 Folio DB에 적는다. 앱의 관리자 > 운영과 pt가 보여 준다.
       운영 DB에 쓰는 것은 이 한 줄뿐이다. Folio 서버가 옛 버전이면 건너뛴다
  사용: powershell -NoProfile -ExecutionPolicy Bypass -File Test-FolioRestoreDrill.ps1 [-Root C:\FolioMessenger] [-SkipBackup]
  백업 암호는 화면에서 한 번 입력받아 실행 파일의 표준 입력으로만 넘긴다(파일·인자·로그에 남기지 않는다).
#>
param(
    [string] $Root = 'C:\FolioMessenger',
    [switch] $SkipBackup,
    # 시험용: 암호를 묻지 않고 이 값을 쓴다(FM_MODE=test에서만)
    [string] $TestPassphrase
)
$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$exe = Join-Path $Root 'bin\folio-messenger.exe'
$cfgPath = Join-Path $Root 'config\config.json'
$pgBin = Join-Path $Root 'pgsql\bin'
$adminUrlFile = Join-Path $Root 'config\folio-db\admin.url'
$bootstrap = Join-Path $Root 'folio\db\bootstrap.sql'
$liveRoot = Join-Path $Root 'caddy\data\pki\authorities\local\root.crt'
$logDir = Join-Path $Root 'logs'
$log = Join-Path $logDir "restore-drill-$stamp.txt"
$work = Join-Path $Root "state\restore-drill-$stamp"
$target = Join-Path $work 'data'
$caddyTmp = Join-Path $work 'caddy-data'
$drillDb = 'folio_drill_' + ($stamp -replace '-', '_')
$script:fails = 0
$script:failed = @()
$script:summary = @{ drilled_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }

function Write-Line([string] $s) { Write-Host $s; Add-Content -LiteralPath $log -Value $s -Encoding UTF8 }
function Pass([string] $name, [string] $detail = '') { Write-Line ("통과  {0} {1}" -f $name, $detail) }
function Fail([string] $name, [string] $detail = '') { $script:fails++; $script:failed += $name; Write-Line ("실패  {0} {1}" -f $name, $detail) }

# 결과 한 줄을 적는 SQL. 값은 base64로 넘긴다(명령줄 따옴표·한글 문제가 없고, 값이 SQL로 읽히지 않는다)
function New-DrillRecordSql([hashtable] $Summary, [string[]] $Failed) {
    $o = @{ ok = (@($Failed).Count -eq 0); failed = @($Failed) }
    foreach ($k in $Summary.Keys) { $o[$k] = $Summary[$k] }
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $o -Compress -Depth 3)))
    return "select app.record_restore_drill(convert_from(decode('$b64', 'base64'), 'UTF8')::jsonb)"
}

function Invoke-Exe([string[]] $ExeArgs, [string] $Stdin = $null) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.Arguments = ($ExeArgs | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    $p = [Diagnostics.Process]::Start($psi)
    if ($Stdin) { $p.StandardInput.WriteLine($Stdin) }
    $p.StandardInput.Close()
    $errTask = $p.StandardError.ReadToEndAsync()
    $out = $p.StandardOutput.ReadToEnd()
    $p.WaitForExit()
    $err = $errTask.Result
    $line = ($out -split "`n" | Where-Object { $_.Trim().StartsWith('{') } | Select-Object -Last 1)
    $obj = $null
    if ($line) { try { $obj = $line | ConvertFrom-Json } catch { } }
    return [pscustomobject]@{ Code = $p.ExitCode; Json = $obj; Raw = $line; Err = $err.Trim() }
}

# psql: 접속 정보는 환경 변수로만 넘긴다(비밀번호가 인자에 남지 않게)
$u = [Uri]((Get-Content -LiteralPath $adminUrlFile -Raw).Trim())
$ui = $u.UserInfo.Split(':', 2)
function Invoke-Sql([string] $Db, [string] $Sql) {
    $env:PGHOST = $u.Host; $env:PGPORT = [string]$u.Port; $env:PGUSER = [Uri]::UnescapeDataString($ui[0])
    $env:PGPASSWORD = if ($ui.Count -gt 1) { [Uri]::UnescapeDataString($ui[1]) } else { '' }
    $env:PGDATABASE = $Db; $env:PGCLIENTENCODING = 'UTF8'
    try {
        $o = & (Join-Path $pgBin 'psql.exe') -X -q -A -t -F '|' -v ON_ERROR_STOP=1 -c $Sql 2>&1
        if ($LASTEXITCODE -ne 0) { throw "psql 실패: $o" }
        # 쉼표: 한 줄이어도 배열로 돌려준다(PowerShell이 풀지 않게)
        return ,@($o | ForEach-Object { [string]$_ } | Where-Object { $_ -ne '' })
    } finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Write-Line "복구 리허설 $stamp (서버 $Root)"
$pw = $null
$dbMade = $false
try {
    if (-not (Test-Path -LiteralPath $exe)) { throw "실행 파일이 없습니다: $exe" }

    # 1. 지금 백업
    if (-not $SkipBackup) {
        Write-Host '지금 백업 중(몇 분 걸릴 수 있습니다)…'
        & (Join-Path $Root 'messenger.bat') backup | Out-Host
        if ($LASTEXITCODE -eq 0) { Pass '지금 백업' } else { Fail '지금 백업' "종료 코드 $LASTEXITCODE"; throw '백업이 실패해 멈춥니다.' }
    }

    # 백업 암호(한 번)
    if ($TestPassphrase -and $env:FM_MODE -eq 'test') { $pw = $TestPassphrase }
    else {
        $sec = Read-Host -AsSecureString '백업 암호'
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
        try { $pw = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    }

    # 2. 최신 백업 검사
    $v = Invoke-Exe @('backup-verify', '--config', $cfgPath, '--latest', '--passphrase-stdin') $pw
    if ($v.Code -eq 0 -and $v.Json.ok) { Pass '최신 백업 검사(암호 해제·해시)' "파일 $($v.Json.checked)개" }
    else { Fail '최신 백업 검사' "$($v.Raw) $($v.Err)"; throw '백업 검사가 실패해 멈춥니다.' }

    $l = Invoke-Exe @('backup-list', '--config', $cfgPath)
    $date = @($l.Json.dates)[0]
    if (-not $date) { throw '백업 목록이 비어 있습니다.' }
    $script:summary.backup_stamp = if ($l.Json.stamps) { [string]@($l.Json.stamps)[0] } else { [string]$date }
    Write-Line "대상 백업: $date 의 마지막 백업$(if ($l.Json.stamps) { ' (' + @($l.Json.stamps)[0] + ')' })"

    # 3. 임시 폴더에 풀기. 관리자·SYSTEM만 읽게 먼저 잠근다(평문 DB가 풀린다)
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $sids = @('S-1-5-18', 'S-1-5-32-544')
    # 시험(관리자 아님)에서는 지금 사용자도 넣는다
    if ($env:FM_MODE -eq 'test') { $sids += [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
    foreach ($sid in $sids) {
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $sid), 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
    }
    Set-Acl -LiteralPath $work -AclObject $acl
    $r = Invoke-Exe @('restore', '--config', $cfgPath, '--date', $date, '--target', $target, '--caddy-data', $caddyTmp, '--passphrase-stdin') $pw
    if ($r.Code -ne 0 -or -not $r.Json.ok) { Fail '풀기' "$($r.Raw) $($r.Err)"; throw '풀기가 실패해 멈춥니다.' }
    Pass '풀기(메신저 DB 무결성·첨부 해시 대조)' ("메신저 첨부 {0}개, 사설 CA 파일 {1}개" -f $r.Json.files, $r.Json.caddy_files)
    if (-not $r.Json.folio) { Fail 'Folio 포함' '이 백업에 Folio 서버가 들어 있지 않습니다.'; throw '멈춥니다.' }
    Pass 'Folio 포함' ("Folio 첨부 {0}개, 설정 파일 {1}개" -f $r.Json.folio.files, $r.Json.folio.config_files)

    # 되살린 루트 CA = 지금 루트 CA
    $rootTmp = Join-Path $caddyTmp 'pki\authorities\local\root.crt'
    if ((Test-Path -LiteralPath $rootTmp) -and (Test-Path -LiteralPath $liveRoot) -and
        (Get-FileHash -LiteralPath $rootTmp).Hash -eq (Get-FileHash -LiteralPath $liveRoot).Hash) { Pass '사설 루트 CA 일치' }
    else { Fail '사설 루트 CA 일치' '백업의 루트 인증서가 지금 것과 다릅니다(또는 없습니다).' }

    # 4. 별도 DB로 되살리기
    $dump = Join-Path $target 'folio\folio.dump'
    $fr = Invoke-Exe @('folio-restore-db', '--admin-url-file', $adminUrlFile, '--pg-bin', $pgBin, '--dump', $dump, '--bootstrap', $bootstrap, '--db', $drillDb)
    if ($fr.Code -ne 0 -or -not $fr.Json.ok) { Fail 'Folio DB 되살리기' "$($fr.Raw) $($fr.Err)"; throw '멈춥니다.' }
    $dbMade = $true
    if ($fr.Json.previous) { Fail 'Folio DB 되살리기' "예상하지 못한 이전 DB: $($fr.Json.previous)"; throw '멈춥니다.' }
    Pass 'Folio DB 되살리기' ("별도 DB $drillDb, 계정 {0}명, 스키마 {1}" -f $fr.Json.profiles, $fr.Json.schema_version)

    # 5. 대조
    $countSql = @"
select n.nspname || '.' || c.relname || '|' || (xpath('//row/n/text()', query_to_xml(format('select count(*) n from %I.%I', n.nspname, c.relname), false, false, '')))[1]::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and n.nspname in ('public', 'auth', 'storage', 'app', 'supabase_migrations') order by 1
"@
    $live = @{}; foreach ($x in (Invoke-Sql 'folio' $countSql)) { $k, $n = $x.Split('|'); $live[$k] = [long]$n }
    $drill = @{}; foreach ($x in (Invoke-Sql $drillDb $countSql)) { $k, $n = $x.Split('|'); $drill[$k] = [long]$n }
    $missing = @($live.Keys | Where-Object { -not $drill.ContainsKey($_) })
    if ($missing.Count) { Fail '표 목록' ("되살린 DB에 없는 표: " + ($missing -join ', ')) } else { Pass '표 목록' "$($drill.Count)개" }
    $volatile = 'auth.sessions', 'auth.refresh_tokens', 'auth.flow_state', 'auth.one_time_tokens', 'auth.audit_log_entries'
    $diff = @()
    foreach ($k in ($drill.Keys | Sort-Object)) {
        if (-not $live.ContainsKey($k) -or $volatile -contains $k) { continue }
        if ($live[$k] -ne $drill[$k]) { $diff += ('{0}: 백업 {1} / 지금 {2}' -f $k, $drill[$k], $live[$k]) }
    }
    $rows = ($drill.GetEnumerator() | Measure-Object -Property Value -Sum).Sum
    if ($diff.Count) { Write-Line ("참고  백업 뒤 바뀐 표 {0}개(백업 뒤 쓰기라면 정상): {1}" -f $diff.Count, ($diff -join '; ')) }
    $script:summary.tables = $drill.Count; $script:summary.total_rows = [long]$rows; $script:summary.changed_tables = $diff.Count
    Pass '행 수 대조' ("되살린 DB {0}행, 같은 표 {1}개, 다른 표 {2}개" -f $rows, ($drill.Count - $diff.Count), $diff.Count)
    foreach ($k in 'public.profiles', 'public.documents', 'storage.objects') {
        if ($live.ContainsKey($k) -and $live[$k] -gt 0 -and (-not $drill.ContainsKey($k) -or $drill[$k] -eq 0)) { Fail "핵심 표 $k" '되살린 DB가 비어 있습니다.' }
    }
    $objs = [long]((Invoke-Sql $drillDb 'select count(*) from storage.objects')[0])
    $files = @(Get-ChildItem -LiteralPath (Join-Path $target 'folio\storage') -Recurse -File -ErrorAction SilentlyContinue).Count
    $script:summary.files = $files; $script:summary.file_rows = $objs
    if ($files -eq $objs) { Pass '첨부 수 = storage.objects' "$files" } else { Fail '첨부 수 = storage.objects' "파일 $files / 행 $objs" }
} catch {
    Write-Line ("멈춤: " + $_.Exception.Message)
    $script:fails++
    if (-not $script:failed.Count) { $script:failed += '점검 전에 멈춤' }
} finally {
    $pw = $null
    # 6. 뒷정리: 임시 DB와 임시 폴더(평문 DB·첨부·설정)
    if ($dbMade) {
        try { Invoke-Sql 'postgres' "drop database if exists `"$drillDb`" with (force)" | Out-Null; Write-Line "지움  임시 DB $drillDb" }
        catch { Write-Line "경고  임시 DB를 지우지 못했습니다: $drillDb ($($_.Exception.Message))" }
    }
    if (Test-Path -LiteralPath $work) {
        try { Remove-Item -LiteralPath $work -Recurse -Force; Write-Line "지움  임시 폴더 $work" }
        catch { Write-Line "경고  임시 폴더를 지우지 못했습니다: $work" }
    }
    # 7. 결과 요약. 적지 못해도 시험 결과는 바꾸지 않는다
    try {
        if (@(Invoke-Sql 'folio' "select 1 where to_regprocedure('app.record_restore_drill(jsonb)') is not null").Count) {
            Invoke-Sql 'folio' (New-DrillRecordSql $script:summary $script:failed) | Out-Null
            Write-Line '기록  앱의 관리자 > 운영에 결과를 남겼습니다.'
        } else { Write-Line '참고  Folio 서버가 옛 버전이라 앱에는 결과를 남기지 않았습니다.' }
    } catch { Write-Line "경고  앱에 결과를 남기지 못했습니다($($_.Exception.Message))" }
    foreach ($k in 'PGHOST', 'PGPORT', 'PGUSER', 'PGDATABASE', 'PGCLIENTENCODING') { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
}
Write-Line ''
if ($script:fails) { Write-Line "결과: 실패 $($script:fails)개. 이 파일을 보내 주세요: $log"; exit 1 }
Write-Line "결과: 모두 통과. 기록: $log"
exit 0
