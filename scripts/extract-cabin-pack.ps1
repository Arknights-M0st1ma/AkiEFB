param(
    [Parameter(Mandatory)][string]$Stage,
    [Parameter(Mandatory)][string]$Events,
    [string]$Music = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$allowed = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($event in $Events.Split(',')) { [void]$allowed.Add("audio/$event.mp3") }
$announcements = [Collections.Generic.HashSet[string]]::new($allowed, [StringComparer]::Ordinal)
if ($Music) {
    foreach ($track in $Music.Split(',')) { [void]$allowed.Add("audio/$track.mp3") }
}
$audio = Join-Path $Stage 'pack/audio'
[void][IO.Directory]::CreateDirectory($audio)
$archive = [IO.Compression.ZipFile]::OpenRead((Join-Path $Stage 'pack.zip'))
try {
    if ($archive.Entries.Count -gt ($allowed.Count + 1)) { throw 'Too many entries in voice pack' }
    $hasDirectory = $false
    $hasAnnouncement = $false
    $total = 0L
    $buffer = New-Object byte[] 65536
    foreach ($entry in $archive.Entries) {
        $name = $entry.FullName.Replace('\', '/')
        if ($name -ceq 'audio/' -and $entry.Length -eq 0 -and !$hasDirectory) {
            $hasDirectory = $true
            continue
        }
        if (!$allowed.Remove($name) -or $entry.Length -le 0) { throw 'Invalid or duplicate voice pack entry' }
        if ($announcements.Contains($name)) { $hasAnnouncement = $true }
        $total += $entry.Length
        if ($total -gt 512MB) { throw 'Voice pack exceeds the extracted size limit' }
        # Materialize only expected announcement filenames as ordinary files.
        $source = $entry.Open()
        try {
            $target = [IO.File]::Open((Join-Path $audio $name.Substring(6)), [IO.FileMode]::CreateNew)
            try {
                $copied = 0L
                while (($read = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
                    $copied += $read
                    if ($copied -gt $entry.Length) { throw 'Voice pack entry exceeds its declared size' }
                    $target.Write($buffer, 0, $read)
                }
                if ($copied -ne $entry.Length) { throw 'Voice pack entry is incomplete' }
            } finally { $target.Dispose() }
        } finally { $source.Dispose() }
    }
    if (!$hasAnnouncement) { throw 'Voice pack has no announcements' }
} finally { $archive.Dispose() }
