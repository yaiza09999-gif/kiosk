param(
    [ValidateSet('backup','verify','restore','list')][string]$Action = 'backup',
    [string]$Folder = '',
    [ValidateRange(1,65535)][int]$WebPort = 8081
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$nodeExe = Join-Path $projectRoot '.local\runtime\node-v24.22.2-win-x64\node.exe'
$backupScript = Join-Path $projectRoot 'api\backup.mjs'
$localScript = Join-Path $PSScriptRoot 'local.ps1'
if ($Action -in @('verify','restore') -and -not $Folder) {
    $Folder = (Read-Host 'Paste the full backup folder path').Trim().Trim('"')
    if (-not $Folder) { throw 'A backup folder is required.' }
}
if ($Action -eq 'list') {
    $output = & $nodeExe $backupScript list
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $items = ($output -join "`n") | ConvertFrom-Json
    $zone = [TimeZoneInfo]::FindSystemTimeZoneById('SE Asia Standard Time')
    $items | Select-Object @{Name='Date (Bangkok)';Expression={ [TimeZoneInfo]::ConvertTimeFromUtc([DateTime]::Parse($_.createdAt).ToUniversalTime(), $zone).ToString('yyyy-MM-dd HH:mm') }}, appointments, folder | Format-List
    if (-not $items) { Write-Output 'No completed backups yet.' }
    exit 0
}
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $localScript database
if ($LASTEXITCODE -ne 0) { throw 'Cannot start the local database.' }
if ($Action -ne 'restore') {
    $output = & $nodeExe $backupScript $Action $Folder
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $result = ($output -join "`n") | ConvertFrom-Json
    Write-Output "Verified backup: $($result.folder)"
    Write-Output "Appointments: $($result.counts.appointments); staff accounts: $($result.counts.admin_users)"
    Write-Output 'Keep the entire backup folder together. Copy it to a private external drive for disk-failure protection.'
    exit 0
}
# Complete validation before pausing the application.
& $nodeExe $backupScript verify $Folder
if ($LASTEXITCODE -ne 0) { throw 'Backup verification failed. The application has not been paused.' }
$statePath = Join-Path $projectRoot '.local\processes.json'
$state = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json
$wasRunning = $false
foreach ($name in @('api','web')) {
    $entry = $state.$name
    if ($entry) {
        $process = Get-Process -Id $entry.Id -ErrorAction SilentlyContinue
        if ($process -and $process.Path -eq $entry.Path -and $process.StartTime.ToUniversalTime().Ticks.ToString() -eq $entry.StartTicks) {
            $wasRunning = $true
            if ($name -eq 'web' -and $entry.Port) { $WebPort = $entry.Port }
        }
    }
}
try {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $localScript pause
    if ($LASTEXITCODE -ne 0) { throw 'Cannot pause MediQueue.' }
    Write-Output 'Restoring into a NEW database. The original database will be retained.'
    & $nodeExe $backupScript restore $Folder
    if ($LASTEXITCODE -ne 0) { throw 'Restore was not activated. The original configuration is unchanged.' }
    Write-Output 'Restore activated. Staff must log in again using their password from the backup date.'
} finally {
    if ($wasRunning) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $localScript start -WebPort $WebPort
        if ($LASTEXITCODE -ne 0) { throw 'Data is preserved, but MediQueue needs to be started manually.' }
    }
}
