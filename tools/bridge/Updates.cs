using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AkiEFB.Bridge
{
    internal sealed class UpdateEntry
    {
        public string path { get; set; }
        public string sha256 { get; set; }
        public long size { get; set; }
        public string asset { get; set; }
        public string tag { get; set; }
    }
    internal sealed class UpdateManifest
    {
        public int schema { get; set; }
        public string repository { get; set; }
        public string version { get; set; }
        public UpdateEntry[] files { get; set; }
    }
    internal sealed class UpdateJob
    {
        public string root { get; set; }
        public UpdateManifest manifest { get; set; }
        public UpdateEntry[] changed { get; set; }
        public string[] removed { get; set; }
    }

    internal static class UpdateInstaller
    {
        internal static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 8000000 };
        internal static string FilePath(string root, string relative)
        {
            if (String.IsNullOrEmpty(relative) || relative.Length > 220 || relative.Contains("\\") || relative.Contains(":")) throw new IOException("Invalid update path");
            string[] allowed = { "public/", "src/", "scripts/", "docs/", "runtime/", "navdata/little_navmap_db/" };
            bool valid = relative == "package.json" || relative == "README.md" || relative == "AkiEFBBridge.exe" || relative == "Start-AkiEFB.cmd" || relative == "update-channel.json";
            foreach (string prefix in allowed) valid |= relative.StartsWith(prefix, StringComparison.Ordinal);
            if (!valid) throw new IOException("Path outside managed application files");
            string current = Path.GetFullPath(root);
            foreach (string part in relative.Split('/'))
            {
                if (part.Length == 0 || part == "." || part == ".." || part.TrimEnd('.', ' ') != part || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || System.Text.RegularExpressions.Regex.IsMatch(part, @"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) throw new IOException("Invalid update path component");
                current = Path.Combine(current, part);
                if ((File.Exists(current) || Directory.Exists(current)) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new IOException("Update path contains a link");
            }
            return current;
        }
        internal static string Hash(string file)
        {
            using (var h = SHA256.Create()) using (var s = File.OpenRead(file)) return BitConverter.ToString(h.ComputeHash(s)).Replace("-", "").ToLowerInvariant();
        }
        internal static UpdateJob Validate(string jobFile)
        {
            UpdateJob job = Json.Deserialize<UpdateJob>(File.ReadAllText(jobFile, Encoding.UTF8));
            string root = Path.GetFullPath(job.root);
            if (!Directory.Exists(root) || root == Path.GetPathRoot(root) || Directory.Exists(Path.Combine(root, ".git")) || File.Exists(Path.Combine(root, ".git"))) throw new IOException("Installation root is invalid or is a development checkout");
            if ((File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0) throw new IOException("Installation root is a link");
            if (job.manifest == null || job.manifest.schema != 1 || job.manifest.repository != "Arknights-M0st1ma/AkiEFB" || !System.Text.RegularExpressions.Regex.IsMatch(job.manifest.version ?? "", @"^\d+\.\d+\.\d+$") || job.manifest.files == null || job.changed == null || job.removed == null) throw new IOException("Invalid update job");
            var all = new Dictionary<string, UpdateEntry>(StringComparer.OrdinalIgnoreCase);
            foreach (var e in job.manifest.files)
            {
                FilePath(root, e.path);
                if (!System.Text.RegularExpressions.Regex.IsMatch(e.sha256 ?? "", "^[a-f0-9]{64}$") || e.size < 0 || all.ContainsKey(e.path)) throw new IOException("Invalid manifest entry");
                all.Add(e.path, e);
            }
            foreach (string required in new[] { "package.json", "AkiEFBBridge.exe", "scripts/update.mjs", "scripts/server.mjs", "runtime/node.exe" }) if (!all.ContainsKey(required)) throw new IOException("Incomplete manifest");
            var touched = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var e in job.changed)
            {
                if (!all.ContainsKey(e.path) || !touched.Add(e.path) || all[e.path].sha256 != e.sha256 || all[e.path].size != e.size) throw new IOException("Invalid changed entry");
                string source = Path.Combine(Path.GetDirectoryName(jobFile), e.sha256);
                if (new FileInfo(source).Length != e.size || Hash(source) != e.sha256) throw new IOException("Staged file checksum failed");
            }
            // Deletions must have been owned by the previous installed manifest.
            var old = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            string previous = Path.Combine(root, "update-manifest.json");
            if (File.Exists(previous))
            {
                var m = Json.Deserialize<UpdateManifest>(File.ReadAllText(previous, Encoding.UTF8));
                if (m.schema != 1 || m.repository != job.manifest.repository) throw new IOException("Invalid installed manifest");
                foreach (var e in m.files) { FilePath(root, e.path); old.Add(e.path); }
            }
            foreach (string name in job.removed) { FilePath(root, name); if (!old.Contains(name) || all.ContainsKey(name) || !touched.Add(name)) throw new IOException("Invalid deletion"); }
            foreach (string name in new[] { "update-manifest.json", ".local", ".local/updater", ".local/updater/backups" })
            {
                string p = Path.Combine(root, name.Replace('/', Path.DirectorySeparatorChar));
                if ((File.Exists(p) || Directory.Exists(p)) && (File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0) throw new IOException("Update metadata path is a link");
            }
            job.root = root;
            return job;
        }
        internal static void Apply(string jobFile, UpdateJob job, Action<int> afterFile)
        {
            string backup = Path.Combine(job.root, ".local", "updater", "backups", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(backup);
            var names = new List<string>();
            foreach (var e in job.changed) if (e.path != "AkiEFBBridge.exe") names.Add(e.path);
            names.AddRange(job.removed);
            if (Array.Exists(job.changed, e => e.path == "AkiEFBBridge.exe")) names.Add("AkiEFBBridge.exe");
            names.Add("update-manifest.json");
            var completed = new List<string>();
            try
            {
                int n = 0;
                foreach (string name in names)
                {
                    string dest = name == "update-manifest.json" ? Path.Combine(job.root, name) : FilePath(job.root, name);
                    string saved = Path.Combine(backup, name.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(saved));
                    if (File.Exists(dest)) File.Copy(dest, saved, false);
                    completed.Add(name);
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    if (name == "update-manifest.json") File.WriteAllText(dest, Json.Serialize(job.manifest), new UTF8Encoding(false));
                    else
                    {
                        var entry = Array.Find(job.changed, e => e.path == name);
                        if (entry == null) File.Delete(dest);
                        else File.Copy(Path.Combine(Path.GetDirectoryName(jobFile), entry.sha256), dest, true);
                    }
                    if (afterFile != null) afterFile(++n);
                }
            }
            catch (Exception failure)
            {
                var rollbackErrors = new List<string>();
                completed.Reverse();
                foreach (string name in completed)
                {
                    try
                    {
                        string dest = Path.Combine(job.root, name.Replace('/', Path.DirectorySeparatorChar));
                        string saved = Path.Combine(backup, name.Replace('/', Path.DirectorySeparatorChar));
                        if (File.Exists(saved)) File.Copy(saved, dest, true); else File.Delete(dest);
                    }
                    catch (Exception e) { rollbackErrors.Add(name + ": " + e.Message); }
                }
                throw new IOException(failure.Message + (rollbackErrors.Count == 0 ? "\nThe previous version was restored." : "\nSome files could not be restored. Backup: " + backup + "\n" + String.Join("\n", rollbackErrors.ToArray())), failure);
            }
        }
        internal static void Worker(string jobFile, int parentPid, int servicePid)
        {
            string stage = Path.GetDirectoryName(jobFile);
            UpdateJob job = null;
            bool stopped = false;
            try
            {
                job = Validate(jobFile);
                // Verify that this user can write to the installation before stopping anything.
                string probe = Path.Combine(job.root, ".akiefb-write-" + Guid.NewGuid().ToString("N"));
                File.WriteAllText(probe, ""); File.Delete(probe);
                File.WriteAllText(Path.Combine(stage, "ready"), "ready");
                try { using (var parent = Process.GetProcessById(parentPid)) if (!parent.WaitForExit(30000)) throw new IOException("The launcher did not exit. The update was canceled."); }
                catch (ArgumentException) { }
                if (servicePid > 0)
                {
                    try { using (var service = Process.GetProcessById(servicePid)) if (!service.WaitForExit(15000)) throw new IOException("The service did not exit. The update was canceled."); }
                    catch (ArgumentException) { }
                }
                stopped = true;
                Apply(jobFile, job, null);
                File.WriteAllText(Path.Combine(job.root, ".local", "updater", "last-result.txt"), "Updated to v" + job.manifest.version, Encoding.UTF8);
            }
            catch (Exception e)
            {
                File.WriteAllText(Path.Combine(stage, "error.txt"), e.Message, Encoding.UTF8);
                MessageBox.Show(e.Message, "AkiEFB update failed", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                if (job != null)
                {
                    // Large staged payloads are no longer needed; the tiny running worker
                    // and job/error metadata can remain until Windows clears temp files.
                    foreach (var entry in job.changed)
                    {
                        if (System.Text.RegularExpressions.Regex.IsMatch(entry.sha256 ?? "", "^[a-f0-9]{64}$"))
                            try { File.Delete(Path.Combine(stage, entry.sha256)); } catch { }
                    }
                }
                if (stopped && job != null) Process.Start(new ProcessStartInfo(Path.Combine(job.root, "AkiEFBBridge.exe")) { WorkingDirectory = job.root, UseShellExecute = true });
            }
        }
    }

    internal sealed class ThemedProgressBar : Control
    {
        readonly Color _track, _fill;
        readonly System.Windows.Forms.Timer _pulseTimer;
        double _value;
        bool _indeterminate;
        float _pulsePos;

        internal ThemedProgressBar(Color track, Color fill)
        {
            _track = track;
            _fill = fill;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Height = 6;
            _pulseTimer = new System.Windows.Forms.Timer { Interval = 24 };
            _pulseTimer.Tick += delegate
            {
                _pulsePos += 0.032f;
                if (_pulsePos > 1.35f) _pulsePos = -0.35f;
                Invalidate();
            };
        }

        internal void SetIdle()
        {
            _indeterminate = false;
            _value = 0;
            _pulseTimer.Stop();
            Invalidate();
        }

        internal void SetIndeterminate()
        {
            _indeterminate = true;
            _pulsePos = -0.35f;
            _pulseTimer.Start();
            Invalidate();
        }

        internal void SetProgress(double ratio)
        {
            _indeterminate = false;
            _pulseTimer.Stop();
            if (ratio < 0) ratio = 0;
            if (ratio > 1) ratio = 1;
            _value = ratio;
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            int w = ClientSize.Width;
            int h = ClientSize.Height;
            if (w <= 0 || h <= 0) return;
            using (var trackBrush = new SolidBrush(_track)) g.FillRectangle(trackBrush, 0, 0, w, h);
            using (var fillBrush = new SolidBrush(_fill))
            {
                if (_indeterminate)
                {
                    int segW = Math.Max(40, (int)(w * 0.28f));
                    int x = (int)(_pulsePos * w);
                    g.FillRectangle(fillBrush, x, 0, segW, h);
                }
                else if (_value > 0)
                {
                    int fillW = Math.Max(4, (int)Math.Round(w * _value));
                    g.FillRectangle(fillBrush, 0, 0, Math.Min(w, fillW), h);
                }
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _pulseTimer.Stop();
                _pulseTimer.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    internal sealed class UpdateCheckResult
    {
        public bool Ahead;
        public bool UpdateAvailable;
        public bool Incremental;
        public string Current;
        public string Version;
        public string Source;
        public string Mirror;
        public string ReleaseNotes;
        public int Count;
        public int Removed;
        public double DownloadBytes;
        public double PackageBytes;
    }

    internal sealed class UpdateForm : Form
    {
        readonly string _root, _node, _currentVersion;
        readonly Action<string> _install;
        readonly UpdateCheckResult _startupResult;
        readonly Color _cBg, _cCard, _cLine, _cText, _cStrong, _cMuted, _cAccent, _cAccentDisabled, _cBtnText, _cGreen, _cRed, _cTrack;
        readonly Label _versionBadge;
        readonly Label _headline;
        readonly Label _meta;
        readonly TextBox _notes;
        readonly ThemedProgressBar _progress;
        readonly Label _progressText;
        readonly Button _check;
        readonly Button _close;
        readonly Button _apply;
        bool _busy;
        string _lastMirror = "";

        internal UpdateForm(string root, string node, bool night, Action<string> install)
            : this(root, node, night, install, null)
        {
        }

        internal UpdateForm(string root, string node, bool night, Action<string> install, UpdateCheckResult startupResult)
        {
            _root = root;
            _node = node;
            _install = install;
            _startupResult = startupResult;
            _currentVersion = ReadLocalVersion(root);

            if (night)
            {
                _cBg = Color.FromArgb(16, 18, 23);
                _cCard = Color.FromArgb(24, 27, 34);
                _cLine = Color.FromArgb(44, 50, 60);
                _cText = Color.FromArgb(230, 234, 240);
                _cStrong = Color.FromArgb(246, 248, 251);
                _cMuted = Color.FromArgb(150, 159, 172);
                _cAccent = Color.FromArgb(134, 176, 214);
                _cAccentDisabled = Color.FromArgb(46, 54, 66);
                _cBtnText = Color.FromArgb(16, 18, 23);
                _cGreen = Color.FromArgb(64, 199, 143);
                _cRed = Color.FromArgb(230, 104, 96);
                _cTrack = Color.FromArgb(34, 39, 49);
            }
            else
            {
                _cBg = Color.FromArgb(243, 246, 250);
                _cCard = Color.FromArgb(255, 255, 255);
                _cLine = Color.FromArgb(220, 227, 237);
                _cText = Color.FromArgb(27, 36, 48);
                _cStrong = Color.FromArgb(15, 23, 32);
                _cMuted = Color.FromArgb(108, 119, 135);
                _cAccent = Color.FromArgb(63, 97, 120);
                _cAccentDisabled = Color.FromArgb(196, 206, 218);
                _cBtnText = Color.FromArgb(255, 255, 255);
                _cGreen = Color.FromArgb(5, 150, 105);
                _cRed = Color.FromArgb(214, 45, 45);
                _cTrack = Color.FromArgb(224, 231, 240);
            }

            Text = startupResult != null ? "AkiEFB · Update Available" : "AkiEFB · Software Update";
            StartPosition = FormStartPosition.Manual;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 9.5f);
            ClientSize = new Size(548, 452);
            BackColor = _cBg;
            ForeColor = _cText;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(24, 20, 24, 20),
                ColumnCount = 1,
                RowCount = 6,
                BackColor = _cBg,
            };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); // header
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); // headline
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); // meta
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100f)); // release notes card
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); // progress
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 48f)); // footer buttons

            var header = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 2,
                RowCount = 1,
                AutoSize = true,
                BackColor = _cBg,
                Margin = new Padding(0, 0, 0, 8),
            };
            header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            var title = new Label
            {
                Text = "Software Update",
                Font = new Font("Segoe UI Semibold", 13.5f),
                ForeColor = _cStrong,
                AutoSize = true,
                Anchor = AnchorStyles.Left,
                Margin = new Padding(0),
            };
            _versionBadge = new Label
            {
                Text = _currentVersion.Length > 0 ? "v" + _currentVersion : "",
                Font = new Font("Segoe UI", 9f),
                ForeColor = _cMuted,
                AutoSize = true,
                Anchor = AnchorStyles.Right,
                Margin = new Padding(8, 5, 0, 0),
            };
            header.Controls.Add(title, 0, 0);
            header.Controls.Add(_versionBadge, 1, 0);

            _headline = new Label
            {
                Text = "Checking for updates…",
                Font = new Font("Segoe UI Semibold", 10f),
                ForeColor = _cText,
                AutoSize = true,
                MaximumSize = new Size(498, 0),
                Margin = new Padding(0, 0, 0, 3),
            };

            _meta = new Label
            {
                Text = "",
                Font = new Font("Segoe UI", 8.8f),
                ForeColor = _cMuted,
                AutoSize = true,
                MaximumSize = new Size(498, 0),
                Margin = new Padding(0, 0, 0, 12),
            };

            var cardBorder = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(1),
                BackColor = _cLine,
                Margin = new Padding(0, 0, 0, 14),
            };
            var cardInner = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(14, 12, 10, 12),
                BackColor = _cCard,
            };
            _notes = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BorderStyle = BorderStyle.None,
                BackColor = _cCard,
                ForeColor = _cText,
                Font = new Font("Segoe UI", 9.2f),
                TabStop = false,
                Text = "Connecting to GitHub Releases…",
            };
            cardInner.Controls.Add(_notes);
            cardBorder.Controls.Add(cardInner);

            var progressWrap = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1,
                RowCount = 2,
                AutoSize = true,
                BackColor = _cBg,
                Margin = new Padding(0, 0, 0, 12),
            };
            progressWrap.RowStyles.Add(new RowStyle(SizeType.Absolute, 6f));
            progressWrap.RowStyles.Add(new RowStyle(SizeType.AutoSize));

            _progress = new ThemedProgressBar(_cTrack, _cAccent)
            {
                Dock = DockStyle.Fill,
                Margin = new Padding(0),
            };
            _progressText = new Label
            {
                Text = " ",
                Font = new Font("Segoe UI", 8.5f),
                ForeColor = _cMuted,
                AutoSize = true,
                MaximumSize = new Size(498, 0),
                Margin = new Padding(0, 5, 0, 0),
            };
            progressWrap.Controls.Add(_progress, 0, 0);
            progressWrap.Controls.Add(_progressText, 0, 1);

            var footer = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 4,
                RowCount = 1,
                BackColor = _cBg,
                Margin = new Padding(0),
            };
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            _check = MakeSecondaryButton("Check again", 112);
            _check.Margin = new Padding(0);

            _close = MakeSecondaryButton(startupResult != null ? "Not Now" : "Close", 92);
            _close.Margin = new Padding(0, 0, 10, 0);
            _close.DialogResult = DialogResult.Cancel;

            _apply = new Button
            {
                Text = startupResult != null ? "Update Now" : "Download & Update",
                Width = 154,
                Height = 36,
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI Semibold", 9.5f),
                Margin = new Padding(0),
            };
            _apply.FlatAppearance.BorderSize = 0;
            SetApplyEnabled(false);

            footer.Controls.Add(_check, 0, 0);
            footer.Controls.Add(_close, 2, 0);
            footer.Controls.Add(_apply, 3, 0);

            layout.Controls.Add(header, 0, 0);
            layout.Controls.Add(_headline, 0, 1);
            layout.Controls.Add(_meta, 0, 2);
            layout.Controls.Add(cardBorder, 0, 3);
            layout.Controls.Add(progressWrap, 0, 4);
            layout.Controls.Add(footer, 0, 5);
            Controls.Add(layout);

            CancelButton = _close;
            _check.Click += delegate { Run("check"); };
            _apply.Click += delegate { Run("prepare"); };
            FormClosing += delegate(object sender, FormClosingEventArgs e) { if (_busy) e.Cancel = true; };
            Shown += delegate
            {
                if (_startupResult != null) ApplyCheckResult(_startupResult, true);
                else Run("check");
            };
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            Location = FlightRecoveryForm.AnchorToOwner(Owner, Size);
        }

        internal static UpdateCheckResult ParseResult(Dictionary<string, object> evt)
        {
            return new UpdateCheckResult
            {
                Ahead = GetBool(evt, "ahead"),
                UpdateAvailable = GetBool(evt, "updateAvailable"),
                Incremental = GetBool(evt, "incremental"),
                Current = GetString(evt, "current"),
                Version = GetString(evt, "version"),
                Source = GetString(evt, "source"),
                Mirror = GetString(evt, "mirror"),
                ReleaseNotes = GetString(evt, "releaseNotes"),
                Count = GetInt(evt, "count"),
                Removed = GetInt(evt, "removed"),
                DownloadBytes = GetDouble(evt, "downloadBytes"),
                PackageBytes = GetDouble(evt, "packageBytes"),
            };
        }

        internal static UpdateCheckResult CheckQuiet(string root, string node)
        {
            if (String.IsNullOrEmpty(root) || String.IsNullOrEmpty(node) || !File.Exists(node)) return null;
            if (!File.Exists(Path.Combine(root, "scripts", "update.mjs"))) return null;
            try
            {
                var info = new ProcessStartInfo(node, "\"scripts/update.mjs\"")
                {
                    WorkingDirectory = root,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                };
                using (var p = Process.Start(info))
                {
                    p.ErrorDataReceived += delegate { };
                    p.BeginErrorReadLine();
                    byte[] request = Encoding.UTF8.GetBytes(UpdateInstaller.Json.Serialize(new
                    {
                        root = root,
                        mode = "check",
                        mirror = "",
                    }));
                    p.StandardInput.BaseStream.Write(request, 0, request.Length);
                    p.StandardInput.Close();

                    string line;
                    UpdateCheckResult result = null;
                    while ((line = p.StandardOutput.ReadLine()) != null)
                    {
                        if (String.IsNullOrWhiteSpace(line)) continue;
                        var evt = UpdateInstaller.Json.Deserialize<Dictionary<string, object>>(line);
                        if (GetString(evt, "type") == "result") result = ParseResult(evt);
                    }
                    p.WaitForExit(15000);
                    return p.ExitCode == 0 ? result : null;
                }
            }
            catch { return null; }
        }

        void ApplyCheckResult(UpdateCheckResult r, bool startupPrompt)
        {
            _lastMirror = r.Mirror ?? "";
            string badge = "v" + r.Current;
            if (!String.IsNullOrEmpty(r.Version) && r.Version != r.Current) badge = "v" + r.Current + " → v" + r.Version;
            if (!String.IsNullOrEmpty(r.Source)) badge += "  ·  " + r.Source;
            _versionBadge.Text = badge;

            _progress.SetIdle();
            _progressText.Text = " ";

            if (r.Ahead)
            {
                _headline.ForeColor = _cGreen;
                _headline.Text = "Ahead of latest release (v" + r.Version + ")";
                _meta.Text = "Current installation v" + r.Current + " is newer than the published release.";
                SetNotes(FormatReleaseNotes(r.ReleaseNotes, r.Version));
                SetApplyEnabled(false);
            }
            else if (!r.UpdateAvailable)
            {
                _headline.ForeColor = _cGreen;
                _headline.Text = "AkiEFB is up to date";
                _meta.Text = "v" + r.Current + "  ·  All application files verified";
                SetNotes(String.IsNullOrWhiteSpace(r.ReleaseNotes)
                    ? "You are running the latest version (v" + r.Current + ").\r\n\r\nAll managed application files match the published release manifest."
                    : FormatReleaseNotes(r.ReleaseNotes, r.Version));
                SetApplyEnabled(false);
            }
            else
            {
                _headline.ForeColor = _cStrong;
                _headline.Text = r.Current == r.Version
                    ? "Repair available for v" + r.Version
                    : startupPrompt
                        ? "AkiEFB v" + r.Version + " is available — update now?"
                        : "Update available · v" + r.Version;

                if (r.Incremental)
                {
                    string filesPart = r.Count + " file" + (r.Count == 1 ? "" : "s");
                    if (r.Removed > 0) filesPart += ", " + r.Removed + " removed";
                    string sizePart = FormatBytes(r.DownloadBytes);
                    if (r.PackageBytes > 0 && r.DownloadBytes < r.PackageBytes)
                        sizePart += " incremental (full " + FormatBytes(r.PackageBytes) + ")";
                    _meta.Text = filesPart + "  ·  " + sizePart;
                }
                else if (r.PackageBytes > 0)
                {
                    _meta.Text = "Full package download  ·  " + FormatBytes(r.PackageBytes);
                }
                else
                {
                    _meta.Text = "Ready to download v" + r.Version;
                }

                SetNotes(FormatReleaseNotes(r.ReleaseNotes, r.Version));
                SetApplyEnabled(true);
            }
        }

        Button MakeSecondaryButton(string text, int width)
        {
            var btn = new Button
            {
                Text = text,
                Width = width,
                Height = 36,
                FlatStyle = FlatStyle.Flat,
                BackColor = _cCard,
                ForeColor = _cText,
                Font = new Font("Segoe UI", 9.3f),
                Cursor = Cursors.Hand,
            };
            btn.FlatAppearance.BorderColor = _cLine;
            btn.FlatAppearance.BorderSize = 1;
            return btn;
        }

        void SetApplyEnabled(bool enabled)
        {
            _apply.Enabled = enabled;
            _apply.BackColor = enabled ? _cAccent : _cAccentDisabled;
            _apply.ForeColor = enabled ? _cBtnText : _cMuted;
            _apply.Cursor = enabled ? Cursors.Hand : Cursors.Default;
            AcceptButton = enabled ? _apply : null;
        }

        void SetSecondaryEnabled(Button btn, bool enabled)
        {
            btn.Enabled = enabled;
            btn.ForeColor = enabled ? _cText : _cMuted;
            btn.Cursor = enabled ? Cursors.Hand : Cursors.Default;
        }

        static string ReadLocalVersion(string root)
        {
            try
            {
                var pkg = UpdateInstaller.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "package.json"), Encoding.UTF8));
                object v;
                return pkg != null && pkg.TryGetValue("version", out v) ? Convert.ToString(v) : "";
            }
            catch { return ""; }
        }

        static string FormatBytes(double bytes)
        {
            if (bytes <= 0) return "0 KB";
            if (bytes < 1024 * 1024) return Math.Max(1, Math.Round(bytes / 1024.0)).ToString("0") + " KB";
            return (bytes / 1048576.0).ToString("0.00") + " MB";
        }

        static string FormatReleaseNotes(string raw, string version)
        {
            if (String.IsNullOrWhiteSpace(raw))
            {
                return "Release v" + version + " is ready to install.\r\n\r\nSettings, navigation databases, and local data under .local/ are preserved.";
            }
            string normalized = raw.Replace("\r\n", "\n").Replace("\r", "\n");
            var lines = normalized.Split('\n');
            var sb = new StringBuilder();
            foreach (string rawLine in lines)
            {
                string line = rawLine.TrimEnd();
                if (line.StartsWith("### ", StringComparison.Ordinal)) line = line.Substring(4).Trim();
                else if (line.StartsWith("## ", StringComparison.Ordinal)) line = line.Substring(3).Trim();
                else if (line.StartsWith("# ", StringComparison.Ordinal)) line = line.Substring(2).Trim();
                else if (line.StartsWith("- ", StringComparison.Ordinal) || line.StartsWith("* ", StringComparison.Ordinal)) line = "• " + line.Substring(2);
                line = line.Replace("**", "").Replace("`", "");
                if (sb.Length > 0) sb.Append("\r\n");
                sb.Append(line);
            }
            return sb.ToString().Trim();
        }

        static string GetString(Dictionary<string, object> evt, string key)
        {
            object value;
            return evt != null && evt.TryGetValue(key, out value) && value != null ? Convert.ToString(value) : "";
        }

        static bool GetBool(Dictionary<string, object> evt, string key)
        {
            object value;
            if (evt == null || !evt.TryGetValue(key, out value) || value == null) return false;
            try { return Convert.ToBoolean(value); } catch { return false; }
        }

        static double GetDouble(Dictionary<string, object> evt, string key)
        {
            object value;
            if (evt == null || !evt.TryGetValue(key, out value) || value == null) return 0;
            try { return Convert.ToDouble(value); } catch { return 0; }
        }

        static int GetInt(Dictionary<string, object> evt, string key)
        {
            object value;
            if (evt == null || !evt.TryGetValue(key, out value) || value == null) return 0;
            try { return Convert.ToInt32(value); } catch { return 0; }
        }

        void UI(Action action) { if (!IsDisposed) BeginInvoke(action); }

        void SetNotes(string text)
        {
            _notes.Text = text;
            _notes.SelectionStart = 0;
            _notes.SelectionLength = 0;
        }

        void Run(string mode)
        {
            if (_busy) return;
            _busy = true;
            SetSecondaryEnabled(_check, false);
            SetSecondaryEnabled(_close, false);
            SetApplyEnabled(false);

            bool preparing = mode == "prepare";
            _headline.ForeColor = _cText;
            _headline.Text = preparing ? "Downloading update…" : "Checking for updates…";
            _progressText.Text = preparing ? "Preparing download…" : "Contacting GitHub Releases…";
            _progress.SetIndeterminate();

            string stickyMirror = _lastMirror;
            new Thread(delegate()
            {
                try
                {
                    var info = new ProcessStartInfo(_node, "\"scripts/update.mjs\"")
                    {
                        WorkingDirectory = _root,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardInput = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        StandardOutputEncoding = Encoding.UTF8,
                    };
                    using (var p = Process.Start(info))
                    {
                        p.ErrorDataReceived += delegate { };
                        p.BeginErrorReadLine();
                        byte[] request = Encoding.UTF8.GetBytes(UpdateInstaller.Json.Serialize(new
                        {
                            root = _root,
                            mode = mode,
                            mirror = stickyMirror,
                        }));
                        p.StandardInput.BaseStream.Write(request, 0, request.Length);
                        p.StandardInput.Close();

                        string line;
                        bool completed = false;
                        while ((line = p.StandardOutput.ReadLine()) != null)
                        {
                            if (String.IsNullOrWhiteSpace(line)) continue;
                            var evt = UpdateInstaller.Json.Deserialize<Dictionary<string, object>>(line);
                            string type = GetString(evt, "type");
                            if (type == "error") throw new IOException(GetString(evt, "message"));
                            if (type == "progress")
                            {
                                string msg = GetString(evt, "message");
                                double received = GetDouble(evt, "received");
                                double total = GetDouble(evt, "total");
                                UI(delegate
                                {
                                    if (total > 0)
                                    {
                                        _progress.SetProgress(received / total);
                                        _progressText.Text = msg + "  (" + FormatBytes(received) + " / " + FormatBytes(total) + ")";
                                    }
                                    else
                                    {
                                        _progress.SetIndeterminate();
                                        _progressText.Text = msg;
                                    }
                                });
                            }
                            if (type == "result")
                            {
                                completed = true;
                                UpdateCheckResult parsed = ParseResult(evt);
                                UI(delegate { ApplyCheckResult(parsed, false); });
                            }
                            if (type == "prepared")
                            {
                                completed = true;
                                string job = GetString(evt, "job");
                                UI(delegate
                                {
                                    _progress.SetProgress(1.0);
                                    _progressText.Text = "Verified. Restarting launcher to apply update…";
                                    _busy = false;
                                    _install(job);
                                    Close();
                                });
                            }
                        }
                        p.WaitForExit();
                        if (p.ExitCode != 0 || !completed) throw new IOException("The update did not finish. Try again.");
                    }
                }
                catch (Exception e)
                {
                    string message = e.Message;
                    UI(delegate
                    {
                        _progress.SetIdle();
                        _progressText.Text = " ";
                        _headline.ForeColor = _cRed;
                        _headline.Text = preparing ? "Update failed" : "Unable to check for updates";
                        _meta.Text = "No installed files were modified.";
                        SetNotes(message);
                        SetApplyEnabled(false);
                    });
                }
                finally
                {
                    UI(delegate
                    {
                        _busy = false;
                        SetSecondaryEnabled(_check, true);
                        SetSecondaryEnabled(_close, true);
                    });
                }
            }) { IsBackground = true }.Start();
        }
    }
}
