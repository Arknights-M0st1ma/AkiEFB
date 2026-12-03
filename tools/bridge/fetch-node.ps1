param(
    [string]$Version = 'v24.22.2',
    [ValidateSet('packed', 'official')]
    [string]$Mode = 'packed',
    [switch]$Force
)

# Provisions the portable runtime used when the host has no Node.js installation.
#
# Keep node.exe and its complete upstream LICENSE. The official archive also ships npm, corepack, docs and
# headers that AkiEFB never uses: 102 MB extracted versus 90 MB for node.exe alone.
#
#   packed   (default) UPX/LZMA packed node.exe, about 22 MB on disk.
#   official untouched official binary, about 90 MB on disk.
#
# Use -Mode official if security software quarantines the packed binary.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $here)
$runtime = Join-Path $repo 'runtime'
$target = Join-Path $runtime 'node.exe'
$licenseTarget = Join-Path $runtime 'NODE-LICENSE.txt'
$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) 'akiefb-runtime'

if ((Test-Path $target) -and (Test-Path $licenseTarget) -and -not (Test-Path "$target.official") -and -not $Force) {
    Write-Host "already present: $target"
    exit 0
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$name = "node-$Version-win-x64"
$url = "https://nodejs.org/dist/$Version/$name.zip"
$zipPath = Join-Path $tmpDir "$name.zip"
New-Item -ItemType Directory -Force -Path $tmpDir, $runtime | Out-Null

Write-Host "downloading $url"
Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing

$zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    $entry = $zip.Entries | Where-Object { $_.FullName -eq "$name/node.exe" } | Select-Object -First 1
    if (-not $entry) { throw "node.exe not found inside $zipPath" }
    $license = $zip.Entries | Where-Object { $_.FullName -eq "$name/LICENSE" } | Select-Object -First 1
    if (-not $license) { throw "LICENSE not found inside $zipPath" }
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($license, $licenseTarget, $true)
}
finally {
    $zip.Dispose()
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
}

if ($Mode -eq 'packed') {
    Write-Host "fetching upx"
    $api = 'https://api.github.com/repos/upx/upx/releases/latest'
    $rel = Invoke-RestMethod -Uri $api -Headers @{ 'User-Agent' = 'akiefb-runtime' }
    $asset = $rel.assets | Where-Object { $_.name -like '*win64.zip' } | Select-Object -First 1
    if (-not $asset) { throw "no upx win64 asset in the latest release" }
    $upxZip = Join-Path $tmpDir 'upx.zip'
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $upxZip -UseBasicParsing
    $upxExe = Join-Path $tmpDir 'upx.exe'
    $u = [System.IO.Compression.ZipFile]::OpenRead($upxZip)
    try {
        $e = $u.Entries | Where-Object { $_.FullName -like '*upx.exe' } | Select-Object -First 1
        if (-not $e) { throw "upx.exe not found inside $upxZip" }
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $upxExe, $true)
    }
    finally { $u.Dispose() }
    Remove-Item -LiteralPath $upxZip -Force -ErrorAction SilentlyContinue

    & $upxExe --best --lzma --quiet $target
    if ($LASTEXITCODE -ne 0) { throw "upx failed (exit $LASTEXITCODE)" }
    Remove-Item -LiteralPath $upxExe -Force -ErrorAction SilentlyContinue
}
else {
    # Marker so a later run can tell packed from official without inspecting the PE.
    Set-Content -LiteralPath "$target.official" -Value $Version -Encoding ASCII
}

$mb = [math]::Round((Get-Item $target).Length / 1MB, 1)
Write-Host "ready: $target ($mb MB, $Mode)"
