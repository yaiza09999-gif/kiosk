param([switch]$FirewallOnly, [switch]$TrustOnly)
$ErrorActionPreference = 'Stop'
if ($FirewallOnly -and $TrustOnly) { throw 'Choose only one installation mode.' }
$root = Split-Path -Parent $PSScriptRoot
$network = Get-Content -Raw -LiteralPath (Join-Path $root '.local\network.json') | ConvertFrom-Json
$info = Get-Content -Raw -LiteralPath (Join-Path $root '.local\tls\certificate-info.json') | ConvertFrom-Json
if (-not $network.enabled -or $network.address -ne $info.address -or $network.port -ne $info.port) { throw 'HTTPS configuration and certificate do not match.' }
$certFile = Join-Path $root '.local\tls\mediqueue-root.cer'
$cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new($certFile)
if ($cert.Thumbprint -ne $info.rootThumbprint) { throw 'Unexpected certificate.' }
$ruleName = 'MediQueue-LAN-HTTPS-' + $network.port
$nodeExe = Join-Path $root '.local\runtime\node-v24.22.2-win-x64\node.exe'
if (-not $TrustOnly) {
$existing = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
if ($existing) {
    if ($existing.Group -ne 'MediQueue Local') { throw 'A firewall rule with this name already belongs to another application.' }
    $ports = $existing | Get-NetFirewallPortFilter
    $addresses = $existing | Get-NetFirewallAddressFilter
    $application = $existing | Get-NetFirewallApplicationFilter
    if ($ports.LocalPort -ne [string]$network.port -or $ports.Protocol -ne 'TCP' -or $addresses.LocalAddress -ne $network.address -or $addresses.RemoteAddress -ne 'LocalSubnet' -or $application.Program -ne $nodeExe -or $existing.Enabled -ne 'True' -or $existing.Direction -ne 'Inbound' -or $existing.Action -ne 'Allow' -or $existing.EdgeTraversalPolicy -ne 'Block') { throw 'The existing firewall rule differs. Review it before changing it.' }
} else {
    New-NetFirewallRule -Name $ruleName -DisplayName 'MediQueue LAN HTTPS' -Group 'MediQueue Local' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $network.port -LocalAddress $network.address -RemoteAddress LocalSubnet -Program $nodeExe -Profile Any -EdgeTraversalPolicy Block | Out-Null
}
Write-Output "LAN firewall ready: $($network.address):$($network.port), local subnet only."
}
if (-not $FirewallOnly) {
if (-not (Test-Path -LiteralPath ('Cert:\CurrentUser\Root\' + $cert.Thumbprint))) {
    Import-Certificate -FilePath $certFile -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
}
Write-Output "Certificate trusted for: $([Security.Principal.WindowsIdentity]::GetCurrent().Name)"
}
