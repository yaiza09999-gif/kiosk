@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\backup.ps1" backup
if errorlevel 1 (
  pause
  exit /b 1
)
pause
