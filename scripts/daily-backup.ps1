$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root '.local\logs'
New-Item -ItemType Directory -Path $logs -Force | Out-Null
$log = Join-Path $logs 'daily-backup.log'
$begin = [DateTime]::UtcNow.ToString('o')
$runnerStarted = $false
try {
    Add-Content -LiteralPath $log -Value "[$begin] Starting scheduled backup" -Encoding UTF8
    # Do not pipe this launcher into Out-File. When it has to start MariaDB,
    # Task Scheduler can keep the pipeline open for the lifetime of the service
    # and the backup never advances. MariaDB already has dedicated log files.
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'local.ps1') database
    if ($LASTEXITCODE -ne 0) { throw 'The database could not be started.' }
    Add-Content -LiteralPath $log -Value 'Database is ready.' -Encoding UTF8
    $runnerStarted = $true
    & (Join-Path $root '.local\runtime\node-v24.22.2-win-x64\node.exe') (Join-Path $PSScriptRoot 'daily-backup.mjs') 2>&1 | Out-File -LiteralPath $log -Append -Encoding UTF8
    if ($LASTEXITCODE -ne 0) { throw 'Backup failed. See .local/backup-last-run.json.' }
    Add-Content -LiteralPath $log -Value 'Backup completed.' -Encoding UTF8
} catch {
    Add-Content -LiteralPath $log -Value $_.Exception.Message -Encoding UTF8
    $resultPath = Join-Path $root '.local\backup-last-run.json'
    $result = $null
    if (Test-Path -LiteralPath $resultPath) {
        try { $result = Get-Content -Raw -Encoding UTF8 -LiteralPath $resultPath | ConvertFrom-Json } catch { }
    }
    if (-not $runnerStarted -or -not $result -or [DateTime]::Parse($result.startedAt).ToUniversalTime() -lt [DateTime]::Parse($begin).ToUniversalTime()) {
        $failure = @{ startedAt = $begin; finishedAt = [DateTime]::UtcNow.ToString('o'); status = 'failed'; localFolder = $null; secondaryFolder = $null; error = 'Backup could not run. See .local/logs/daily-backup.log.' }
        [IO.File]::WriteAllText($resultPath, ($failure | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
    }
    exit 1
}
