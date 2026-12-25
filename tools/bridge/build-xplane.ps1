# Build the small Windows x64 plug-in embedded in AkiEFBBridge.exe.
param([string]$OutDir = (Join-Path $PSScriptRoot 'bin'))

$ErrorActionPreference = 'Stop'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$missing = 'Install Visual Studio Build Tools with Desktop development with C++ (x64) and a Windows SDK.'
if (-not (Test-Path -LiteralPath $vswhere)) { throw $missing }
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw $missing }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Push-Location -LiteralPath $OutDir
try {
    $dev = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
    $source = Join-Path $PSScriptRoot 'XPlaneLauncher.c'
    # Keep MSVC's environment local to this compiler invocation.
    & $env:ComSpec /d /c "call `"$dev`" >nul && cl.exe /nologo /O2 /W4 /WX /MT /LD `"$source`" /link /Brepro /OUT:AkiEFBBridge.xpl"
    if ($LASTEXITCODE -ne 0) { throw "X-Plane plug-in build failed (exit $LASTEXITCODE)" }
}
finally { Pop-Location }
