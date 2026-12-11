# 운영 스크립트 인코딩 검사(설계 12.2, 14): *.bat은 ASCII·CRLF, ops\*.ps1은 UTF-8 BOM.
. (Join-Path $PSScriptRoot 'TestHelpers.ps1')

Describe '인코딩' {
    BeforeAll { . (Join-Path $PSScriptRoot 'TestHelpers.ps1') }

    It '배치 파일은 ASCII만 쓰고 CRLF로 끝난다' {
        foreach ($f in @(Get-ChildItem -LiteralPath $script:InstallerDir -Filter '*.bat' -Recurse)) {
            $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
            $bad = @($bytes | Where-Object { $_ -gt 0x7e -or ($_ -lt 0x20 -and $_ -ne 0x0d -and $_ -ne 0x0a -and $_ -ne 0x09) })
            Assert-Equal 0 $bad.Count "$($f.Name): ASCII가 아닌 바이트"
            $text = [System.Text.Encoding]::ASCII.GetString($bytes)
            Assert-False ($text -match '(^|[^\r])\n') "$($f.Name): LF 줄바꿈"
        }
    }

    It 'PowerShell 스크립트는 UTF-8 BOM으로 저장한다' {
        foreach ($f in @(Get-ChildItem -LiteralPath $script:InstallerDir -Filter '*.ps1' -Recurse)) {
            $b = [System.IO.File]::ReadAllBytes($f.FullName)
            Assert-True ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF) "$($f.Name): BOM 없음"
        }
    }

    It 'PowerShell 5.1이 모든 스크립트를 오류 없이 읽는다' {
        foreach ($f in @(Get-ChildItem -LiteralPath $script:InstallerDir -Filter '*.ps1' -Recurse)) {
            $errors = $null
            [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$errors)
            Assert-Equal 0 @($errors).Count "$($f.Name): $(@($errors | ForEach-Object { $_.Message }) -join '; ')"
        }
    }
}
