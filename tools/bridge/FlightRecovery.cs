using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AkiEFB.Bridge
{
    internal sealed class FlightRecoveryInfo
    {
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 8000000 };

        public string Id;
        public string Callsign;
        public string Origin;
        public string Destination;
        public string Aircraft;
        public string Registration;
        public string Phase;
        public string Simulator;
        public long SavedAtMs;
        public double? OutUnix;
        public double? OffUnix;
        public double? OnUnix;

        static string Str(IDictionary<string, object> dict, string key)
        {
            object v;
            return dict != null && dict.TryGetValue(key, out v) && v != null ? Convert.ToString(v) : "";
        }

        static double? Num(IDictionary<string, object> dict, string key)
        {
            object v;
            if (dict == null || !dict.TryGetValue(key, out v) || v == null) return null;
            try { return Convert.ToDouble(v); } catch { return null; }
        }

        internal static FlightRecoveryInfo FromSseJson(string json)
        {
            if (String.IsNullOrEmpty(json) || json.IndexOf("\"recovery\":{", StringComparison.Ordinal) < 0)
            {
                return null;
            }
            try
            {
                var root = Json.Deserialize<Dictionary<string, object>>(json);
                object recObj;
                if (root == null || !root.TryGetValue("recovery", out recObj)) return null;
                var rec = recObj as IDictionary<string, object>;
                if (rec == null) return null;
                string id = Str(rec, "id");
                if (String.IsNullOrEmpty(id)) return null;

                var flight = rec.ContainsKey("flight") ? rec["flight"] as IDictionary<string, object> : null;
                var events = rec.ContainsKey("events") ? rec["events"] as IDictionary<string, object> : null;

                var info = new FlightRecoveryInfo
                {
                    Id = id,
                    Callsign = Str(flight, "callsign"),
                    Origin = Str(flight, "origin"),
                    Destination = Str(flight, "destination"),
                    Aircraft = Str(flight, "aircraft"),
                    Registration = Str(flight, "registration"),
                    Phase = Str(rec, "phase"),
                    Simulator = Str(rec, "simulator"),
                    OutUnix = Num(events, "out"),
                    OffUnix = Num(events, "off"),
                    OnUnix = Num(events, "on"),
                };
                double? saved = Num(rec, "savedAt");
                if (saved.HasValue) info.SavedAtMs = (long)saved.Value;
                return info;
            }
            catch
            {
                return null;
            }
        }

        internal string FormatAge()
        {
            if (SavedAtMs <= 0) return "";
            long nowMs = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
            int mins = Math.Max(0, (int)Math.Round((nowMs - SavedAtMs) / 60000.0));
            return mins < 1 ? "Saved just now" : "Saved " + mins + " min ago";
        }

        static string FormatUtc(double? unix)
        {
            if (!unix.HasValue) return null;
            DateTime dt = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddSeconds(unix.Value);
            return dt.ToString("HH:mm") + "z";
        }

        internal string FormatOooiLine()
        {
            var parts = new List<string>();
            string tOut = FormatUtc(OutUnix);
            string tOff = FormatUtc(OffUnix);
            string tOn = FormatUtc(OnUnix);
            if (tOut != null) parts.Add("OUT " + tOut);
            if (tOff != null) parts.Add("OFF " + tOff);
            if (tOn != null) parts.Add("ON " + tOn);
            return String.Join("   ·   ", parts.ToArray());
        }
    }

    internal sealed class FlightRecoveryForm : Form
    {
        readonly string _apiBase;
        readonly FlightRecoveryInfo _info;
        readonly Action<string> _onResolved;
        readonly Color _cBg, _cCard, _cLine, _cText, _cStrong, _cMuted, _cAccent, _cAccentDisabled, _cBtnText, _cRed;
        readonly Label _errorLabel;
        readonly Button _discard;
        readonly Button _restore;
        bool _busy;

        internal FlightRecoveryForm(string apiBase, FlightRecoveryInfo info, bool night, Action<string> onResolved)
        {
            _apiBase = apiBase;
            _info = info;
            _onResolved = onResolved;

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
                _cRed = Color.FromArgb(230, 104, 96);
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
                _cRed = Color.FromArgb(214, 45, 45);
            }

            Text = "AkiEFB · Resume Flight";
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 9.5f);
            ClientSize = new Size(468, 266);
            BackColor = _cBg;
            ForeColor = _cText;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(22, 18, 22, 18),
                ColumnCount = 1,
                RowCount = 4,
                BackColor = _cBg,
            };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100f));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 44f));

            var header = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 2,
                RowCount = 1,
                AutoSize = true,
                BackColor = _cBg,
                Margin = new Padding(0, 0, 0, 12),
            };
            header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            header.Controls.Add(new Label
            {
                Text = "Resume previous flight?",
                Font = new Font("Segoe UI Semibold", 12.5f),
                ForeColor = _cStrong,
                AutoSize = true,
                Anchor = AnchorStyles.Left,
                Margin = new Padding(0),
            }, 0, 0);
            header.Controls.Add(new Label
            {
                Text = info.FormatAge(),
                Font = new Font("Segoe UI", 8.8f),
                ForeColor = _cMuted,
                AutoSize = true,
                Anchor = AnchorStyles.Right,
                Margin = new Padding(8, 4, 0, 0),
            }, 1, 0);

            var cardBorder = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(1),
                BackColor = _cLine,
                Margin = new Padding(0, 0, 0, 10),
            };
            var cardInner = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(14, 12, 14, 12),
                ColumnCount = 2,
                RowCount = 3,
                BackColor = _cCard,
            };
            cardInner.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
            cardInner.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            cardInner.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            cardInner.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            cardInner.RowStyles.Add(new RowStyle(SizeType.AutoSize));

            string callsign = String.IsNullOrEmpty(info.Callsign) ? "Active flight" : info.Callsign;
            string route = (String.IsNullOrEmpty(info.Origin) ? "—" : info.Origin)
                + "  →  "
                + (String.IsNullOrEmpty(info.Destination) ? "—" : info.Destination);
            string aircraftLine = info.Aircraft;
            if (!String.IsNullOrEmpty(info.Registration))
            {
                aircraftLine = String.IsNullOrEmpty(aircraftLine) ? info.Registration : aircraftLine + " · " + info.Registration;
            }
            string simName = info.Simulator == "msfs2024" ? "MSFS 2024" : "X-Plane";
            if (!String.IsNullOrEmpty(aircraftLine)) aircraftLine += "  ·  " + simName;
            else aircraftLine = simName;

            cardInner.Controls.Add(new Label
            {
                Text = callsign + "   " + route,
                Font = new Font("Segoe UI Semibold", 11.2f),
                ForeColor = _cStrong,
                AutoSize = true,
                Margin = new Padding(0, 0, 8, 4),
            }, 0, 0);

            cardInner.Controls.Add(new Label
            {
                Text = String.IsNullOrEmpty(info.Phase) ? "PREFLIGHT" : info.Phase,
                Font = new Font("Segoe UI Semibold", 8.8f),
                ForeColor = _cAccent,
                AutoSize = true,
                Anchor = AnchorStyles.Right,
                Margin = new Padding(0, 3, 0, 4),
            }, 1, 0);

            cardInner.Controls.Add(new Label
            {
                Text = aircraftLine,
                Font = new Font("Segoe UI", 9.0f),
                ForeColor = _cMuted,
                AutoSize = true,
                Margin = new Padding(0, 0, 0, 8),
            }, 0, 1);

            string oooi = info.FormatOooiLine();
            var oooiLabel = new Label
            {
                Text = String.IsNullOrEmpty(oooi) ? "Flight plan, OOOI progress, and cabin state ready to resume." : oooi,
                Font = new Font("Segoe UI", 8.8f),
                ForeColor = String.IsNullOrEmpty(oooi) ? _cMuted : _cText,
                AutoSize = true,
                Margin = new Padding(0),
            };
            cardInner.SetColumnSpan(oooiLabel, 2);
            cardInner.Controls.Add(oooiLabel, 0, 2);

            cardBorder.Controls.Add(cardInner);

            _errorLabel = new Label
            {
                Text = "",
                Font = new Font("Segoe UI", 8.8f),
                ForeColor = _cRed,
                AutoSize = true,
                Visible = false,
                Margin = new Padding(0, 0, 0, 8),
            };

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

            _discard = new Button
            {
                Text = "Discard",
                Width = 98,
                Height = 36,
                FlatStyle = FlatStyle.Flat,
                BackColor = _cCard,
                ForeColor = _cText,
                Font = new Font("Segoe UI", 9.3f),
                Cursor = Cursors.Hand,
                Margin = new Padding(0, 0, 10, 0),
            };
            _discard.FlatAppearance.BorderColor = _cLine;
            _discard.FlatAppearance.BorderSize = 1;

            _restore = new Button
            {
                Text = "Restore Flight",
                Width = 136,
                Height = 36,
                FlatStyle = FlatStyle.Flat,
                BackColor = _cAccent,
                ForeColor = _cBtnText,
                Font = new Font("Segoe UI Semibold", 9.5f),
                Cursor = Cursors.Hand,
                Margin = new Padding(0),
            };
            _restore.FlatAppearance.BorderSize = 0;

            footer.Controls.Add(_discard, 1, 0);
            footer.Controls.Add(_restore, 2, 0);

            layout.Controls.Add(header, 0, 0);
            layout.Controls.Add(cardBorder, 0, 1);
            layout.Controls.Add(_errorLabel, 0, 2);
            layout.Controls.Add(footer, 0, 3);
            Controls.Add(layout);

            AcceptButton = _restore;
            _discard.Click += delegate { SendAction("discard"); };
            _restore.Click += delegate { SendAction("restore"); };
        }

        void SetBusy(bool busy, string label)
        {
            _busy = busy;
            _discard.Enabled = !busy;
            _restore.Enabled = !busy;
            _restore.BackColor = busy ? _cAccentDisabled : _cAccent;
            _restore.ForeColor = busy ? _cMuted : _cBtnText;
            _restore.Text = label;
        }

        void SendAction(string action)
        {
            if (_busy) return;
            _errorLabel.Visible = false;
            SetBusy(true, action == "restore" ? "Restoring…" : "Restore Flight");
            new Thread(delegate()
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(_apiBase + "/api/flight-recovery");
                    req.Method = "POST";
                    req.Proxy = null;
                    req.ContentType = "application/json";
                    req.Timeout = req.ReadWriteTimeout = 6000;
                    byte[] payload = Encoding.UTF8.GetBytes("{\"action\":\"" + action + "\"}");
                    req.ContentLength = payload.Length;
                    using (Stream s = req.GetRequestStream()) s.Write(payload, 0, payload.Length);
                    using (WebResponse res = req.GetResponse()) { }
                    if (!IsDisposed)
                    {
                        BeginInvoke(new Action(delegate
                        {
                            if (_onResolved != null)
                            {
                                _onResolved(action == "restore"
                                    ? "Restored " + (String.IsNullOrEmpty(_info.Callsign) ? "previous flight" : _info.Callsign)
                                    : "");
                            }
                            Close();
                        }));
                    }
                }
                catch (Exception ex)
                {
                    string message = ex.Message;
                    if (!IsDisposed)
                    {
                        BeginInvoke(new Action(delegate
                        {
                            SetBusy(false, "Restore Flight");
                            _errorLabel.Text = message;
                            _errorLabel.Visible = true;
                        }));
                    }
                }
            }) { IsBackground = true }.Start();
        }
    }
}
