param([string]$Time = '20:00')
$ErrorActionPreference = 'Stop'
if ($Time -notmatch '^([01][0-9]|2[0-3]):[0-5][0-9]$') { throw 'Use HH:mm time.' }
if ((Get-TimeZone).Id -ne 'SE Asia Standard Time') { throw 'Set the scheduled time explicitly for this computer timezone before installing.' }
$root = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $root '.local\backup-schedule.json'
$config = Get-Content -Raw -Encoding UTF8 -LiteralPath $configPath | ConvertFrom-Json
$taskName = 'MediQueue Daily Backup'
$scriptPath = Join-Path $PSScriptRoot 'daily-backup.ps1'
$arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $scriptPath + '"'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and $existing.Actions.Arguments -ne $arguments) { throw 'A task with this name belongs to a different installation.' }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
if ($user -match 'CodexSandbox') { throw 'Install the scheduled task as the Windows desktop user.' }
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Verified MediQueue backup; optional secondary copy. Runs for the signed-in desktop user.' -Force | Out-Null
$config | Add-Member -NotePropertyName taskName -NotePropertyValue $taskName -Force
$config | Add-Member -NotePropertyName time -NotePropertyValue $Time -Force
$config | Add-Member -NotePropertyName timezone -NotePropertyValue 'Asia/Bangkok' -Force
$config | Add-Member -NotePropertyName user -NotePropertyValue $user -Force
[IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName,State
Get-ScheduledTaskInfo -TaskName $taskName | Select-Object NextRunTime,LastTaskResult
