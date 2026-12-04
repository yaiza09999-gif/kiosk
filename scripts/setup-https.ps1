param(
    [Parameter(Mandatory=$true)][string]$Address,
    [ValidateRange(1024,65535)][int]$Port = 8443
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tlsDir = Join-Path $root '.local\tls'
$parsed = $null
if (-not [Net.IPAddress]::TryParse($Address, [ref]$parsed) -or $parsed.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) { throw 'An IPv4 LAN address is required.' }
$bytes = $parsed.GetAddressBytes()
if (-not ($bytes[0] -eq 10 -or ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31) -or ($bytes[0] -eq 192 -and $bytes[1] -eq 168))) { throw 'Use a private LAN address.' }
$localAddresses = [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | ForEach-Object { $_.GetIPProperties().UnicastAddresses | ForEach-Object { $_.Address.ToString() } }
if ($localAddresses -notcontains $Address) { throw 'This address is not assigned to this computer.' }
if ((Test-Path -LiteralPath $tlsDir) -and (Get-ChildItem -Force -LiteralPath $tlsDir)) { throw 'TLS files already exist. Keep the current certificate; review renewal before replacing it.' }
New-Item -ItemType Directory -Path $tlsDir -Force | Out-Null
$utf8 = New-Object Text.UTF8Encoding($false)
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
$rootKey = [Security.Cryptography.RSACng]::new(3072)
$serverKey = [Security.Cryptography.RSACng]::new(3072)
$rootCert = $null; $leaf = $null; $serverCert = $null
try {
    $now = [DateTimeOffset]::UtcNow
    $rootRequest = [Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=MediQueue LAN Root', $rootKey, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $rootRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true, $true, 0, $true))
    $rootRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new([Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign -bor [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::CrlSign, $true))
    $rootRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509SubjectKeyIdentifierExtension]::new($rootRequest.PublicKey, $false))
    $rootCert = $rootRequest.CreateSelfSigned($now.AddMinutes(-5), $now.AddYears(3))

    $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=$Address", $serverKey, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true))
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new([Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment, $true))
    $uses = [Security.Cryptography.OidCollection]::new(); $null = $uses.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($uses, $true))
    $san = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    $san.AddIpAddress($parsed); $san.AddIpAddress([Net.IPAddress]::Loopback); $san.AddDnsName('localhost')
    $request.CertificateExtensions.Add($san.Build())
    $serial = New-Object byte[] 16; $random.GetBytes($serial); $serial[0] = $serial[0] -band 127
    $leaf = $request.Create($rootCert, $now.AddMinutes(-5), $now.AddDays(365), $serial)
    $serverCert = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::CopyWithPrivateKey($leaf, $serverKey)
    $passwordBytes = New-Object byte[] 32; $random.GetBytes($passwordBytes)
    $password = [Convert]::ToBase64String($passwordBytes)
    [IO.File]::WriteAllBytes((Join-Path $tlsDir 'server.pfx'), $serverCert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $password))
    [IO.File]::WriteAllText((Join-Path $tlsDir 'server-passphrase.txt'), $password, $utf8)
    [IO.File]::WriteAllBytes((Join-Path $tlsDir 'mediqueue-root.cer'), $rootCert.RawData)
    $encoded = [Convert]::ToBase64String($rootCert.RawData)
    $lines = for ($offset = 0; $offset -lt $encoded.Length; $offset += 64) { $encoded.Substring($offset, [Math]::Min(64, $encoded.Length - $offset)) }
    [IO.File]::WriteAllText((Join-Path $tlsDir 'mediqueue-root.pem'), "-----BEGIN CERTIFICATE-----`n" + ($lines -join "`n") + "`n-----END CERTIFICATE-----`n", $utf8)
    $sha = [Security.Cryptography.SHA256]::Create()
    $fingerprint = [BitConverter]::ToString($sha.ComputeHash($rootCert.RawData)).Replace('-', ':'); $sha.Dispose()
    $metadata = @{ address = $Address; port = $Port; url = "https://${Address}:$Port"; rootSha256 = $fingerprint; rootThumbprint = $rootCert.Thumbprint; expiresAt = $now.AddDays(365).ToString('o') }
    [IO.File]::WriteAllText((Join-Path $tlsDir 'certificate-info.json'), ($metadata | ConvertTo-Json), $utf8)
    [IO.File]::WriteAllText((Join-Path $root '.local\network.json'), (@{ enabled = $true; address = $Address; port = $Port } | ConvertTo-Json), $utf8)
    # Only the public certificate is copied to the phone setup folder. The CA private key is never saved.
    $mobile = Join-Path $root 'mobile-setup'
    New-Item -ItemType Directory -Path $mobile -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $tlsDir 'mediqueue-root.cer') -Destination (Join-Path $mobile 'mediqueue-root.cer')
    [IO.File]::WriteAllText((Join-Path $mobile 'connection.txt'), "MediQueue: $($metadata.url)`r`nRoot SHA-256: $fingerprint`r`nCertificate expires: $($metadata.expiresAt)`r`n", $utf8)
    Write-Output "HTTPS certificate prepared: $($metadata.url)"
    Write-Output "Public phone certificate: $mobile\mediqueue-root.cer"
    Write-Output "Root SHA-256: $fingerprint"
} finally {
    if ($serverCert) { $serverCert.Dispose() }; if ($leaf) { $leaf.Dispose() }; if ($rootCert) { $rootCert.Dispose() }
    $rootKey.Dispose(); $serverKey.Dispose(); $random.Dispose()
}
