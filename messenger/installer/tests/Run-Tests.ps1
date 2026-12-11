# 설치 스크립트 시험 실행: powershell.exe -NoProfile -ExecutionPolicy Bypass -File messenger\installer\tests\Run-Tests.ps1
# Windows PowerShell 5.1 + Pester 3.4(Windows 기본 포함) 또는 Pester 5에서 돈다. 관리자 권한이 필요 없고 이 PC를 바꾸지 않는다.
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
if ($PSVersionTable.PSEdition -eq 'Core') { throw 'Windows PowerShell 5.1(powershell.exe)로 실행하세요. 운영 스크립트가 도는 환경입니다.' }
# PowerShell 7 창에서 띄웠을 때 섞이는 모듈 경로를 5.1의 기본값으로 되돌린다.
$env:PSModulePath = @((Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules'), (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'), (Join-Path $env:SystemRoot 'system32\WindowsPowerShell\v1.0\Modules')) -join ';'
Import-Module Pester
$encoding = & node (Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\check-encoding.mjs') 2>&1
if ($LASTEXITCODE -ne 0) { Write-Host $encoding -ForegroundColor Red; exit 1 }
$v = (Get-Module Pester).Version
if ($v.Major -ge 5) {
    $cfg = New-PesterConfiguration
    $cfg.Run.Path = $PSScriptRoot
    $cfg.Run.PassThru = $true
    $cfg.Output.Verbosity = 'Detailed'
    $res = Invoke-Pester -Configuration $cfg
} else {
    $res = Invoke-Pester -Script $PSScriptRoot -PassThru
}
if ($res.FailedCount -gt 0) { exit 1 }
exit 0
