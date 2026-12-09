$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$bridgePython = @(
  (Join-Path $projectRoot '.local\runtime\python-card-bridge\python.exe'),
  (Join-Path $PSScriptRoot '.venv\Scripts\python.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$bridgePython) { throw 'Missing portable Python (.local/runtime/python-card-bridge/python.exe) or kiosk/.venv.' }
$bridgeListeners = @(Get-NetTCPConnection -State Listen -LocalPort 8787 -ErrorAction SilentlyContinue)
if ($bridgeListeners.Count) { throw 'Port 8787 is already in use. Check the existing bridge before starting another.' }
$bridgeLogs = Join-Path $projectRoot '.local\logs'
New-Item -ItemType Directory -Path $bridgeLogs -Force | Out-Null
$kioskConfigPath = Join-Path $projectRoot '.local\kiosk-gateway.json'
$kioskPort = 5500
if (Test-Path -LiteralPath $kioskConfigPath) {
  try { $cfg = Get-Content -Raw -LiteralPath $kioskConfigPath | ConvertFrom-Json; if ($cfg.port) { $kioskPort = [int]$cfg.port } } catch { }
}
$bridgeArguments = @(
  ('"' + (Join-Path $PSScriptRoot 'card_bridge.py') + '"'),
  '--origin', "http://127.0.0.1:$kioskPort",
  '--origin', "http://localhost:$kioskPort",
  '--origin', 'http://127.0.0.1:5502',
  '--origin', 'http://localhost:5502'
)
$bridgeProcess = Start-Process -FilePath $bridgePython -ArgumentList $bridgeArguments -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $bridgeLogs 'card-bridge.stdout.log') -RedirectStandardError (Join-Path $bridgeLogs 'card-bridge.stderr.log')
for ($bridgeAttempt = 0; $bridgeAttempt -lt 20; $bridgeAttempt++) {
  if ($bridgeProcess.HasExited) { throw 'Card bridge stopped. Check .local/logs/card-bridge.stderr.log' }
  try {
    $bridgeHealth = Invoke-RestMethod 'http://127.0.0.1:8787/health' -TimeoutSec 2
    if ($bridgeHealth.ok) { Write-Output "Card bridge ready on localhost:8787 (allowing port $kioskPort and 5502)."; exit 0 }
  } catch { }
  Start-Sleep -Milliseconds 250
}
throw 'Card bridge did not become ready.'
