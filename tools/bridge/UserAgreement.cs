using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AkiEFB.Bridge
{
    internal static class UserAgreement
    {
        internal const string CurrentVersion = "2.0";
        internal const int MinimumReadSeconds = 5;

        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        internal static string PathFor(string root)
        {
            return Path.Combine(root, ".local", "agreement.json");
        }

        internal static bool IsAccepted(string root)
        {
            try
            {
                string path = PathFor(root);
                if (!File.Exists(path)) return false;
                var saved = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(path, Encoding.UTF8));
                object version;
                return saved != null
                    && saved.TryGetValue("version", out version)
                    && String.Equals(Convert.ToString(version), CurrentVersion, StringComparison.Ordinal);
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
        }

        internal static void RecordAcceptance(string root)
        {
            string path = PathFor(root);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            string payload = Json.Serialize(new
            {
                version = CurrentVersion,
                acceptedAtUtc = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ"),
            });
            try
            {
                File.WriteAllText(temp, payload + "\n", new UTF8Encoding(false));
                if (File.Exists(path)) File.Replace(temp, path, null);
                else File.Move(temp, path);
            }
            finally
            {
                if (File.Exists(temp)) File.Delete(temp);
            }
        }

        internal static bool EnsureAccepted(string root, bool night)
        {
            if (IsAccepted(root)) return true;
            using (var dialog = new UserAgreementForm(night))
            {
                if (dialog.ShowDialog() != DialogResult.OK) return false;
            }
            try { RecordAcceptance(root); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return true;
        }
    }

    internal sealed class UserAgreementForm : Form
    {
        readonly Button _accept;
        readonly Button _decline;
        readonly Timer _timer;
        readonly Stopwatch _clock = new Stopwatch();
        readonly Color _cBg, _cCard, _cLine, _cText, _cStrong, _cMuted, _cAccent, _cAccentDisabled, _cBtnText;
        int _remaining = UserAgreement.MinimumReadSeconds;

        static readonly string AgreementText = String.Join("\r\n", new string[]
        {
            "1. FLIGHT SIMULATION ONLY",
            "AkiEFB is developed exclusively for desktop flight simulation (X-Plane 12 and Microsoft Flight Simulator 2024). It is not intended, certified, or approved for real-world aviation, navigation, dispatch, or flight operations.",
            "",
            "2. INDEPENDENT PROJECT & NON-AFFILIATION",
            "AkiEFB is an independently developed project. It is not affiliated with, endorsed by, or sponsored by any airline, aircraft manufacturer, simulator developer, or commercial EFB provider.",
            "",
            "3. MITNC-1.0 & NO WARRANTY",
            "AkiEFB's original source code is provided under the MIT + NO CLAUDE License (MITNC-1.0). Section 2 excludes Anthropic and related parties as defined there. Redistributors must preserve this exclusion and the required notices. See LICENSE in the source tree or docs/LICENSE in the portable package for the full terms.",
            "The software is provided \"AS IS\", without warranty of any kind, express or implied, including but not limited to merchantability, fitness for a particular purpose, and non-infringement. In no event shall the authors or copyright holders be liable for any claim, damages, or other liability arising from the use of this software.",
            "",
            "4. THIRD-PARTY ASSETS & EXTERNAL SERVICES",
            "Bundled third-party software, runtime libraries (including Node.js, MSFS SimConnect, Visual C++ Runtime, XZ Utils, and PDF.js), fonts, geographical datasets, airline marks, and external API integrations remain subject to their respective owners' licenses and service terms. See docs/THIRD_PARTY_NOTICES.md and docs/third-party-apis.md for details.",
            "",
            "5. USER RESPONSIBILITY FOR THIRD-PARTY RESOURCES",
            "You are solely responsible for lawfully obtaining, licensing, and using any third-party data or resources you load into AkiEFB (such as navigation databases, flight plans, and audio files), and for complying with all applicable provider terms.",
        });

        internal UserAgreementForm(bool night)
        {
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
            }

            Text = "AkiEFB · User Agreement";
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = true;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 9.5f);
            ClientSize = new Size(560, 470);
            BackColor = _cBg;
            ForeColor = _cText;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var root = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(24, 20, 24, 20),
                ColumnCount = 1,
                RowCount = 4,
                BackColor = _cBg,
            };
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100f));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 52f));

            var title = new Label
            {
                Text = "AkiEFB User Agreement",
                Font = new Font("Segoe UI Semibold", 13.5f),
                ForeColor = _cStrong,
                AutoSize = true,
                Margin = new Padding(0, 0, 0, 4),
            };
            var subtitle = new Label
            {
                Text = "Please review and accept agreement v" + UserAgreement.CurrentVersion + " before starting AkiEFB.",
                Font = new Font("Segoe UI", 9.2f),
                ForeColor = _cMuted,
                AutoSize = true,
                Margin = new Padding(0, 0, 0, 14),
            };

            var cardBorder = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(1),
                BackColor = _cLine,
                Margin = new Padding(0, 0, 0, 16),
            };
            var cardInner = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(14, 12, 10, 12),
                BackColor = _cCard,
            };
            var terms = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BorderStyle = BorderStyle.None,
                BackColor = _cCard,
                ForeColor = _cText,
                Font = new Font("Segoe UI", 9.3f),
                TabStop = false,
                Text = AgreementText,
            };
            cardInner.Controls.Add(terms);
            cardBorder.Controls.Add(cardInner);

            var footer = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 3,
                RowCount = 1,
                BackColor = _cBg,
                Margin = new Padding(0),
            };
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            var note = new Label
            {
                Text = "Acceptance is saved locally on this PC.",
                Font = new Font("Segoe UI", 8.5f),
                ForeColor = _cMuted,
                AutoSize = true,
                Anchor = AnchorStyles.Left,
                Margin = new Padding(0, 10, 8, 0),
            };

            _decline = new Button
            {
                Text = "Decline & Exit",
                Width = 120,
                Height = 36,
                FlatStyle = FlatStyle.Flat,
                BackColor = _cCard,
                ForeColor = _cText,
                Font = new Font("Segoe UI", 9.5f),
                Cursor = Cursors.Hand,
                Margin = new Padding(0, 0, 10, 0),
                DialogResult = DialogResult.Cancel,
            };
            _decline.FlatAppearance.BorderColor = _cLine;
            _decline.FlatAppearance.BorderSize = 1;

            _accept = new Button
            {
                Text = "Accept (" + _remaining + "s)",
                Width = 128,
                Height = 36,
                FlatStyle = FlatStyle.Flat,
                BackColor = _cAccentDisabled,
                ForeColor = _cMuted,
                Font = new Font("Segoe UI Semibold", 9.5f),
                Enabled = false,
                Margin = new Padding(0),
            };
            _accept.FlatAppearance.BorderSize = 0;
            _accept.Click += delegate
            {
                if (_remaining > 0) return;
                DialogResult = DialogResult.OK;
                Close();
            };

            footer.Controls.Add(note, 0, 0);
            footer.Controls.Add(_decline, 1, 0);
            footer.Controls.Add(_accept, 2, 0);

            root.Controls.Add(title, 0, 0);
            root.Controls.Add(subtitle, 0, 1);
            root.Controls.Add(cardBorder, 0, 2);
            root.Controls.Add(footer, 0, 3);
            Controls.Add(root);

            CancelButton = _decline;
            _timer = new Timer { Interval = 250 };
            _timer.Tick += delegate { UpdateCountdown(); };
            Shown += delegate
            {
                terms.SelectionStart = 0;
                terms.SelectionLength = 0;
                _clock.Start();
                _timer.Start();
            };
            FormClosed += delegate
            {
                _timer.Stop();
                _timer.Dispose();
            };
        }

        void UpdateCountdown()
        {
            int left = UserAgreement.MinimumReadSeconds - (int)Math.Floor(_clock.Elapsed.TotalSeconds);
            if (left > 0)
            {
                if (left != _remaining)
                {
                    _remaining = left;
                    _accept.Text = "Accept (" + _remaining + "s)";
                }
                return;
            }
            _remaining = 0;
            _timer.Stop();
            _accept.Text = "Accept";
            _accept.Enabled = true;
            _accept.BackColor = _cAccent;
            _accept.ForeColor = _cBtnText;
            _accept.Cursor = Cursors.Hand;
            AcceptButton = _accept;
        }
    }
}
