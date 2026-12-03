param(
    [Parameter(Mandatory)][string]$Stage,
    [Parameter(Mandatory)][string]$Prefix,
    [string]$FileList = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead((Join-Path $Stage 'package.zip'))
try {
    # Resolve only exact, unique entries. Output filenames are supplied by the updater,
    # never taken from archive paths.
    $entries = [Collections.Generic.Dictionary[string,IO.Compression.ZipArchiveEntry]]::new([StringComparer]::Ordinal)
    if ($archive.Entries.Count -gt 20000) { throw 'The portable ZIP contains too many entries' }
    foreach ($entry in $archive.Entries) {
        $name = $entry.FullName.Replace('\', '/')
        if ($entries.ContainsKey($name)) { throw "Duplicate ZIP entry: $name" }
        $entries.Add($name, $entry)
    }

    function Copy-Entry([IO.Compression.ZipArchiveEntry]$Entry, [string]$Name, [long]$Size) {
        if ($null -eq $Entry -or $Entry.Length -ne $Size) { throw "Missing ZIP entry or incorrect size: $Name" }
        $source = $Entry.Open()
        try {
            $target = [IO.File]::Open((Join-Path $Stage $Name), [IO.FileMode]::CreateNew)
            try {
                $buffer = New-Object byte[] 65536
                $copied = 0L
                while (($read = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
                    $copied += $read
                    if ($copied -gt $Size) { throw "ZIP entry exceeds its declared size: $Name" }
                    $target.Write($buffer, 0, $read)
                }
                if ($copied -ne $Size) { throw "ZIP entry is incomplete: $Name" }
            } finally { $target.Dispose() }
        } finally { $source.Dispose() }
    }

    if (!$FileList) {
        $manifest = $entries["$Prefix/update-manifest.json"]
        if ($null -eq $manifest -or $manifest.Length -gt 8000000) { throw 'Missing or oversized update manifest in the portable ZIP' }
        Copy-Entry $manifest 'update-manifest.json' $manifest.Length
    } else {
        foreach ($file in (Get-Content -LiteralPath $FileList -Raw -Encoding UTF8 | ConvertFrom-Json)) {
            if ($file.sha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid staged filename' }
            Copy-Entry $entries["$Prefix/$($file.path)"] $file.sha256 $file.size
        }
    }
} finally { $archive.Dispose() }
