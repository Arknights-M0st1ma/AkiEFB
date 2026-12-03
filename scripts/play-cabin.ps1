param(
    [Parameter(Mandatory)][string]$Track,
    [Parameter(Mandatory)][int]$BridgePid,
    [double]$Volume = 0.8,
    [ValidateRange(0, 100)][int]$MasterVolume = 100,
    [switch]$Loop,
    [switch]$Ducked
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore, WindowsBase
$bridge = [Diagnostics.Process]::GetProcessById($BridgePid)
$dispatcher = [System.Windows.Threading.Dispatcher]::CurrentDispatcher
$player = New-Object System.Windows.Media.MediaPlayer
$script:ducked = $Ducked.IsPresent
$script:master = $MasterVolume / 100.0
$script:fadeClock = $null
function Update-PlaybackVolume {
    $duckGain = if ($script:ducked) { 0.2 } else { 1.0 }
    $fadeGain = if ($script:fadeClock) {
        [Math]::Max(0.0, 1.0 - $script:fadeClock.Elapsed.TotalSeconds / 1.5)
    } else { 1.0 }
    $player.Volume = $Volume * $script:master * $duckGain * $fadeGain
    if ($fadeGain -eq 0.0) { $dispatcher.BeginInvokeShutdown([Windows.Threading.DispatcherPriority]::Normal) }
}
Update-PlaybackVolume
# Looping is the only path that reuses the file. A seek back to the start fails silently on
# some MP3 decoders, so a failed seek falls back to reopening the track; otherwise a pack's
# music plays once and the cabin goes quiet.
$script:restarts = 0
function Restart-Track {
    $script:restarts++
    try {
        $player.Position = [TimeSpan]::Zero
        $player.Play()
    } catch {
        try {
            $player.Open([Uri](Resolve-Path -LiteralPath $Track).Path)
            $player.Play()
        } catch { $script:failure = $_.Exception.Message }
    }
}
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromSeconds(1)
$deadline = [DateTime]::UtcNow.AddSeconds(15)
$script:opened = $false
$script:failure = $null
$player.add_MediaOpened({ $script:opened = $true })
$player.add_MediaEnded({
    if ($Loop) {
        Restart-Track
    } else {
        $dispatcher.BeginInvokeShutdown([Windows.Threading.DispatcherPriority]::Normal)
    }
})
$player.add_MediaFailed({
    $script:failure = $_.ErrorException.Message
    if (-not $script:failure) { $script:failure = 'Windows media decoder failed' }
    $dispatcher.BeginInvokeShutdown([Windows.Threading.DispatcherPriority]::Normal)
})
$timer.add_Tick({
    if ($bridge.HasExited -or (-not $script:opened -and [DateTime]::UtcNow -ge $deadline)) {
        if (-not $bridge.HasExited) { $script:failure = 'Windows media decoder timed out' }
        $dispatcher.BeginInvokeShutdown([Windows.Threading.DispatcherPriority]::Normal)
    } elseif ($Loop -and $script:opened -and !$script:fadeClock -and $player.NaturalDuration.HasTimeSpan) {
        # MediaEnded does not always arrive, so a track that reaches its end is started
        # again from here as well.
        $total = $player.NaturalDuration.TimeSpan.TotalSeconds
        if ($total -gt 0.5 -and $player.Position.TotalSeconds -ge $total - 0.25) { Restart-Track }
    }
})
$volumeInput = [Console]::OpenStandardInput()
$volumeBuffer = New-Object byte[] 32
$script:volumeRead = $volumeInput.ReadAsync($volumeBuffer, 0, $volumeBuffer.Length)
$volumeTimer = New-Object System.Windows.Threading.DispatcherTimer
$volumeTimer.Interval = [TimeSpan]::FromMilliseconds(50)
$volumeTimer.add_Tick({
    if ($script:volumeRead -and $script:volumeRead.IsCompleted) {
        if ($script:volumeRead.Status -eq 'RanToCompletion' -and $script:volumeRead.Result -gt 0) {
            for ($i = 0; $i -lt $script:volumeRead.Result; $i++) {
                $command = $volumeBuffer[$i]
                if ($command -ge 128 -and $command -le 228) {
                    $script:master = ($command - 128) / 100.0
                } elseif ($Loop -and $command -eq 50 -and !$script:fadeClock) {
                    $script:fadeClock = [Diagnostics.Stopwatch]::StartNew()
                } elseif ($Loop -and ($command -eq 48 -or $command -eq 49)) {
                    $script:ducked = $command -eq 49
                }
            }
            $script:volumeRead = $volumeInput.ReadAsync($volumeBuffer, 0, $volumeBuffer.Length)
        } else {
            $script:volumeRead = $null
            if (!$script:fadeClock) { $volumeTimer.Stop() }
        }
        Update-PlaybackVolume
    } elseif ($script:fadeClock) { Update-PlaybackVolume }
})
$volumeTimer.Start()
try {
    $player.Open([Uri](Resolve-Path -LiteralPath $Track).Path)
    $player.Play()
    $timer.Start()
    [Windows.Threading.Dispatcher]::Run()
} finally {
    $timer.Stop()
    $volumeTimer.Stop()
    $player.Close()
    $volumeInput.Dispose()
    $bridge.Dispose()
}
if ($script:failure) { throw $script:failure }
