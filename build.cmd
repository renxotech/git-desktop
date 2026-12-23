@echo off
setlocal
rem Prefer PowerShell 7 in either parent shell; fall back only if unavailable.
where.exe /q pwsh.exe
if errorlevel 1 goto windows_powershell
pwsh.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0script\build-local.ps1" %*
exit /b %errorlevel%

:windows_powershell
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0script\build-local.ps1" %*
exit /b %errorlevel%
