@echo off
setlocal
"%~dp0.local\runtime\node-v24.22.2-win-x64\node.exe" "%~dp0scripts\browser-smoke.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
"%~dp0.local\runtime\node-v24.22.2-win-x64\node.exe" "%~dp0scripts\browser-regressions.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
"%~dp0.local\runtime\node-v24.22.2-win-x64\node.exe" "%~dp0scripts\browser-integration.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
"%~dp0.local\runtime\node-v24.22.2-win-x64\node.exe" "%~dp0scripts\kiosk-integration.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
"%~dp0.local\runtime\node-v24.22.2-win-x64\node.exe" "%~dp0scripts\kiosk-card-flow.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
"%~dp0.local\runtime\node-v24.22.2-win-x64\node.exe" "%~dp0scripts\kiosk-full-cycle.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
