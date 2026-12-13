# 복구 시험 스크립트(tools\Test-FolioRestoreDrill.ps1)의 결과 기록 부분. 스크립트는 실행하지 않고 함수만 꺼내 시험한다.
. (Join-Path $PSScriptRoot 'TestHelpers.ps1')

Describe '복구 시험 결과 기록' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'TestHelpers.ps1')
        $path = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\Test-FolioRestoreDrill.ps1'
        $errs = $null; $tokens = $null
        $ast = [Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errs)
        $script:parseErrors = @($errs).Count
        $fn = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'New-DrillRecordSql' }, $true)
        . ([scriptblock]::Create($fn.Extent.Text))
        function Read-Record([string] $Sql) {
            $m = [regex]::Match($Sql, "^select app\.record_restore_drill\(convert_from\(decode\('([A-Za-z0-9+/=]+)', 'base64'\), 'UTF8'\)::jsonb\)$")
            if (-not $m.Success) { throw "SQL 모양이 다르다: $Sql" }
            return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($m.Groups[1].Value))
        }
    }

    It '스크립트에 문법 오류가 없다' { Assert-Equal 0 $script:parseErrors }

    It '모두 통과면 ok=true, failed는 빈 배열' {
        $json = Read-Record (New-DrillRecordSql @{ backup_stamp = '2026-12-13.030000'; tables = 61; total_rows = [long]5000000000 } @())
        $o = $json | ConvertFrom-Json
        Assert-Equal $true $o.ok
        Assert-Equal '2026-12-13.030000' $o.backup_stamp
        Assert-Equal 5000000000 $o.total_rows
        Assert-Match $json '"failed":\[\]'
    }

    It '하나만 실패해도 failed는 배열이고, 한글과 따옴표가 그대로 간다' {
        $json = Read-Record (New-DrillRecordSql @{} @("표 목록'); drop"))
        $o = $json | ConvertFrom-Json
        Assert-Equal $false $o.ok
        Assert-Match $json '"failed":\['
        Assert-Equal "표 목록'); drop" @($o.failed)[0]
    }
}
