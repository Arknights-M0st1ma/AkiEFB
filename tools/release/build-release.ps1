param(
    [string]$Version = '',
    [switch]$SkipZip
)

# Builds a self-contained release folder and archive: portable Node runtime,
# the bridge exe and the whole service, so an extracted copy
# runs on a PC with no Node install and no extra downloads.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $here)
$package = Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $Version) { $Version = $package.version }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Version must be X.Y.Z' }
if ($Version -ne $package.version) { throw 'Version must match package.json' }
$dist = Join-Path $repo 'dist'
$stage = [IO.Path]::GetFullPath((Join-Path $dist "AkiEFB-$Version"))
if (-not $stage.StartsWith(([IO.Path]::GetFullPath($dist) + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)) { throw 'Stage outside dist' }

if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

function Copy-Tree([string]$From, [string]$To) {
    $source = Join-Path $repo $From
    if (-not (Test-Path $source)) { throw "missing: $From" }
    $target = Join-Path $stage $To
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    Copy-Item -Path (Join-Path $source '*') -Destination $target -Recurse -Force
}

# Application code
foreach ($dir in 'scripts', 'src', 'public') { Copy-Tree $dir $dir }
foreach ($file in 'AkiEFBBridge.exe', 'Start-AkiEFB.cmd') {
    $source = Join-Path $repo $file
    if (-not (Test-Path $source)) { throw "missing: $file" }
    Copy-Item -LiteralPath $source -Destination (Join-Path $stage $file) -Force
}
Copy-Item -LiteralPath (Join-Path $repo 'docs/portable.md') -Destination (Join-Path $stage 'README.md')
$releaseDocs = Join-Path $stage 'docs'
New-Item -ItemType Directory -Force -Path $releaseDocs | Out-Null
foreach ($file in 'aircraft-cabin.md', 'arrival.md', 'procedure-advice.md', 'runway-advice.md', 'enroute.md', 'ground-map.md', 'updates.md', 'third-party-apis.md') {
    Copy-Item -LiteralPath (Join-Path $repo "docs/$file") -Destination $releaseDocs
}

Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination (Join-Path $releaseDocs 'LICENSE') -Force
# Portable updates manage license files under docs/, not at the package root.
$package.license = 'SEE LICENSE IN docs/LICENSE'
[IO.File]::WriteAllText((Join-Path $stage 'package.json'), ($package | ConvertTo-Json -Depth 10) + "`n")
Copy-Item -LiteralPath (Join-Path $repo 'THIRD_PARTY_NOTICES.md') -Destination $releaseDocs
Copy-Tree 'licenses' 'docs/licenses'
Copy-Item -LiteralPath (Join-Path $repo 'runtime/NODE-LICENSE.txt') -Destination (Join-Path $stage 'docs/licenses/Node.js.txt') -Force

# Portable runtime bundled with the release
$runtime = Join-Path $repo 'runtime\node.exe'
if (-not (Test-Path $runtime)) { throw 'runtime\node.exe is missing; run tools/bridge/fetch-node.ps1 first' }
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'runtime') | Out-Null
Copy-Item -LiteralPath $runtime -Destination (Join-Path $stage 'runtime\node.exe') -Force
$msfs = 'runtime/msfs'
foreach ($file in 'AkiEFBMSFS.exe', 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') {
    if (-not (Test-Path -LiteralPath (Join-Path $repo "$msfs/$file"))) { throw "$msfs/$file is missing; run tools/msfs/build.ps1 first" }
}
Copy-Tree $msfs $msfs

# Navigation data is loaded by the user from the launcher, so the archive stays
# small; the launcher still needs the bundled xz.exe to unpack Little Navmap
# packages (.tar.xz).
$xz = Join-Path $repo 'tools\xz\xz.exe'
if (-not (Test-Path $xz)) { throw 'tools\xz\xz.exe is missing' }
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'runtime\xz') | Out-Null
Copy-Item -LiteralPath $xz -Destination (Join-Path $stage 'runtime\xz\xz.exe') -Force

# Private navigation, manuals, voice packs and internal records are not release assets.
$restricted = Get-ChildItem -LiteralPath $stage -Recurse -File -Force | Where-Object {
    $_.Name -match '(?i)\.(sqlite3?|db|tar\.xz|pdf|mp3|wav|zip|akiefb|akc)$' -or
    $_.Name -in @('cloud-account.bin', 'cloud-url.txt', 'efb-profiles.json') -or
    $_.FullName.Substring($stage.Length) -match '(?i)[\\/](\.local|navdata|artifacts)[\\/]'
}
if ($restricted) { throw ("Restricted files in release staging: " + ($restricted.Name -join ', ')) }

& node (Join-Path $here 'build-update-manifest.mjs') $stage
if ($LASTEXITCODE -ne 0) { throw 'Update manifest build failed' }

$totalMb = (Get-ChildItem $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
Write-Host ("staged {0} ({1:N1} MB)" -f $stage, $totalMb)

if (-not $SkipZip) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = Join-Path $dist "AkiEFB-$Version-win64.zip"
    if (Test-Path $zip) { Remove-Item -LiteralPath $zip -Force }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $true)
    Write-Host ("archive {0} ({1:N1} MB)" -f $zip, ((Get-Item $zip).Length / 1MB))
}
