param(
    [ValidateSet('start','stop','pause','status','database')][string]$Action = 'start',
    [ValidateRange(1,65535)][int]$WebPort = 8081
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$localDir = Join-Path $projectRoot '.local'
$nodeExe = Join-Path $localDir 'runtime\node-v24.22.2-win-x64\node.exe'
$databaseExe = Join-Path $localDir 'runtime\mariadb-11.4.13-winx64\bin\mariadbd.exe'
$stateFile = Join-Path $localDir 'processes.json'
$state = @{}
if (Test-Path -LiteralPath $stateFile) {
    $saved = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    foreach ($property in $saved.PSObject.Properties) { $state[$property.Name] = $property.Value }
}
function Save-State {
    $state | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $stateFile -Encoding UTF8
}
function Get-OwnedProcess([string]$Name) {
    if (-not $state.ContainsKey($Name)) { return $null }
    $entry = $state[$Name]
    $process = Get-Process -Id $entry.Id -ErrorAction SilentlyContinue
    if ($process -and $process.Path -eq $entry.Path -and $process.StartTime.ToUniversalTime().Ticks.ToString() -eq $entry.StartTicks) { return $process }
    return $null
}
function Test-Port([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try { $task = $client.ConnectAsync('127.0.0.1', $Port); $null = $task.Wait(500); return $client.Connected }
    catch { return $false }
    finally { $client.Dispose() }
}
function Start-Component([string]$Name, [string]$Executable, [string]$Arguments, [string]$WorkingDirectory, [int]$Port) {
    if (Get-OwnedProcess $Name) {
        if ($state[$Name].Port -and $state[$Name].Port -ne $Port) { throw "$Name is already running on port $($state[$Name].Port). Stop MediQueue before changing ports." }
        Write-Output "$Name is already running."; return
    }
    if (Test-Port $Port) { throw "Port $Port is in use by another process. Stop that process before starting MediQueue." }
    if (-not (Test-Path -LiteralPath $Executable)) { throw "Missing runtime: $Executable" }
    $process = Start-Process -FilePath $Executable -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $localDir "logs\$Name.stdout.log") -RedirectStandardError (Join-Path $localDir "logs\$Name.stderr.log")
    $state[$Name] = @{ Id = $process.Id; Path = $Executable; StartTicks = $process.StartTime.ToUniversalTime().Ticks.ToString(); Port = $Port }
    Save-State
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        if (Test-Port $Port) {
            Write-Output "$Name started on port $Port."
            # Release redirected stream handles before this launcher exits. Without
            # this, a non-interactive parent such as Task Scheduler can remain
            # attached to the long-running service and never continue its script.
            $process.Dispose()
            return
        }
        if (-not (Get-OwnedProcess $Name)) { throw "$Name stopped unexpectedly. See .local\logs\$Name.stderr.log" }
        Start-Sleep -Milliseconds 250
    }
    $process.Dispose()
    throw "$Name did not become ready. See .local\logs."
}
if ($Action -eq 'status') {
    foreach ($name in @('database','api','web')) { Write-Output "$name running: $([bool](Get-OwnedProcess $name))" }
    exit 0
}
if ($Action -eq 'start') {
    $backupLock = Join-Path $localDir 'backup.lock'
    if (Test-Path -LiteralPath $backupLock) {
        $backupJob = Get-Content -Raw -LiteralPath $backupLock | ConvertFrom-Json
        if ($backupJob.action -eq 'restore') { throw 'A restore is in progress. Wait for it to finish before starting MediQueue.' }
    }
}
if ($Action -in @('stop','pause')) {
    foreach ($name in @('web','api')) {
        $process = Get-OwnedProcess $name
        if ($process) { Stop-Process -Id $process.Id; $process.WaitForExit(5000) | Out-Null; Write-Output "$name stopped." }
        $state.Remove($name)
        Save-State
    }
    if ($Action -eq 'pause') { exit 0 }
    $databaseProcess = Get-OwnedProcess 'database'
    if ($databaseProcess) {
        $adminExe = Join-Path (Split-Path $databaseExe) 'mariadb-admin.exe'
        & $adminExe "--defaults-extra-file=$(Join-Path $localDir 'db-admin.ini')" --skip-ssl shutdown
        if ($LASTEXITCODE -ne 0) { throw 'Database shutdown failed; it has been left running.' }
        if (-not $databaseProcess.WaitForExit(15000)) { throw 'Database is still shutting down. Try status again shortly.' }
        Write-Output 'database stopped safely.'
    }
    $state.Remove('database')
    Save-State
    exit 0
}
New-Item -ItemType Directory -Path (Join-Path $localDir 'logs') -Force | Out-Null
Start-Component 'database' $databaseExe ('--defaults-file="' + (Join-Path $localDir 'my.ini') + '" --console') $projectRoot 3306
if ($Action -eq 'database') { exit 0 }
Start-Component 'api' $nodeExe 'server.js' (Join-Path $projectRoot 'api') 3000
try {
    $health = Invoke-RestMethod -Uri 'http://localhost:3000/api/health' -TimeoutSec 15
    if (-not $health.ok -or $health.database -ne 'connected') { throw 'Database is unavailable.' }
} catch { throw 'API health check failed. Check .local\logs\api.stderr.log and database settings.' }
Start-Component 'web' $nodeExe "serve-web.js $WebPort" $projectRoot $WebPort
Write-Output ''
Write-Output "MediQueue is ready: http://localhost:$WebPort"
Write-Output "Admin: http://localhost:$WebPort/admin/"
if (Test-Path -LiteralPath (Join-Path $localDir 'network.json')) {
    $network = Get-Content -Raw -LiteralPath (Join-Path $localDir 'network.json') | ConvertFrom-Json
    if ($network.enabled) { Write-Output "LAN HTTPS: https://$($network.address):$($network.port)" }
}
Write-Output 'Admin credentials: .local\admin-login.txt'
