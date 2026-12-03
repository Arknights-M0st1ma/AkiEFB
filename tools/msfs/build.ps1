param([string]$SdkRoot = $env:MSFS2024_SDK)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $SdkRoot) { $SdkRoot = Join-Path $env:SystemDrive 'MSFS 2024 SDK' }
$sdk = Join-Path (Resolve-Path -LiteralPath $SdkRoot) 'SimConnect SDK'
$include = Join-Path $sdk 'include'
$simconnect = Join-Path $sdk 'lib/static/SimConnect.lib'
if (-not (Test-Path -LiteralPath (Join-Path $include 'SimConnect.h')) -or -not (Test-Path -LiteralPath $simconnect)) {
    throw 'The MSFS 2024 SDK must provide SimConnect.h and lib/static/SimConnect.lib.'
}

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Install the Visual Studio C++ x64 build tools.' }
$vcvars = Join-Path $vs 'VC/Auxiliary/Build/vcvars64.bat'
$build = Join-Path $repo '.local/msfs-build'
New-Item -ItemType Directory -Path $build -Force | Out-Null
$source = Join-Path $PSScriptRoot 'AkiEFBMSFS.cpp'
$command = "call `"$vcvars`" >nul && cl.exe /nologo /std:c++17 /W4 /external:I `"$include`" /external:W0 /O2 /MD /EHsc `"$source`" `"$simconnect`" shlwapi.lib user32.lib ws2_32.lib advapi32.lib shell32.lib /link /OUT:AkiEFBMSFS.exe"
Push-Location $build
try {
    & $env:ComSpec /d /c $command
    if ($LASTEXITCODE -ne 0) { throw "SimConnect build failed ($LASTEXITCODE)" }
} finally { Pop-Location }

$redistVersion = (Get-Content -LiteralPath (Join-Path $vs 'VC/Auxiliary/Build/Microsoft.VCRedistVersion.default.txt') -Raw).Trim()
$redist = Join-Path $vs "VC/Redist/MSVC/$redistVersion/x64/Microsoft.VC143.CRT"
$runtime = Join-Path $repo 'runtime/msfs'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
foreach ($file in 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') {
    Copy-Item -LiteralPath (Join-Path $redist $file) -Destination $runtime -Force
}
Copy-Item -LiteralPath (Join-Path $build 'AkiEFBMSFS.exe') -Destination $runtime -Force
Write-Host "built: $runtime/AkiEFBMSFS.exe"
