using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AkiEFB.Bridge
{
    internal sealed class GitHubSession
    {
        public string login { get; set; }
        public string token { get; set; }
        public long expiresAt { get; set; }
        public string refreshToken { get; set; }
        public long refreshExpiresAt { get; set; }

        public bool IsExpired()
        {
            return DateTime.UtcNow >= new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(expiresAt);
        }

        public string Serialize()
        {
            return new JavaScriptSerializer().Serialize(this);
        }

        public string SerializeAccess()
        {
            return new JavaScriptSerializer().Serialize(new { login, token, expiresAt });
        }
    }

    internal static class GitHubSessionStore
    {
        static string PathFor(string root) { return Path.Combine(root, ".local", "github-login.bin"); }

        public static GitHubSession Load(string root)
        {
            try
            {
                byte[] protectedData = File.ReadAllBytes(PathFor(root));
                byte[] data = ProtectedData.Unprotect(protectedData, null, DataProtectionScope.CurrentUser);
                return new JavaScriptSerializer().Deserialize<GitHubSession>(Encoding.UTF8.GetString(data));
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
            catch (CryptographicException) { return null; }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        public static void Save(string root, GitHubSession session)
        {
            string path = PathFor(root);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                byte[] data = Encoding.UTF8.GetBytes(session.Serialize());
                File.WriteAllBytes(temp, ProtectedData.Protect(data, null, DataProtectionScope.CurrentUser));
                if (File.Exists(path)) File.Replace(temp, path, null);
                else File.Move(temp, path);
            }
            finally { File.Delete(temp); }
        }

        public static void Forget(string root)
        {
            try { File.Delete(PathFor(root)); }
            catch (DirectoryNotFoundException) { }
        }
    }

    internal sealed class GitHubLoginForm : Form
    {
        readonly string _root, _node;
        readonly Button _signIn, _openGitHub, _copy;
        readonly TextBox _code;
        readonly Label _status;
        readonly CheckBox _remember;
        Process _helper;
        public GitHubSession Session { get; private set; }

        public GitHubLoginForm(string root, string node, bool expired)
        {
            _root = root;
            _node = node;
            Text = "AkiEFB · Sign in";
            Font = new Font("Segoe UI", 10f);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Font;
            ClientSize = new Size(410, 260);
            BackColor = Color.FromArgb(243, 246, 250);

            var heading = new Label {
                Text = "Sign in to AkiEFB", Font = new Font(Font.FontFamily, 16f, FontStyle.Bold),
                Bounds = new Rectangle(22, 18, 366, 31),
            };
            _status = new Label {
                Text = node == null ? "The Node.js runtime is unavailable."
                    : expired ? "GitHub access ended. Sign in again." : "Sign in to access private manuals and voice packs.",
                Bounds = new Rectangle(22, 57, 366, 54),
            };
            _code = new TextBox {
                Bounds = new Rectangle(22, 119, 153, 28), ReadOnly = true, Visible = false,
                AccessibleName = "GitHub device code", Font = new Font("Consolas", 12f),
            };
            _copy = new Button { Text = "Copy code", Bounds = new Rectangle(187, 116, 92, 32), Visible = false };
            _openGitHub = new Button { Text = "Open GitHub", Bounds = new Rectangle(289, 116, 99, 32), Visible = false };
            var saved = GitHubSessionStore.Load(root);
            _remember = new CheckBox {
                Text = "Remember me on this PC", Bounds = new Rectangle(22, 160, 366, 27), Checked = saved != null,
            };
            _signIn = new Button {
                Text = "Sign in with GitHub", Bounds = new Rectangle(22, 204, 172, 35), Enabled = node != null,
            };
            var close = new Button {
                Text = "Cancel", Bounds = new Rectangle(303, 204, 85, 35), DialogResult = DialogResult.Cancel,
            };
            _signIn.Click += async delegate { await SignIn(_remember.Checked ? GitHubSessionStore.Load(_root) : null); };
            if (saved != null && node != null) Shown += async delegate { await SignIn(saved); };
            _remember.CheckedChanged += delegate
            {
                if (_remember.Checked) return;
                try { GitHubSessionStore.Forget(_root); }
                catch { _status.Text = "Could not remove the saved GitHub sign-in."; }
            };
            _copy.Click += delegate {
                try { Clipboard.SetText(_code.Text); }
                catch (System.Runtime.InteropServices.ExternalException) { _code.SelectAll(); _code.Focus(); }
            };
            _openGitHub.Click += delegate {
                try { Process.Start("https://github.com/login/device"); }
                catch { _status.Text = "Open https://github.com/login/device in your browser."; }
            };
            Controls.AddRange(new Control[] { heading, _status, _code, _copy, _openGitHub, _remember, _signIn, close });
            AcceptButton = _signIn;
            CancelButton = close;
        }

        static ProcessStartInfo Helper(string root, string node, string arguments)
        {
            return new ProcessStartInfo(node, "\"scripts/github-login.mjs\"" + arguments) {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
            };
        }

        static string FailureMessage(string reason)
        {
            switch (reason)
            {
                case "timeout": return "The connection to GitHub timed out. Check your network and try again.";
                case "dns": return "Windows could not resolve GitHub. Check your network and try again.";
                case "tls": return "The secure connection to GitHub failed. Check Windows time and certificates.";
                case "rate-limit": return "GitHub is limiting sign-in requests. Wait before trying again.";
                case "service": return "GitHub is temporarily unavailable. Try again shortly.";
                case "unexpected-response": return "GitHub returned an unexpected response. Try again shortly.";
                case "network": return "Could not connect to GitHub. Check your network and try again.";
                default: return "GitHub could not verify access. Try again.";
            }
        }

        async Task SignIn(GitHubSession saved)
        {
            _signIn.Enabled = _remember.Enabled = false;
            _status.Text = saved == null ? "Requesting a GitHub device code…" : "Checking saved GitHub sign-in…";
            _code.Visible = _copy.Visible = _openGitHub.Visible = false;
            Process child = null;
            bool finished = false;
            var json = new JavaScriptSerializer();
            try
            {
                var info = Helper(_root, _node, saved == null ? "" : " --resume");
                info.RedirectStandardInput = saved != null;
                info.RedirectStandardOutput = true;
                info.StandardOutputEncoding = Encoding.UTF8;
                child = _helper = Process.Start(info);
                if (saved != null)
                {
                    child.StandardInput.WriteLine(saved.Serialize());
                    child.StandardInput.Close();
                }
                string line;
                while ((line = await child.StandardOutput.ReadLineAsync()) != null && !IsDisposed)
                {
                    var message = json.Deserialize<Dictionary<string, object>>(line);
                    string state = message["state"] as string;
                    object reason;
                    message.TryGetValue("reason", out reason);
                    finished = state != "pending";
                    switch (state)
                    {
                        case "pending":
                            _code.Text = message["userCode"] as string;
                            _code.Visible = _copy.Visible = _openGitHub.Visible = true;
                            _status.Text = reason == null ? "Open GitHub, enter this code, then return here."
                                : "GitHub did not respond. Retrying with the same code…";
                            break;
                        case "authorized":
                            Session = json.ConvertToType<GitHubSession>(message["session"]);
                            if (Session == null || Session.IsExpired() || String.IsNullOrEmpty(Session.token)) break;
                            if (_remember.Checked)
                            {
                                try { GitHubSessionStore.Save(_root, Session); }
                                catch { MessageBox.Show(this, "This sign-in could not be saved. You can continue for this session.", "AkiEFB"); }
                            }
                            DialogResult = DialogResult.OK;
                            return;
                        case "forbidden":
                            if (saved != null) _remember.Checked = false;
                            _status.Text = "This GitHub account needs read access to AkiEFB-manuals.";
                            break;
                        case "expired":
                            if (saved != null) _remember.Checked = false;
                            _status.Text = saved == null ? "The device code expired. Sign in again."
                                : "The saved GitHub sign-in expired. Sign in again.";
                            break;
                        case "denied":
                            _status.Text = "Authorization was cancelled on GitHub.";
                            break;
                        case "device-flow-disabled":
                            _status.Text = "Enable Device Flow in the GitHub App settings.";
                            break;
                        case "invalid-client":
                            _status.Text = "GitHub did not recognize the AkiEFB App Client ID.";
                            break;
                        default:
                            object renewed;
                            if (saved != null && message.TryGetValue("renewed", out renewed))
                                GitHubSessionStore.Save(_root, json.ConvertToType<GitHubSession>(renewed));
                            _status.Text = FailureMessage(reason as string);
                            break;
                    }
                }
                if (!IsDisposed && !finished)
                    _status.Text = "GitHub sign-in ended. Try again.";
            }
            catch
            {
                if (!IsDisposed) _status.Text = "Could not start GitHub sign-in. Try again.";
            }
            finally
            {
                _helper = null;
                if (child != null) child.Dispose();
                if (!IsDisposed)
                {
                    _code.Visible = _copy.Visible = _openGitHub.Visible = false;
                    _code.Clear();
                    _signIn.Enabled = _remember.Enabled = true;
                }
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (DialogResult != DialogResult.OK && _helper != null)
            {
                try { if (!_helper.HasExited) _helper.Kill(); }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }
            base.OnFormClosing(e);
        }
    }
}
