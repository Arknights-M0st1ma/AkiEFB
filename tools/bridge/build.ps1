param([switch]$Run)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $here)
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw "csc.exe (.NET Framework 4.x) not found" }

$frameworkDir = Split-Path -Parent $csc
$wpfDir = Join-Path $frameworkDir 'WPF'
$outDir = Join-Path $here 'bin'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$staged = Join-Path $outDir 'AkiEFBBridge.exe'
& (Join-Path $here 'build-xplane.ps1') -OutDir $outDir

& $csc /nologo /target:winexe /optimize+ /platform:anycpu /warnaserror- /codepage:65001 `
    "/win32manifest:$(Join-Path $here 'app.manifest')" `
    "/win32icon:$(Join-Path $here 'app.ico')" `
    "/resource:$(Join-Path $outDir 'AkiEFBBridge.xpl'),AkiEFBBridge.xpl" `
    "/out:$staged" `
    /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Security.dll /r:System.Web.Extensions.dll /r:System.Xml.dll `
    /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
    "/r:$(Join-Path $wpfDir 'PresentationCore.dll')" "/r:$(Join-Path $wpfDir 'WindowsBase.dll')" `
    (Join-Path $here 'AkiEFBBridge.cs') (Join-Path $here 'MsfsAutoStart.cs') (Join-Path $here 'XPlaneAutoStart.cs') (Join-Path $here 'NativeAudio.cs') (Join-Path $here 'GitHubLogin.cs') (Join-Path $here 'Navdata.cs') (Join-Path $here 'Updates.cs') (Join-Path $here 'FlightRecovery.cs') (Join-Path $here 'UserAgreement.cs') (Join-Path $here 'QrCode.cs') (Join-Path $here 'Changelog.cs')

if ($LASTEXITCODE -ne 0) { throw "build failed (exit $LASTEXITCODE)" }

# The executable entry point lives in the repository root.
$entry = Join-Path $repo 'AkiEFBBridge.exe'
Copy-Item -LiteralPath $staged -Destination $entry -Force
Write-Host "built: $entry"

if ($Run) { Start-Process $entry }
