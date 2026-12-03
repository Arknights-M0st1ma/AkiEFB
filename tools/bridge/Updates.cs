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

    internal sealed class UpdateForm : Form
    {
        readonly string root, node;
        readonly Action<string> install;
        readonly TextBox token = new TextBox { UseSystemPasswordChar = true, Dock = DockStyle.Fill };
        readonly CheckBox remember = new CheckBox { Text = "Save token on this PC (encrypted by Windows)", Checked = true, AutoSize = true };
        readonly Label status = new Label { Text = "Check the installation for updates or files that need repair.", Dock = DockStyle.Fill, AutoSize = false };
        readonly Button check = new Button { Text = "Check for updates", AutoSize = true };
        readonly Button apply = new Button { Text = "Download and update", AutoSize = true, Enabled = false };
        bool busy;
        string Credential { get { return Path.Combine(root, ".local", "updater", "credential.bin"); } }
        internal UpdateForm(string root, string node, Action<string> install)
        {
            this.root = root; this.node = node; this.install = install;
            Text = "AkiEFB · Software Update"; StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(510, 300); MinimumSize = Size; MaximizeBox = false;
            Font = new Font("Segoe UI", 10); AutoScaleMode = AutoScaleMode.Dpi;
            var grid = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(20), ColumnCount = 1, RowCount = 6 };
            grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 34)); grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 30)); grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 38)); grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 35)); grid.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 36));
            string version = "";
            try { version = Convert.ToString(UpdateInstaller.Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "package.json")))["version"]); } catch { }
            grid.Controls.Add(new Label { Text = "Current version v" + version + "  ·  GitHub Releases", AutoSize = true }, 0, 0);
            var link = new LinkLabel { Text = "GitHub token (optional for public releases)", AutoSize = true };
            link.LinkClicked += delegate { Process.Start("https://github.com/settings/personal-access-tokens/new"); };
            grid.Controls.Add(link, 0, 1); grid.Controls.Add(token, 0, 2); grid.Controls.Add(remember, 0, 3); grid.Controls.Add(status, 0, 4);
            var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft };
            buttons.Controls.Add(apply); buttons.Controls.Add(check); grid.Controls.Add(buttons, 0, 5); Controls.Add(grid);
            try { token.Text = Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(Credential), null, DataProtectionScope.CurrentUser)); }
            catch { }
            check.Click += delegate { Run("check"); }; apply.Click += delegate { Run("prepare"); };
            FormClosing += delegate(object sender, FormClosingEventArgs e) { if (busy) e.Cancel = true; };
        }
        void UI(Action action) { if (!IsDisposed) BeginInvoke(action); }
        void Run(string mode)
        {
            if (busy) return;
            string secret = token.Text.Trim();
            try
            {
                if (remember.Checked && secret.Length > 0)
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(Credential));
                    File.WriteAllBytes(Credential, ProtectedData.Protect(Encoding.UTF8.GetBytes(secret), null, DataProtectionScope.CurrentUser));
                }
                else if (File.Exists(Credential)) File.Delete(Credential);
            }
            catch (Exception e) { status.Text = "Could not save credentials: " + e.Message; return; }
            busy = true; check.Enabled = apply.Enabled = token.Enabled = remember.Enabled = false; status.Text = "Connecting to GitHub…";
            new Thread(delegate()
            {
                try
                {
                    var info = new ProcessStartInfo(node, "\"scripts/update.mjs\"") { WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8 };
                    using (var p = Process.Start(info))
                    {
                        p.ErrorDataReceived += delegate { }; p.BeginErrorReadLine();
                        byte[] request = Encoding.UTF8.GetBytes(UpdateInstaller.Json.Serialize(new { root = root, token = secret, mode = mode }));
                        p.StandardInput.BaseStream.Write(request, 0, request.Length); p.StandardInput.Close();
                        string line; bool result = false;
                        while ((line = p.StandardOutput.ReadLine()) != null)
                        {
                            var evt = UpdateInstaller.Json.Deserialize<Dictionary<string, object>>(line);
                            string type = Convert.ToString(evt["type"]);
                            if (type == "error") throw new IOException(Convert.ToString(evt["message"]));
                            if (type == "progress") { string message = Convert.ToString(evt["message"]); UI(delegate { status.Text = message; }); }
                            if (type == "result")
                            {
                                result = true;
                                bool ahead = evt.ContainsKey("ahead") && Convert.ToBoolean(evt["ahead"]);
                                int count = Convert.ToInt32(evt["count"]), removed = evt.ContainsKey("removed") ? Convert.ToInt32(evt["removed"]) : 0;
                                bool available = evt.ContainsKey("updateAvailable") ? Convert.ToBoolean(evt["updateAvailable"]) : count + removed > 0;
                                string message;
                                if (ahead) message = "This installation is newer than the latest release.";
                                else if (!available) message = "Up to date. All application files passed verification.";
                                else if (evt.ContainsKey("packageBytes"))
                                    message = "Windows portable package v" + evt["version"] + " is available.\nDownload size: " + (Convert.ToDouble(evt["packageBytes"]) / 1048576).ToString("0.00") + " MB";
                                else message = "v" + evt["version"] + " has " + count + " files to download and " + removed + " obsolete files to remove.\nUncompressed size of changed files: " + (Convert.ToDouble(evt["bytes"]) / 1048576).ToString("0.00") + " MB";
                                UI(delegate { status.Text = message; apply.Enabled = !ahead && available; });
                            }
                            if (type == "prepared")
                            {
                                result = true;
                                string job = Convert.ToString(evt["job"]);
                                UI(delegate { busy = false; install(job); Close(); });
                            }
                        }
                        p.WaitForExit();
                        if (p.ExitCode != 0 || !result) throw new IOException("The update check did not finish. Try again.");
                    }
                }
                catch (Exception e) { string message = e.Message; UI(delegate { status.Text = message; apply.Enabled = false; }); }
                finally { UI(delegate { busy = false; check.Enabled = token.Enabled = remember.Enabled = true; }); }
            }) { IsBackground = true }.Start();
        }
    }
}
