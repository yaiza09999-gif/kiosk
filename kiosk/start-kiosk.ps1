param([switch]$GatewayOnly)
$ErrorActionPreference = 'Stop'
$kioskRoot = $PSScriptRoot
$projectRoot = Split-Path -Parent $kioskRoot
$kioskConfigPath = if ($env:KIOSK_CONFIG_FILE) { [IO.Path]::GetFullPath($env:KIOSK_CONFIG_FILE) } else { Join-Path $projectRoot '.local\kiosk-gateway.json' }
if (!(Test-Path -LiteralPath $kioskConfigPath)) { throw 'Missing private kiosk config. See docs/kiosk-integration.md' }
$kioskConfig = Get-Content -Raw -LiteralPath $kioskConfigPath | ConvertFrom-Json
$kioskPort = if ($kioskConfig.port) { [int]$kioskConfig.port } else { 5500 }
if ($kioskPort -lt 1 -or $kioskPort -gt 65535) { throw 'Invalid kiosk port' }
$kioskUrl = "http://127.0.0.1:$kioskPort"
$kioskNode = Join-Path $projectRoot '.local\runtime\node-v24.22.2-win-x64\node.exe'
if (!(Test-Path -LiteralPath $kioskNode)) { $kioskNode = (Get-Command node.exe -ErrorAction Stop).Source }
$kioskClient = New-Object Net.Sockets.TcpClient
try {
  try { $kioskClient.Connect('127.0.0.1', $kioskPort); throw "Port $kioskPort already in use. Close the previous gateway first." }
  catch [Net.Sockets.SocketException] { }
} finally { $kioskClient.Dispose() }
$kioskLogDir = Join-Path $projectRoot '.local\logs'
New-Item -ItemType Directory -Path $kioskLogDir -Force | Out-Null
$env:KIOSK_CONFIG_FILE = $kioskConfigPath
$kioskProcess = Start-Process -FilePath $kioskNode -ArgumentList ('"' + (Join-Path $kioskRoot 'gateway.mjs') + '"') -WorkingDirectory $kioskRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $kioskLogDir 'kiosk.stdout.log') -RedirectStandardError (Join-Path $kioskLogDir 'kiosk.stderr.log')
$kioskReady = $false
for ($kioskAttempt = 0; $kioskAttempt -lt 20; $kioskAttempt++) {
  if ($kioskProcess.HasExited) { throw 'Gateway stopped. Check .local/logs/kiosk.stderr.log' }
  try { $kioskStatus = Invoke-RestMethod "$kioskUrl/api/v1/config" -TimeoutSec 2; if ($kioskStatus.registrationSystem -eq 'MediQueue') { $kioskReady = $true; break } } catch { }
  Start-Sleep -Milliseconds 250
}
if (!$kioskReady) { Stop-Process -Id $kioskProcess.Id; throw 'API not ready. Check HTTPS, device key and server availability before reopening.' }
if ($GatewayOnly) {
  Write-Output "Kiosk gateway ready: $kioskUrl (PID $($kioskProcess.Id))"
  $kioskProcess.Dispose()
  exit 0
}
$kioskPython = @(
  (Join-Path $projectRoot '.local\runtime\python-card-bridge\python.exe'),
  (Join-Path $kioskRoot '.venv\Scripts\python.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$kioskPython) {
  $kioskPythonCommand = Get-Command python.exe -ErrorAction SilentlyContinue
  $kioskPython = if ($kioskPythonCommand -and $kioskPythonCommand.Source -notmatch 'WindowsApps') { $kioskPythonCommand.Source } else { $null }
}
if ($kioskPython) {
  Start-Process -FilePath $kioskPython -ArgumentList ('"' + (Join-Path $kioskRoot 'card_bridge.py') + '" --origin ' + $kioskUrl) -WorkingDirectory $kioskRoot -WindowStyle Hidden | Out-Null
} else { Write-Warning 'Python not found. Use manual entry; install Python/pyscard for card reading.' }
$kioskBrowser = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$kioskBrowser) { Write-Output "Open $kioskUrl in a browser"; exit 0 }
$kioskProfile = Join-Path $projectRoot '.local\kiosk-browser-profile'
Start-Process -FilePath $kioskBrowser -ArgumentList ('--kiosk ' + $kioskUrl + ' --user-data-dir="' + $kioskProfile + '"') | Out-Null
Write-Output "Kiosk ready: $kioskUrl (gateway PID $($kioskProcess.Id))"
