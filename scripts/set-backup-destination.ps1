param([Parameter(Mandatory = $true)][string]$Destination)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ($Destination -notmatch '^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+\\)') { throw 'Use a full Windows folder path, for example D:\MediQueueBackups.' }
$target = [IO.Path]::GetFullPath($Destination).TrimEnd('\')
$localBackups = [IO.Path]::GetFullPath((Join-Path $root '.local\backups')).TrimEnd('\')
if ($target.Equals($localBackups, [StringComparison]::OrdinalIgnoreCase) -or $target.StartsWith($localBackups + '\', [StringComparison]::OrdinalIgnoreCase) -or $localBackups.StartsWith($target + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Choose a separate folder outside this installation backup storage.' }
if (-not (Test-Path -LiteralPath $target -PathType Container)) { throw 'Create the destination folder on the backup drive first, then run this command again.' }
$configPath = Join-Path $root '.local\backup-schedule.json'
$config = Get-Content -Raw -Encoding UTF8 -LiteralPath $configPath | ConvertFrom-Json
$config | Add-Member -NotePropertyName destination -NotePropertyValue $target -Force
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
Write-Output "Secondary backup folder saved: $target"
Write-Output 'The daily backup will verify each copy. Run scripts\daily-backup.ps1 now to check access.'
