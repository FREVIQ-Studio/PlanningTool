@echo off
rem Folio Messenger server installer (design 12.2).
rem This file must stay ASCII only: cmd reads .bat files in the console code page (CP949 on Korean Windows).
rem All Korean text comes from ops\*.ps1 (UTF-8 with BOM).
rem Usage: install.bat [/reconfigure] [--dry-run]
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0"

if /i "%FM_MODE%"=="test" goto run
fltmc >nul 2>&1
if errorlevel 1 goto elevate

:run
chcp 65001 >nul
rem A PowerShell 7 console can leave its module path behind; Windows PowerShell 5.1 then loads the wrong modules.
set "PSModulePath="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0ops\install.ps1" --source "%~dp0." %*
set "FM_RC=%ERRORLEVEL%"
set "FM_PAUSE="
if "%~1"=="" set "FM_PAUSE=1"
echo(%* | "%SystemRoot%\System32\find.exe" /i "--elevated" >nul && set "FM_PAUSE=1"
if defined FM_PAUSE (
  echo(
  echo Press any key to close this window.
  pause >nul
)
exit /b %FM_RC%

:elevate
rem Not elevated: relaunch this file as administrator (UAC), wait, and return its exit code.
rem Paths and arguments travel in environment variables so spaces and non-ASCII folder names survive.
set "FM_SELF=%~f0"
set "FM_ARGS=%* --elevated"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "try { $p = Start-Process -FilePath $env:FM_SELF -ArgumentList $env:FM_ARGS -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { Write-Host 'Administrator permission is required. Run install.bat again and choose Yes.'; exit 5 }"
exit /b %ERRORLEVEL%
