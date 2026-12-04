$ErrorActionPreference = 'Stop'
$kioskProjectRoot = Split-Path -Parent $PSScriptRoot
$kioskReleaseRoot = Join-Path $kioskProjectRoot '.local\releases'
New-Item -ItemType Directory -Path $kioskReleaseRoot -Force | Out-Null
$kioskPackageId = [guid]::NewGuid().ToString('N')
$kioskStage = Join-Path $kioskReleaseRoot ('kiosk-source-' + $kioskPackageId)
$kioskFiles = @('index.html','style.css','app.js','api-config.js','api-client.js','gateway.mjs','gateway-config.example.json','card_bridge.py','requirements.txt','start-kiosk.bat','start-kiosk.ps1','README.md')
New-Item -ItemType Directory -Path (Join-Path $kioskStage 'kiosk') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $kioskStage 'docs') -Force | Out-Null
foreach ($kioskFile in $kioskFiles) { Copy-Item -LiteralPath (Join-Path $kioskProjectRoot ('kiosk\' + $kioskFile)) -Destination (Join-Path $kioskStage ('kiosk\' + $kioskFile)) }
Copy-Item -LiteralPath (Join-Path $kioskProjectRoot 'kiosk\data') -Destination (Join-Path $kioskStage 'kiosk\data') -Recurse
Copy-Item -LiteralPath (Join-Path $kioskProjectRoot 'kiosk\assets') -Destination (Join-Path $kioskStage 'kiosk\assets') -Recurse
foreach ($kioskDoc in @('kiosk-integration.md','kiosk-api.md','kiosk-api.postman_collection.json','lan-https.md')) { Copy-Item -LiteralPath (Join-Path $kioskProjectRoot ('docs\' + $kioskDoc)) -Destination (Join-Path $kioskStage ('docs\' + $kioskDoc)) }
$kioskZip = Join-Path $kioskReleaseRoot ('mediqueue-kiosk-' + $kioskPackageId + '.zip')
Compress-Archive -LiteralPath (Join-Path $kioskStage 'kiosk'),(Join-Path $kioskStage 'docs') -DestinationPath $kioskZip
Write-Output $kioskZip
Write-Output 'Source package only: no keys, private configuration, patient records or bundled executables.'
