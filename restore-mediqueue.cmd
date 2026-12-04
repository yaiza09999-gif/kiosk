@echo off
if "%~1"=="" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\backup.ps1" restore
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\backup.ps1" restore -Folder "%~1"
)
if errorlevel 1 (
  pause
  exit /b 1
)
pause
