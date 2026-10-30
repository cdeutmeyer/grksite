param(
	[string]$Target = "grksite",
	[string]$AppDir = "/home/pi/grksite"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "Building frontend..."
npm run build

$stage = Join-Path $env:TEMP "grksite-pi-stage"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path (Join-Path $stage "backend\src") | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage "frontend") | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage "deploy") | Out-Null

Copy-Item (Join-Path $root "backend\package.json") (Join-Path $stage "backend")
Copy-Item -Recurse (Join-Path $root "backend\src\*") (Join-Path $stage "backend\src")
Copy-Item -Recurse (Join-Path $root "frontend\build") (Join-Path $stage "frontend\build")
Copy-Item (Join-Path $root "deploy\grksite.service") (Join-Path $stage "deploy")

$tar = Join-Path $env:TEMP "grksite-pi.tar.gz"
if (Test-Path $tar) { Remove-Item -Force $tar }
tar -czf $tar -C $stage .

Write-Host "Copying to ${Target}:${AppDir} ..."
scp $tar "${Target}:/tmp/grksite-pi.tar.gz"
ssh $Target "rm -rf $AppDir/frontend/build $AppDir/backend/src ; mkdir -p $AppDir ; tar -xzf /tmp/grksite-pi.tar.gz -C $AppDir ; rm /tmp/grksite-pi.tar.gz ; cd $AppDir/backend ; npm install --omit=dev ; sudo cp $AppDir/deploy/grksite.service /etc/systemd/system/grksite.service ; sudo systemctl daemon-reload ; sudo systemctl restart grksite.service"
ssh $Target "curl -fsS http://127.0.0.1:3001/api/health"

Write-Host "Deployed to https://chaddeutmeyer.com"
