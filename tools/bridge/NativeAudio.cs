using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Media;
using System.Windows.Threading;

namespace AkiEFB
{
    /// <summary>
    /// Native Windows audio playback host embedded inside AkiEFBBridge.exe.
    /// Uses WPF MediaPlayer on a dedicated STA Dispatcher thread so AkiEFB plays
    /// MP3/WAV/M4A cabin announcements and boarding music directly in-process
    /// without spawning external powershell.exe child processes.
    /// </summary>
    internal sealed class NativeAudioServer : IDisposable
    {
        static readonly HashSet<string> AllowedExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".mp3", ".wav", ".m4a", ".aac", ".wma", ".flac"
        };

        const double FadeDurationSeconds = 1.5;
        const double DuckGain = 0.2;
        const int OpenTimeoutSeconds = 15;
        const int CompletedRetentionSeconds = 60;

        sealed class PlayRequest
        {
            public string file { get; set; }
            public double? volume { get; set; }
            public double? masterVolume { get; set; }
            public bool loop { get; set; }
            public bool ducked { get; set; }
        }

        sealed class ControlRequest
        {
            public string id { get; set; }
            public string action { get; set; }
            public double? volume { get; set; }
            public double? masterVolume { get; set; }
            public bool? ducked { get; set; }
            public bool fade { get; set; }
        }

        sealed class AudioTrack
        {
            public readonly string Id;
            public readonly string FilePath;
            public readonly bool Loop;
            public readonly DateTime CreatedUtc;
            public readonly ManualResetEventSlim DoneEvent = new ManualResetEventSlim(false);
            public readonly object Sync = new object();

            public MediaPlayer Player;
            public double BaseVolume;
            public double MasterVolume; // 0.0 .. 1.0
            public bool Ducked;
            public bool Opened;
            public bool Paused;
            public Stopwatch FadeClock;
            public string State; // "opening", "playing", "paused", "fading", "ended", "stopped", "error"
            public string Error;
            public DateTime? CompletedUtc;
            public double LastPositionSec;
            public double LastDurationSec;

            public AudioTrack(string id, string filePath, double baseVolume, double masterPercent, bool loop, bool ducked)
            {
                Id = id;
                FilePath = filePath;
                BaseVolume = Clamp01(baseVolume);
                MasterVolume = Clamp01(masterPercent / 100.0);
                Loop = loop;
                Ducked = ducked;
                CreatedUtc = DateTime.UtcNow;
                State = "opening";
            }

            public bool IsTerminal
            {
                get
                {
                    lock (Sync)
                    {
                        return State == "ended" || State == "stopped" || State == "error";
                    }
                }
            }

            public Dictionary<string, object> Snapshot()
            {
                lock (Sync)
                {
                    var d = new Dictionary<string, object>();
                    d["ok"] = State != "error";
                    d["id"] = Id;
                    d["state"] = State;
                    d["loop"] = Loop;
                    d["paused"] = Paused;
                    d["ducked"] = Ducked;
                    d["volume"] = BaseVolume;
                    d["masterVolume"] = (int)Math.Round(MasterVolume * 100.0);
                    d["positionSec"] = LastPositionSec;
                    if (LastDurationSec > 0) d["durationSec"] = LastDurationSec;
                    if (!String.IsNullOrEmpty(Error)) d["error"] = Error;
                    return d;
                }
            }
        }

        readonly object _tracksGate = new object();
        readonly Dictionary<string, AudioTrack> _tracks = new Dictionary<string, AudioTrack>(StringComparer.Ordinal);
        readonly ManualResetEventSlim _dispatcherReady = new ManualResetEventSlim(false);

        HttpListener _listener;
        Thread _httpThread;
        Thread _staThread;
        Dispatcher _dispatcher;
        DispatcherTimer _tickTimer;
        volatile bool _disposed;
        int _port;
        string _token;
        long _nextTrackId;

        public bool IsRunning { get { return !_disposed && _listener != null && _listener.IsListening && _dispatcher != null; } }
        public string BaseUrl { get { return _port > 0 ? "http://127.0.0.1:" + _port : null; } }
        public string Token { get { return _token; } }

        public void Start()
        {
            if (_disposed) throw new ObjectDisposedException("NativeAudioServer");
            if (_listener != null) return;

            _token = GenerateSecretToken();
            StartStaThread();
            StartHttpListener();
        }

        static string GenerateSecretToken()
        {
            byte[] bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            var sb = new StringBuilder(64);
            for (int i = 0; i < bytes.Length; i++) sb.Append(bytes[i].ToString("x2"));
            return sb.ToString();
        }

        static int PickFreeLoopbackPort()
        {
            var probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            try
            {
                return ((IPEndPoint)probe.LocalEndpoint).Port;
            }
            finally
            {
                probe.Stop();
            }
        }

        void StartStaThread()
        {
            _staThread = new Thread(StaLoop);
            _staThread.Name = "AkiEFB-NativeAudio-STA";
            _staThread.IsBackground = true;
            _staThread.SetApartmentState(ApartmentState.STA);
            _staThread.Start();
            if (!_dispatcherReady.Wait(5000) || _dispatcher == null)
                throw new InvalidOperationException("Native audio dispatcher failed to initialize.");
        }

        void StaLoop()
        {
            _dispatcher = Dispatcher.CurrentDispatcher;
            _tickTimer = new DispatcherTimer(DispatcherPriority.Normal, _dispatcher);
            _tickTimer.Interval = TimeSpan.FromMilliseconds(50);
            _tickTimer.Tick += OnStaTick;
            _tickTimer.Start();
            _dispatcherReady.Set();
            try
            {
                Dispatcher.Run();
            }
            catch { }
            finally
            {
                try { if (_tickTimer != null) _tickTimer.Stop(); } catch { }
                CloseAllTracksOnSta();
            }
        }

        void StartHttpListener()
        {
            Exception lastError = null;
            for (int attempt = 0; attempt < 5; attempt++)
            {
                int port = PickFreeLoopbackPort();
                var listener = new HttpListener();
                listener.Prefixes.Add("http://127.0.0.1:" + port + "/");
                try
                {
                    listener.Start();
                    _port = port;
                    _listener = listener;
                    _httpThread = new Thread(HttpAcceptLoop);
                    _httpThread.Name = "AkiEFB-NativeAudio-HTTP";
                    _httpThread.IsBackground = true;
                    _httpThread.Start();
                    return;
                }
                catch (Exception ex)
                {
                    lastError = ex;
                    try { listener.Close(); } catch { }
                }
            }
            throw new InvalidOperationException("Unable to bind native audio loopback listener.", lastError);
        }

        void HttpAcceptLoop()
        {
            while (!_disposed && _listener != null && _listener.IsListening)
            {
                HttpListenerContext ctx;
                try
                {
                    ctx = _listener.GetContext();
                }
                catch (HttpListenerException) { break; }
                catch (ObjectDisposedException) { break; }
                catch { continue; }

                ThreadPool.QueueUserWorkItem(HandleContext, ctx);
            }
        }

        void HandleContext(object state)
        {
            var ctx = (HttpListenerContext)state;
            try
            {
                if (!IsAuthorized(ctx.Request))
                {
                    WriteJson(ctx.Response, 401, new Dictionary<string, object> { { "ok", false }, { "error", "Unauthorized" } });
                    return;
                }

                string method = ctx.Request.HttpMethod ?? "GET";
                string path = ctx.Request.Url != null ? ctx.Request.Url.AbsolutePath : "/";

                if (method == "GET" && path == "/audio/health")
                {
                    int active = 0;
                    lock (_tracksGate)
                    {
                        foreach (var kv in _tracks)
                            if (!kv.Value.IsTerminal) active++;
                    }
                    WriteJson(ctx.Response, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "engine", "wpf-mediaplayer" },
                        { "activeTracks", active }
                    });
                    return;
                }

                if (method == "POST" && path == "/audio/play")
                {
                    HandlePlay(ctx);
                    return;
                }

                if (method == "POST" && path == "/audio/control")
                {
                    HandleControl(ctx);
                    return;
                }

                if (method == "GET" && path == "/audio/status")
                {
                    string id = ctx.Request.QueryString["id"];
                    AudioTrack track = FindTrack(id);
                    if (track == null)
                    {
                        WriteJson(ctx.Response, 404, new Dictionary<string, object> { { "ok", false }, { "error", "Track not found" } });
                        return;
                    }
                    WriteJson(ctx.Response, 200, track.Snapshot());
                    return;
                }

                if (method == "GET" && path == "/audio/wait")
                {
                    HandleWait(ctx);
                    return;
                }

                if (method == "POST" && path == "/audio/stop-all")
                {
                    StopAll();
                    WriteJson(ctx.Response, 200, new Dictionary<string, object> { { "ok", true } });
                    return;
                }

                WriteJson(ctx.Response, 404, new Dictionary<string, object> { { "ok", false }, { "error", "Not found" } });
            }
            catch (Exception ex)
            {
                try
                {
                    WriteJson(ctx.Response, 500, new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } });
                }
                catch { }
            }
            finally
            {
                try { ctx.Response.Close(); } catch { }
            }
        }

        bool IsAuthorized(HttpListenerRequest req)
        {
            if (req == null || String.IsNullOrEmpty(_token)) return false;
            string supplied = req.Headers["X-AkiEFB-Audio-Key"];
            if (String.IsNullOrEmpty(supplied)) return false;
            return FixedTimeEquals(supplied, _token);
        }

        static bool FixedTimeEquals(string a, string b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }

        void HandlePlay(HttpListenerContext ctx)
        {
            PlayRequest req = ReadJsonBody<PlayRequest>(ctx.Request);
            if (req == null || String.IsNullOrWhiteSpace(req.file))
            {
                WriteJson(ctx.Response, 400, new Dictionary<string, object> { { "ok", false }, { "error", "Missing audio file path" } });
                return;
            }

            string fullPath;
            try { fullPath = Path.GetFullPath(req.file); }
            catch
            {
                WriteJson(ctx.Response, 400, new Dictionary<string, object> { { "ok", false }, { "error", "Invalid audio file path" } });
                return;
            }

            string ext = Path.GetExtension(fullPath);
            if (String.IsNullOrEmpty(ext) || !AllowedExtensions.Contains(ext))
            {
                WriteJson(ctx.Response, 400, new Dictionary<string, object> { { "ok", false }, { "error", "Unsupported audio file format" } });
                return;
            }

            if (!File.Exists(fullPath))
            {
                WriteJson(ctx.Response, 404, new Dictionary<string, object> { { "ok", false }, { "error", "Audio file not found" } });
                return;
            }

            double baseVol = req.volume.HasValue ? req.volume.Value : 0.8;
            double masterVol = req.masterVolume.HasValue ? req.masterVolume.Value : 100.0;
            string id = "t" + Interlocked.Increment(ref _nextTrackId);
            var track = new AudioTrack(id, fullPath, baseVol, masterVol, req.loop, req.ducked);

            lock (_tracksGate) _tracks[id] = track;

            try
            {
                InvokeOnSta(delegate { StartTrackOnSta(track); });
            }
            catch (Exception ex)
            {
                CompleteTrackOnSta(track, "error", ex.Message);
                WriteJson(ctx.Response, 500, track.Snapshot());
                return;
            }

            WriteJson(ctx.Response, 200, track.Snapshot());
        }

        void HandleControl(HttpListenerContext ctx)
        {
            ControlRequest req = ReadJsonBody<ControlRequest>(ctx.Request);
            if (req == null || String.IsNullOrEmpty(req.id) || String.IsNullOrEmpty(req.action))
            {
                WriteJson(ctx.Response, 400, new Dictionary<string, object> { { "ok", false }, { "error", "Missing track id or action" } });
                return;
            }

            AudioTrack track = FindTrack(req.id);
            if (track == null)
            {
                WriteJson(ctx.Response, 404, new Dictionary<string, object> { { "ok", false }, { "error", "Track not found" } });
                return;
            }

            string action = req.action.Trim().ToLowerInvariant();
            InvokeOnSta(delegate
            {
                ApplyControlOnSta(track, action, req);
            });

            WriteJson(ctx.Response, 200, track.Snapshot());
        }

        void HandleWait(HttpListenerContext ctx)
        {
            string id = ctx.Request.QueryString["id"];
            AudioTrack track = FindTrack(id);
            if (track == null)
            {
                WriteJson(ctx.Response, 404, new Dictionary<string, object> { { "ok", false }, { "error", "Track not found" } });
                return;
            }

            int timeoutMs = 25000;
            int parsed;
            if (int.TryParse(ctx.Request.QueryString["timeoutMs"], out parsed))
                timeoutMs = Math.Max(50, Math.Min(60000, parsed));

            if (!track.DoneEvent.IsSet && !_disposed)
                track.DoneEvent.Wait(timeoutMs);

            WriteJson(ctx.Response, 200, track.Snapshot());
        }

        AudioTrack FindTrack(string id)
        {
            if (String.IsNullOrEmpty(id)) return null;
            lock (_tracksGate)
            {
                AudioTrack track;
                return _tracks.TryGetValue(id, out track) ? track : null;
            }
        }

        void InvokeOnSta(Action action)
        {
            Dispatcher disp = _dispatcher;
            if (_disposed || disp == null || disp.HasShutdownStarted || disp.HasShutdownFinished) return;
            if (disp.CheckAccess()) { action(); return; }
            disp.Invoke(DispatcherPriority.Normal, action);
        }

        void StartTrackOnSta(AudioTrack track)
        {
            var player = new MediaPlayer();
            track.Player = player;
            UpdateTrackVolumeOnSta(track);

            player.MediaOpened += delegate
            {
                lock (track.Sync)
                {
                    if (track.State == "stopped" || track.State == "ended" || track.State == "error") return;
                    track.Opened = true;
                    if (track.State == "opening") track.State = track.Paused ? "paused" : "playing";
                    if (player.NaturalDuration.HasTimeSpan)
                        track.LastDurationSec = player.NaturalDuration.TimeSpan.TotalSeconds;
                }
                UpdateTrackVolumeOnSta(track);
            };

            player.MediaEnded += delegate
            {
                bool shouldLoop;
                lock (track.Sync)
                {
                    shouldLoop = track.Loop && track.FadeClock == null && track.State != "stopped" && track.State != "error";
                }
                if (shouldLoop)
                {
                    RestartTrackOnSta(track);
                }
                else
                {
                    CompleteTrackOnSta(track, "ended", null);
                }
            };

            player.MediaFailed += delegate(object s, ExceptionEventArgs e)
            {
                string msg = e != null && e.ErrorException != null && !String.IsNullOrEmpty(e.ErrorException.Message)
                    ? e.ErrorException.Message
                    : "Windows media decoder failed";
                CompleteTrackOnSta(track, "error", msg);
            };

            try
            {
                player.Open(new Uri(track.FilePath, UriKind.Absolute));
                player.Play();
            }
            catch (Exception ex)
            {
                CompleteTrackOnSta(track, "error", ex.Message);
            }
        }

        void RestartTrackOnSta(AudioTrack track)
        {
            MediaPlayer player = track.Player;
            if (player == null) return;
            try
            {
                player.Position = TimeSpan.Zero;
                player.Play();
            }
            catch
            {
                try
                {
                    player.Open(new Uri(track.FilePath, UriKind.Absolute));
                    player.Play();
                }
                catch (Exception ex)
                {
                    CompleteTrackOnSta(track, "error", ex.Message);
                }
            }
        }

        void ApplyControlOnSta(AudioTrack track, string action, ControlRequest req)
        {
            if (track.IsTerminal) return;

            if (action == "volume")
            {
                lock (track.Sync)
                {
                    if (req.masterVolume.HasValue) track.MasterVolume = Clamp01(req.masterVolume.Value / 100.0);
                    if (req.volume.HasValue) track.BaseVolume = Clamp01(req.volume.Value);
                }
                UpdateTrackVolumeOnSta(track);
                return;
            }

            if (action == "duck")
            {
                lock (track.Sync)
                {
                    if (req.ducked.HasValue) track.Ducked = req.ducked.Value;
                }
                UpdateTrackVolumeOnSta(track);
                return;
            }

            if (action == "pause")
            {
                MediaPlayer player = track.Player;
                if (player != null)
                {
                    try { player.Pause(); } catch { }
                }
                lock (track.Sync)
                {
                    track.Paused = true;
                    if (track.State == "playing" || track.State == "opening") track.State = "paused";
                }
                return;
            }

            if (action == "resume")
            {
                MediaPlayer player = track.Player;
                if (player != null)
                {
                    try { player.Play(); } catch { }
                }
                lock (track.Sync)
                {
                    track.Paused = false;
                    if (track.State == "paused") track.State = track.Opened ? "playing" : "opening";
                }
                UpdateTrackVolumeOnSta(track);
                return;
            }

            if (action == "stop")
            {
                // The host also fades single-play tracks in a rotating playlist.
                if (req.fade)
                {
                    lock (track.Sync)
                    {
                        if (track.FadeClock == null)
                        {
                            track.FadeClock = Stopwatch.StartNew();
                            track.State = "fading";
                        }
                    }
                    UpdateTrackVolumeOnSta(track);
                }
                else
                {
                    CompleteTrackOnSta(track, "stopped", null);
                }
            }
        }

        void UpdateTrackVolumeOnSta(AudioTrack track)
        {
            MediaPlayer player = track.Player;
            if (player == null) return;

            double vol;
            bool fadeDone = false;
            lock (track.Sync)
            {
                if (track.State == "ended" || track.State == "stopped" || track.State == "error") return;
                double duckGain = track.Ducked ? DuckGain : 1.0;
                double fadeGain = 1.0;
                if (track.FadeClock != null)
                {
                    fadeGain = Math.Max(0.0, 1.0 - track.FadeClock.Elapsed.TotalSeconds / FadeDurationSeconds);
                    if (fadeGain <= 0.0) fadeDone = true;
                }
                vol = Clamp01(track.BaseVolume * track.MasterVolume * duckGain * fadeGain);
            }

            try { player.Volume = vol; } catch { }

            if (fadeDone)
            {
                CompleteTrackOnSta(track, "stopped", null);
            }
        }

        void CompleteTrackOnSta(AudioTrack track, string finalState, string error)
        {
            MediaPlayer player;
            lock (track.Sync)
            {
                if (track.State == "ended" || track.State == "stopped" || track.State == "error")
                    return;
                track.State = finalState;
                track.Error = error;
                track.CompletedUtc = DateTime.UtcNow;
                player = track.Player;
                track.Player = null;
            }
            if (player != null)
            {
                try { player.Stop(); } catch { }
                try { player.Close(); } catch { }
            }
            track.DoneEvent.Set();
        }

        void OnStaTick(object sender, EventArgs e)
        {
            List<AudioTrack> snapshot;
            lock (_tracksGate) snapshot = new List<AudioTrack>(_tracks.Values);

            DateTime now = DateTime.UtcNow;
            List<string> expired = null;

            for (int i = 0; i < snapshot.Count; i++)
            {
                AudioTrack track = snapshot[i];
                bool isTerminal;
                bool hasFade;
                bool opened;
                bool paused;
                DateTime? completedUtc;

                lock (track.Sync)
                {
                    isTerminal = track.State == "ended" || track.State == "stopped" || track.State == "error";
                    hasFade = track.FadeClock != null;
                    opened = track.Opened;
                    paused = track.Paused;
                    completedUtc = track.CompletedUtc;
                }

                if (isTerminal)
                {
                    if (completedUtc.HasValue && (now - completedUtc.Value).TotalSeconds >= CompletedRetentionSeconds)
                    {
                        if (expired == null) expired = new List<string>();
                        expired.Add(track.Id);
                    }
                    continue;
                }

                if (hasFade)
                {
                    UpdateTrackVolumeOnSta(track);
                    continue;
                }

                if (!opened && (now - track.CreatedUtc).TotalSeconds >= OpenTimeoutSeconds)
                {
                    CompleteTrackOnSta(track, "error", "Windows media decoder timed out");
                    continue;
                }

                MediaPlayer player = track.Player;
                if (opened && !paused && player != null)
                {
                    try
                    {
                        double pos = player.Position.TotalSeconds;
                        double total = player.NaturalDuration.HasTimeSpan ? player.NaturalDuration.TimeSpan.TotalSeconds : 0;
                        lock (track.Sync)
                        {
                            track.LastPositionSec = pos;
                            if (total > 0) track.LastDurationSec = total;
                        }
                        if (track.Loop && total > 0.5 && pos >= total - 0.25)
                        {
                            RestartTrackOnSta(track);
                        }
                    }
                    catch { }
                }
            }

            if (expired != null)
            {
                lock (_tracksGate)
                {
                    for (int i = 0; i < expired.Count; i++) _tracks.Remove(expired[i]);
                }
            }
        }

        void CloseAllTracksOnSta()
        {
            List<AudioTrack> snapshot;
            lock (_tracksGate) snapshot = new List<AudioTrack>(_tracks.Values);
            for (int i = 0; i < snapshot.Count; i++)
            {
                CompleteTrackOnSta(snapshot[i], "stopped", null);
            }
        }

        public void StopAll()
        {
            try { InvokeOnSta(CloseAllTracksOnSta); }
            catch { }
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;

            try { StopAll(); } catch { }

            HttpListener listener = _listener;
            _listener = null;
            if (listener != null)
            {
                try { listener.Stop(); } catch { }
                try { listener.Close(); } catch { }
            }

            Dispatcher disp = _dispatcher;
            if (disp != null && !disp.HasShutdownStarted && !disp.HasShutdownFinished)
            {
                try { disp.BeginInvokeShutdown(DispatcherPriority.Normal); } catch { }
            }

            try { _dispatcherReady.Dispose(); } catch { }
        }

        static double Clamp01(double value)
        {
            if (double.IsNaN(value) || double.IsInfinity(value)) return 0.0;
            if (value < 0.0) return 0.0;
            if (value > 1.0) return 1.0;
            return value;
        }

        static T ReadJsonBody<T>(HttpListenerRequest req) where T : class
        {
            if (req == null || !req.HasEntityBody) return null;
            using (var reader = new StreamReader(req.InputStream, Encoding.UTF8))
            {
                string raw = reader.ReadToEnd();
                if (String.IsNullOrWhiteSpace(raw)) return null;
                return new JavaScriptSerializer().Deserialize<T>(raw);
            }
        }

        static void WriteJson(HttpListenerResponse res, int statusCode, object payload)
        {
            string json = new JavaScriptSerializer().Serialize(payload);
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            res.StatusCode = statusCode;
            res.ContentType = "application/json; charset=utf-8";
            res.ContentLength64 = bytes.Length;
            res.OutputStream.Write(bytes, 0, bytes.Length);
        }
    }
}
