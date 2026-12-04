# ASCII source for Windows PowerShell 5.1 and PowerShell 7 compatibility.
# Default checks do not read a card. Certificate details are explicit opt-in.
param([switch]$IncludeCertificateInfo, [switch]$NoPause)

$cardDiagnosticLog = Join-Path $PSScriptRoot 'card-reader-os-check.log'
"=== $(Get-Date -Format 's') ===" | Out-File -LiteralPath $cardDiagnosticLog -Encoding utf8

function Write-CardDiagnostic([string]$Message) {
    $Message | Out-File -LiteralPath $cardDiagnosticLog -Append -Encoding utf8
    Write-Output $Message
}
function Section([string]$Title, [scriptblock]$Body) {
    Write-CardDiagnostic "`n##### $Title"
    try { Write-CardDiagnostic ((& $Body 2>&1 | Out-String).TrimEnd()) }
    catch { Write-CardDiagnostic "ERROR: $($_.Exception.Message)" }
}

Section '1) Windows and user permissions' {
    [System.Environment]::OSVersion.VersionString
    "64-bit OS: $([Environment]::Is64BitOperatingSystem)"
    "Admin: $(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
}

Section '2) Smart Card services (SCardSvr should be Running)' {
    Get-Service SCardSvr, ScDeviceEnum, CertPropSvc | Format-Table Name, Status, StartType -AutoSize
}

Section '3) Smart Card Reader devices' {
    Get-PnpDevice -Class SmartCardReader -ErrorAction SilentlyContinue |
        Format-Table Status, FriendlyName -AutoSize -Wrap
}

Section '4) Connected USB card readers' {
    Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue |
        Where-Object { $_.FriendlyName -match 'card|reader|smart|ccid|ifd' } |
        Format-Table Status, Class, FriendlyName -AutoSize -Wrap
}

if ($IncludeCertificateInfo) {
    Write-Warning 'Certificate output may contain personal information. Review the log before sharing. Cancel any PIN prompt.'
    Section '5) Optional certificate diagnostics' { certutil -scinfo }
} else {
    Write-CardDiagnostic 'Certificate/card contents not read. Use -IncludeCertificateInfo only if needed.'
}
Write-Output "Done. Diagnostic log: $cardDiagnosticLog"
if (!$NoPause) { Read-Host 'Press Enter to close' | Out-Null }
