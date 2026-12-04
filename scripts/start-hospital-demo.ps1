$ErrorActionPreference = 'Stop'
$demoRoot = Split-Path -Parent $PSScriptRoot
$demoNode = Join-Path $demoRoot '.local\runtime\node-v24.22.2-win-x64\node.exe'
$demoScript = Join-Path $PSScriptRoot 'hospital-demo.mjs'
& $demoNode $demoScript init
if ($LASTEXITCODE -ne 0) { throw 'Cannot prepare demo database' }
foreach ($demoPort in @(3002,5502)) {
  $demoClient = New-Object Net.Sockets.TcpClient
  try { try { $demoClient.Connect('127.0.0.1',$demoPort); throw "Demo port $demoPort is already in use" } catch [Net.Sockets.SocketException] { } } finally { $demoClient.Dispose() }
}
$demoProcess = Start-Process -FilePath $demoNode -ArgumentList ('"' + $demoScript + '" serve') -WorkingDirectory $demoRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $demoRoot '.local\hospital-demo\stdout.log') -RedirectStandardError (Join-Path $demoRoot '.local\hospital-demo\stderr.log')
$demoReady = $false
for ($demoAttempt=0; $demoAttempt -lt 30; $demoAttempt++) {
  if ($demoProcess.HasExited) { throw 'Demo stopped; check .local/hospital-demo/stderr.log' }
  try { $demoStatus = Invoke-RestMethod 'http://127.0.0.1:5502/api/v1/config' -TimeoutSec 2; if ($demoStatus.environment -eq 'demo') { $demoReady=$true; break } } catch { }
  Start-Sleep -Milliseconds 250
}
if (!$demoReady) { Stop-Process -Id $demoProcess.Id; throw 'Demo not ready' }
Write-Output 'Demo ready: http://127.0.0.1:5502/?card=off (synthetic data only)'
$demoProcess.Dispose()
