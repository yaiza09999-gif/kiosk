$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot 'install-lan.ps1'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer -TrustOnly
if ($LASTEXITCODE -ne 0) { throw 'The certificate could not be installed for this Windows user.' }
$arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $installer + '" -FirewallOnly'
$process = Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -PassThru -Wait
if ($process.ExitCode -ne 0) { throw 'The LAN firewall could not be configured. Administrator approval is required.' }
Write-Output 'LAN HTTPS access has been configured.'
