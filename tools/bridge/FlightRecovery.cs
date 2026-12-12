using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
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
        public string OriginName;
        public string Destination;
        public string DestinationName;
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
                    OriginName = Str(flight, "originName"),
                    Destination = Str(flight, "destination"),
                    DestinationName = Str(flight, "destinationName"),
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

        internal static string FormatUtc(double? unix)
        {
            if (!unix.HasValue) return null;
            DateTime dt = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddSeconds(unix.Value);
            return dt.ToString("HH:mm") + "z";
        }

        internal bool HasOooi()
        {
            return OutUnix.HasValue || OffUnix.HasValue || OnUnix.HasValue;
        }
    }

    internal sealed class FlightRecoveryForm : Form
    {
        readonly string _apiBase;
        readonly FlightRecoveryInfo _info;
        readonly Action<string> _onResolved;
        readonly bool _night;

        // Bridge light/night theme palette tokens matching BridgeForm, UpdateForm, and UserAgreementForm.
        readonly Color _cBg, _cCard, _cChip, _cLine, _cText, _cStrong, _cMuted;
        readonly Color _cAccent, _cAccentHover, _cAccentDisabled, _cBtnText, _cBtnHover;
        readonly Color _cGreen, _cAmber, _cRed;

        readonly Panel _card;
        readonly Label _errorLabel;
        readonly RoundedActionButton _startFresh;
        readonly RoundedActionButton _restore;
        bool _busy;

        static GraphicsPath RoundedRect(Rectangle r, int radius)
        {
            int d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
            var path = new GraphicsPath();
            if (d <= 0) { path.AddRectangle(r); return path; }
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        static Color Blend(Color bg, Color fg, float alpha)
        {
            return Color.FromArgb(
                (int)Math.Round(bg.R + (fg.R - bg.R) * alpha),
                (int)Math.Round(bg.G + (fg.G - bg.G) * alpha),
                (int)Math.Round(bg.B + (fg.B - bg.B) * alpha));
        }

        internal sealed class RoundedActionButton : Button
        {
            readonly Color _fill, _hover, _disabled, _border, _text, _disabledText, _parentBg;
            readonly bool _isPrimary;
            bool _hot;

            internal RoundedActionButton(string text, bool isPrimary, Color parentBg, Color fill, Color hover,
                Color disabled, Color border, Color textColor, Color disabledText)
            {
                Text = text;
                _isPrimary = isPrimary;
                _parentBg = parentBg;
                _fill = fill;
                _hover = hover;
                _disabled = disabled;
                _border = border;
                _text = textColor;
                _disabledText = disabledText;
                FlatStyle = FlatStyle.Flat;
                UseVisualStyleBackColor = false;
                Cursor = Cursors.Hand;
                Font = new Font(isPrimary ? "Segoe UI Semibold" : "Segoe UI", 9.5f);
                SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
            }

            protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); _hot = true; Invalidate(); }
            protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); _hot = false; Invalidate(); }

            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
                using (var bg = new SolidBrush(_parentBg)) g.FillRectangle(bg, ClientRectangle);

                var rect = new Rectangle(1, 1, Width - 3, Height - 3);
                Color body = !Enabled ? _disabled : _hot ? _hover : _fill;
                Color fg = !Enabled ? _disabledText : _text;

                using (GraphicsPath path = RoundedRect(rect, 8))
                using (var brush = new SolidBrush(body))
                {
                    g.FillPath(brush, path);
                    if (!_isPrimary)
                    {
                        using (var pen = new Pen(_hot && Enabled ? fg : _border, 1f)) g.DrawPath(pen, path);
                    }
                    if (Focused && ShowFocusCues)
                    {
                        var focusRect = new Rectangle(rect.X + 2, rect.Y + 2, rect.Width - 4, rect.Height - 4);
                        using (GraphicsPath fp = RoundedRect(focusRect, 6))
                        using (var pen = new Pen(_isPrimary ? _text : _border, 1.2f))
                            g.DrawPath(pen, fp);
                    }
                }
                TextRenderer.DrawText(g, Text, Font, rect, fg,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
            }
        }

        sealed class FlightCardPanel : Panel
        {
            internal FlightCardPanel()
            {
                DoubleBuffered = true;
                SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            }
        }

        internal FlightRecoveryForm(string apiBase, FlightRecoveryInfo info, bool night, Action<string> onResolved)
        {
            _apiBase = apiBase;
            _info = info ?? new FlightRecoveryInfo();
            _onResolved = onResolved;
            _night = night;

            if (night)
            {
                _cBg = Color.FromArgb(16, 18, 23);
                _cCard = Color.FromArgb(24, 27, 34);
                _cChip = Color.FromArgb(32, 37, 47);
                _cLine = Color.FromArgb(46, 53, 65);
                _cText = Color.FromArgb(228, 233, 240);
                _cStrong = Color.FromArgb(246, 248, 251);
                _cMuted = Color.FromArgb(148, 158, 173);
                _cAccent = Color.FromArgb(134, 176, 214);
                _cAccentHover = Color.FromArgb(156, 194, 228);
                _cAccentDisabled = Color.FromArgb(46, 54, 66);
                _cBtnText = Color.FromArgb(14, 18, 24);
                _cBtnHover = Color.FromArgb(34, 39, 50);
                _cGreen = Color.FromArgb(64, 199, 143);
                _cAmber = Color.FromArgb(238, 182, 86);
                _cRed = Color.FromArgb(236, 112, 104);
            }
            else
            {
                _cBg = Color.FromArgb(243, 246, 250);
                _cCard = Color.FromArgb(255, 255, 255);
                _cChip = Color.FromArgb(240, 244, 249);
                _cLine = Color.FromArgb(218, 226, 236);
                _cText = Color.FromArgb(30, 41, 55);
                _cStrong = Color.FromArgb(15, 23, 34);
                _cMuted = Color.FromArgb(100, 113, 130);
                _cAccent = Color.FromArgb(49, 92, 126);
                _cAccentHover = Color.FromArgb(39, 77, 108);
                _cAccentDisabled = Color.FromArgb(196, 206, 218);
                _cBtnText = Color.FromArgb(255, 255, 255);
                _cBtnHover = Color.FromArgb(237, 242, 248);
                _cGreen = Color.FromArgb(12, 138, 96);
                _cAmber = Color.FromArgb(184, 116, 18);
                _cRed = Color.FromArgb(208, 46, 46);
            }

            Text = "AkiEFB · Resume Flight";
            StartPosition = FormStartPosition.Manual;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            AutoScaleMode = AutoScaleMode.Dpi;
            DoubleBuffered = true;
            Font = new Font("Segoe UI", 9.5f);
            ClientSize = new Size(504, 318);
            BackColor = _cBg;
            ForeColor = _cText;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(24, 20, 24, 20),
                ColumnCount = 1,
                RowCount = 4,
                BackColor = _cBg,
            };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));      // header
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100f)); // flight card
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));      // error
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 46f)); // footer

            // Header: title + saved-age pill
            var header = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 2,
                RowCount = 1,
                AutoSize = true,
                BackColor = _cBg,
                Margin = new Padding(0, 0, 0, 14),
            };
            header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            header.Controls.Add(new Label
            {
                Text = "Resume Previous Flight",
                Font = new Font("Segoe UI Semibold", 13.5f),
                ForeColor = _cStrong,
                AutoSize = true,
                Anchor = AnchorStyles.Left,
                Margin = new Padding(0),
            }, 0, 0);

            string age = _info.FormatAge();
            header.Controls.Add(new Label
            {
                Text = age,
                Font = new Font("Segoe UI", 8.8f),
                ForeColor = _cMuted,
                AutoSize = true,
                Anchor = AnchorStyles.Right,
                Margin = new Padding(10, 6, 0, 0),
                Visible = !String.IsNullOrEmpty(age),
            }, 1, 0);

            // Custom-painted rounded Flight Card
            _card = new FlightCardPanel
            {
                Dock = DockStyle.Fill,
                BackColor = _cBg,
                Margin = new Padding(0, 0, 0, 14),
            };
            _card.Paint += PaintFlightCard;

            // Error line
            _errorLabel = new Label
            {
                Text = "",
                Font = new Font("Segoe UI", 8.8f),
                ForeColor = _cRed,
                AutoSize = true,
                MaximumSize = new Size(454, 0),
                Visible = false,
                Margin = new Padding(0, 0, 0, 8),
            };

            // Footer buttons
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

            _startFresh = new RoundedActionButton(
                "Start Fresh", false, _cBg, _cCard, _cBtnHover, _cChip, _cLine, _cText, _cMuted)
            {
                Size = new Size(116, 38),
                Margin = new Padding(0, 4, 10, 0),
                AccessibleName = "Start fresh and discard previous flight",
            };

            _restore = new RoundedActionButton(
                "Restore Flight", true, _cBg, _cAccent, _cAccentHover, _cAccentDisabled, _cAccent, _cBtnText, _cMuted)
            {
                Size = new Size(144, 38),
                Margin = new Padding(0, 4, 0, 0),
                AccessibleName = "Restore previous flight session",
            };

            footer.Controls.Add(_startFresh, 1, 0);
            footer.Controls.Add(_restore, 2, 0);

            layout.Controls.Add(header, 0, 0);
            layout.Controls.Add(_card, 0, 1);
            layout.Controls.Add(_errorLabel, 0, 2);
            layout.Controls.Add(footer, 0, 3);
            Controls.Add(layout);

            AcceptButton = _restore;
            _startFresh.Click += delegate { SendAction("discard"); };
            _restore.Click += delegate { SendAction("restore"); };
        }

        internal static Point AnchorToOwner(Form owner, Size dialogSize)
        {
            Rectangle area;
            int x, y;
            if (owner != null && !owner.IsDisposed && owner.Visible && owner.WindowState != FormWindowState.Minimized)
            {
                Rectangle bounds = owner.Bounds;
                area = Screen.FromRectangle(bounds).WorkingArea;
                x = bounds.Left + (bounds.Width - dialogSize.Width) / 2;
                y = bounds.Top + (bounds.Height - dialogSize.Height) / 2;
            }
            else
            {
                area = Screen.PrimaryScreen.WorkingArea;
                x = area.Left + (area.Width - dialogSize.Width) / 2;
                y = area.Top + (area.Height - dialogSize.Height) / 2;
            }
            const int margin = 12;
            int minX = area.Left + margin;
            int minY = area.Top + margin;
            int maxX = Math.Max(minX, area.Right - dialogSize.Width - margin);
            int maxY = Math.Max(minY, area.Bottom - dialogSize.Height - margin);
            return new Point(
                Math.Max(minX, Math.Min(maxX, x)),
                Math.Max(minY, Math.Min(maxY, y)));
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            Location = AnchorToOwner(Owner, Size);
        }

        Color PhaseAccent(string phase)
        {
            if (String.Equals(phase, "AIRBORNE", StringComparison.OrdinalIgnoreCase)) return _cGreen;
            if (String.Equals(phase, "TAXI", StringComparison.OrdinalIgnoreCase)) return _cAmber;
            if (String.Equals(phase, "LANDED", StringComparison.OrdinalIgnoreCase)) return _cAccent;
            return _cMuted;
        }

        void PaintFlightCard(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            var cardRect = new Rectangle(1, 1, _card.Width - 3, _card.Height - 3);
            using (GraphicsPath cardPath = RoundedRect(cardRect, 10))
            using (var bg = new SolidBrush(_cCard))
            using (var border = new Pen(_cLine, 1f))
            {
                g.FillPath(bg, cardPath);
                g.DrawPath(border, cardPath);
            }

            int padX = 18;
            int innerW = cardRect.Width - padX * 2;
            int y = cardRect.Y + 14;

            string callsign = String.IsNullOrEmpty(_info.Callsign) ? "Active Flight" : _info.Callsign;
            string phase = String.IsNullOrEmpty(_info.Phase) ? "PREFLIGHT" : _info.Phase.ToUpperInvariant();
            string simName = _info.Simulator == "msfs2024" ? "MSFS 2024" : "X-Plane";
            var metaParts = new List<string>();
            if (!String.IsNullOrEmpty(_info.Aircraft)) metaParts.Add(_info.Aircraft);
            if (!String.IsNullOrEmpty(_info.Registration)) metaParts.Add(_info.Registration);
            metaParts.Add(simName);
            string metaLine = String.Join(" · ", metaParts.ToArray());

            using (var fCallsign = new Font("Segoe UI Semibold", 12.5f))
            using (var fMeta = new Font("Segoe UI", 8.8f))
            using (var fPhase = new Font("Segoe UI Semibold", 8.0f))
            using (var fIcao = new Font("Segoe UI Semibold", 17f))
            using (var fAptName = new Font("Segoe UI", 8.4f))
            using (var fChipLabel = new Font("Segoe UI Semibold", 7.6f))
            using (var fChipTime = new Font("Consolas", 10.0f, FontStyle.Bold))
            {
                // Phase badge (top-right inside card)
                Size phaseSize = TextRenderer.MeasureText(g, phase, fPhase, new Size(200, 24), TextFormatFlags.NoPadding);
                int badgeW = phaseSize.Width + 18;
                int badgeH = 22;
                var badgeRect = new Rectangle(cardRect.Right - padX - badgeW, y + 2, badgeW, badgeH);
                Color phaseTone = PhaseAccent(phase);
                Color badgeFill = Blend(_cCard, phaseTone, _night ? 0.18f : 0.12f);
                Color badgeBorder = Blend(_cCard, phaseTone, _night ? 0.50f : 0.38f);
                using (GraphicsPath bp = RoundedRect(badgeRect, 11))
                using (var bb = new SolidBrush(badgeFill))
                using (var bpen = new Pen(badgeBorder, 1f))
                {
                    g.FillPath(bb, bp);
                    g.DrawPath(bpen, bp);
                }
                TextRenderer.DrawText(g, phase, fPhase, badgeRect, phaseTone,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);

                // Callsign + aircraft/sim metadata (top-left inside card)
                var csRect = new Rectangle(cardRect.X + padX, y, innerW - badgeW - 10, 24);
                TextRenderer.DrawText(g, callsign, fCallsign, csRect, _cStrong,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                var metaRect = new Rectangle(cardRect.X + padX, y + 23, innerW - badgeW - 10, 18);
                TextRenderer.DrawText(g, metaLine, fMeta, metaRect, _cMuted,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);

                // Route block: Origin -> Track Arrow -> Destination
                int routeTop = y + 52;
                string orig = String.IsNullOrEmpty(_info.Origin) ? "—" : _info.Origin;
                string dest = String.IsNullOrEmpty(_info.Destination) ? "—" : _info.Destination;
                int sideW = (int)(innerW * 0.39f);

                TextRenderer.DrawText(g, orig, fIcao, new Rectangle(cardRect.X + padX, routeTop, sideW, 28), _cStrong,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
                if (!String.IsNullOrEmpty(_info.OriginName))
                {
                    TextRenderer.DrawText(g, _info.OriginName, fAptName,
                        new Rectangle(cardRect.X + padX, routeTop + 28, sideW, 18), _cMuted,
                        TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                }

                TextRenderer.DrawText(g, dest, fIcao, new Rectangle(cardRect.Right - padX - sideW, routeTop, sideW, 28), _cStrong,
                    TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
                if (!String.IsNullOrEmpty(_info.DestinationName))
                {
                    TextRenderer.DrawText(g, _info.DestinationName, fAptName,
                        new Rectangle(cardRect.Right - padX - sideW, routeTop + 28, sideW, 18), _cMuted,
                        TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                }

                // Centered flight-track line & directional chevron
                int trackLeft = cardRect.X + padX + sideW + 8;
                int trackRight = cardRect.Right - padX - sideW - 8;
                int trackY = routeTop + 15;
                if (trackRight > trackLeft + 20)
                {
                    using (var trackPen = new Pen(_cLine, 1.5f) { DashStyle = DashStyle.Dash })
                        g.DrawLine(trackPen, trackLeft, trackY, trackRight - 6, trackY);
                    using (var dotBrush = new SolidBrush(_cAccent))
                        g.FillEllipse(dotBrush, trackLeft - 2, trackY - 2.5f, 5f, 5f);
                    // Crisp chevron arrowhead
                    PointF[] arrow = {
                        new PointF(trackRight, trackY),
                        new PointF(trackRight - 8, trackY - 4.5f),
                        new PointF(trackRight - 5.5f, trackY),
                        new PointF(trackRight - 8, trackY + 4.5f),
                    };
                    using (var arrowBrush = new SolidBrush(_cAccent))
                        g.FillPolygon(arrowBrush, arrow);
                }

                // Divider before OOOI strip
                int divY = routeTop + 54;
                using (var divPen = new Pen(_cLine, 1f))
                    g.DrawLine(divPen, cardRect.X + padX, divY, cardRect.Right - padX, divY);

                // OOOI Timestamp Chips Row
                int oooiTop = divY + 12;
                int chipH = Math.Max(34, cardRect.Bottom - oooiTop - 12);
                if (_info.HasOooi())
                {
                    var items = new[]
                    {
                        new KeyValuePair<string, string>("OUT", FlightRecoveryInfo.FormatUtc(_info.OutUnix) ?? "—"),
                        new KeyValuePair<string, string>("OFF", FlightRecoveryInfo.FormatUtc(_info.OffUnix) ?? "—"),
                        new KeyValuePair<string, string>("ON",  FlightRecoveryInfo.FormatUtc(_info.OnUnix)  ?? "—"),
                    };
                    int gap = 8;
                    int chipW = (innerW - gap * 2) / 3;
                    for (int i = 0; i < 3; i++)
                    {
                        var cr = new Rectangle(cardRect.X + padX + i * (chipW + gap), oooiTop, chipW, chipH);
                        bool hasVal = items[i].Value != "—";
                        using (GraphicsPath cp = RoundedRect(cr, 6))
                        using (var cb = new SolidBrush(_cChip))
                        using (var cpen = new Pen(_cLine, 1f))
                        {
                            g.FillPath(cb, cp);
                            g.DrawPath(cpen, cp);
                        }
                        TextRenderer.DrawText(g, items[i].Key, fChipLabel,
                            new Rectangle(cr.X + 10, cr.Y, 34, cr.Height), _cMuted,
                            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
                        TextRenderer.DrawText(g, items[i].Value, fChipTime,
                            new Rectangle(cr.X + 42, cr.Y, cr.Width - 52, cr.Height), hasVal ? _cStrong : _cMuted,
                            TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
                    }
                }
                else
                {
                    var readyRect = new Rectangle(cardRect.X + padX, oooiTop, innerW, chipH);
                    using (GraphicsPath rp = RoundedRect(readyRect, 6))
                    using (var rb = new SolidBrush(_cChip))
                    using (var rpen = new Pen(_cLine, 1f))
                    {
                        g.FillPath(rb, rp);
                        g.DrawPath(rpen, rp);
                    }
                    TextRenderer.DrawText(g, "Flight plan, OOOI progress, and cabin state ready to resume.", fMeta,
                        readyRect, _cMuted, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                }
            }
        }

        void SetBusy(bool busy, string restoreLabel)
        {
            _busy = busy;
            _startFresh.Enabled = !busy;
            _restore.Enabled = !busy;
            _restore.Text = restoreLabel;
            _startFresh.Invalidate();
            _restore.Invalidate();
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
