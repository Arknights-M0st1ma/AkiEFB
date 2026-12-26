// AkiEFB Bridge - process supervisor + status window for the AkiEFB Node service.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AkiEFB.Bridge
{
    internal sealed class BridgeForm : Form
    {
        const int W = 452;
        const int TabOffset = 24;
        // Scrolled content stops under the tab strip instead of running over it.
        const int ContentTop = TabOffset + 54;
        const int H = 468 + TabOffset;
        const int Pad = 24;
        const int Radius = 14;
        const int CardRadius = 12;
        const int CabinRowHeight = 40;
        const int CabinNameX = 60;

        // Palette. Light by default; ApplyTheme swaps in the night values so the
        // custom paint and the embedded controls follow one switch.
        static Color Cbg, Ccard, CcardLit, Cline, Cborder, Cchip, Ctext, Cstrong, Cmuted, Cdimmer;
        static Color Cgreen, Camber, Cred, Caccent, CaccentTint, CaccentHot, CaccentLine, CborderHot;

        static void ApplyTheme(bool night)
        {
            if (night)
            {
                Cbg = Color.FromArgb(14, 17, 22);
                Ccard = Color.FromArgb(24, 27, 34);
                CcardLit = Color.FromArgb(31, 35, 43);
                Cline = Color.FromArgb(40, 45, 54);
                Cborder = Color.FromArgb(44, 50, 60);
                CborderHot = Color.FromArgb(72, 81, 94);
                Cchip = Color.FromArgb(28, 33, 41);
                Ctext = Color.FromArgb(230, 234, 240);
                Cstrong = Color.FromArgb(246, 248, 251);
                Cmuted = Color.FromArgb(150, 159, 172);
                Cdimmer = Color.FromArgb(106, 115, 126);
                Cgreen = Color.FromArgb(64, 199, 143);
                Camber = Color.FromArgb(226, 172, 66);
                Cred = Color.FromArgb(230, 104, 96);
                Caccent = Color.FromArgb(134, 176, 214);
                CaccentTint = Color.FromArgb(28, 38, 52);
                CaccentHot = Color.FromArgb(36, 50, 67);
                CaccentLine = Color.FromArgb(52, 71, 94);
            }
            else
            {
                Cbg = Color.FromArgb(243, 246, 250);
                Ccard = Color.FromArgb(255, 255, 255);
                CcardLit = Color.FromArgb(246, 249, 253);
                Cline = Color.FromArgb(228, 233, 241);
                Cborder = Color.FromArgb(220, 227, 237);
                CborderHot = Color.FromArgb(203, 213, 226);
                Cchip = Color.FromArgb(243, 246, 251);
                Ctext = Color.FromArgb(27, 36, 48);
                Cstrong = Color.FromArgb(15, 23, 32);
                Cmuted = Color.FromArgb(108, 119, 135);
                Cdimmer = Color.FromArgb(152, 162, 176);
                Cgreen = Color.FromArgb(5, 150, 105);
                Camber = Color.FromArgb(180, 95, 6);
                Cred = Color.FromArgb(214, 45, 45);
                Caccent = Color.FromArgb(63, 97, 120);
                CaccentTint = Color.FromArgb(238, 243, 247);
                CaccentHot = Color.FromArgb(227, 236, 242);
                CaccentLine = Color.FromArgb(210, 223, 232);
            }
        }

        readonly int _port;
        readonly string _root;
        readonly string _nodeExe;
        readonly string _base;
        GitHubSession _githubSession;
        GitHubSession _pendingAutoResume;
        bool _autoResuming;
        DateTime _nextAutoResumeAttemptUtc = DateTime.MinValue;
        string _launcherKey;
        bool _checkingLoginRequest;
        bool _signingIn;
        readonly object _gate = new object();

        Font _fTitle, _fTag, _fLabel, _fValue, _fUrl, _fChip, _fBtn, _fMsg;

        Process _proc;
        NativeAudioServer _audio;
        bool _external;
        volatile bool _exit;
        volatile bool _sseUp;
        volatile string _xpConn;
        volatile string _xpTransport;
        volatile string _xpError;
        volatile string _simulator;
        DateTime _startedAt = DateTime.MinValue;
        List<string> _peers = new List<string>();
        string _lanIp;
        bool _starting = true, _scanning, _stopping;
        string _lastStatus, _pairingUrl;
        string _appVersion;
        bool[,] _pairingMatrix;
        string _message = "";
        int _hover;
        int _pressed;
        int _tick;
        float _s = 1f;
        Panel _cabinHelp, _cabinViewport, _cabinList, _cabinGate;
        Label _cabinStatus, _cabinGateTitle, _cabinGateBody;
        CabinActionButton _cabinFolder, _cabinRefresh, _cabinSignIn, _cabinGateSignIn;
        Font _cabinTitleFont, _cabinStatusFont, _cabinGateTitleFont;
        ToolTip _cabinTips;
        bool _cabinLoading, _cabinStarting, _cabinActive, _cabinNeedsSignIn, _cabinLocked;
        readonly List<CabinPackRow> _cabinRows = new List<CabinPackRow>();
        readonly Dictionary<string, Bitmap> _cabinLogos = new Dictionary<string, Bitmap>();

        // Dedicated Manuals tab state (Sign-In Only gate + dynamic catalog with airline logos).
        Panel _manualsHelp, _manualsViewport, _manualsList, _manualsGate;
        Label _manualsStatus, _manualsGateTitle, _manualsGateBody;
        CabinActionButton _manualsFolder, _manualsRefresh, _manualsGateSignIn;
        Font _manualsBadgeFont;
        ToolTip _manualsTips;
        bool _manualsLoading, _manualsStarting, _manualsActive, _manualsLocked;
        string _manualsSignature = "";
        readonly List<ManualRow> _manualsRows = new List<ManualRow>();
        int _tab;
        bool _dropOpen;
        int _dropHover = -1;
        float _drop;
        float _toggle;
        bool _night;
        float _trayToggle;
        bool _minimizeToTray;
        bool _inTray;
        NotifyIcon _tray;
        ContextMenuStrip _trayMenu;
        EventWaitHandle _showEvent;
        ManualResetEvent _stopWaitEvent;
        FlightRecoveryInfo _pendingRecovery;
        string _promptedRecoveryId;
        FlightRecoveryForm _recoveryDialog;
        bool _startupUpdateStarted;
        bool _manualUpdateRequested;
        bool _updateDialogOpen;
        UpdateCheckResult _pendingUpdatePrompt;
        internal const string ShowWindowEventName = "Local\\AkiEFBBridge.ShowWindow";
        string _testResult = "";
        bool _testOk;
        bool _testing;
        string _prefPath;
        bool _changingSimulator;
        // Navdata card state plus the scroll offset shared by pages taller than the window.
        NavdataService _navdataService;
        NavdataInfo _navdata;
        bool _navdataBusy;
        string _navdataPhase = "";
        int _navdataPercent;
        string _navdataMessage = "";
        DateTime _navdataChecked = DateTime.MinValue;
        float _scroll;
        float _scrollTarget;
        // Accounts card: the IDs live in the service settings file, so the launcher
        // only edits them here and posts them back.
        string _accountPilot = "";
        string _accountAcars = "";
        string _accountVatsim = "";
        int _accountFocus = -1;
        int _accountCaret;
        bool _accountCaretOn = true;
        readonly float[] _accountScroll = new float[3];
        bool _accountsLoaded;
        bool _accountsLoading;
        bool _accountsSaving;
        bool _pilotDirty;
        bool _acarsDirty;
        bool _vatsimDirty;
        string _accountsMessage = "";
        bool _accountsOk;
        // The About page measures its wrapped notes once; the fonts are fixed pixels.
        int[] _aboutHeights;
        static readonly string[] TabNames = { "Status", "Voice packs", "Manuals", "Settings", "About" };
        static readonly string ReleaseUrl = "https://github.com/Arknights-M0st1ma/AkiEFB/releases/latest";

        readonly string _startupSimulator;
        bool _startHidden;
        bool _servicesStarted;
        List<StartupRow> _startupRows = new List<StartupRow>();
        string _startupMessage = "";
        bool _startupError;
        const int FindXPlaneId = 26;
        const int StartupBase = 27; // A toggle and an optional repair button per installation.
        // Animation state: per-control hover easing plus window transitions.
        float[] _hot = new float[StartupBase];
        System.Windows.Forms.Timer _animTimer;
        int _animMode;
        DateTime _animStart;
        float _animScale = 1f;
        bool _fadedOut;
        bool _allowClose;

        public BridgeForm() : this(null) { }

        public BridgeForm(BridgeLaunchOptions launch)
        {
            _startupSimulator = launch != null ? launch.DefaultSimulator : null;
            _startHidden = launch != null && launch.Minimized;
            _port = ResolvePort();
            _root = FindRoot();
            _nodeExe = ResolveNode();
            _navdataService = new NavdataService(_root, _nodeExe);
            _base = "http://127.0.0.1:" + _port;

            _prefPath = Path.Combine(_root, ".local", "bridge-prefs.txt");
            _night = ReadNightPreference();
            _toggle = _night ? 1f : 0f;
            _minimizeToTray = ReadMinimizeToTrayPreference();
            _trayToggle = _minimizeToTray ? 1f : 0f;
            ApplyTheme(_night);

            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Cbg;
            Text = "AkiEFB Bridge";
            // The taskbar and Alt+Tab use the icon embedded by build.ps1 (/win32icon).
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            DoubleBuffered = true;
            AutoScaleMode = AutoScaleMode.None;
            KeyPreview = true;
            ShowInTaskbar = !_startHidden;

            LoadFonts();
            BuildCabinPanel();
            BuildManualsPanel();
            BuildTrayIcon();
            if (_startHidden)
            {
                _inTray = true;
                _fadedOut = true;
                if (_tray != null)
                {
                    _tray.Text = "AkiEFB Bridge — Running in background";
                    _tray.Visible = true;
                }
            }
            StartShowSignalListener();
            ApplyScale();
            try { MsfsAutoStart.AutoHealMissingPaths(Application.ExecutablePath); } catch { }

            try
            {
                _audio = new NativeAudioServer();
                _audio.Start();
            }
            catch (Exception) { _audio = null; }

            // Restore persisted GitHub authorization from %LOCALAPPDATA%\AkiEFB\ (migrating
            // any legacy .local\github-login.bin automatically) before starting the Node engine.
            GitHubSession savedGitHub = GitHubSessionStore.Load(_root);
            if (savedGitHub != null && !savedGitHub.IsExpired() && !String.IsNullOrEmpty(savedGitHub.token))
            {
                _githubSession = savedGitHub;
            }
            else if (savedGitHub != null && savedGitHub.CanRefresh())
            {
                _pendingAutoResume = savedGitHub;
            }

            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            timer.Interval = 1000;
            timer.Tick += delegate { OnTick(); };
            FormClosed += delegate { timer.Dispose(); };
            timer.Start();

            // Blink clock for the caret in the account fields.
            System.Windows.Forms.Timer caret = new System.Windows.Forms.Timer();
            caret.Interval = 520;
            caret.Tick += delegate
            {
                if (_accountFocus < 0) return;
                _accountCaretOn = !_accountCaretOn;
                Invalidate();
            };
            FormClosed += delegate { caret.Dispose(); };
            caret.Start();

            Shown += delegate { StartBridgeServices(); };
        }

        protected override void SetVisibleCore(bool value)
        {
            if (_startHidden && value)
            {
                if (!IsHandleCreated) CreateHandle();
                base.SetVisibleCore(false);
                StartBridgeServices();
                return;
            }
            base.SetVisibleCore(value);
        }

        async void StartBridgeServices()
        {
            if (_servicesStarted || _exit || IsDisposed) return;
            _servicesStarted = true;
            StartStartupUpdateCheck();
            new Thread(NavdataLoop) { IsBackground = true }.Start();
            RefreshConnections(true);
            // Keep the first frame and input responsive even if a previous service stalls.
            bool running = await Task.Run(() => Probe());
            if (_exit || IsDisposed) return;
            _starting = false;
            if (running) _external = true;
            else StartEngine();
            new Thread(SseLoop) { IsBackground = true }.Start();
            Invalidate();
            SyncStartupUpdatePrompt();
        }

        void StartStartupUpdateCheck()
        {
            if (_startupUpdateStarted || _exit) return;
            _startupUpdateStarted = true;
            string root = _root, node = _nodeExe;
            var thread = new Thread(delegate()
            {
                try
                {
                    if (_exit) return;
                    UpdateCheckResult result = UpdateForm.CheckQuiet(root, node);
                    if (_exit || result == null || !result.UpdateAvailable || result.Ahead) return;
                    if (String.IsNullOrEmpty(result.Version)
                        || String.Equals(result.Version, result.Current, StringComparison.OrdinalIgnoreCase)) return;
                    BeginInvoke(new Action(delegate
                    {
                        if (_exit || _manualUpdateRequested) return;
                        _pendingUpdatePrompt = result;
                        SyncStartupUpdatePrompt();
                    }));
                }
                catch { /* Silent on network or startup errors. */ }
            });
            thread.IsBackground = true;
            thread.Start();
        }

        void SyncStartupUpdatePrompt()
        {
            if (_exit || _starting || _stopping || _updateDialogOpen || _signingIn || _recoveryDialog != null || !Visible || !Enabled || _inTray || WindowState == FormWindowState.Minimized) return;
            UpdateCheckResult pending = _pendingUpdatePrompt;
            if (pending == null) return;
            _pendingUpdatePrompt = null;
            _updateDialogOpen = true;
            try
            {
                using (var updates = new UpdateForm(_root, _nodeExe, _night, InstallUpdate, pending))
                {
                    updates.ShowDialog(this);
                }
            }
            finally { _updateDialogOpen = false; }
        }

        void BuildCabinPanel()
        {
            string folder = Path.Combine(_root, ".local", "cabin-packs");
            _cabinHelp = new Panel { Visible = false };
            _cabinViewport = new Panel { AutoScroll = true, Visible = false };
            _cabinList = new Panel { Dock = DockStyle.Top };
            _cabinList.Paint += DrawCabinPacks;
            _cabinViewport.Controls.Add(_cabinList);
            _cabinGate = new Panel { Visible = true };
            _cabinGate.Paint += DrawCabinGate;
            _cabinGateTitle = new Label { Text = "Sign in to access voice packs", TextAlign = ContentAlignment.MiddleCenter, AutoEllipsis = true };
            _cabinGateBody = new Label { Text = "Sign in with an authorized GitHub account to view and download cabin voice packs.", TextAlign = ContentAlignment.TopCenter };
            _cabinGateSignIn = new CabinActionButton(this, "Sign in with GitHub") { Accent = true, AccessibleName = "Sign in with GitHub for voice packs" };
            _cabinGateSignIn.Click += async delegate { await SignInForCabinPacks(); };
            _cabinGate.Controls.AddRange(new Control[] { _cabinGateTitle, _cabinGateBody, _cabinGateSignIn });
            _cabinHelp.Controls.Add(_cabinViewport);
            _cabinHelp.Controls.Add(_cabinGate);
            Controls.Add(_cabinHelp);
            _cabinTips = new ToolTip();
            _cabinHelp.Disposed += delegate {
                _cabinTips.Dispose();
                if (_cabinTitleFont != null) _cabinTitleFont.Dispose();
                if (_cabinStatusFont != null) _cabinStatusFont.Dispose();
                if (_cabinGateTitleFont != null) _cabinGateTitleFont.Dispose();
                foreach (Bitmap logo in _cabinLogos.Values) if (logo != null) logo.Dispose();
            };
            AddCabinRow("jal-domestic", "JAL Domestic · Inbound HND", "JAL");
            AddCabinRow("jal-domestic-haneda-departure", "JAL Domestic · From HND", "JAL");
            AddCabinRow("jal-international", "JAL International", "JAL");
            AddCabinRow("ana-domestic", "ANA Domestic", "ANA");
            AddCabinRow("ana-international", "ANA International", "ANA");
            AddCabinRow("hk-express", "HK Express", "HKE");
            AddCabinRow("china-eastern", "China Eastern", "CES");
            AddCabinRow("china-eastern-international", "China Eastern · Intl", "CES");
            AddCabinRow("china-eastern-classic", "China Eastern · Intl Classic", "CES");
            AddCabinRow("air-china", "Air China", "CCA");
            AddCabinRow("china-southern", "China Southern", "CSN");
            AddCabinRow("aeroflot", "Aeroflot", "AFL");
            AddCabinRow("cathay-pacific", "Cathay Pacific", "CPA");
            AddCabinRow("cathay-pacific-regional", "Cathay Pacific (Regional)", "CPA");
            AddCabinRow("lufthansa", "Lufthansa", "DLH");
            AddCabinRow("finnair", "Finnair", "FIN");

            _cabinStatus = new Label { TextAlign = ContentAlignment.MiddleLeft, Text = "Loading voice packs…", AutoEllipsis = true };
            _cabinFolder = new CabinActionButton(this, "Open folder") { AccessibleName = "Open voice pack folder" };
            _cabinFolder.Click += delegate {
                try { Directory.CreateDirectory(folder); Process.Start(folder); }
                catch (Exception ex) { MessageBox.Show(this, ex.Message, "Voice pack folder"); }
            };
            _cabinRefresh = new CabinActionButton(this, "Refresh") { AccessibleName = "Refresh voice packs" };
            _cabinRefresh.Click += async delegate { await RefreshCabinPacks(); };
            _cabinSignIn = new CabinActionButton(this, "Sign in") { Accent = true, Visible = false, AccessibleName = "Sign in to GitHub" };
            _cabinSignIn.Click += async delegate { await SignInForCabinPacks(); };
            _cabinHelp.Controls.AddRange(new Control[] { _cabinStatus, _cabinFolder, _cabinSignIn, _cabinRefresh });
            ApplyCabinTheme();
        }

        void AddCabinRow(string id, string name, string airline)
        {
            const AnchorStyles left = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            Bitmap logo = CabinLogo(airline);
            var row = new CabinPackRow {
                id = id, name = name,
                Logo = logo, NightLogo = CabinLogo(airline + "-night") ?? logo,
                Title = new Label { Text = name, Anchor = left, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true },
                Status = new Label { Anchor = left, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true },
                Action = new CabinActionButton(this, "") { Anchor = AnchorStyles.Top | AnchorStyles.Right, Visible = false },
            };
            row.Action.Click += async delegate { await InstallCabinPack(row); };
            _cabinList.Controls.AddRange(new Control[] { row.Title, row.Status, row.Action });
            _cabinRows.Add(row);
        }

        Bitmap CabinLogo(string name)
        {
            if (String.IsNullOrEmpty(name)) return null;
            Bitmap logo;
            if (_cabinLogos.TryGetValue(name, out logo)) return logo;
            string bridgeFile = Path.Combine(_root, "public", "logos", "bridge", name + ".png");
            string rootFile = Path.Combine(_root, "public", "logos", name + ".png");
            string file = File.Exists(bridgeFile) ? bridgeFile : (File.Exists(rootFile) ? rootFile : null);
            try
            {
                if (file != null)
                    using (Image source = Image.FromFile(file)) logo = new Bitmap(source);
            }
            catch (Exception) { /* A row can still use its vector badge when its mark is unavailable. */ }
            _cabinLogos.Add(name, logo);
            return logo;
        }

        void LayoutCabinPanel()
        {
            const int top = ContentTop + 6, width = W - Pad * 2, height = H - top - Pad;
            _cabinHelp.Bounds = ScaleBounds(Pad, top, width, height);
            _cabinViewport.Bounds = ScaleBounds(0, 0, width, height - 58);
            _cabinGate.Bounds = ScaleBounds(0, 0, width, height - 58);
            _cabinList.Size = ScaleBounds(0, 0, width, _cabinRows.Count * CabinRowHeight).Size;
            _cabinStatus.Bounds = ScaleBounds(2, height - 55, width - 4, 18);
            _cabinFolder.Bounds = ScaleBounds(0, height - 32, 118, 32);
            _cabinRefresh.Bounds = ScaleBounds(width - 82, height - 32, 82, 32);
            _cabinSignIn.Bounds = ScaleBounds(width - 172, height - 32, 82, 32);

            Font oldTitle = _cabinTitleFont, oldStatus = _cabinStatusFont, oldGateTitle = _cabinGateTitleFont;
            _cabinTitleFont = new Font(_fTitle.FontFamily, _fTitle.Size * _s, _fTitle.Style, GraphicsUnit.Pixel);
            _cabinStatusFont = new Font(_fBtn.FontFamily, _fBtn.Size * _s, _fBtn.Style, GraphicsUnit.Pixel);
            _cabinGateTitleFont = new Font(_fTitle.FontFamily, (_fTitle.Size + 2f) * _s, FontStyle.Bold, GraphicsUnit.Pixel);
            _cabinStatus.Font = _cabinStatusFont;
            int gateH = height - 58;
            int gateMid = Math.Max(48, gateH / 2 - 54);
            _cabinGateTitle.Font = _cabinGateTitleFont;
            _cabinGateTitle.Bounds = ScaleBounds(28, gateMid, width - 56, 26);
            _cabinGateBody.Font = _cabinStatusFont;
            _cabinGateBody.Bounds = ScaleBounds(36, gateMid + 30, width - 72, 42);
            _cabinGateSignIn.Bounds = ScaleBounds((width - 176) / 2, gateMid + 78, 176, 34);
            int listWidth = (int)Math.Round(_cabinList.Width / _s);
            for (int i = 0; i < _cabinRows.Count; i++)
            {
                CabinPackRow row = _cabinRows[i];
                int y = i * CabinRowHeight;
                row.Title.Bounds = ScaleBounds(CabinNameX, y + 3, listWidth - CabinNameX - 118, 19);
                row.Status.Bounds = ScaleBounds(CabinNameX + 12, y + 23, listWidth - CabinNameX - 130, 16);
                row.Action.Bounds = ScaleBounds(listWidth - 106, y + 5, 94, 30);
                row.Title.Font = _cabinTitleFont;
                row.Status.Font = _cabinStatusFont;
            }
            if (oldTitle != null) oldTitle.Dispose();
            if (oldStatus != null) oldStatus.Dispose();
            if (oldGateTitle != null) oldGateTitle.Dispose();
        }

        sealed class CabinPackRow
        {
            public string id, name;
            public Label Title, Status;
            public CabinActionButton Action;
            public Bitmap Logo, NightLogo;
            public CabinPackInfo Pack;
            public int Progress;
        }

        sealed class CabinActionButton : Button
        {
            readonly BridgeForm _owner;
            bool _hot;
            public bool Accent;

            public CabinActionButton(BridgeForm owner, string text)
            {
                _owner = owner;
                Text = text;
                FlatStyle = FlatStyle.Flat;
                UseVisualStyleBackColor = false;
                Cursor = Cursors.Hand;
                SetStyle(ControlStyles.OptimizedDoubleBuffer, true);
            }

            protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); _hot = true; Invalidate(); }
            protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); _hot = false; Invalidate(); }

            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                // Fill the corners when painting into a fresh buffer.
                using (var background = new SolidBrush(BackColor)) g.FillRectangle(background, ClientRectangle);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
                g.ScaleTransform(_owner._s, _owner._s);
                var bounds = new Rectangle(1, 1, (int)Math.Round(Width / _owner._s) - 2, (int)Math.Round(Height / _owner._s) - 2);
                _owner.Button(g, bounds, Text, Enabled, _hot ? 1f : 0f, Accent);
                if (Focused && ShowFocusCues)
                {
                    using (GraphicsPath outline = Round(bounds, 10))
                    using (Pen pen = new Pen(Caccent, 1.5f))
                        g.DrawPath(pen, outline);
                }
            }
        }

        void ApplyCabinTheme()
        {
            _cabinHelp.BackColor = _cabinViewport.BackColor = _cabinList.BackColor = _cabinGate.BackColor = Cbg;
            _cabinFolder.BackColor = _cabinRefresh.BackColor = _cabinSignIn.BackColor = Cbg;
            _cabinGateTitle.BackColor = _cabinGateBody.BackColor = _cabinGateSignIn.BackColor = Ccard;
            _cabinGateTitle.ForeColor = Cstrong;
            _cabinGateBody.ForeColor = Cmuted;
            _cabinStatus.ForeColor = Cmuted;
            foreach (CabinPackRow row in _cabinRows)
            {
                row.Title.BackColor = row.Status.BackColor = row.Action.BackColor = Ccard;
                row.Title.ForeColor = Cstrong;
                row.Status.ForeColor = Cmuted;
            }
            _cabinHelp.Invalidate(true);
        }

        void DrawCabinGate(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.ScaleTransform(_s, _s);
            int width = (int)Math.Round(_cabinGate.ClientSize.Width / _s);
            int height = (int)Math.Round(_cabinGate.ClientSize.Height / _s);
            if (width <= 2 || height <= 2) return;
            Fill(g, new Rectangle(1, 1, width - 2, height - 2), Ccard, Cline, CardRadius);
        }

        void DrawCabinPacks(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.ScaleTransform(_s, _s);
            int width = (int)Math.Round(_cabinList.ClientSize.Width / _s);
            int height = _cabinRows.Count * CabinRowHeight;
            if (width <= 2 || height <= 2) return;
            Fill(g, new Rectangle(1, 1, width - 2, height - 2), Ccard, Cline, CardRadius);
            using (Pen divider = new Pen(Cline))
            {
                for (int i = 0; i < _cabinRows.Count; i++)
                {
                    int y = i * CabinRowHeight;
                    if (i > 0) g.DrawLine(divider, 14, y, width - 14, y);
                    CabinPackRow row = _cabinRows[i];
                    Bitmap logo = _night ? row.NightLogo : row.Logo;
                    if (logo != null)
                    {
                        float scale = Math.Min(36f / logo.Width, 28f / logo.Height);
                        float logoWidth = logo.Width * scale, logoHeight = logo.Height * scale;
                        g.DrawImage(logo, new RectangleF(30f - logoWidth / 2, y + (CabinRowHeight - logoHeight) / 2, logoWidth, logoHeight));
                    }
                    CabinPackInfo pack = row.Pack;
                    if (pack == null) continue;
                    bool busy = !String.IsNullOrEmpty(pack.phase);
                    Color tone = busy ? Caccent : !String.IsNullOrEmpty(pack.error) ? Cred
                        : pack.action == "Update" ? Camber : pack.installed ? Cgreen : Cdimmer;
                    using (var dot = new SolidBrush(tone)) g.FillEllipse(dot, CabinNameX, y + 28, 6, 6);
                    if (busy)
                    {
                        var track = new Rectangle(width - 106, y + (CabinRowHeight - 6) / 2, 94, 6);
                        Fill(g, track, Cchip, Cline, 3);
                        int filled = track.Width * row.Progress / 100;
                        if (filled > 0) Fill(g, new Rectangle(track.X, track.Y, filled, track.Height), Caccent, Color.Empty, 3);
                    }
                }
            }
        }

        public sealed class CabinPackInfo
        {
            public string id { get; set; }
            public bool installed { get; set; }
            public long size { get; set; }
            public string action { get; set; }
            public string phase { get; set; }
            public long received { get; set; }
            public long total { get; set; }
            public string error { get; set; }
        }

        public sealed class CabinPackCatalog
        {
            public CabinPackInfo[] packs { get; set; }
            public bool catalogAvailable { get; set; }
            public bool needsSignIn { get; set; }
            public string code { get; set; }
            public string error { get; set; }
            public int httpStatus { get; set; }
        }

        public sealed class CabinPackError
        {
            public string code { get; set; }
            public bool needsSignIn { get; set; }
            public string error { get; set; }
        }

        CabinPackCatalog FetchCabinCatalog()
        {
            var req = (HttpWebRequest)WebRequest.Create(_base + "/api/cabin-packs");
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.Timeout = 18000;
            req.ReadWriteTimeout = 18000;
            req.Headers["X-AkiEFB-Voice-Packs"] = "1";
            try
            {
                using (WebResponse response = req.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream()))
                {
                    var cat = new JavaScriptSerializer().Deserialize<CabinPackCatalog>(reader.ReadToEnd()) ?? new CabinPackCatalog();
                    cat.httpStatus = 200;
                    return cat;
                }
            }
            catch (WebException ex)
            {
                var http = ex.Response as HttpWebResponse;
                if (http == null) throw;
                int status = (int)http.StatusCode;
                string raw;
                using (http)
                using (var reader = new StreamReader(http.GetResponseStream())) raw = reader.ReadToEnd();
                CabinPackError err = null;
                try { err = new JavaScriptSerializer().Deserialize<CabinPackError>(raw); } catch { }
                return new CabinPackCatalog
                {
                    httpStatus = status,
                    code = err != null ? err.code : null,
                    needsSignIn = err != null ? err.needsSignIn : status == 401,
                    error = err != null ? err.error : null,
                };
            }
        }

        string CabinPackRequest(string id)
        {
            string body = id == null ? null : new JavaScriptSerializer().Serialize(new { id });
            return LocalRequest("/api/cabin-packs", body);
        }

        string LocalRequest(string path, string body, string launcherKey = null)
        {
            var req = (HttpWebRequest)WebRequest.Create(_base + path);
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.Timeout = 18000;
            req.ReadWriteTimeout = 18000;
            if (launcherKey != null) req.Headers["X-AkiEFB-Launcher"] = launcherKey;
            else req.Headers["X-AkiEFB-Voice-Packs"] = "1";
            try
            {
                if (body != null)
                {
                    byte[] bytes = Encoding.UTF8.GetBytes(body);
                    req.Method = "POST";
                    req.ContentType = "application/json";
                    req.ContentLength = bytes.Length;
                    using (Stream stream = req.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
                }
                using (WebResponse response = req.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream())) return reader.ReadToEnd();
            }
            catch (WebException ex)
            {
                if (ex.Response == null) throw;
                string error;
                using (WebResponse response = ex.Response)
                using (var reader = new StreamReader(response.GetResponseStream()))
                {
                    try { error = new JavaScriptSerializer().Deserialize<CabinPackError>(reader.ReadToEnd()).error; }
                    catch (Exception) { error = null; }
                }
                throw new InvalidOperationException(error ?? "Could not connect to the EFB service.");
            }
        }

        async Task RefreshCabinPacks()
        {
            if (_cabinLoading || _cabinStarting || _exit) return;
            _cabinLoading = true;
            try
            {
                var data = await Task.Run(() => FetchCabinCatalog());
                if (_exit) return;
                ApplyCabinCatalog(data);
            }
            catch (Exception)
            {
                if (!_exit)
                {
                    _cabinLocked = true;
                    _cabinViewport.Visible = false;
                    _cabinGate.Visible = true;
                    _cabinGateTitle.Text = "Voice pack service unavailable";
                    _cabinGateBody.Text = "Could not connect to the local EFB service.";
                    _cabinGateSignIn.Visible = false;
                    _cabinStatus.Text = "Could not connect to the voice pack service.";
                    _cabinSignIn.Visible = false;
                    _cabinSignIn.Enabled = false;
                    foreach (CabinPackRow row in _cabinRows) row.Action.Enabled = false;
                }
            }
            finally { _cabinLoading = false; }
        }

        void ApplyCabinCatalog(CabinPackCatalog data)
        {
            _cabinActive = false;
            bool authorized = data != null && data.httpStatus == 200 && data.packs != null;
            _cabinLocked = !authorized;
            _cabinNeedsSignIn = !authorized && (data == null || data.needsSignIn || data.httpStatus == 401 || data.httpStatus == 403);
            _cabinViewport.Visible = authorized;
            _cabinGate.Visible = !authorized;
            _cabinSignIn.Visible = false;
            _cabinSignIn.Enabled = false;

            if (!authorized)
            {
                bool forbidden = data != null && data.httpStatus == 403;
                bool unavailable = data != null && data.httpStatus == 503;
                _cabinGateTitle.Text = forbidden ? "Repository access required"
                    : unavailable ? "GitHub temporarily unavailable"
                    : "Sign in to access voice packs";
                _cabinGateBody.Text = (data != null && !String.IsNullOrEmpty(data.error)) ? data.error
                    : forbidden ? "Your GitHub account does not have access to the voice pack repository."
                    : unavailable ? "Could not verify GitHub access. Check your connection and click Refresh."
                    : "Sign in with an authorized GitHub account to view and download cabin voice packs.";
                _cabinGateSignIn.Text = forbidden ? "Switch account" : "Sign in with GitHub";
                _cabinGateSignIn.Visible = !unavailable;
                _cabinGateSignIn.Enabled = !unavailable;
                _cabinStatus.Text = forbidden ? "GitHub repository access denied."
                    : unavailable ? "Could not verify GitHub access."
                    : "Sign-in required to view voice packs.";
                _cabinGate.Invalidate(true);
                return;
            }

            _cabinStatus.Text = data.catalogAvailable ? "" : "GitHub catalog is unavailable.";
            foreach (CabinPackRow row in _cabinRows)
            {
                CabinPackInfo pack = data.packs == null ? null : Array.Find(data.packs, item => item != null && item.id == row.id);
                row.Pack = pack;
                _cabinTips.SetToolTip(row.Status, pack == null ? "" : pack.error);
                if (pack == null)
                {
                    row.Status.Text = "Unavailable";
                    row.Action.Text = "";
                    row.Action.Enabled = false;
                    row.Action.Visible = false;
                    continue;
                }

                bool busy = !String.IsNullOrEmpty(pack.phase);
                _cabinActive |= busy;
                row.Progress = pack.phase == "installing" ? 100
                    : pack.total > 0 ? (int)Math.Min(100, Math.Max(0, pack.received * 100.0 / pack.total)) : 0;
                string size = pack.size > 0 ? String.Format("{0:0.0} MB", pack.size / 1048576.0) : "";
                if (pack.phase == "downloading") row.Status.Text = "Downloading… " + row.Progress + "%";
                else if (pack.phase == "installing") row.Status.Text = "Installing…";
                else if (!String.IsNullOrEmpty(pack.error)) row.Status.Text = pack.error;
                else if (pack.action == "Update") row.Status.Text = size.Length > 0 ? "Update available · " + size : "Update available";
                else if (pack.action == "Replace") row.Status.Text = "Installed locally";
                else if (pack.installed) row.Status.Text = "Installed";
                else if (size.Length > 0) row.Status.Text = size;
                else row.Status.Text = data.catalogAvailable ? "Not published" : "Not installed";

                string action = pack.action ?? "";
                row.Action.Text = action;
                row.Action.AccessibleName = action + " " + row.name;
                row.Action.Accent = action == "Download" || action == "Update";
                row.Action.Enabled = !busy;
                row.Action.Visible = !busy && action.Length > 0;
                row.Action.Invalidate();
            }
            _cabinList.Invalidate();
        }

        async Task<bool> SignInForCabinPacks()
        {
            if (_cabinStarting || _cabinLoading || _exit) return false;
            _cabinStarting = true;
            try { if (!await ShowResourceLogin()) return false; }
            finally { _cabinStarting = false; }
            await RefreshCabinPacks();
            return !_cabinNeedsSignIn;
        }

        async Task InstallCabinPack(CabinPackRow row)
        {
            if (_cabinStarting || _cabinLoading) return;
            if (_cabinNeedsSignIn)
            {
                if (!await SignInForCabinPacks() || row.Action.Text != "Download" || !row.Action.Enabled) return;
            }
            if (row.Action.Text == "Replace" && MessageBox.Show(this,
                "Replace the locally installed " + row.name + " pack with the GitHub version?",
                row.name, MessageBoxButtons.OKCancel) != DialogResult.OK) return;
            _cabinStarting = true;
            row.Action.Enabled = false;
            try
            {
                await Task.Run(() => CabinPackRequest(row.id));
                _cabinActive = true;
            }
            catch (Exception ex) { if (!_exit) MessageBox.Show(this, ex.Message, row.name); }
            finally { _cabinStarting = false; }
            await RefreshCabinPacks();
        }

        // ---------------------------------------------------------------- manuals tab

        sealed class ManualRow
        {
            public string Id, Airline, Aircraft, DocType, DisplayTitle;
            public Label Title, Status;
            public CabinActionButton Action;
            public Bitmap Logo, NightLogo;
            public ManualEntryInfo Manual;
            public int Progress;
        }

        public sealed class ManualEntryInfo
        {
            public string id { get; set; }
            public string airline { get; set; }
            public string aircraft { get; set; }
            public string type { get; set; }
            public string title { get; set; }
            public long size { get; set; }
            public string source { get; set; }
            public bool cached { get; set; }
            public string action { get; set; }
            public string phase { get; set; }
            public long received { get; set; }
            public long total { get; set; }
            public string error { get; set; }
        }

        public sealed class ManualsCatalogResponse
        {
            public ManualEntryInfo[] manuals { get; set; }
            public bool catalogAvailable { get; set; }
            public bool needsSignIn { get; set; }
            public string code { get; set; }
            public string error { get; set; }
            public int httpStatus { get; set; }
        }

        void BuildManualsPanel()
        {
            string folder = Path.Combine(_root, ".local", "manuals");
            _manualsHelp = new Panel { Visible = false };
            _manualsViewport = new Panel { AutoScroll = true, Visible = false };
            _manualsList = new Panel { Dock = DockStyle.Top };
            _manualsList.Paint += DrawManuals;
            _manualsViewport.Controls.Add(_manualsList);

            _manualsGate = new Panel { Visible = true };
            _manualsGate.Paint += DrawManualsGate;
            _manualsGateTitle = new Label { Text = "Sign in to access flight manuals", TextAlign = ContentAlignment.MiddleCenter, AutoEllipsis = true };
            _manualsGateBody = new Label { Text = "Sign in with an authorized GitHub account to view and download flight manuals.", TextAlign = ContentAlignment.TopCenter };
            _manualsGateSignIn = new CabinActionButton(this, "Sign in with GitHub") { Accent = true, AccessibleName = "Sign in with GitHub for flight manuals" };
            _manualsGateSignIn.Click += async delegate { await SignInForManuals(); };
            _manualsGate.Controls.AddRange(new Control[] { _manualsGateTitle, _manualsGateBody, _manualsGateSignIn });

            _manualsStatus = new Label { TextAlign = ContentAlignment.MiddleLeft, Text = "Sign-in required to view flight manuals.", AutoEllipsis = true };
            _manualsFolder = new CabinActionButton(this, "Open folder") { AccessibleName = "Open manuals folder" };
            _manualsFolder.Click += delegate {
                try { Directory.CreateDirectory(folder); Process.Start(folder); }
                catch (Exception ex) { MessageBox.Show(this, ex.Message, "Manuals folder"); }
            };
            _manualsRefresh = new CabinActionButton(this, "Refresh") { AccessibleName = "Refresh flight manuals" };
            _manualsRefresh.Click += async delegate { await RefreshManuals(); };

            _manualsHelp.Controls.Add(_manualsViewport);
            _manualsHelp.Controls.Add(_manualsGate);
            _manualsHelp.Controls.AddRange(new Control[] { _manualsStatus, _manualsFolder, _manualsRefresh });
            Controls.Add(_manualsHelp);
            _manualsTips = new ToolTip();
            _manualsHelp.Disposed += delegate {
                _manualsTips.Dispose();
                if (_manualsBadgeFont != null) _manualsBadgeFont.Dispose();
            };
            ApplyManualsTheme();
        }

        void LayoutManualsPanel()
        {
            const int top = ContentTop + 6, width = W - Pad * 2, height = H - top - Pad;
            _manualsHelp.Bounds = ScaleBounds(Pad, top, width, height);
            _manualsViewport.Bounds = ScaleBounds(0, 0, width, height - 58);
            _manualsGate.Bounds = ScaleBounds(0, 0, width, height - 58);
            _manualsStatus.Bounds = ScaleBounds(2, height - 55, width - 4, 18);
            _manualsFolder.Bounds = ScaleBounds(0, height - 32, 118, 32);
            _manualsRefresh.Bounds = ScaleBounds(width - 82, height - 32, 82, 32);

            Font oldBadge = _manualsBadgeFont;
            _manualsBadgeFont = new Font(_fBtn.FontFamily, 10f * _s, FontStyle.Bold, GraphicsUnit.Pixel);
            if (oldBadge != null) oldBadge.Dispose();

            _manualsStatus.Font = _cabinStatusFont;
            int gateH = height - 58;
            int gateMid = Math.Max(48, gateH / 2 - 54);
            _manualsGateTitle.Font = _cabinGateTitleFont;
            _manualsGateTitle.Bounds = ScaleBounds(28, gateMid, width - 56, 26);
            _manualsGateBody.Font = _cabinStatusFont;
            _manualsGateBody.Bounds = ScaleBounds(36, gateMid + 30, width - 72, 42);
            _manualsGateSignIn.Bounds = ScaleBounds((width - 176) / 2, gateMid + 78, 176, 34);

            LayoutManualRows();
        }

        void LayoutManualRows()
        {
            const int width = W - Pad * 2;
            int rows = Math.Max(1, _manualsRows.Count);
            _manualsList.Size = ScaleBounds(0, 0, width, rows * CabinRowHeight).Size;
            int listWidth = (int)Math.Round(_manualsList.Width / _s);
            for (int i = 0; i < _manualsRows.Count; i++)
            {
                ManualRow row = _manualsRows[i];
                int y = i * CabinRowHeight;
                row.Title.Bounds = ScaleBounds(CabinNameX, y + 3, listWidth - CabinNameX - 118, 19);
                row.Status.Bounds = ScaleBounds(CabinNameX + 12, y + 23, listWidth - CabinNameX - 130, 16);
                row.Action.Bounds = ScaleBounds(listWidth - 106, y + 5, 94, 30);
                row.Title.Font = _cabinTitleFont;
                row.Status.Font = _cabinStatusFont;
            }
            _manualsList.Invalidate();
        }

        void ApplyManualsTheme()
        {
            if (_manualsHelp == null) return;
            _manualsHelp.BackColor = _manualsViewport.BackColor = _manualsList.BackColor = _manualsGate.BackColor = Cbg;
            _manualsFolder.BackColor = _manualsRefresh.BackColor = Cbg;
            _manualsGateTitle.BackColor = _manualsGateBody.BackColor = _manualsGateSignIn.BackColor = Ccard;
            _manualsGateTitle.ForeColor = Cstrong;
            _manualsGateBody.ForeColor = Cmuted;
            _manualsStatus.ForeColor = Cmuted;
            foreach (ManualRow row in _manualsRows)
            {
                row.Title.BackColor = row.Status.BackColor = row.Action.BackColor = Ccard;
                row.Title.ForeColor = Cstrong;
                row.Status.ForeColor = Cmuted;
            }
            _manualsHelp.Invalidate(true);
        }

        void DrawManualsGate(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.ScaleTransform(_s, _s);
            int width = (int)Math.Round(_manualsGate.ClientSize.Width / _s);
            int height = (int)Math.Round(_manualsGate.ClientSize.Height / _s);
            if (width <= 2 || height <= 2) return;
            Fill(g, new Rectangle(1, 1, width - 2, height - 2), Ccard, Cline, CardRadius);
        }

        void DrawManuals(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.ScaleTransform(_s, _s);
            int width = (int)Math.Round(_manualsList.ClientSize.Width / _s);
            int height = Math.Max(1, _manualsRows.Count) * CabinRowHeight;
            if (width <= 2 || height <= 2) return;
            Fill(g, new Rectangle(1, 1, width - 2, height - 2), Ccard, Cline, CardRadius);
            if (_manualsRows.Count == 0)
            {
                using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                using (var b = new SolidBrush(Cmuted))
                    g.DrawString("No flight manuals available.", _fBtn, b, new Rectangle(12, 0, width - 24, height), sf);
                return;
            }
            using (Pen divider = new Pen(Cline))
            using (var badgeSf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            {
                for (int i = 0; i < _manualsRows.Count; i++)
                {
                    int y = i * CabinRowHeight;
                    if (i > 0) g.DrawLine(divider, 14, y, width - 14, y);
                    ManualRow row = _manualsRows[i];
                    Bitmap logo = _night ? row.NightLogo : row.Logo;
                    if (logo != null)
                    {
                        float scale = Math.Min(36f / logo.Width, 28f / logo.Height);
                        float logoWidth = logo.Width * scale, logoHeight = logo.Height * scale;
                        g.DrawImage(logo, new RectangleF(30f - logoWidth / 2, y + (CabinRowHeight - logoHeight) / 2, logoWidth, logoHeight));
                    }
                    else if (!String.IsNullOrEmpty(row.Airline))
                    {
                        // Crisp rounded airline ICAO monogram badge when no raster logo ships for this carrier.
                        var badge = new Rectangle(12, y + (CabinRowHeight - 22) / 2, 36, 22);
                        Fill(g, badge, Cchip, Cline, 6);
                        using (var f = new Font(_fBtn.FontFamily, 9.5f, FontStyle.Bold, GraphicsUnit.Pixel))
                        using (var b = new SolidBrush(Caccent))
                            g.DrawString(row.Airline, f, b, badge, badgeSf);
                    }
                    else
                    {
                        // Minimal vector document emblem for generic / manufacturer manuals.
                        var doc = new Rectangle(21, y + (CabinRowHeight - 22) / 2, 18, 22);
                        Fill(g, doc, Cchip, CaccentLine, 4);
                        using (var pen = new Pen(Caccent, 1.3f))
                        {
                            g.DrawLine(pen, doc.X + 4, doc.Y + 8, doc.Right - 4, doc.Y + 8);
                            g.DrawLine(pen, doc.X + 4, doc.Y + 12, doc.Right - 4, doc.Y + 12);
                            g.DrawLine(pen, doc.X + 4, doc.Y + 16, doc.Right - 7, doc.Y + 16);
                        }
                    }

                    ManualEntryInfo m = row.Manual;
                    if (m == null) continue;
                    bool busy = !String.IsNullOrEmpty(m.phase);
                    Color tone = busy ? Caccent : !String.IsNullOrEmpty(m.error) ? Cred
                        : m.cached ? Cgreen : Cdimmer;
                    using (var dot = new SolidBrush(tone)) g.FillEllipse(dot, CabinNameX, y + 28, 6, 6);
                    if (busy)
                    {
                        var track = new Rectangle(width - 106, y + (CabinRowHeight - 6) / 2, 94, 6);
                        Fill(g, track, Cchip, Cline, 3);
                        int filled = track.Width * row.Progress / 100;
                        if (filled > 0) Fill(g, new Rectangle(track.X, track.Y, filled, track.Height), Caccent, Color.Empty, 3);
                    }
                }
            }
        }

        ManualsCatalogResponse FetchManualsCatalog()
        {
            var req = (HttpWebRequest)WebRequest.Create(_base + "/api/manuals-catalog");
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.Timeout = 18000;
            req.ReadWriteTimeout = 18000;
            req.Headers["X-AkiEFB-Manuals"] = "1";
            try
            {
                using (WebResponse response = req.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream()))
                {
                    var cat = new JavaScriptSerializer().Deserialize<ManualsCatalogResponse>(reader.ReadToEnd()) ?? new ManualsCatalogResponse();
                    cat.httpStatus = 200;
                    return cat;
                }
            }
            catch (WebException ex)
            {
                var http = ex.Response as HttpWebResponse;
                if (http == null) throw;
                int status = (int)http.StatusCode;
                string raw;
                using (http)
                using (var reader = new StreamReader(http.GetResponseStream())) raw = reader.ReadToEnd();
                CabinPackError err = null;
                try { err = new JavaScriptSerializer().Deserialize<CabinPackError>(raw); } catch { }
                return new ManualsCatalogResponse
                {
                    httpStatus = status,
                    code = err != null ? err.code : null,
                    needsSignIn = err != null ? err.needsSignIn : status == 401,
                    error = err != null ? err.error : null,
                };
            }
        }

        string StartManualDownloadRequest(string id)
        {
            var req = (HttpWebRequest)WebRequest.Create(_base + "/api/manuals-catalog");
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.Timeout = 18000;
            req.ReadWriteTimeout = 18000;
            req.Method = "POST";
            req.ContentType = "application/json";
            req.Headers["X-AkiEFB-Manuals"] = "1";
            byte[] bytes = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(new { id }));
            req.ContentLength = bytes.Length;
            try
            {
                using (Stream stream = req.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
                using (WebResponse response = req.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream())) return reader.ReadToEnd();
            }
            catch (WebException ex)
            {
                if (ex.Response == null) throw;
                string error;
                using (WebResponse response = ex.Response)
                using (var reader = new StreamReader(response.GetResponseStream()))
                {
                    try { error = new JavaScriptSerializer().Deserialize<CabinPackError>(reader.ReadToEnd()).error; }
                    catch (Exception) { error = null; }
                }
                throw new InvalidOperationException(error ?? "Could not start manual download.");
            }
        }

        async Task RefreshManuals()
        {
            if (_manualsLoading || _manualsStarting || _exit) return;
            _manualsLoading = true;
            try
            {
                var data = await Task.Run(() => FetchManualsCatalog());
                if (_exit) return;
                ApplyManualsCatalog(data);
            }
            catch (Exception)
            {
                if (!_exit)
                {
                    _manualsLocked = true;
                    _manualsViewport.Visible = false;
                    _manualsGate.Visible = true;
                    _manualsGateTitle.Text = "Manual service unavailable";
                    _manualsGateBody.Text = "Could not connect to the local EFB service.";
                    _manualsGateSignIn.Visible = false;
                    _manualsStatus.Text = "Could not connect to the manual service.";
                }
            }
            finally { _manualsLoading = false; }
        }

        static string FormatManualTitle(ManualEntryInfo m)
        {
            if (!String.IsNullOrEmpty(m.title)) return m.title;
            var parts = new List<string>();
            if (!String.IsNullOrEmpty(m.airline)) parts.Add(m.airline);
            string right = String.Join(" ", new[] { m.aircraft, m.type }).Trim();
            if (!String.IsNullOrEmpty(right)) parts.Add(right);
            return parts.Count > 0 ? String.Join(" · ", parts.ToArray()) : (m.id ?? "Manual");
        }

        void RebuildManualRows(ManualEntryInfo[] list)
        {
            _manualsList.SuspendLayout();
            foreach (ManualRow old in _manualsRows)
            {
                _manualsList.Controls.Remove(old.Title);
                _manualsList.Controls.Remove(old.Status);
                _manualsList.Controls.Remove(old.Action);
                old.Title.Dispose();
                old.Status.Dispose();
                old.Action.Dispose();
            }
            _manualsRows.Clear();
            const AnchorStyles left = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            foreach (ManualEntryInfo item in list)
            {
                if (item == null || String.IsNullOrEmpty(item.id)) continue;
                string airline = (item.airline ?? "").Trim().ToUpperInvariant();
                Bitmap logo = CabinLogo(airline);
                Bitmap nightLogo = String.IsNullOrEmpty(airline) ? null : (CabinLogo(airline + "-night") ?? logo);
                string titleText = FormatManualTitle(item);
                var row = new ManualRow
                {
                    Id = item.id,
                    Airline = airline,
                    Aircraft = item.aircraft ?? "",
                    DocType = item.type ?? "",
                    DisplayTitle = titleText,
                    Logo = logo,
                    NightLogo = nightLogo,
                    Manual = item,
                    Title = new Label { Text = titleText, Anchor = left, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true, BackColor = Ccard, ForeColor = Cstrong },
                    Status = new Label { Anchor = left, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true, BackColor = Ccard, ForeColor = Cmuted },
                    Action = new CabinActionButton(this, "") { Anchor = AnchorStyles.Top | AnchorStyles.Right, Visible = false, BackColor = Ccard },
                };
                row.Action.Click += async delegate { await DownloadManual(row); };
                _manualsList.Controls.AddRange(new Control[] { row.Title, row.Status, row.Action });
                _manualsRows.Add(row);
            }
            LayoutManualRows();
            _manualsList.ResumeLayout(true);
        }

        void ApplyManualsCatalog(ManualsCatalogResponse data)
        {
            _manualsActive = false;
            bool authorized = data != null && data.httpStatus == 200 && data.manuals != null;
            _manualsLocked = !authorized;
            _manualsViewport.Visible = authorized;
            _manualsGate.Visible = !authorized;
            if (authorized) _manualsViewport.BringToFront();
            else _manualsGate.BringToFront();

            if (!authorized)
            {
                bool forbidden = data != null && data.httpStatus == 403;
                bool unavailable = data != null && data.httpStatus == 503;
                _manualsGateTitle.Text = forbidden ? "Repository access required"
                    : unavailable ? "GitHub temporarily unavailable"
                    : "Sign in to access flight manuals";
                _manualsGateBody.Text = (data != null && !String.IsNullOrEmpty(data.error)) ? data.error
                    : forbidden ? "Your GitHub account does not have access to the flight manuals repository."
                    : unavailable ? "Could not verify GitHub access. Check your connection and click Refresh."
                    : "Sign in with an authorized GitHub account to view and download flight manuals.";
                _manualsGateSignIn.Text = forbidden ? "Switch account" : "Sign in with GitHub";
                _manualsGateSignIn.Visible = !unavailable;
                _manualsGateSignIn.Enabled = !unavailable;
                _manualsStatus.Text = forbidden ? "GitHub repository access denied."
                    : unavailable ? "Could not verify GitHub access."
                    : "Sign-in required to view flight manuals.";
                _manualsGate.Invalidate(true);
                return;
            }

            var sigParts = new List<string>();
            foreach (ManualEntryInfo m in data.manuals) if (m != null) sigParts.Add(m.id ?? "");
            string sig = String.Join("|", sigParts.ToArray());
            if (sig != _manualsSignature)
            {
                _manualsSignature = sig;
                RebuildManualRows(data.manuals);
            }

            int cachedCount = 0;
            foreach (ManualRow row in _manualsRows)
            {
                ManualEntryInfo m = Array.Find(data.manuals, item => item != null && item.id == row.Id);
                row.Manual = m;
                _manualsTips.SetToolTip(row.Status, m == null ? "" : m.error);
                if (m == null) continue;
                if (m.cached) cachedCount++;
                bool busy = !String.IsNullOrEmpty(m.phase);
                _manualsActive |= busy;
                row.Progress = m.total > 0 ? (int)Math.Min(100, Math.Max(0, m.received * 100.0 / m.total)) : 0;
                string size = m.size > 0 ? String.Format("{0:0.0} MB", m.size / 1048576.0) : "";
                if (m.phase == "downloading") row.Status.Text = "Downloading… " + row.Progress + "%";
                else if (!String.IsNullOrEmpty(m.error)) row.Status.Text = m.error;
                else if (m.source == "local") row.Status.Text = size.Length > 0 ? "Local PDF · " + size : "Local PDF";
                else if (m.cached) row.Status.Text = size.Length > 0 ? "Downloaded · " + size : "Downloaded";
                else if (size.Length > 0) row.Status.Text = size;
                else row.Status.Text = "Available";

                string action = m.action ?? "";
                row.Action.Text = action;
                row.Action.AccessibleName = action + " " + row.DisplayTitle;
                row.Action.Accent = action == "Download";
                row.Action.Enabled = !busy;
                row.Action.Visible = !busy && action.Length > 0;
                row.Action.Invalidate();
            }
            _manualsStatus.Text = data.catalogAvailable
                ? String.Format("{0} of {1} manuals cached offline", cachedCount, _manualsRows.Count)
                : "GitHub catalog is unavailable.";
            _manualsList.Invalidate(true);
            _manualsViewport.Invalidate(true);
        }

        async Task SignInForManuals()
        {
            if (_manualsStarting || _manualsLoading || _exit) return;
            _manualsStarting = true;
            try { if (!await ShowResourceLogin()) return; }
            finally { _manualsStarting = false; }
            await RefreshManuals();
        }

        async Task DownloadManual(ManualRow row)
        {
            if (_manualsStarting || _manualsLoading) return;
            _manualsStarting = true;
            row.Action.Enabled = false;
            try
            {
                await Task.Run(() => StartManualDownloadRequest(row.Id));
                _manualsActive = true;
            }
            catch (Exception ex) { if (!_exit) MessageBox.Show(this, ex.Message, row.DisplayTitle); }
            finally { _manualsStarting = false; }
            await RefreshManuals();
        }

        // ---------------------------------------------------------------- preferences

        bool ReadNightPreference()
        {
            return ReadNightPreference(_root);
        }

        internal static bool ReadNightPreference(string root)
        {
            try
            {
                string prefPath = Path.Combine(root, ".local", "bridge-prefs.txt");
                if (!File.Exists(prefPath)) return false;
                bool firstSeen = false;
                foreach (string raw in File.ReadAllLines(prefPath))
                {
                    string line = raw.Trim();
                    if (line.Length == 0) continue;
                    if (line.Equals("theme=night", StringComparison.OrdinalIgnoreCase)) return true;
                    if (line.Equals("theme=light", StringComparison.OrdinalIgnoreCase)) return false;
                    if (!firstSeen)
                    {
                        firstSeen = true;
                        if (line.Equals("night", StringComparison.OrdinalIgnoreCase)) return true;
                        if (line.Equals("light", StringComparison.OrdinalIgnoreCase)) return false;
                    }
                }
                return false;
            }
            catch (Exception) { return false; }
        }

        bool ReadMinimizeToTrayPreference()
        {
            return ReadMinimizeToTrayPreference(_root);
        }

        internal static bool ReadMinimizeToTrayPreference(string root)
        {
            try
            {
                string prefPath = Path.Combine(root, ".local", "bridge-prefs.txt");
                if (!File.Exists(prefPath)) return false;
                foreach (string raw in File.ReadAllLines(prefPath))
                {
                    string line = raw.Trim();
                    if (line.Equals("minimizeToTray=1", StringComparison.OrdinalIgnoreCase)
                        || line.Equals("minimizeToTray=true", StringComparison.OrdinalIgnoreCase))
                        return true;
                    if (line.Equals("minimizeToTray=0", StringComparison.OrdinalIgnoreCase)
                        || line.Equals("minimizeToTray=false", StringComparison.OrdinalIgnoreCase))
                        return false;
                }
                return false;
            }
            catch (Exception) { return false; }
        }

        void SavePreferences()
        {
            SavePreferences(_root, _night, _minimizeToTray);
        }

        internal static void SavePreferences(string root, bool night, bool minimizeToTray)
        {
            try
            {
                string prefPath = Path.Combine(root, ".local", "bridge-prefs.txt");
                Directory.CreateDirectory(Path.GetDirectoryName(prefPath));
                string content = (night ? "night" : "light") + "\n"
                    + "minimizeToTray=" + (minimizeToTray ? "1" : "0") + "\n";
                File.WriteAllText(prefPath, content);
            }
            catch (Exception) { /* A read-only install keeps the choice for this session only. */ }
        }

        void ToggleMinimizeToTray()
        {
            _minimizeToTray = !_minimizeToTray;
            SavePreferences();
            _message = "";
            StartAnim();
            Invalidate();
        }

        void BuildTrayIcon()
        {
            _trayMenu = new ContextMenuStrip();
            var openItem = new ToolStripMenuItem("Open AkiEFB Bridge");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += delegate { RestoreFromTray(); };
            var browserItem = new ToolStripMenuItem("Open EFB in Browser");
            browserItem.Click += delegate
            {
                try { Process.Start("http://127.0.0.1:" + _port); }
                catch (Exception ex) { _message = ex.Message; RestoreFromTray(); Invalidate(); }
            };
            var exitItem = new ToolStripMenuItem("Exit");
            exitItem.Click += delegate { ExitApplication(); };
            _trayMenu.Items.Add(openItem);
            _trayMenu.Items.Add(browserItem);
            _trayMenu.Items.Add(new ToolStripSeparator());
            _trayMenu.Items.Add(exitItem);

            _tray = new NotifyIcon
            {
                Icon = Icon,
                Text = "AkiEFB Bridge",
                ContextMenuStrip = _trayMenu,
                Visible = false,
            };
            _tray.MouseClick += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left) RestoreFromTray();
            };
            _tray.DoubleClick += delegate { RestoreFromTray(); };
        }

        void StartShowSignalListener()
        {
            try
            {
                bool createdNew;
                _showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ShowWindowEventName, out createdNew);
                _stopWaitEvent = new ManualResetEvent(false);
                var listener = new Thread(delegate()
                {
                    WaitHandle[] handles = new WaitHandle[] { _showEvent, _stopWaitEvent };
                    while (true)
                    {
                        try
                        {
                            int idx = WaitHandle.WaitAny(handles);
                            if (idx != 0) break;
                            if (!IsDisposed && IsHandleCreated)
                            {
                                BeginInvoke(new Action(BringToFrontFromAnywhere));
                            }
                        }
                        catch (ObjectDisposedException) { break; }
                        catch (Exception) { break; }
                    }
                });
                listener.IsBackground = true;
                listener.Start();
            }
            catch (Exception) { }
        }

        void ExitApplication()
        {
            _animMode = 0;
            _allowClose = true;
            if (_tray != null) _tray.Visible = false;
            Close();
        }

        void SetTab(int index)
        {
            if (index < 0 || index >= TabNames.Length) return;
            _tab = index;
            _dropOpen = false;
            _hover = 0;
            // Leaving the page drops the field focus, so typing never goes to a hidden card.
            _accountFocus = -1;
            // Each page keeps its own scroll position; start at the top.
            _scroll = 0;
            _scrollTarget = 0;
            _cabinHelp.Visible = index == 1;
            _manualsHelp.Visible = index == 2;
            if (index == 1)
            {
                Task refreshPacks = RefreshCabinPacks();
            }
            else if (index == 2)
            {
                Task refreshManuals = RefreshManuals();
            }
            else if (index == 3)
            {
                if (!_accountsLoaded && !_accountsLoading)
                {
                    Task loadAccounts = LoadAccounts();
                }
                _startupMessage = "";
                RefreshAutoStart();
            }
            // A package can be dropped in by hand while the launcher is open.
            if (index != 1 && index != 2 && !_navdataBusy && (DateTime.UtcNow - _navdataChecked).TotalSeconds > 20)
            {
                Task refresh = RefreshNavdata();
            }
            Invalidate();
        }

        void ToggleNight()
        {
            _night = !_night;
            ApplyTheme(_night);
            BackColor = Cbg;
            ApplyCabinTheme();
            ApplyManualsTheme();
            SavePreferences();
            _message = "";
            StartAnim();
            Invalidate();
        }

        async Task TestConnection()
        {
            if (_testing) return;
            _testing = true;
            _testResult = "Testing…";
            _testOk = false;
            StartAnim();
            Invalidate();
            string result;
            bool ok;
            var watch = Stopwatch.StartNew();
            try
            {
                await Task.Run(() => {
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(_base + "/");
                    req.Method = "GET";
                    req.Proxy = null;
                    req.KeepAlive = false;
                    req.Timeout = 4000;
                    using (HttpWebResponse response = (HttpWebResponse)req.GetResponse()) { }
                });
                watch.Stop();
                ok = true;
                string sim = _xpConn == "connected" ? "simulator connected" : _xpConn == "error" ? "simulator offline" : "simulator idle";
                result = "Service OK · " + watch.ElapsedMilliseconds + " ms · " + sim;
            }
            catch (Exception)
            {
                watch.Stop();
                ok = false;
                result = "No response from the service on port " + _port;
            }
            _testing = false;
            _testOk = ok;
            _testResult = result;
            if (!IsDisposed) { StartAnim(); Invalidate(); }
        }

        // ---------------------------------------------------------------- engine

        void StartEngine()
        {
            if (_nodeExe == null)
            {
                _message = "Node.js not found: install it or set AKIEFB_NODE";
                return;
            }
            // Prefer capturing output for diagnostics; fall back to a silent child when
            // the host policy forbids inherited pipe handles.
            if (TryLaunch(true)) { _startedAt = DateTime.Now; _message = ""; return; }
            if (TryLaunch(false)) { _startedAt = DateTime.Now; _message = ""; return; }
            _proc = null;
        }

        bool TryLaunch(bool captureOutput)
        {
            try
            {
                string launcherKey = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
                ProcessStartInfo psi = new ProcessStartInfo(_nodeExe, "\"scripts/server.mjs\" --launcher-auth");
                psi.WorkingDirectory = _root;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardInput = true;
                if (_startupSimulator != null)
                {
                    psi.EnvironmentVariables["AKIEFB_DEFAULT_SIMULATOR"] = _startupSimulator;
                }
                if (captureOutput)
                {
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    psi.StandardOutputEncoding = Encoding.UTF8;
                    psi.StandardErrorEncoding = Encoding.UTF8;
                }

                Process p = new Process();
                p.StartInfo = psi;
                if (captureOutput)
                {
                    p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) NoteEngineLine(e.Data); };
                    p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) NoteEngineLine(e.Data); };
                }
                p.Start();
                try
                {
                    string session = _githubSession != null && !_githubSession.IsExpired() ? _githubSession.SerializeAccess() : "null";
                    string audioJson = _audio != null && _audio.IsRunning
                        ? "{\"url\":\"" + _audio.BaseUrl + "\",\"token\":\"" + _audio.Token + "\"}"
                        : "null";
                    p.StandardInput.WriteLine("{\"key\":\"" + launcherKey + "\",\"session\":" + session + ",\"audio\":" + audioJson + "}");
                    p.StandardInput.Close();
                }
                catch
                {
                    if (!p.HasExited) p.Kill();
                    p.Dispose();
                    throw;
                }
                if (captureOutput)
                {
                    p.BeginOutputReadLine();
                    p.BeginErrorReadLine();
                }
                _launcherKey = launcherKey;
                _proc = p;
                return true;
            }
            catch (Exception ex)
            {
                _message = ex.Message;
                return false;
            }
        }

        static void StopProcess(Process p)
        {
            if (p == null) return;
            try
            {
                if (!p.HasExited) p.Kill();
                p.WaitForExit(3000);
            }
            catch (Exception) { }
            finally { p.Dispose(); }
        }

        async void ToggleEngine()
        {
            if (_starting || _stopping || _external) return;
            if (EngineOwned())
            {
                _stopping = true;
                Process stopping = _proc;
                _proc = null;
                Invalidate();
                if (_audio != null) _audio.StopAll();
                await Task.Run(() => StopProcess(stopping));
                _stopping = false;
                if (_exit || IsDisposed) return;
                _message = "";
            }
            else { StartEngine(); }
            Invalidate();
        }

        void NoteEngineLine(string line)
        {
            if (line.IndexOf("Error", StringComparison.OrdinalIgnoreCase) >= 0 ||
                line.IndexOf("EADDRINUSE", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                _message = line.Trim();
            }
        }

        bool EngineOwned()
        {
            return _proc != null && !_proc.HasExited;
        }

        bool BridgeUp()
        {
            if (EngineOwned()) return true;
            if (_external) return true;
            return _sseUp;
        }

        async void RefreshConnections(bool startup = false)
        {
            if (_scanning || _exit) return;
            _scanning = true;
            bool scanLan = startup || _tick % 5 == 0 || _lanIp == null;
            bool probe = !_starting && !_stopping && _tick % 3 == 0 && !EngineOwned();
            try
            {
                var scan = await Task.Run(() => new {
                    Peers = FindPeers(_port), Lan = scanLan ? FindLanIp() : null,
                    External = probe && Probe()
                });
                if (_exit || IsDisposed) return;
                _peers = scan.Peers;
                if (scanLan) _lanIp = scan.Lan;
                if (EngineOwned()) _external = false;
                else if (probe && !_stopping) _external = scan.External || (_external && _sseUp);
                RefreshStatus();
            }
            finally { _scanning = false; }
        }

        void RefreshStatus()
        {
            if (!Visible || _inTray || WindowState == FormWindowState.Minimized || (_tab != 0 && _tab != 3)) return;
            Color color;
            string signature = String.Join("|", _tab, EngineState(out color), Transport(), FooterText(), _simulator,
                _external, EngineOwned(), _sseUp, _lanIp, _peers.Count, TabletState(out color));
            if (signature == _lastStatus) return;
            _lastStatus = signature;
            Invalidate();
        }

        void OnTick()
        {
            if (_exit) return;
            _tick++;
            if (EngineOwned() && !_checkingLoginRequest && !_signingIn) { Task check = PollResourceLogin(); }
            if (EngineOwned() && _sseUp && !_signingIn && !_autoResuming && DateTime.UtcNow >= _nextAutoResumeAttemptUtc)
            {
                if (_pendingAutoResume != null)
                {
                    GitHubSession toResume = _pendingAutoResume;
                    _pendingAutoResume = null;
                    Task resume = AutoResumeGitHubAsync(toResume);
                }
                else if (_githubSession != null && _githubSession.IsExpired() && _githubSession.CanRefresh())
                {
                    Task resume = AutoResumeGitHubAsync(_githubSession);
                }
            }
            if (_tab == 1 && (_cabinActive || _tick % 15 == 0)) { Task refreshPacks = RefreshCabinPacks(); }
            if (_tab == 2 && (_manualsActive || _tick % 15 == 0)) { Task refreshManuals = RefreshManuals(); }
            // Preload saved account IDs as soon as the local service comes up so opening
            // Settings never races against an empty SimBrief Pilot ID.
            if (!_accountsLoaded && !_accountsLoading && BridgeUp() && (_tab == 3 || _tick % 2 == 1))
            {
                Task loadAccounts = LoadAccounts();
            }
            SyncScale();
            if (Visible && !_inTray && WindowState != FormWindowState.Minimized) RefreshConnections();
            if (_proc != null && _proc.HasExited)
            {
                _proc.Dispose();
                _proc = null;
                if (_message.Length == 0) _message = "bridge exited";
            }
            SyncSimulator();
            SyncFlightRecovery();
            SyncStartupUpdatePrompt();
            // The cycle rolls over every 28 days; re-check now and then so the card
            // notices without a restart.
            if (_tick % 600 == 0 && !_navdataBusy) { Task refresh = RefreshNavdata(); }
            RefreshStatus();
        }

        async Task PollResourceLogin()
        {
            _checkingLoginRequest = true;
            string key = _launcherKey;
            try
            {
                string response = await Task.Run(() => LocalRequest("/api/github/launcher", null, key));
                var status = new JavaScriptSerializer().Deserialize<Dictionary<string, bool>>(response);
                if (!_exit && EngineOwned() && key == _launcherKey && status["requested"]) await ShowResourceLogin();
            }
            catch (Exception) { /* The service may still be starting or stopping. */ }
            finally { _checkingLoginRequest = false; }
        }

        Task SendResourceSession(string key, string action, GitHubSession session = null)
        {
            string payload = session == null
                ? new JavaScriptSerializer().Serialize(new { action })
                : "{\"action\":\"session\",\"session\":" + session.SerializeAccess() + "}";
            return Task.Run(() => LocalRequest("/api/github/launcher", payload, key));
        }

        async Task AutoResumeGitHubAsync(GitHubSession saved)
        {
            if (_autoResuming || _signingIn || _exit || !EngineOwned() || saved == null) return;
            _autoResuming = true;
            _nextAutoResumeAttemptUtc = DateTime.UtcNow.AddSeconds(60);
            string key = _launcherKey;
            try
            {
                GitHubSession refreshed = await GitHubSessionStore.ResumeQuietAsync(_root, _nodeExe, saved);
                if (refreshed == null || _exit || !EngineOwned() || key != _launcherKey) return;
                _githubSession = refreshed;
                await SendResourceSession(key, "session", refreshed);
                if (!_exit)
                {
                    _manualsSignature = "";
                    if (_tab == 1) { Task r1 = RefreshCabinPacks(); }
                    if (_tab == 2) { Task r2 = RefreshManuals(); }
                }
            }
            catch (Exception) { /* Silent background refresh; user can still click Sign in if needed. */ }
            finally { _autoResuming = false; }
        }

        async Task<bool> ShowResourceLogin()
        {
            if (_signingIn || _exit || !EngineOwned()) return false;
            _signingIn = true;
            string key = _launcherKey;
            try
            {
                GitHubSession session;
                using (var login = new GitHubLoginForm(_root, _nodeExe, _githubSession != null && _githubSession.IsExpired()))
                {
                    if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                    Activate();
                    session = login.ShowDialog(this) == DialogResult.OK ? login.Session : null;
                }
                if (_exit || !EngineOwned() || key != _launcherKey) return false;
                await SendResourceSession(key, session == null ? "cancel" : "session", session);
                if (session == null) return false;
                _githubSession = session;
                return true;
            }
            catch (Exception ex)
            {
                if (!_exit) MessageBox.Show(this, ex.Message, "GitHub sign-in");
                return false;
            }
            finally { _signingIn = false; }
        }

        async Task SignOut()
        {
            try { GitHubSessionStore.Forget(_root); }
            catch
            {
                MessageBox.Show(this, "Could not remove the saved GitHub sign-in.", "AkiEFB");
                return;
            }
            _githubSession = null;
            _pendingAutoResume = null;
            try { if (EngineOwned()) await SendResourceSession(_launcherKey, "logout"); }
            catch (Exception ex) { if (!_exit) MessageBox.Show(this, ex.Message, "GitHub sign-out"); }
            if (!_exit)
            {
                _manualsSignature = "";
                ApplyCabinCatalog(new CabinPackCatalog { httpStatus = 401, needsSignIn = true });
                ApplyManualsCatalog(new ManualsCatalogResponse { httpStatus = 401, needsSignIn = true });
            }
        }

        // ---------------------------------------------------------------- telemetry stream

        void SseLoop()
        {
            int retry = 2;
            while (!_exit)
            {
                HttpWebResponse res = null;
                try
                {
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(_base + "/api/xplane/events");
                    req.Method = "GET";
                    req.Accept = "text/event-stream";
                    req.Timeout = 4000;
                    req.ReadWriteTimeout = 60000;
                    req.KeepAlive = true;
                    req.Proxy = null;
                    res = (HttpWebResponse)req.GetResponse();
                    using (StreamReader sr = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                    {
                        _sseUp = true;
                        retry = 15;
                        string data = null;
                        string line;
                        while (!_exit && (line = sr.ReadLine()) != null)
                        {
                            if (line.Length == 0)
                            {
                                if (data != null) { Apply(data); data = null; }
                            }
                            else if (line.StartsWith("data:", StringComparison.Ordinal))
                            {
                                data = line.Substring(5).Trim();
                            }
                        }
                    }
                }
                catch (Exception) { }
                finally
                {
                    _sseUp = false;
                    if (res != null) { try { res.Close(); } catch (Exception) { } }
                }
                for (int i = 0; i < retry && !_exit; i++) Thread.Sleep(100);
                retry = Math.Min(15, retry * 2);
            }
        }

        void Apply(string json)
        {
            FlightRecoveryInfo recovery = FlightRecoveryInfo.FromSseJson(json);
            string connection = ReadString(json, "connection"), transport = ReadString(json, "transport");
            string error = ReadError(json), simulator = ReadString(json, "simulator");
            bool changed;
            lock (_gate)
            {
                changed = _xpConn != connection || _xpTransport != transport || _simulator != simulator || _xpError != error;
                _xpConn = connection;
                _xpTransport = transport;
                _xpError = error;
                _simulator = simulator;
                _pendingRecovery = recovery;
            }
            if (changed && !_exit)
            {
                try { BeginInvoke(new Action(RefreshStatus)); }
                catch (InvalidOperationException) { /* Window already closed. */ }
            }
        }

        void SyncFlightRecovery()
        {
            FlightRecoveryInfo pending;
            lock (_gate) pending = _pendingRecovery;
            if (pending == null)
            {
                _promptedRecoveryId = null;
                if (_recoveryDialog != null && !_recoveryDialog.IsDisposed)
                {
                    _recoveryDialog.Close();
                    _recoveryDialog = null;
                }
                return;
            }
            if (_updateDialogOpen || _recoveryDialog != null || pending.Id == _promptedRecoveryId
                || !Visible || !Enabled || _inTray || WindowState == FormWindowState.Minimized) return;
            _promptedRecoveryId = pending.Id;
            var dialog = new FlightRecoveryForm(_base, pending, _night, delegate(string msg)
            {
                if (!IsDisposed)
                {
                    if (!String.IsNullOrEmpty(msg)) _message = msg;
                    Invalidate();
                }
            });
            dialog.FormClosed += delegate { _recoveryDialog = null; };
            _recoveryDialog = dialog;
            dialog.Show(this);
        }

        bool SimulatorSelectable()
        {
            return _sseUp && _simulator != null && !_changingSimulator;
        }

        int SimulatorIndex()
        {
            return _simulator == "msfs2024" ? 1 : 0;
        }

        void SyncSimulator()
        {
            // The dropdown mirrors the service; nothing to copy back while a change is running.
        }

        async Task SelectSimulator(int index)
        {
            string name = index == 1 ? "msfs2024" : "xplane";
            if (name == _simulator) return;
            _changingSimulator = true;
            _message = "";
            Invalidate();
            try
            {
                string state = await Task.Run(() => {
                    var req = (HttpWebRequest)WebRequest.Create(_base + "/api/xplane/source");
                    req.Method = "POST";
                    req.Proxy = null;
                    req.ContentType = "application/json";
                    req.Timeout = req.ReadWriteTimeout = 4000;
                    byte[] body = Encoding.UTF8.GetBytes("{\"simulator\":\"" + name + "\"}");
                    req.ContentLength = body.Length;
                    using (Stream stream = req.GetRequestStream()) stream.Write(body, 0, body.Length);
                    using (WebResponse response = req.GetResponse())
                    using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                        return reader.ReadToEnd();
                });
                Apply(state);
            }
            catch (Exception ex) { _message = "Could not change simulator · " + ex.Message; }
            finally
            {
                _changingSimulator = false;
                if (!IsDisposed) { SyncSimulator(); Invalidate(); }
            }
        }

        static string ReadString(string json, string key)
        {
            Match m = Regex.Match(json, "\"" + key + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
            return m.Success ? m.Groups[1].Value : null;
        }

        static string ReadError(string json)
        {
            Match m = Regex.Match(json, "\"error\"\\s*:\\s*(null|\"((?:[^\"\\\\]|\\\\.)*)\")");
            if (!m.Success || m.Groups[2].Length == 0) return null;
            return m.Groups[2].Value;
        }

        // ---------------------------------------------------------------- environment

        static int ResolvePort()
        {
            int p;
            if (int.TryParse(Environment.GetEnvironmentVariable("PORT"), out p) && p > 0 && p < 65536) return p;
            return 4173;
        }

        internal static string FindRoot()
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            for (int i = 0; i < 8 && !String.IsNullOrEmpty(dir); i++)
            {
                if (File.Exists(Path.Combine(dir, "scripts", "server.mjs"))) return dir.TrimEnd('\\');
                DirectoryInfo parent = Directory.GetParent(dir);
                if (parent == null) break;
                dir = parent.FullName;
            }
            return Directory.GetCurrentDirectory();
        }

        internal static string ResolveNode()
        {
            // 1. explicit override
            string env = Environment.GetEnvironmentVariable("AKIEFB_NODE");
            if (!String.IsNullOrEmpty(env) && File.Exists(env)) return env;

            // 2. portable runtime shipped next to the executable
            string portable = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "runtime", "node.exe");
            if (File.Exists(portable)) return portable;

            // 3. registry installation record
            foreach (string key in new string[] { @"SOFTWARE\Node.js", @"SOFTWARE\WOW6432Node\Node.js" })
            {
                try
                {
                    using (Microsoft.Win32.RegistryKey rk = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(key))
                    {
                        if (rk == null) continue;
                        object value = rk.GetValue("InstallPath");
                        if (!(value is string)) continue;
                        string candidate = Path.Combine((string)value, "node.exe");
                        if (File.Exists(candidate)) return candidate;
                    }
                }
                catch (Exception) { }
            }

            // 4. well-known install locations
            List<string> candidates = new List<string>();
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string appdata = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            if (pf.Length > 0) candidates.Add(Path.Combine(pf, "nodejs", "node.exe"));
            if (pf86.Length > 0) candidates.Add(Path.Combine(pf86, "nodejs", "node.exe"));
            if (local.Length > 0)
            {
                candidates.Add(Path.Combine(local, "Programs", "nodejs", "node.exe"));
                candidates.Add(Path.Combine(local, "Microsoft", "WinGet", "Links", "node.exe"));
                candidates.Add(Path.Combine(local, "Volta", "bin", "node.exe"));
            }
            if (appdata.Length > 0) candidates.Add(Path.Combine(appdata, "nvm", "node.exe"));
            candidates.Add(Path.Combine(Environment.GetEnvironmentVariable("ProgramData") ?? "", "chocolatey", "bin", "node.exe"));
            foreach (string c in candidates) { if (c.Length > 0 && File.Exists(c)) return c; }

            // 5. PATH
            string path = Environment.GetEnvironmentVariable("PATH");
            if (path != null)
            {
                foreach (string part in path.Split(';'))
                {
                    if (part.Trim().Length == 0) continue;
                    try
                    {
                        string c = Path.Combine(part.Trim(), "node.exe");
                        if (File.Exists(c)) return c;
                    }
                    catch (Exception) { }
                }
            }
            return null;
        }

        string FindLanIp()
        {
            string best = null;
            int bestScore = -1;
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;

                    IPInterfaceProperties props = ni.GetIPProperties();
                    bool gateway = false;
                    foreach (GatewayIPAddressInformation gw in props.GatewayAddresses)
                    {
                        if (gw.Address != null && gw.Address.AddressFamily == AddressFamily.InterNetwork) { gateway = true; break; }
                    }
                    foreach (UnicastIPAddressInformation ua in props.UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        string ip = ua.Address.ToString();
                        if (ip.StartsWith("169.254.", StringComparison.Ordinal)) continue;
                        if (!IsPrivate(ip)) continue;
                        int score = 0;
                        if (ni.NetworkInterfaceType == NetworkInterfaceType.Wireless80211) score += 4;
                        if (gateway) score += 6;
                        if (ip.StartsWith("192.168.", StringComparison.Ordinal)) score += 3;
                        else if (ip.StartsWith("10.", StringComparison.Ordinal)) score += 1;
                        if (score > bestScore) { bestScore = score; best = ip; }
                    }
                }
            }
            catch (Exception) { }
            return best;
        }

        static bool IsPrivate(string ip)
        {
            if (ip.StartsWith("192.168.", StringComparison.Ordinal)) return true;
            if (ip.StartsWith("10.", StringComparison.Ordinal)) return true;
            if (ip.StartsWith("172.", StringComparison.Ordinal))
            {
                int dot = ip.IndexOf('.', 4);
                if (dot > 4)
                {
                    int second;
                    if (int.TryParse(ip.Substring(4, dot - 4), out second) && second >= 16 && second <= 31) return true;
                }
            }
            return false;
        }

        List<string> FindPeers(int port)
        {
            List<string> list = new List<string>();
            try
            {
                IPGlobalProperties props = IPGlobalProperties.GetIPGlobalProperties();
                foreach (TcpConnectionInformation c in props.GetActiveTcpConnections())
                {
                    if (c.State != TcpState.Established) continue;
                    if (c.LocalEndPoint.Port != port) continue;
                    IPAddress a = c.RemoteEndPoint.Address;
                    if (IPAddress.IsLoopback(a)) continue;
                    string s = a.ToString();
                    if (!list.Contains(s)) list.Add(s);
                }
            }
            catch (Exception) { }
            return list;
        }

        bool Probe()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(_base + "/");
                req.Method = "GET";
                req.Timeout = 700;
                req.Proxy = null;
                req.KeepAlive = false;
                using (HttpWebResponse r = (HttpWebResponse)req.GetResponse())
                {
                    return r.StatusCode == HttpStatusCode.OK;
                }
            }
            catch (Exception) { return false; }
        }

        // ---------------------------------------------------------------- live state

        string EngineState(out Color color)
        {
            if (_starting) { color = Camber; return "Starting"; }
            if (_stopping) { color = Camber; return "Stopping"; }
            string conn;
            lock (_gate) { conn = _xpConn; }

            if (!BridgeUp() && _nodeExe == null)
            {
                color = Cred;
                return "No Node.js";
            }
            if (!EngineOwned() && !_external && !_sseUp)
            {
                color = Cred;
                if (_startedAt != DateTime.MinValue && (DateTime.Now - _startedAt).TotalSeconds < 8)
                {
                    color = Camber;
                    return "Starting";
                }
                return "Offline";
            }
            if (!_sseUp && EngineOwned() && (DateTime.Now - _startedAt).TotalSeconds < 8)
            {
                color = Camber;
                return "Starting";
            }
            if (!_sseUp)
            {
                color = Camber;
                return "Linking";
            }
            if (conn == "connected") { color = Cgreen; return "Connected"; }
            if (conn == "connecting") { color = Camber; return "Connecting"; }
            if (conn == "error") { color = Cred; return "Error"; }
            if (conn == "idle") { color = Cmuted; return "Idle"; }
            color = Cmuted;
            return "\u2014";
        }

        string Transport()
        {
            lock (_gate) { return _xpTransport; }
        }

        string TabletState(out Color color)
        {
            if (!BridgeUp()) { color = Cdimmer; return "\u2014"; }
            if (_peers.Count == 0) { color = Cmuted; return "Waiting"; }
            color = Cgreen;
            return _peers[0];
        }

        string TabletChip()
        {
            if (_peers.Count < 2) return null;
            return _peers.Count + " devices";
        }

        string UrlText()
        {
            if (_lanIp == null) return "\u2014";
            return "http://" + _lanIp + ":" + _port;
        }

        string FooterText()
        {
            if (_message.Length > 0) return _message;
            lock (_gate) { if (_xpConn == "error" && _xpError != null) return _xpError; }
            return null;
        }

        // ---------------------------------------------------------------- animation

        const int MinAnimMs = 170;
        const int CloseAnimMs = 150;
        const int RestoreAnimMs = 190;
        const int MaxAnimMs = 190;

        static float EaseInOut(double t)
        {
            if (t <= 0) return 0f;
            if (t >= 1) return 1f;
            return (float)(t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2);
        }

        void StartAnim()
        {
            if (_animTimer == null)
            {
                _animTimer = new System.Windows.Forms.Timer();
                _animTimer.Interval = 15;
                _animTimer.Tick += delegate { AnimTick(); };
            }
            if (!_animTimer.Enabled) _animTimer.Start();
        }

        void AnimTick()
        {
            bool busy = false;
            for (int i = 1; i < _hot.Length; i++)
            {
                float target = _hover == i ? 1f : 0f;
                if (Math.Abs(_hot[i] - target) > 0.02f)
                {
                    _hot[i] += (target - _hot[i]) * 0.4f;
                    busy = true;
                }
                else if (_hot[i] != target)
                {
                    _hot[i] = target;
                    busy = true;
                }
            }
            // Switch and dropdown transitions run on the same easing clock.
            busy |= EaseValue(ref _toggle, _night ? 1f : 0f, 0.28f);
            busy |= EaseValue(ref _trayToggle, _minimizeToTray ? 1f : 0f, 0.28f);
            foreach (StartupRow row in _startupRows)
                busy |= EaseValue(ref row.Toggle, row.Enabled ? 1f : 0f, 0.28f);
            busy |= EaseValue(ref _drop, _dropOpen ? 1f : 0f, 0.34f);
            busy |= EaseValue(ref _scroll, _scrollTarget, 0.3f);
            if (_animMode != 0)
            {
                StepWindowAnim();
                busy = true;
            }
            Invalidate();
            if (!busy && _animTimer != null) _animTimer.Stop();
        }

        static bool EaseValue(ref float value, float target, float step)
        {
            if (Math.Abs(value - target) <= 0.005f)
            {
                if (value == target) return false;
                value = target;
                return true;
            }
            value += (target - value) * step;
            return true;
        }

        void StepWindowAnim()
        {
            double ms = (DateTime.Now - _animStart).TotalMilliseconds;
            if (_animMode == 1)
            {
                float e = EaseInOut(ms / MinAnimMs);
                Opacity = Math.Max(0.04, 1.0 - e);
                _animScale = 1f - 0.05f * e;
                if (ms >= MinAnimMs) { _animMode = 0; FinishMinimize(); }
            }
            else if (_animMode == 2)
            {
                float e = EaseInOut(ms / CloseAnimMs);
                Opacity = Math.Max(0.04, 1.0 - e);
                _animScale = 1f - 0.05f * e;
                if (ms >= CloseAnimMs) { _animMode = 0; _allowClose = true; Close(); }
            }
            else if (_animMode == 3)
            {
                float e = EaseInOut(ms / RestoreAnimMs);
                Opacity = Math.Max(0.04, e);
                _animScale = 1f - 0.05f * (1f - e);
                if (ms >= RestoreAnimMs)
                {
                    _animMode = 0;
                    Opacity = 1.0;
                    _animScale = 1f;
                    Invalidate();
                }
            }
            else if (_animMode == 4)
            {
                float e = EaseInOut(ms / MinAnimMs);
                Opacity = Math.Max(0.04, 1.0 - e);
                _animScale = 1f - 0.05f * e;
                if (ms >= MinAnimMs) { _animMode = 0; FinishHideToTray(); }
            }
        }

        void BeginMinimize()
        {
            if (_animMode != 0) return;
            _animMode = 1;
            _animStart = DateTime.Now;
            StartAnim();
        }

        void FinishMinimize()
        {
            _fadedOut = true;
            WindowState = FormWindowState.Minimized;
        }

        void BeginHideToTray()
        {
            if (_animMode == 2 || _animMode == 4 || _inTray) return;
            _animMode = 4;
            _animStart = DateTime.Now;
            StartAnim();
        }

        void FinishHideToTray()
        {
            _inTray = true;
            _fadedOut = true;
            if (_tray != null) _tray.Visible = true;
            ShowInTaskbar = false;
            Hide();
        }

        void RestoreFromTray()
        {
            if (IsDisposed) return;
            _startHidden = false;
            if (!_inTray && Visible)
            {
                Activate();
                BringToFront();
                SetForegroundWindow(Handle);
                return;
            }
            _inTray = false;
            if (_tray != null)
            {
                _tray.Text = "AkiEFB Bridge";
                _tray.Visible = false;
            }
            ShowInTaskbar = true;
            _fadedOut = false;
            _animMode = 0;
            Opacity = 0.04;
            _animScale = 0.95f;
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            BringToFront();
            SetForegroundWindow(Handle);
            BeginRestore();
        }

        void BringToFrontFromAnywhere()
        {
            if (IsDisposed) return;
            if (_inTray || !Visible)
            {
                RestoreFromTray();
                return;
            }
            if (WindowState == FormWindowState.Minimized)
            {
                WindowState = FormWindowState.Normal;
            }
            if (_fadedOut || Opacity < 0.99)
            {
                _animMode = 0;
                BeginRestore();
            }
            Activate();
            BringToFront();
            SetForegroundWindow(Handle);
        }

        void BeginRestore()
        {
            if (_animMode != 0) return;
            _fadedOut = false;
            _animMode = 3;
            _animStart = DateTime.Now;
            StartAnim();
        }

        void BeginClose()
        {
            if (_animMode == 2) return;
            _animMode = 2;
            _animStart = DateTime.Now;
            StartAnim();
        }

        protected override void OnSizeChanged(EventArgs e)
        {
            base.OnSizeChanged(e);
            if (_fadedOut && WindowState == FormWindowState.Normal) BeginRestore();
        }

        static Color Mix(Color a, Color b, float t)
        {
            if (t <= 0f) return a;
            if (t >= 1f) return b;
            return Color.FromArgb(
                (int)Math.Round(a.R + (b.R - a.R) * t),
                (int)Math.Round(a.G + (b.G - a.G) * t),
                (int)Math.Round(a.B + (b.B - a.B) * t));
        }

        // ---------------------------------------------------------------- scale + painting

        void SyncScale()
        {
            float s = DeviceDpi / 96f;
            if (Math.Abs(s - _s) < 0.01f) return;
            _s = s;
            ApplyScale();
        }

        void ApplyScale()
        {
            ClientSize = new Size((int)Math.Round(W * _s), (int)Math.Round(H * _s));
            LayoutCabinPanel();
            LayoutManualsPanel();
            using (GraphicsPath p = Round(new Rectangle(0, 0, ClientSize.Width, ClientSize.Height), (int)Math.Round(Radius * _s)))
            {
                Region old = Region;
                Region = new Region(p);
                if (old != null) old.Dispose();
            }
        }

        Rectangle ScaleBounds(int x, int y, int width, int height)
        {
            return new Rectangle((int)Math.Round(x * _s), (int)Math.Round(y * _s),
                (int)Math.Round(width * _s), (int)Math.Round(height * _s));
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            float s = DeviceDpi / 96f;
            if (Math.Abs(s - _s) > 0.01f) { _s = s; ApplyScale(); }
        }

        void LoadFonts()
        {
            string family = PickFamily("Microsoft YaHei UI", PickFamily("Microsoft YaHei", "Segoe UI"));

            _fTitle = new Font(family, 15f, FontStyle.Bold, GraphicsUnit.Pixel);
            _fTag = new Font(family, 10f, FontStyle.Regular, GraphicsUnit.Pixel);
            _fLabel = new Font(family, 10f, FontStyle.Regular, GraphicsUnit.Pixel);
            _fValue = new Font(family, 19f, FontStyle.Bold, GraphicsUnit.Pixel);
            _fUrl = new Font(family, 16f, FontStyle.Bold, GraphicsUnit.Pixel);
            _fChip = new Font(family, 10f, FontStyle.Regular, GraphicsUnit.Pixel);
            _fBtn = new Font(family, 12f, FontStyle.Regular, GraphicsUnit.Pixel);
            _fMsg = new Font(family, 11f, FontStyle.Regular, GraphicsUnit.Pixel);
        }

        static string PickFamily(string wanted, string fallback)
        {
            using (Font probe = new Font(wanted, 12f))
            {
                if (String.Equals(probe.Name, wanted, StringComparison.OrdinalIgnoreCase)) return wanted;
            }
            return fallback;
        }

        internal static GraphicsPath Round(Rectangle r, int radius)
        {
            GraphicsPath p = new GraphicsPath();
            int d = radius * 2;
            if (d > r.Width) d = r.Width;
            if (d > r.Height) d = r.Height;
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        internal static void Fill(Graphics g, Rectangle r, Color fill, Color border, int radius)
        {
            using (GraphicsPath p = Round(r, radius))
            {
                using (SolidBrush b = new SolidBrush(fill)) g.FillPath(b, p);
                if (border.A > 0)
                {
                    using (Pen pen = new Pen(border, 1f)) g.DrawPath(pen, p);
                }
            }
        }

        void DrawText(Graphics g, string s, Font f, Color c, int x, int y)
        {
            if (String.IsNullOrEmpty(s)) return;
            using (SolidBrush b = new SolidBrush(c)) g.DrawString(s, f, b, x, y);
        }

        void TextClipped(Graphics g, string s, Font f, Color c, int x, int y, int width,
            StringTrimming trimming = StringTrimming.EllipsisCharacter)
        {
            if (String.IsNullOrEmpty(s)) return;
            using (StringFormat sf = new StringFormat(StringFormatFlags.NoWrap))
            using (SolidBrush b = new SolidBrush(c))
            {
                sf.Trimming = trimming;
                g.DrawString(s, f, b, new RectangleF(x, y, width, f.Height + 6), sf);
            }
        }

        // Breaks a message on spaces so long copy still fits the card.
        void TextWrapped(Graphics g, string s, Font f, Color c, int x, int y, int width, int lineHeight, int maxLines)
        {
            if (String.IsNullOrEmpty(s)) return;
            List<string> lines = new List<string>();
            string current = "";
            foreach (string word in s.Split(' '))
            {
                string candidate = current.Length == 0 ? word : current + " " + word;
                if (current.Length > 0 && g.MeasureString(candidate, f).Width > width)
                {
                    lines.Add(current);
                    current = word;
                }
                else
                {
                    current = candidate;
                }
            }
            if (current.Length > 0) lines.Add(current);
            using (SolidBrush b = new SolidBrush(c))
            {
                for (int i = 0; i < lines.Count && i < maxLines; i++)
                {
                    string line = lines[i];
                    if (i == maxLines - 1 && lines.Count > maxLines) line += "…";
                    g.DrawString(line, f, b, x, y + i * lineHeight);
                }
            }
        }

        // Monoline symbols share a tile and semantic tone across the status cards.
        void StatusIcon(Graphics g, Rectangle card, Color tone, int kind)
        {
            int x = card.X + 18, y = card.Y + (card.Height - 40) / 2;
            Fill(g, new Rectangle(x, y, 40, 40), Mix(Ccard, tone, _night ? .16f : .09f), Color.Transparent, 12);
            GraphicsState state = g.Save();
            g.TranslateTransform(x + 20, y + 20);
            using (Pen p = new Pen(tone, 1.65f) { LineJoin = LineJoin.Round, StartCap = LineCap.Round, EndCap = LineCap.Round })
            {
                if (kind == 0)
                {
                    g.RotateTransform(35);
                    g.DrawPolygon(p, new Point[] { new Point(0,-11),new Point(2,-8),new Point(2,-3),new Point(10,3),
                        new Point(10,5),new Point(2,2),new Point(1,7),new Point(4,10),new Point(-4,10),
                        new Point(-1,7),new Point(-2,2),new Point(-10,5),new Point(-10,3),new Point(-2,-3),new Point(-2,-8) });
                }
                else if (kind == 1)
                {
                    using (var edge = Round(new Rectangle(-8,-10,16,20), 3)) g.DrawPath(p, edge);
                    g.DrawLine(p, -2, 7, 2, 7);
                }
                else
                {
                    g.RotateTransform(-45);
                    using (var left = Round(new Rectangle(-12,-5,14,10), 5))
                    using (var right = Round(new Rectangle(-2,-5,14,10), 5))
                    {
                        g.DrawPath(p, left);
                        g.DrawPath(p, right);
                    }
                }
            }
            g.Restore(state);
        }

        int ChipWidth(Graphics g, string text)
        {
            return (int)Math.Ceiling(g.MeasureString(text, _fChip).Width) + 20;
        }

        void Chip(Graphics g, Rectangle card, string text, Color textColor, int centerY)
        {
            if (String.IsNullOrEmpty(text)) return;
            int w = ChipWidth(g, text);
            Rectangle r = new Rectangle(card.Right - 20 - w, centerY - 10, w, 20);
            Fill(g, r, Cchip, Cline, 10);
            using (StringFormat sf = new StringFormat())
            using (SolidBrush b = new SolidBrush(textColor))
            {
                sf.Alignment = StringAlignment.Center;
                sf.LineAlignment = StringAlignment.Center;
                g.DrawString(text, _fChip, b, r, sf);
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;

            float scale = _s * _animScale;
            if (Math.Abs(scale - 1f) > 0.001f)
            {
                g.TranslateTransform(ClientSize.Width / 2f, ClientSize.Height / 2f);
                g.ScaleTransform(scale, scale);
                g.TranslateTransform(-W / 2f, -H / 2f);
            }

            using (SolidBrush b = new SolidBrush(Cbg)) g.FillRectangle(b, 0, 0, W, H);
            using (GraphicsPath outline = Round(new Rectangle(0, 0, W - 1, H - 1), Radius))
            using (Pen pen = new Pen(Cborder, 1f))
            {
                g.DrawPath(pen, outline);
            }

            // title bar
            const int Mark = 24, TitleX = Pad + Mark + 10;
            DrawMark(g, new Rectangle(Pad, 13, Mark, Mark));
            DrawText(g, "AkiEFB", _fTitle, Cstrong, TitleX, 14);
            int titleWidth = (int)Math.Ceiling(g.MeasureString("AkiEFB", _fTitle).Width);
            DrawText(g, "BRIDGE", _fTag, Cdimmer, TitleX + titleWidth + 16, 17);
            DrawGlyph(g, new Rectangle(W - 76, 12, 24, 24), false);
            DrawGlyph(g, new Rectangle(W - 48, 12, 24, 24), true);

            DrawTabs(g);
            if (_tab == 1 || _tab == 2) return;
            // Content scrolls under the tab strip, so clip it there and shift by the
            // same offset the hit testing applies.
            g.SetClip(new Rectangle(0, ContentTop, W, H - ContentTop));
            g.TranslateTransform(0, TabOffset - _scroll);

            if (_tab == 4) DrawAbout(g);
            else if (_tab == 3) DrawSettings(g);
            else DrawStatus(g);

            // The dropdown is an overlay, so it paints outside the content clip.
            if (_drop > 0.02f)
            {
                g.ResetClip();
                DrawDropdown(g);
            }
            DrawScrollBar(g);
        }

        void DrawTabs(Graphics g)
        {
            Fill(g, new Rectangle(Pad, 44, W - 2 * Pad, 32), Mix(Cline, Cbg, .45f), Color.Transparent, 11);
            for (int i = 0; i < TabNames.Length; i++)
            {
                Rectangle r = TabRect(i);
                bool active = i == _tab;
                float hot = _hot[TabBase + i];
                if (active || hot > 0)
                    Fill(g, r, active ? CcardLit : Mix(Mix(Cline, Cbg, .45f), Ccard, hot), active ? Cborder : Color.Transparent, 8);
                Color text = active ? Caccent : Mix(Cmuted, Ctext, hot);
                using (StringFormat sf = new StringFormat())
                using (SolidBrush b = new SolidBrush(text))
                {
                    sf.Alignment = StringAlignment.Center;
                    sf.LineAlignment = StringAlignment.Center;
                    g.DrawString(TabNames[i], _fBtn, b, r, sf);
                }
            }
        }

        static readonly int[] TabWidths = { 68, 100, 82, 78, 70 };
        const int TabBase = 20;

        Rectangle TabRect(int index)
        {
            int x = Pad + 3;
            for (int i = 0; i < index; i++) x += TabWidths[i];
            return new Rectangle(x, 47, TabWidths[index], 26);
        }

        // ---------------------------------------------------------------- status page

        // The navdata notice pushes every card down, so the paint and the hit test
        // read one set of rectangles.
        struct StatusLayout
        {
            public bool Notice;
            public Rectangle NoticeCard;
            public Rectangle Engine;
            public Rectangle Tablet;
            public Rectangle Address;
            public Rectangle Primary;
            public Rectangle Secondary;
            public Rectangle SignOut;
            public Rectangle Updates;
            public int Height;
        }

        // Red when navdata is missing/invalid, amber when expired or status is unavailable.
        // A valid current cycle ("ok" or "expiring" before rollover) shows no warning banner.
        NavdataNoticeContent NavdataNotice()
        {
            return _navdata == null ? null : _navdata.Notice();
        }

        StatusLayout StatusRects()
        {
            StatusLayout l = new StatusLayout();
            int y = 62;
            l.Notice = NavdataNotice() != null;
            if (l.Notice)
            {
                l.NoticeCard = new Rectangle(Pad, y, W - Pad * 2, 84);
                y = l.NoticeCard.Bottom + 12;
            }
            l.Engine = new Rectangle(Pad, y, W - Pad * 2, 92);
            l.Tablet = new Rectangle(Pad, l.Engine.Bottom + 12, W - Pad * 2, 92);
            l.Address = new Rectangle(Pad, l.Tablet.Bottom + 12, W - Pad * 2, 78);
            l.Primary = new Rectangle(Pad, l.Address.Bottom + 12, 196, 42);
            l.Secondary = new Rectangle(W - Pad - 196, l.Primary.Y, 196, 42);
            l.SignOut = new Rectangle(Pad, l.Primary.Bottom + 10, 196, 32);
            l.Updates = new Rectangle(l.Secondary.X, l.SignOut.Y, 196, 32);
            l.Height = l.Updates.Bottom + 24;
            return l;
        }

        void DrawNavdataNotice(Graphics g, Rectangle card, NavdataNoticeContent notice)
        {
            if (notice == null) return;
            Color tone = notice.IsError ? Cred : Camber;
            float hot = _hot[13];
            Fill(g, card, Mix(Ccard, CcardLit, hot), Mix(Cline, tone, 0.4f), CardRadius);
            DrawText(g, notice.Title, _fLabel, tone, card.X + 20, card.Y + 12);
            TextWrapped(g, notice.Body, _fMsg, Ctext, card.X + 20, card.Y + 32, card.Width - 40, 15, 2);
            TextClipped(g, notice.Footer, _fMsg, Cmuted, card.X + 20, card.Y + 64, card.Width - 40);
        }

        void DrawStatus(Graphics g)
        {
            StatusLayout l = StatusRects();
            if (l.Notice) DrawNavdataNotice(g, l.NoticeCard, NavdataNotice());

            // engine card
            Rectangle engine = l.Engine;
            Color engColor;
            string engState = EngineState(out engColor);
            Fill(g, engine, Ccard, Cline, CardRadius);
            StatusIcon(g, engine, engColor, 0);
            string engDetail = engState == "Connected" ? null : FooterText();
            int top = engine.Y + (String.IsNullOrEmpty(engDetail) ? 24 : 14);
            DrawText(g, "SIMULATOR", _fLabel, Cmuted, engine.X + 72, top);
            DrawText(g, engState, _fValue, engColor, engine.X + 72, top + 15);
            if (engState == "Connected")
            {
                string tr = Transport();
                if (!String.IsNullOrEmpty(tr)) Chip(g, engine, tr, Cmuted, engine.Y + 46);
            }
            if (!String.IsNullOrEmpty(engDetail))
            {
                TextClipped(g, engDetail, _fMsg, Camber, engine.X + 72, engine.Y + 60, engine.Width - 88);
            }

            // tablet card
            Rectangle tablet = l.Tablet;
            Color tabColor;
            string tabState = TabletState(out tabColor);
            Fill(g, tablet, Ccard, Cline, CardRadius);
            StatusIcon(g, tablet, _peers.Count == 0 ? Caccent : tabColor, 1);
            top = tablet.Y + (_peers.Count == 0 && _lanIp != null ? 14 : 24);
            DrawText(g, "TABLET", _fLabel, Cmuted, tablet.X + 72, top);
            TextClipped(g, tabState, _fValue, _peers.Count == 0 ? Cstrong : tabColor, tablet.X + 72, top + 15, 220);
            Chip(g, tablet, TabletChip(), Cmuted, tablet.Y + 46);
            // Nothing paired yet: the address is only useful on another device, so offer it as a
            // code that device can scan instead of asking the pilot to retype an IP.
            if (_peers.Count == 0) DrawPairing(g, tablet);

            // address card
            Rectangle addr = l.Address;
            float addrHot = _hot[3];
            Fill(g, addr, Mix(Ccard, CcardLit, addrHot), Cline, CardRadius);
            StatusIcon(g, addr, Caccent, 2);
            DrawText(g, "EFB ADDRESS", _fLabel, Cmuted, addr.X + 72, addr.Y + 19);
            TextClipped(g, UrlText(), _fUrl, Ctext, addr.X + 72, addr.Y + 35, addr.Width - 154);
            Rectangle copy = new Rectangle(addr.Right - 74, addr.Y + 27, 56, 24);
            Fill(g, copy, Mix(Cchip, CcardLit, addrHot), Mix(Cline, Color.FromArgb(203, 213, 226), addrHot), 12);
            using (StringFormat sf = new StringFormat())
            using (SolidBrush b = new SolidBrush(Mix(Cmuted, Ctext, addrHot)))
            {
                sf.Alignment = StringAlignment.Center;
                sf.LineAlignment = StringAlignment.Center;
                g.DrawString("COPY", _fChip, b, copy, sf);
            }

            // buttons
            bool ready = !_starting && !_stopping;
            bool canToggle = ready && !_external && _nodeExe != null;
            string primary = _starting ? "Starting…" : _stopping ? "Stopping…" : _external ? "External"
                : _nodeExe == null ? "Unavailable"
                : EngineOwned() ? "Stop" : "Start";
            Button(g, l.Primary, primary, canToggle, _hot[4], primary == "Start");
            Button(g, l.Secondary, "Open EFB", ready, _hot[5], BridgeUp(), true);
            Button(g, l.SignOut, "Sign out", true, _hot[15], false);
            Button(g, l.Updates, "Check for updates", ready, _hot[6], false);
        }

        // The pairing code shown on the tablet card until a device connects. White plate because a
        // code has to keep its contrast whatever the launcher palette is, with the standard's
        // four-module quiet zone inside the plate.
        void DrawPairing(Graphics g, Rectangle card)
        {
            string url = UrlText();
            if (_lanIp == null || url == "\u2014") return;
            try
            {
                if (_pairingUrl != url)
                {
                    _pairingMatrix = QrCode.Matrix(url);
                    _pairingUrl = url;
                }
            }
            catch (ArgumentException) { return; }   // longer address than the encoder carries
            bool[,] matrix = _pairingMatrix;
            int n = matrix.GetLength(0);
            const int Quiet = 4;
            int module = Math.Max(2, 76 / (n + Quiet * 2));
            int size = module * (n + Quiet * 2);
            Rectangle plate = new Rectangle(card.Right - 18 - size, card.Y + (card.Height - size) / 2, size, size);
            Fill(g, plate, Color.White, Cline, 6);
            using (SolidBrush dark = new SolidBrush(Color.FromArgb(18, 22, 27)))
            {
                for (int r = 0; r < n; r++)
                {
                    for (int c = 0; c < n; c++)
                    {
                        if (!matrix[r, c]) continue;
                        g.FillRectangle(dark, plate.X + (Quiet + c) * module, plate.Y + (Quiet + r) * module, module, module);
                    }
                }
            }
            TextClipped(g, "Scan to open on your tablet", _fMsg, Cmuted, card.X + 72, card.Y + 60, plate.X - card.X - 80);
        }

        // ---------------------------------------------------------------- simulator auto-start
        sealed class StartupRow
        {
            public string Name, Detail, Error;
            public bool Enabled, Repair;
            public float Toggle;
            public Action<bool> SetEnabled;
        }

        void RefreshAutoStart()
        {
            string exe = Application.ExecutablePath;
            var rows = new List<StartupRow>();
            foreach (MsfsInstallation install in MsfsAutoStart.Detect(exe))
            {
                bool bad = install.State == MsfsEntryState.Malformed;
                bool registered = !bad && install.State != MsfsEntryState.Disabled;
                bool moved = install.State == MsfsEntryState.StalePath;
                bool repair = install.State == MsfsEntryState.NeedsRepair;
                var row = new StartupRow {
                    Name = install.DisplayName,
                    Enabled = registered,
                    Error = bad ? "Invalid exe.xml. Check it before enabling." : install.LaunchBlock,
                    Repair = (moved || repair) && install.LaunchBlock == null,
                    Detail = moved ? "Bridge folder changed" : repair ? "Update launch entry" :
                        registered ? "Starts in the Windows tray" : "Off",
                };
                if (!bad && (registered || install.LaunchBlock == null))
                    row.SetEnabled = delegate(bool enable) {
                        if (enable) MsfsAutoStart.Enable(install, exe);
                        else MsfsAutoStart.Disable(install, exe);
                    };
                rows.Add(row);
            }
            if (rows.Count == 0)
                rows.Add(new StartupRow { Name = "MSFS 2020 / 2024", Detail = "Run MSFS once, then reopen Settings." });

            List<XPlaneInstallation> planes = XPlaneAutoStart.Detect(exe, _root);
            foreach (XPlaneInstallation install in planes)
            {
                var row = new StartupRow {
                    Name = "X-Plane 12",
                    Enabled = install.State == XPlaneEntryState.Enabled || install.State == XPlaneEntryState.Repair,
                    Repair = install.State == XPlaneEntryState.Repair,
                    Error = install.Error,
                    Detail = (install.State == XPlaneEntryState.Repair ? "Repair plug-in" :
                        install.State == XPlaneEntryState.Enabled ? "Plug-in on" : "Install plug-in") + " · " + install.Root,
                };
                if (install.Error == null)
                    row.SetEnabled = enable => XPlaneAutoStart.SetEnabled(install, exe, enable);
                rows.Add(row);
            }
            if (planes.Count == 0)
                rows.Add(new StartupRow { Name = "X-Plane 12", Detail = "Select X-Plane.exe to add an installation." });

            for (int i = 0; i < rows.Count; i++)
                rows[i].Toggle = i < _startupRows.Count && rows[i].Name == _startupRows[i].Name
                    ? _startupRows[i].Toggle : rows[i].Enabled ? 1f : 0f;
            _startupRows = rows;
            Array.Resize(ref _hot, StartupBase + rows.Count * 2);
            ClampScroll();
            StartAnim();
            Invalidate();
        }

        void FindXPlane()
        {
            using (var dialog = new OpenFileDialog())
            {
                dialog.Title = "Choose X-Plane.exe in your X-Plane 12 folder";
                dialog.Filter = "X-Plane 12 (X-Plane.exe)|X-Plane.exe";
                dialog.RestoreDirectory = true;
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    XPlaneAutoStart.Remember(_root, dialog.FileName);
                    _startupMessage = "";
                    RefreshAutoStart();
                }
                catch (Exception ex) { StartupError(ex); }
            }
        }

        void StartupError(Exception ex)
        {
            _startupMessage = ex.Message;
            _startupError = true;
            ClampScroll();
            Invalidate();
        }

        void ChangeAutoStart(int index, bool repair)
        {
            if (index < 0 || index >= _startupRows.Count) return;
            StartupRow row = _startupRows[index];
            if (row.SetEnabled == null || (repair && !row.Repair)) return;
            bool enable = repair || !row.Enabled;
            try
            {
                row.SetEnabled(enable);
                _startupError = false;
                _startupMessage = enable ? "Bridge will start in the tray with " + row.Name + "." : "Auto-start off for " + row.Name + ".";
            }
            catch (Exception ex) { StartupError(ex); }
            RefreshAutoStart();
        }

        // ---------------------------------------------------------------- settings page

        struct SettingsLayout
        {
            public Rectangle Sim;
            public Rectangle Accounts;
            public Rectangle Navdata;
            public Rectangle Browse;
            public Rectangle Look;
            public Rectangle Window;
            public Rectangle Startup;
            public Rectangle Link;
            public int Height;
        }

        SettingsLayout SettingsRects()
        {
            SettingsLayout l = new SettingsLayout();
            l.Sim = new Rectangle(Pad, 62, W - Pad * 2, 122);
            int height = 46 + _startupRows.Count * 48 + (_startupMessage.Length > 0 ? 28 : 10);
            l.Startup = new Rectangle(Pad, l.Sim.Bottom + 12, W - Pad * 2, height);
            l.Accounts = new Rectangle(Pad, l.Startup.Bottom + 12, W - Pad * 2, 256);
            l.Navdata = new Rectangle(Pad, l.Accounts.Bottom + 12, W - Pad * 2, 128);
            l.Browse = new Rectangle(l.Navdata.X + 20, l.Navdata.Y + 82, 128, 32);
            l.Look = new Rectangle(Pad, l.Navdata.Bottom + 12, W - Pad * 2, 84);
            l.Window = new Rectangle(Pad, l.Look.Bottom + 12, W - Pad * 2, 84);
            l.Link = new Rectangle(Pad, l.Window.Bottom + 12, W - Pad * 2, 96);
            l.Height = l.Link.Bottom + 42;
            return l;
        }

        Rectangle FindXPlaneButton()
        {
            Rectangle card = SettingsRects().Startup;
            return new Rectangle(card.Right - 132, card.Y + 10, 112, 28);
        }

        Rectangle StartupRowRect(int index)
        {
            Rectangle card = SettingsRects().Startup;
            return new Rectangle(card.X + 20, card.Y + 46 + index * 48, card.Width - 40, 44);
        }

        Rectangle StartupRepairRect(int index)
        {
            Rectangle row = StartupRowRect(index);
            return new Rectangle(row.Right - 52 - 8 - 72, row.Y + 8, 72, 26);
        }

        Rectangle AccountField(int index)
        {
            Rectangle card = SettingsRects().Accounts;
            return new Rectangle(card.X + 20, card.Y + 50 + index * 58, card.Width - 40, 34);
        }

        Rectangle AccountCaption(int index)
        {
            Rectangle field = AccountField(index);
            return new Rectangle(field.X, field.Y - 14, field.Width, 14);
        }

        Rectangle SaveAccountsButton()
        {
            Rectangle card = SettingsRects().Accounts;
            return new Rectangle(card.X + 20, card.Y + 210, 88, 28);
        }

        Rectangle SimulatorField()
        {
            Rectangle card = SettingsRects().Sim;
            return new Rectangle(card.X + 20, card.Y + 40, card.Width - 40, 36);
        }

        Rectangle TestButton()
        {
            Rectangle card = SettingsRects().Sim;
            return new Rectangle(card.X + 20, card.Y + 84, 108, 28);
        }

        Rectangle NightRow()
        {
            Rectangle card = SettingsRects().Look;
            return new Rectangle(card.X + 20, card.Y + 34, card.Width - 40, 44);
        }

        Rectangle TrayRow()
        {
            Rectangle card = SettingsRects().Window;
            return new Rectangle(card.X + 20, card.Y + 34, card.Width - 40, 44);
        }

        Rectangle LinkRow()
        {
            Rectangle card = SettingsRects().Link;
            return new Rectangle(card.X + 20, card.Y + 38, card.Width - 40, 36);
        }

        Rectangle DropOption(int index)
        {
            Rectangle field = SimulatorField();
            Rectangle r = new Rectangle(field.X, field.Bottom + 4 + index * 32, field.Width, 32);
            r.Offset(0, DropLift());
            return r;
        }

        // The list slides in, so hit testing has to follow the same offset as the paint.
        int DropLift()
        {
            return (int)Math.Round(-6 * (1 - Math.Min(1f, _drop)));
        }

        void DrawSettings(Graphics g)
        {
            SettingsLayout l = SettingsRects();

            // Simulator card: switch plus a connection test.
            Rectangle simCard = l.Sim;
            Fill(g, simCard, Ccard, Cline, CardRadius);
            DrawText(g, "SIMULATOR", _fLabel, Cmuted, simCard.X + 20, simCard.Y + 16);

            Rectangle field = SimulatorField();
            bool enabled = SimulatorSelectable();
            float fieldHot = enabled ? Math.Max(_hot[7], _drop) : 0f;
            Fill(g, field, enabled ? Mix(Ccard, CcardLit, fieldHot) : Mix(Ccard, Cbg, 0.6f),
                Mix(Cline, CborderHot, fieldHot), 9);
            string current = _changingSimulator ? "Connecting…" : SimulatorIndex() == 1 ? "MSFS 2024" : "X-Plane";
            Color valueColor = enabled ? Ctext : Cdimmer;
            using (StringFormat sf = new StringFormat())
            using (SolidBrush b = new SolidBrush(valueColor))
            {
                sf.LineAlignment = StringAlignment.Center;
                g.DrawString(current, _fBtn, b, new Rectangle(field.X + 12, field.Y, field.Width - 40, field.Height), sf);
            }
            string caret = _drop > 0.5f ? "\u02C4" : "\u02C5";
            using (StringFormat sf = new StringFormat())
            using (SolidBrush b = new SolidBrush(enabled ? Mix(Cmuted, Ctext, fieldHot) : Cdimmer))
            {
                sf.Alignment = StringAlignment.Center;
                sf.LineAlignment = StringAlignment.Center;
                int cx = field.Right - 24;
                g.DrawString(caret, _fChip, b, new Rectangle(cx - 8, field.Y, 16, field.Height), sf);
            }

            Rectangle test = TestButton();
            string testLabel = _testing ? "Testing…" : "Test connection";
            Button(g, test, testLabel, !_testing, _hot[12], false);
            if (_testResult.Length > 0)
            {
                Color tone = _testing ? Cmuted : _testOk ? Cgreen : Cred;
                TextClipped(g, _testResult, _fMsg, tone, test.Right + 10, test.Y + 7, simCard.Right - 20 - test.Right - 10);
            }

            // Accounts card: both IDs are stored by the service, so they are saved
            // together with one explicit action.
            Rectangle accountsCard = l.Accounts;
            Fill(g, accountsCard, Ccard, Cline, CardRadius);
            DrawText(g, "ACCOUNTS", _fLabel, Cmuted, accountsCard.X + 20, accountsCard.Y + 14);
            DrawText(g, "SimBrief Pilot ID", _fMsg, Cmuted, AccountCaption(0).X, AccountCaption(0).Y + 1);
            DrawText(g, "Hoppie ACARS logon code", _fMsg, Cmuted, AccountCaption(1).X, AccountCaption(1).Y + 1);
            DrawText(g, "VATSIM CID", _fMsg, Cmuted, AccountCaption(2).X, AccountCaption(2).Y + 1);
            DrawAccountField(g, 0, _accountPilot, "Numbers from your SimBrief account");
            DrawAccountField(g, 1, _accountAcars, "Enter the code exactly as issued");
            DrawAccountField(g, 2, _accountVatsim, "Numeric CID to filter ownship on VATSIM");
            Rectangle save = SaveAccountsButton();
            Button(g, save, _accountsSaving ? "Saving…" : "Save", !_accountsSaving, _hot[18], true);
            if (_accountsMessage.Length > 0)
            {
                TextClipped(g, _accountsMessage, _fMsg, _accountsOk ? Cgreen : Cred, save.Right + 10, save.Y + 8,
                    accountsCard.Right - 20 - save.Right - 10);
            }

            // Navdata card: loaded package, cycle and the import action.
            DrawNavdataCard(g, l.Navdata, l.Browse);

            // Appearance card
            Rectangle lookCard = l.Look;
            Fill(g, lookCard, Ccard, Cline, CardRadius);
            DrawText(g, "APPEARANCE", _fLabel, Cmuted, lookCard.X + 20, lookCard.Y + 14);
            DrawText(g, "Night mode", _fBtn, Ctext, lookCard.X + 20, lookCard.Y + 44);
            DrawToggle(g, lookCard.X + lookCard.Width - 20 - 52, lookCard.Y + 38, _hot[10], _toggle);

            // Window card
            Rectangle winCard = l.Window;
            Fill(g, winCard, Ccard, Cline, CardRadius);
            DrawText(g, "WINDOW", _fLabel, Cmuted, winCard.X + 20, winCard.Y + 14);
            DrawText(g, "Minimize to tray on close", _fBtn, Ctext, winCard.X + 20, winCard.Y + 44);
            DrawToggle(g, winCard.X + winCard.Width - 20 - 52, winCard.Y + 38, _hot[19], _trayToggle);

            Rectangle startup = l.Startup;
            Fill(g, startup, Ccard, Cline, CardRadius);
            DrawText(g, "BRIDGE AUTO-START", _fLabel, Cmuted, startup.X + 20, startup.Y + 17);
            Button(g, FindXPlaneButton(), "Find X-Plane…", true, _hot[FindXPlaneId], false);
            for (int i = 0; i < _startupRows.Count; i++)
            {
                StartupRow item = _startupRows[i];
                Rectangle row = StartupRowRect(i);
                int id = StartupBase + 2 * i;
                int width = row.Width - (item.SetEnabled == null ? 0 : 62) - (item.Repair ? 84 : 0);
                TextClipped(g, item.Name, _fBtn, Ctext, row.X, row.Y + 4, width);
                Color tone = item.Error != null ? Cred : item.Repair ? Camber : Cmuted;
                TextClipped(g, item.Error ?? item.Detail, _fMsg, tone, row.X, row.Y + 24, width, StringTrimming.EllipsisPath);
                if (item.Repair) Button(g, StartupRepairRect(i), "Repair", true, _hot[id + 1], false);
                if (item.SetEnabled != null) DrawToggle(g, row.Right - 52, row.Y + 8, _hot[id], item.Toggle);
            }
            if (_startupMessage.Length > 0)
                TextClipped(g, _startupMessage, _fMsg, _startupError ? Cred : Cgreen,
                    startup.X + 20, startup.Bottom - 26, startup.Width - 40);

            // Releases card: a filled accent button so the link stands out.
            Rectangle linkCard = l.Link;
            Fill(g, linkCard, Ccard, Cline, CardRadius);
            DrawText(g, "UPDATES", _fLabel, Cmuted, linkCard.X + 20, linkCard.Y + 14);
            Rectangle link = LinkRow();
            float linkHot = _hot[11];
            // Filled with the accent colour so the link reads as an action, not a label.
            Fill(g, link, Mix(Caccent, Ctext, linkHot * 0.16f), Caccent, 9);
            DrawText(g, "GitHub releases", _fBtn, Cbg, link.X + 14, link.Y + 11);
            using (StringFormat sf = new StringFormat())
            using (SolidBrush b = new SolidBrush(Cbg))
            {
                sf.Alignment = StringAlignment.Center;
                sf.LineAlignment = StringAlignment.Center;
                g.DrawString("\u2197", _fChip, b, new Rectangle(link.Right - 34, link.Y, 22, link.Height), sf);
            }

            // Footer: what this build is.
            TextClipped(g, "AkiEFB " + AppVersion() + " · Windows launcher", _fMsg, Cdimmer, Pad, linkCard.Bottom + 16, W - Pad * 2);
        }

        // ---------------------------------------------------------------- accounts

        const int MaxPilotLength = 12;
        const int MaxAcarsLength = 64;
        const int MaxVatsimLength = 10;

        void DrawAccountField(Graphics g, int field, string value, string placeholder)
        {
            Rectangle r = AccountField(field);
            bool focused = _accountFocus == field;
            int hotIndex = field == 0 ? 16 : field == 1 ? 17 : 25;
            float hot = focused ? 0f : _hot[hotIndex];
            Fill(g, r, focused ? CcardLit : Mix(Ccard, CcardLit, hot),
                focused ? Mix(Cline, Caccent, 0.75f) : Mix(Cline, CborderHot, hot), 9);
            int x = r.X + 12;
            float innerWidth = Math.Max(12f, r.Width - 24);
            float totalWidth = FieldTextWidth(g, value);
            float scroll = _accountScroll[field];
            float caretPx = 0f;
            if (focused)
            {
                caretPx = FieldTextWidth(g, value.Substring(0, Math.Min(_accountCaret, value.Length)));
                if (caretPx - scroll > innerWidth - 2f) scroll = caretPx - (innerWidth - 2f);
                if (caretPx - scroll < 0f) scroll = caretPx;
                float maxScroll = Math.Max(0f, totalWidth - innerWidth + 2f);
                scroll = Math.Max(0f, Math.Min(maxScroll, scroll));
                _accountScroll[field] = scroll;
            }
            else
            {
                scroll = 0f;
                _accountScroll[field] = 0f;
            }

            if (value.Length == 0 && !focused)
            {
                TextClipped(g, placeholder, _fMsg, Cdimmer, x, r.Y + 11, r.Width - 24);
                return;
            }

            GraphicsState savedClip = g.Save();
            g.SetClip(new RectangleF(x, r.Y + 4, innerWidth, r.Height - 8), CombineMode.Intersect);
            try
            {
                if (value.Length > 0)
                {
                    using (StringFormat sf = StringFormat.GenericTypographic)
                    using (SolidBrush b = new SolidBrush(Ctext))
                        g.DrawString(value, _fBtn, b, new PointF(x - scroll, r.Y + 9), sf);
                }
                if (focused && _accountCaretOn)
                {
                    using (SolidBrush b = new SolidBrush(Caccent))
                    {
                        float cx = x + caretPx - scroll;
                        g.FillRectangle(b, cx, r.Y + 9, 1.4f, r.Height - 18);
                    }
                }
            }
            finally { g.Restore(savedClip); }
        }

        // The value is drawn with the typographic format, so the caret measures the
        // same advances the paint uses.
        float FieldTextWidth(Graphics g, string text)
        {
            if (text.Length == 0) return 0f;
            using (StringFormat sf = StringFormat.GenericTypographic)
                return g.MeasureString(text, _fBtn, PointF.Empty, sf).Width;
        }

        string AccountValue(int field)
        {
            return field == 0 ? _accountPilot : field == 1 ? _accountAcars : _accountVatsim;
        }

        void SetAccountValue(int field, string value)
        {
            if (field == 0) { _accountPilot = value; _pilotDirty = true; }
            else if (field == 1) { _accountAcars = value; _acarsDirty = true; }
            else { _accountVatsim = value; _vatsimDirty = true; }
            _accountsMessage = "";
        }

        bool InsertAccountText(int field, string text)
        {
            string value = AccountValue(field);
            string accepted = "";
            foreach (char raw in text)
            {
                char c = raw;
                bool digit = c >= '0' && c <= '9';
                bool letter = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
                bool sep = c == '-' || c == '_';
                if (field == 1 ? (digit || letter || sep) : digit) accepted += c;
            }
            int maxLen = field == 0 ? MaxPilotLength : field == 1 ? MaxAcarsLength : MaxVatsimLength;
            int room = maxLen - value.Length;
            if (accepted.Length == 0 || room <= 0) return false;
            if (accepted.Length > room) accepted = accepted.Substring(0, room);
            int caret = Math.Max(0, Math.Min(_accountCaret, value.Length));
            SetAccountValue(field, value.Substring(0, caret) + accepted + value.Substring(caret));
            _accountCaret = caret + accepted.Length;
            _accountCaretOn = true;
            Invalidate();
            return true;
        }

        void BackspaceAccount(int field)
        {
            string value = AccountValue(field);
            int caret = Math.Min(_accountCaret, value.Length);
            if (caret <= 0) return;
            SetAccountValue(field, value.Remove(caret - 1, 1));
            _accountCaret = caret - 1;
            _accountCaretOn = true;
            Invalidate();
        }

        void DeleteAccount(int field)
        {
            string value = AccountValue(field);
            int caret = Math.Min(_accountCaret, value.Length);
            if (caret >= value.Length) return;
            SetAccountValue(field, value.Remove(caret, 1));
            _accountCaretOn = true;
            Invalidate();
        }

        void MoveAccountCaret(int field, int to)
        {
            _accountCaret = Math.Max(0, Math.Min(AccountValue(field).Length, to));
            _accountCaretOn = true;
            Invalidate();
        }

        void PasteAccount(int field)
        {
            string text = null;
            try { if (Clipboard.ContainsText()) text = Clipboard.GetText(); }
            catch (Exception) { /* The clipboard can be held by another process. */ }
            if (text != null) InsertAccountText(field, text);
        }

        // Account for horizontal scrolling so clicks in long Hoppie logon codes land accurately.
        int CaretAt(Graphics g, int field, int x)
        {
            string value = AccountValue(field);
            float target = x - (AccountField(field).X + 12) + _accountScroll[field];
            int best = 0;
            for (int i = 1; i <= value.Length; i++)
            {
                if (FieldTextWidth(g, value.Substring(0, i)) - 1.4f > target) break;
                best = i;
            }
            return best;
        }

        void FocusAccount(int field, Point content, Graphics g)
        {
            _accountFocus = field;
            _accountCaret = CaretAt(g, field, content.X);
            _accountCaretOn = true;
            Invalidate();
        }

        sealed class AccountPayload
        {
            public string simbriefPilotId { get; set; }
            public string hoppieAcarsId { get; set; }
            public string vatsimCid { get; set; }
        }

        sealed class AccountError
        {
            public string error { get; set; }
        }

        // GET reads the stored IDs, POST writes them; the service refuses the write
        // from anything but the loopback interface.
        string AccountRequest(string body)
        {
            var req = (HttpWebRequest)WebRequest.Create(_base + "/api/bridge-settings");
            req.Headers["X-AkiEFB-Accounts"] = "1";
            if (_launcherKey != null) req.Headers["X-AkiEFB-Launcher"] = _launcherKey;
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.Timeout = req.ReadWriteTimeout = 8000;
            try
            {
                if (body != null)
                {
                    byte[] bytes = Encoding.UTF8.GetBytes(body);
                    req.Method = "POST";
                    req.ContentType = "application/json";
                    req.ContentLength = bytes.Length;
                    using (Stream stream = req.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
                }
                using (WebResponse response = req.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                    return reader.ReadToEnd();
            }
            catch (WebException ex)
            {
                if (ex.Response == null) throw new InvalidOperationException("The AkiEFB service is not responding.");
                string error;
                using (WebResponse response = ex.Response)
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    try { error = new JavaScriptSerializer().Deserialize<AccountError>(reader.ReadToEnd()).error; }
                    catch (Exception) { error = null; }
                }
                throw new InvalidOperationException(error ?? "The AkiEFB service could not save the account details.");
            }
        }

        void ApplyAccounts(string json, bool forceAll)
        {
            AccountPayload data = new JavaScriptSerializer().Deserialize<AccountPayload>(json);
            if (forceAll || !_pilotDirty)
                _accountPilot = data == null || data.simbriefPilotId == null ? "" : data.simbriefPilotId;
            if (forceAll || !_acarsDirty)
                _accountAcars = data == null || data.hoppieAcarsId == null ? "" : data.hoppieAcarsId;
            if (forceAll || !_vatsimDirty)
                _accountVatsim = data == null || data.vatsimCid == null ? "" : data.vatsimCid;
            if (forceAll) _accountCaret = 0;
        }

        async Task LoadAccounts()
        {
            if (_accountsLoading || _accountsLoaded || _exit) return;
            _accountsLoading = true;
            try
            {
                string json = await Task.Run(() => AccountRequest(null));
                if (_exit) return;
                ApplyAccounts(json, false);
                _accountsLoaded = true;
                Invalidate();
            }
            catch (Exception) { /* The service may still be starting; the tick retries. */ }
            finally { _accountsLoading = false; }
        }

        async Task SaveAccounts()
        {
            if (_accountsSaving) return;
            _accountsSaving = true;
            _accountsMessage = "Saving…";
            _accountsOk = false;
            Invalidate();
            bool hadLoaded = _accountsLoaded;
            bool pilotDirty = _pilotDirty;
            bool acarsDirty = _acarsDirty;
            bool vatsimDirty = _vatsimDirty;
            string pilot = _accountPilot;
            string acars = _accountAcars;
            string vatsim = _accountVatsim;
            try
            {
                // If Save was clicked before initial GET finished, merge untouched fields
                // from the service first so an unloaded SimBrief Pilot ID or VATSIM CID is never wiped.
                if (!hadLoaded)
                {
                    string existingJson = await Task.Run(() => AccountRequest(null));
                    if (_exit) return;
                    AccountPayload existing = new JavaScriptSerializer().Deserialize<AccountPayload>(existingJson);
                    if (!pilotDirty) pilot = existing == null || existing.simbriefPilotId == null ? "" : existing.simbriefPilotId;
                    if (!acarsDirty) acars = existing == null || existing.hoppieAcarsId == null ? "" : existing.hoppieAcarsId;
                    if (!vatsimDirty) vatsim = existing == null || existing.vatsimCid == null ? "" : existing.vatsimCid;
                }
                string body = new JavaScriptSerializer().Serialize(new Dictionary<string, string> { { "simbriefPilotId", pilot }, { "hoppieAcarsId", acars }, { "vatsimCid", vatsim } });
                string json = await Task.Run(() => AccountRequest(body));
                if (_exit) return;
                ApplyAccounts(json, true);
                _accountsLoaded = true;
                _pilotDirty = false;
                _acarsDirty = false;
                _vatsimDirty = false;
                _accountFocus = -1;
                _accountsOk = true;
                _accountsMessage = pilot.Length == 0 && acars.Length == 0 && vatsim.Length == 0 ? "Account IDs cleared" : "Saved";
            }
            catch (Exception ex)
            {
                _accountsOk = false;
                _accountsMessage = ex.Message;
            }
            finally
            {
                _accountsSaving = false;
                if (!IsDisposed) Invalidate();
            }
        }

        protected override void OnKeyPress(KeyPressEventArgs e)
        {
            if (_accountFocus < 0 || _tab != 3 || _accountsSaving || e.KeyChar < ' ')
            {
                base.OnKeyPress(e);
                return;
            }
            // Swallow the key even when the character is rejected, so a letter in the
            // numeric field does not ring the system bell.
            e.Handled = true;
            InsertAccountText(_accountFocus, e.KeyChar.ToString());
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (_accountFocus < 0 || _tab != 3 || _accountsSaving || e.Modifiers == Keys.Alt)
            {
                base.OnKeyDown(e);
                return;
            }
            int field = _accountFocus;
            string value = AccountValue(field);
            switch (e.KeyCode)
            {
                case Keys.Back:
                    BackspaceAccount(field);
                    break;
                case Keys.Delete:
                    DeleteAccount(field);
                    break;
                case Keys.Left:
                    MoveAccountCaret(field, _accountCaret - 1);
                    break;
                case Keys.Right:
                    MoveAccountCaret(field, _accountCaret + 1);
                    break;
                case Keys.Home:
                    MoveAccountCaret(field, 0);
                    break;
                case Keys.End:
                    MoveAccountCaret(field, value.Length);
                    break;
                case Keys.Escape:
                    _accountFocus = -1;
                    Invalidate();
                    break;
                case Keys.Enter:
                    Task save = SaveAccounts();
                    break;
                case Keys.V:
                    if (!e.Control) { base.OnKeyDown(e); return; }
                    PasteAccount(field);
                    break;
                case Keys.C:
                    if (!e.Control) { base.OnKeyDown(e); return; }
                    try { if (value.Length > 0) Clipboard.SetText(value); } catch (Exception) { }
                    break;
                case Keys.A:
                    if (!e.Control) { base.OnKeyDown(e); return; }
                    MoveAccountCaret(field, value.Length);
                    break;
                default:
                    base.OnKeyDown(e);
                    return;
            }
            e.Handled = true;
            e.SuppressKeyPress = true;
        }

        // ---------------------------------------------------------------- about page

        int AboutTextWidth()
        {
            // Card padding on both sides plus the marker column.
            return W - Pad * 2 - 54;
        }

        // Every note is wrapped to the card width; the About page has no fixed height,
        // so the wrapped line count decides both the card heights and the scroll range.
        int BulletLines(Graphics g, string text, Font font, int width)
        {
            int lines = 1;
            string current = "";
            foreach (string word in text.Split(' '))
            {
                string candidate = current.Length == 0 ? word : current + " " + word;
                if (current.Length > 0 && g.MeasureString(candidate, font).Width > width)
                {
                    lines++;
                    current = word;
                }
                else
                {
                    current = candidate;
                }
            }
            return lines;
        }

        int[] AboutHeights()
        {
            if (_aboutHeights != null) return _aboutHeights;
            ReleaseNote[] notes = Changelog.Releases;
            int[] heights = new int[notes.Length];
            int width = AboutTextWidth();
            using (Graphics g = Graphics.FromHwnd(IntPtr.Zero))
            {
                for (int i = 0; i < notes.Length; i++)
                {
                    int lines = 0;
                    foreach (string note in notes[i].Lines) lines += BulletLines(g, note, _fMsg, width);
                    heights[i] = 40 + lines * 15 + 12;
                }
            }
            _aboutHeights = heights;
            return heights;
        }

        int AboutHeight()
        {
            int[] heights = AboutHeights();
            int y = 62;
            for (int i = 0; i < heights.Length; i++) y += heights[i] + 12;
            return y + 18;
        }

        void DrawAbout(Graphics g)
        {
            ReleaseNote[] notes = Changelog.Releases;
            int[] heights = AboutHeights();
            int width = AboutTextWidth();
            string running = AppVersion();
            int y = 62;
            for (int i = 0; i < notes.Length && i < heights.Length; i++)
            {
                Rectangle card = new Rectangle(Pad, y, W - Pad * 2, heights[i]);
                Fill(g, card, Ccard, Cline, CardRadius);
                string version = "v" + notes[i].Version;
                DrawText(g, version, _fBtn, Cstrong, card.X + 20, card.Y + 13);
                if (version == running)
                {
                    int w = (int)Math.Ceiling(g.MeasureString(version, _fBtn).Width);
                    DrawText(g, "installed", _fMsg, Cgreen, card.X + 25 + w, card.Y + 15);
                }
                int dateWidth = (int)Math.Ceiling(g.MeasureString(notes[i].Date, _fMsg).Width);
                DrawText(g, notes[i].Date, _fMsg, Cdimmer, card.Right - 20 - dateWidth, card.Y + 15);
                int ty = card.Y + 40;
                foreach (string note in notes[i].Lines)
                {
                    int lines = BulletLines(g, note, _fMsg, width);
                    using (SolidBrush b = new SolidBrush(Cdimmer)) g.FillRectangle(b, card.X + 20, ty + 6, 5, 2);
                    TextWrapped(g, note, _fMsg, Ctext, card.X + 34, ty, width, 15, lines);
                    ty += lines * 15;
                }
                y = card.Bottom + 12;
            }
            TextClipped(g, "AkiEFB " + running + " · Windows launcher", _fMsg, Cdimmer, Pad, y + 4, W - Pad * 2);
        }

        // ---------------------------------------------------------------- navdata

        void DrawNavdataCard(Graphics g, Rectangle card, Rectangle browse)
        {
            Fill(g, card, Ccard, Cline, CardRadius);
            DrawText(g, "NAVDATA", _fLabel, Cmuted, card.X + 20, card.Y + 14);

            if (_navdataBusy)
            {
                DrawText(g, _navdataPhase.Length > 0 ? _navdataPhase : "Loading navdata…", _fBtn, Ctext, card.X + 20, card.Y + 38);
                Rectangle track = new Rectangle(card.X + 20, card.Y + 74, card.Width - 40, 8);
                Fill(g, track, Cchip, Cline, 4);
                int percent = Math.Max(0, Math.Min(100, _navdataPercent));
                if (percent > 0)
                {
                    int done = Math.Max(4, track.Width * percent / 100);
                    Fill(g, new Rectangle(track.X, track.Y, done, track.Height), Caccent, Caccent, 4);
                }
                TextClipped(g, percent + "%", _fMsg, Cmuted, card.X + 20, card.Y + 88, card.Width - 40);
                return;
            }

            NavdataInfo info = _navdata;
            string state, detail;
            Color tone;
            if (info == null)
            {
                state = "Checking the navdata package…";
                detail = "";
                tone = Cmuted;
            }
            else if (info.State == "missing")
            {
                state = "Please load the Little Navmap navdata package";
                detail = "Pick the .tar.xz package you downloaded, or its .sqlite file.";
                tone = Cred;
            }
            else if (info.State == "invalid" || (info.State == "unknown" && String.IsNullOrEmpty(info.Cycle)))
            {
                state = "The navdata package could not be read";
                detail = String.IsNullOrEmpty(info.Error) ? "Pick another package." : info.Error;
                tone = Cred;
            }
            else if (info.State == "unknown")
            {
                // The package is on disk but the cycle check could not run.
                state = "AIRAC " + OrDash(info.Cycle) + " loaded · status unavailable";
                detail = info.Error;
                tone = Cmuted;
            }
            else if (info.State == "expired")
            {
                if (String.IsNullOrEmpty(info.Cycle) || String.IsNullOrEmpty(info.Latest) || info.Cycle == info.Latest)
                {
                    state = "AIRAC metadata inconsistent";
                    detail = "Could not confirm the active cycle. Check or reload the package.";
                    tone = Cred;
                }
                else
                {
                    state = "AIRAC " + info.Cycle + " loaded, latest is " + info.Latest;
                    detail = "The loaded cycle ended " + OrDash(info.ValidTo) + ".";
                    tone = Camber;
                }
            }
            else if (info.State == "expiring")
            {
                state = "AIRAC " + OrDash(info.Cycle) + " loaded";
                detail = "Valid until " + OrDash(info.ValidTo) + " · Cycle " + OrDash(info.Next) + " starts " + OrDash(info.NextValidFrom) + ".";
                tone = Cgreen;
            }
            else
            {
                state = "AIRAC " + OrDash(info.Cycle) + " loaded";
                string source = String.IsNullOrEmpty(info.Source) ? "" : " · " + info.Source;
                string revision = String.IsNullOrEmpty(info.Revision) ? "" : " · revision " + info.Revision;
                detail = "Valid " + OrDash(info.ValidFrom) + " to " + OrDash(info.ValidTo) + source + revision;
                tone = Cgreen;
            }
            if (_navdataMessage.Length > 0 && info != null && info.Ready)
            {
                detail = _navdataMessage;
                tone = Cgreen;
            }

            DrawText(g, state, _fBtn, tone, card.X + 20, card.Y + 38);
            if (detail.Length > 0) TextClipped(g, detail, _fMsg, Cmuted, card.X + 20, card.Y + 58, card.Width - 40);
            string label = info != null && info.Ready ? "Replace…" : info != null && info.Stale ? "Update…" : "Browse…";
            Button(g, browse, label, true, _hot[14], false);
        }

        // Reports "missing" until the first status query lands, which keeps the
        // card from flickering through an empty frame.
        static string OrDash(string value)
        {
            return String.IsNullOrEmpty(value) ? "—" : value;
        }

        void NavdataLoop()
        {
            NavdataInfo info;
            try
            {
                info = _navdataService.Query();
            }
            catch (Exception)
            {
                return;
            }
            try
            {
                BeginInvoke(new Action(delegate
                {
                    _navdata = info;
                    _navdataChecked = DateTime.UtcNow;
                    ClampScroll();
                    StartAnim();
                }));
            }
            catch (InvalidOperationException) { }
        }

        async Task RefreshNavdata()
        {
            _navdataChecked = DateTime.UtcNow;
            NavdataInfo info = await Task.Run(() => _navdataService.Query());
            _navdata = info;
            ClampScroll();
            StartAnim();
        }

        void BrowseNavdata()
        {
            if (_navdataBusy) return;
            string file;
            using (OpenFileDialog dialog = new OpenFileDialog())
            {
                dialog.Title = "Load Little Navmap navdata";
                dialog.Filter = "Little Navmap package (*.tar.xz;*.zip)|*.tar.xz;*.zip|"
                    + "Navigation database (*.sqlite)|*.sqlite|All files (*.*)|*.*";
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                file = dialog.FileName;
            }
            Task import = ImportNavdata(file);
        }

        async Task ImportNavdata(string file)
        {
            _navdataBusy = true;
            _navdataPercent = 0;
            _navdataPhase = "Reading package";
            _navdataMessage = "";
            _scrollTarget = 0;
            StartAnim();
            try
            {
                NavdataInfo info = await Task.Run(() => _navdataService.Import(file, delegate(NavdataProgress p)
                {
                    BeginInvoke(new Action(delegate
                    {
                        _navdataPercent = p.Percent;
                        _navdataPhase = p.Phase;
                        Invalidate();
                    }));
                }));
                _navdata = info;
                _navdataMessage = info.Ready ? "Loaded AIRAC " + OrDash(info.Cycle) + " from " + Path.GetFileName(file) + "." : "";
            }
            catch (Exception ex)
            {
                _navdataMessage = "";
                // Import preserves the previous installation. Keep its status and avoid
                // running the failed validator again on the UI thread.
                _message = "Navdata import failed · " + ex.Message;
            }
            finally
            {
                _navdataBusy = false;
                _navdataChecked = DateTime.UtcNow;
                ClampScroll();
                StartAnim();
            }
        }

        // ---------------------------------------------------------------- scrolling

        int ContentHeight()
        {
            // Card coordinates start below the strip. Exclude that inset once.
            int inset = ContentTop - TabOffset;
            if (_tab == 4) return AboutHeight() + 16 - inset;
            if (_tab == 3) return SettingsRects().Height - inset;
            if (_tab == 0) return StatusRects().Height - inset;
            return 0;
        }

        int MaxScroll()
        {
            return Math.Max(0, ContentHeight() - (H - ContentTop));
        }

        void ClampScroll()
        {
            int max = MaxScroll();
            if (_scrollTarget > max) _scrollTarget = max;
            if (_scrollTarget < 0) _scrollTarget = 0;
            if (_scroll > max) _scroll = max;
            if (_scroll < 0) _scroll = 0;
        }

        // Content coordinates, shared by the paint and the hit test.
        Point Content(Point logical)
        {
            Point p = logical;
            p.Offset(0, -TabOffset + (int)Math.Round(_scroll));
            return p;
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            int steps = e.Delta / 120;
            if (steps == 0) steps = e.Delta > 0 ? 1 : -1;
            _scrollTarget -= steps * 54;
            ClampScroll();
            StartAnim();
            base.OnMouseWheel(e);
        }

        // Slim indicator: only the position, the wheel and the arrow keys scroll.
        void DrawScrollBar(Graphics g)
        {
            int max = MaxScroll();
            if (max <= 0 || _tab == 1 || _tab == 2) return;
            int viewport = H - ContentTop;
            int track = viewport - 24;
            int height = Math.Max(28, track * viewport / ContentHeight());
            int travel = track - height;
            int y = ContentTop + 12 + (travel <= 0 ? 0 : (int)Math.Round(travel * _scroll / max));
            using (GraphicsPath path = Round(new Rectangle(W - 7, y, 3, height), 2))
            using (SolidBrush b = new SolidBrush(CborderHot)) g.FillPath(b, path);
        }

        string AppVersion()
        {
            if (_appVersion != null) return _appVersion;
            try
            {
                Match m = Regex.Match(File.ReadAllText(Path.Combine(_root, "package.json")), "\"version\"\\s*:\\s*\"([^\"]+)\"");
                if (m.Success) return _appVersion = "v" + m.Groups[1].Value;
            }
            catch (Exception) { }
            return _appVersion = "unknown";
        }

        void DrawToggle(Graphics g, int x, int y, float hot, float state)
        {
            Rectangle track = new Rectangle(x, y, 52, 26);
            Color trackFill = Mix(Mix(Cchip, Cline, 1f), Cgreen, state);
            Color trackLine = Mix(Mix(Cline, CborderHot, hot), Cgreen, state);
            using (GraphicsPath p = Round(track, 13))
            using (SolidBrush b = new SolidBrush(trackFill))
            {
                g.FillPath(b, p);
                using (Pen pen = new Pen(trackLine, 1f)) g.DrawPath(pen, p);
            }
            float travel = track.Width - 26;
            int knobX = track.X + (int)Math.Round(3 + travel * state);
            using (SolidBrush b = new SolidBrush(Mix(Mix(Cmuted, Cstrong, hot), Color.White, state)))
            {
                g.FillEllipse(b, knobX, track.Y + 3, 20, 20);
            }
        }

        void DrawDropdown(Graphics g)
        {
            float t = _drop;
            if (t <= 0.02f) return;
            int alpha = (int)Math.Round(255 * Math.Min(1f, t));
            Rectangle first = DropOption(0);
            Rectangle last = DropOption(1);
            Rectangle panel = Rectangle.FromLTRB(first.X, first.Y, last.Right, last.Bottom);
            using (GraphicsPath path = Round(panel, 10))
            {
                using (SolidBrush b = new SolidBrush(Color.FromArgb(alpha, Ccard))) g.FillPath(b, path);
                using (Pen pen = new Pen(Color.FromArgb(alpha, CborderHot), 1f)) g.DrawPath(pen, path);
            }
            for (int i = 0; i < 2; i++)
            {
                Rectangle r = DropOption(i);
                bool selected = i == SimulatorIndex();
                if (_dropHover == i)
                {
                    Fill(g, new Rectangle(r.X + 2, r.Y + 1, r.Width - 4, r.Height - 2), Color.FromArgb(alpha, CcardLit), Color.FromArgb(0, 0, 0), 8);
                }
                if (i > 0)
                {
                    using (Pen pen = new Pen(Color.FromArgb(alpha, Cline), 1f)) g.DrawLine(pen, r.X + 10, r.Y, r.Right - 10, r.Y);
                }
                using (StringFormat sf = new StringFormat())
                using (SolidBrush b = new SolidBrush(Color.FromArgb(alpha, selected ? Caccent : Ctext)))
                {
                    sf.LineAlignment = StringAlignment.Center;
                    g.DrawString(i == 1 ? "MSFS 2024" : "X-Plane", _fBtn, b, new Rectangle(r.X + 12, r.Y, r.Width - 44, r.Height), sf);
                }
                if (selected)
                {
                    using (StringFormat sf = new StringFormat())
                    using (SolidBrush b = new SolidBrush(Color.FromArgb(alpha, Caccent)))
                    {
                        sf.Alignment = StringAlignment.Center;
                        sf.LineAlignment = StringAlignment.Center;
                        g.DrawString("\u2713", _fChip, b, new Rectangle(r.Right - 34, r.Y, 22, r.Height), sf);
                    }
                }
            }
        }

        void Button(Graphics g, Rectangle r, string label, bool enabled, float hot, bool accent, bool solid = false)
        {
            Color fill, fillHot, border, borderHot, text;
            if (!enabled)
            {
                fill = fillHot = Mix(Ccard, Cbg, 0.55f);
                border = borderHot = Cline;
                text = Cdimmer;
                hot = 0f;
            }
            else if (accent && solid)
            {
                fill = border = Caccent;
                fillHot = borderHot = Mix(Caccent, Cstrong, .2f);
                text = _night ? Cbg : Color.White;
            }
            else if (accent)
            {
                fill = CaccentTint;
                fillHot = CaccentHot;
                border = borderHot = CaccentLine;
                text = Caccent;
            }
            else
            {
                fill = Ccard;
                fillHot = CcardLit;
                border = Cline;
                borderHot = CborderHot;
                text = Ctext;
            }
            Fill(g, r, Mix(fill, fillHot, hot), Mix(border, borderHot, hot), 10);
            using (StringFormat sf = new StringFormat())
            using (SolidBrush b = new SolidBrush(text))
            {
                sf.Alignment = StringAlignment.Center;
                sf.LineAlignment = StringAlignment.Center;
                g.DrawString(label, _fBtn, b, r, sf);
            }
        }

        // The app icon (public/icons/akiefb.svg), drawn as vectors so it stays sharp at any scale.
        static readonly Color MarkTile = Color.FromArgb(16, 19, 23);
        static readonly Color MarkLime = Color.FromArgb(166, 217, 0);
        static readonly PointF[] MarkBody = {
            new PointF(550, 420), new PointF(842, 600), new PointF(842, 664), new PointF(550, 560), new PointF(546, 760),
            new PointF(666, 838), new PointF(666, 888), new PointF(512, 852), new PointF(358, 888), new PointF(358, 838),
            new PointF(478, 760), new PointF(474, 560), new PointF(182, 664), new PointF(182, 600), new PointF(474, 420),
            new PointF(474, 214),
        };

        internal static void DrawMark(Graphics g, Rectangle r)
        {
            using (GraphicsPath tile = Round(r, (int)Math.Round(r.Width * 228 / 1024f)))
            using (SolidBrush b = new SolidBrush(MarkTile))
            {
                g.FillPath(b, tile);
            }
            float k = r.Width / 1024f;
            Func<float, float, PointF> at = (x, y) => new PointF(r.X + x * k, r.Y + y * k);
            using (GraphicsPath plane = new GraphicsPath())
            using (SolidBrush b = new SolidBrush(MarkLime))
            {
                plane.AddBezier(at(512, 140), at(536, 140), at(550, 172), at(550, 214));
                PointF[] body = new PointF[MarkBody.Length];
                for (int i = 0; i < body.Length; i++) body[i] = at(MarkBody[i].X, MarkBody[i].Y);
                plane.AddLines(body);
                plane.AddBezier(at(474, 214), at(474, 172), at(488, 140), at(512, 140));
                plane.CloseFigure();
                g.FillPath(b, plane);
            }
        }

        void DrawGlyph(Graphics g, Rectangle r, bool close)
        {
            Color c = Mix(Cmuted, Cstrong, _hot[close ? 1 : 2]);
            float cx = r.X + r.Width / 2f, cy = r.Y + r.Height / 2f;
            using (Pen p = new Pen(c, 1.4f))
            {
                if (close)
                {
                    g.DrawLine(p, cx - 5f, cy - 5f, cx + 5f, cy + 5f);
                    g.DrawLine(p, cx + 5f, cy - 5f, cx - 5f, cy + 5f);
                }
                else
                {
                    g.DrawLine(p, cx - 5f, cy, cx + 5f, cy);
                }
            }
        }

        // ---------------------------------------------------------------- interaction

        Point Logical(MouseEventArgs e)
        {
            return new Point((int)Math.Round(e.X / _s), (int)Math.Round(e.Y / _s));
        }

        int Hit(Point p)
        {
            if (new Rectangle(W - 48, 12, 24, 24).Contains(p)) return 1;
            if (new Rectangle(W - 76, 12, 24, 24).Contains(p)) return 2;
            for (int i = 0; i < TabNames.Length; i++)
            {
                if (TabRect(i).Contains(p)) return TabBase + i;
            }
            if (p.Y < ContentTop || _tab == 1 || _tab == 2 || _tab == 4) return 0;
            p = Content(p);
            if (_dropOpen && _tab == 3)
            {
                if (DropOption(0).Contains(p)) return 8;
                if (DropOption(1).Contains(p)) return 9;
            }
            if (_tab == 3)
            {
                SettingsLayout s = SettingsRects();
                if (s.Browse.Contains(p)) return 14;
                if (AccountField(0).Contains(p)) return 16;
                if (AccountField(1).Contains(p)) return 17;
                if (AccountField(2).Contains(p)) return 25;
                if (SaveAccountsButton().Contains(p)) return 18;
                if (SimulatorField().Contains(p)) return 7;
                if (TestButton().Contains(p)) return 12;
                if (NightRow().Contains(p)) return 10;
                if (TrayRow().Contains(p)) return 19;
                if (FindXPlaneButton().Contains(p)) return FindXPlaneId;
                for (int i = 0; i < _startupRows.Count; i++)
                {
                    if (_startupRows[i].Repair && StartupRepairRect(i).Contains(p)) return StartupBase + i * 2 + 1;
                    if (_startupRows[i].SetEnabled != null && StartupRowRect(i).Contains(p)) return StartupBase + i * 2;
                }
                if (LinkRow().Contains(p)) return 11;
                return 0;
            }
            StatusLayout l = StatusRects();
            if (l.Notice && l.NoticeCard.Contains(p)) return 13;
            if (l.Address.Contains(p)) return 3;
            if (l.Primary.Contains(p)) return 4;
            if (l.Secondary.Contains(p)) return 5;
            if (l.Updates.Contains(p)) return 6;
            if (l.SignOut.Contains(p)) return 15;
            return 0;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            Point logical = Logical(e);
            if (_dropOpen && _tab == 3)
            {
                // Option rectangles live in content space, so drop the tab strip
                // height and add the scroll offset first.
                Point content = Content(logical);
                int option = DropOption(0).Contains(content) ? 0 : DropOption(1).Contains(content) ? 1 : -1;
                if (option != _dropHover) { _dropHover = option; Invalidate(); }
            }
            int h = Hit(logical);
            if (h != _hover)
            {
                _hover = h;
                Cursor = (h == 0 && e.Y < 46 * _s) ? Cursors.SizeAll
                    : (h == 16 || h == 17 || h == 25) ? Cursors.IBeam
                    : (h == 0 ? Cursors.Default : Cursors.Hand);
                StartAnim();
            }
            base.OnMouseMove(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            if (_hover != 0) { _hover = 0; StartAnim(); }
            base.OnMouseLeave(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            Point p = Logical(e);
            _pressed = Hit(p);
            if (_pressed == 0 && p.Y < 46)
            {
                ReleaseCapture();
                SendMessage(Handle, 0xA1, (IntPtr)2, IntPtr.Zero);
            }
            base.OnMouseDown(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            int pressed = _pressed;
            _pressed = 0;
            Point logical = Logical(e);
            bool onTarget = pressed != 0 && pressed == Hit(logical);
            if (onTarget && (pressed == 16 || pressed == 17 || pressed == 25))
            {
                int fieldIndex = pressed == 25 ? 2 : pressed - 16;
                using (Graphics g = CreateGraphics()) FocusAccount(fieldIndex, Content(logical), g);
            }
            else
            {
                // Any other click drops the field focus, matching a real text box.
                if (_accountFocus >= 0)
                {
                    _accountFocus = -1;
                    Invalidate();
                }
                if (onTarget) Activate(pressed);
            }
            base.OnMouseUp(e);
        }

        void Activate(int target)
        {
            if (target >= TabBase && target < TabBase + TabNames.Length)
            {
                SetTab(target - TabBase);
                return;
            }
            if (target >= StartupBase)
            {
                int action = target - StartupBase;
                ChangeAutoStart(action / 2, action % 2 == 1);
                return;
            }
            switch (target)
            {
                case 1:
                    if (_minimizeToTray) BeginHideToTray();
                    else BeginClose();
                    break;
                case 2:
                    BeginMinimize();
                    break;
                case 3:
                    try { Clipboard.SetText(UrlText()); _message = ""; } catch (Exception ex) { _message = ex.Message; }
                    Invalidate();
                    break;
                case 4:
                    ToggleEngine();
                    break;
                case 5:
                    if (_starting || _stopping) return;
                    try { Process.Start("http://127.0.0.1:" + _port); }
                    catch (Exception ex) { _message = ex.Message; Invalidate(); }
                    break;
                case 6:
                    if (_updateDialogOpen || _starting || _stopping) return;
                    _manualUpdateRequested = true;
                    _pendingUpdatePrompt = null;
                    _updateDialogOpen = true;
                    try { using (var updates = new UpdateForm(_root, _nodeExe, _night, InstallUpdate)) updates.ShowDialog(this); }
                    finally { _updateDialogOpen = false; }
                    break;
                case 7:
                    if (!SimulatorSelectable()) return;
                    _dropOpen = !_dropOpen;
                    _dropHover = -1;
                    StartAnim();
                    break;
                case 8:
                case 9:
                    _dropOpen = false;
                    Task switchTask = SelectSimulator(target - 8);
                    StartAnim();
                    break;
                case 10:
                    ToggleNight();
                    break;
                case 11:
                    try { Process.Start(ReleaseUrl); }
                    catch (Exception ex) { _message = ex.Message; Invalidate(); }
                    break;
                case 12:
                    Task testTask = TestConnection();
                    break;
                case 13:
                    SetTab(3);
                    break;
                case 14:
                    BrowseNavdata();
                    break;
                case 15:
                    Task signOut = SignOut();
                    break;
                case 18:
                    Task saveAccounts = SaveAccounts();
                    break;
                case 19:
                    ToggleMinimizeToTray();
                    break;
                case FindXPlaneId:
                    FindXPlane();
                    break;
            }
        }

        async Task InstallUpdate(string jobFile)
        {
            if (_external && await Task.Run(() => Probe()))
                throw new IOException("Another process started the service. Close that service and try again.");
            int pid = EngineOwned() ? _proc.Id : 0;
            await Task.Run(delegate
            {
                string stage = Path.GetDirectoryName(jobFile);
                string args = "--apply-update \"" + jobFile + "\" " + Process.GetCurrentProcess().Id + " " + pid;
                using (var worker = Process.Start(new ProcessStartInfo(Path.Combine(stage, "apply-engine.exe"), args) { UseShellExecute = false, CreateNoWindow = true }))
                {
                    DateTime deadline = DateTime.UtcNow.AddSeconds(45);
                    while (!File.Exists(Path.Combine(stage, "ready")))
                    {
                        if (File.Exists(Path.Combine(stage, "error.txt"))) throw new IOException(File.ReadAllText(Path.Combine(stage, "error.txt")));
                        if (worker.HasExited || DateTime.UtcNow > deadline) throw new IOException("Could not prepare the update. The service is still running. Try again shortly.");
                        Thread.Sleep(100);
                    }
                }
            });
            _allowClose = true;
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            bool quiet = e.CloseReason == CloseReason.WindowsShutDown
                || e.CloseReason == CloseReason.TaskManagerClosing
                || e.CloseReason == CloseReason.ApplicationExitCall;
            if (!_allowClose && !quiet)
            {
                e.Cancel = true;
                if (_minimizeToTray) BeginHideToTray();
                else BeginClose();
                return;
            }
            if (_animTimer != null) _animTimer.Stop();
            if (_recoveryDialog != null && !_recoveryDialog.IsDisposed)
            {
                _recoveryDialog.Close();
                _recoveryDialog = null;
            }
            if (_tray != null)
            {
                _tray.Visible = false;
                _tray.Dispose();
                _tray = null;
            }
            if (_trayMenu != null)
            {
                _trayMenu.Dispose();
                _trayMenu = null;
            }
            if (_stopWaitEvent != null)
            {
                try { _stopWaitEvent.Set(); } catch { }
                _stopWaitEvent.Dispose();
                _stopWaitEvent = null;
            }
            if (_showEvent != null)
            {
                _showEvent.Dispose();
                _showEvent = null;
            }
            _exit = true;
            if (_audio != null) _audio.StopAll();
            StopProcess(_proc);
            _proc = null;
            if (_audio != null)
            {
                _audio.Dispose();
                _audio = null;
            }
            base.OnFormClosing(e);
        }

        [DllImport("user32.dll")]
        static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr hWnd);
    }

    internal static class Program
    {
        [DllImport("user32.dll")]
        static extern bool ShowWindowAsync(IntPtr window, int command);

        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr window);

        static void ShowExistingInstance()
        {
            // Prefer the named show-window event so instances hidden in the system tray
            // (whose MainWindowHandle is IntPtr.Zero) restore cleanly to the foreground.
            for (int attempt = 0; attempt < 10; attempt++)
            {
                try
                {
                    using (EventWaitHandle showEvent = EventWaitHandle.OpenExisting(BridgeForm.ShowWindowEventName))
                    {
                        showEvent.Set();
                        return;
                    }
                }
                catch (WaitHandleCannotBeOpenedException) { }
                catch (UnauthorizedAccessException) { break; }
                Thread.Sleep(100);
            }
            using (Process current = Process.GetCurrentProcess())
            {
                // Fallback if the first instance has not created its wait handle yet.
                for (int attempt = 0; attempt < 10; attempt++)
                {
                    foreach (Process instance in Process.GetProcessesByName(current.ProcessName))
                    {
                        using (instance)
                        {
                            try
                            {
                                if (instance.Id == current.Id || instance.SessionId != current.SessionId) continue;
                                IntPtr window = instance.MainWindowHandle;
                                if (window == IntPtr.Zero) continue;
                                ShowWindowAsync(window, 9); // SW_RESTORE
                                if (SetForegroundWindow(window)) return;
                            }
                            catch (InvalidOperationException) { }
                        }
                    }
                    Thread.Sleep(100);
                }
            }
            MessageBox.Show("AkiEFB is already running. Check the taskbar or system tray.", "AkiEFB");
        }

        [STAThread]
        static void Main(string[] args)
        {
            if (args.Length == 4 && args[0] == "--apply-update")
            {
                UpdateInstaller.Worker(args[1], Int32.Parse(args[2]), Int32.Parse(args[3]));
                return;
            }
            BridgeLaunchOptions launch = BridgeLaunchOptions.Parse(args);
            bool createdNew;
            using (Mutex mutex = new Mutex(true, "AkiEFBBridge.SingleInstance", out createdNew))
            {
                if (!createdNew)
                {
                    // A simulator launch must never steal focus from the existing instance.
                    if (launch.AutoStart || launch.Minimized) return;
                    ShowExistingInstance();
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                string root = BridgeForm.FindRoot();
                if (launch.AutoStart || launch.Minimized)
                {
                    if (!UserAgreement.IsAccepted(root)) return;
                }
                else
                {
                    if (!UserAgreement.EnsureAccepted(root, BridgeForm.ReadNightPreference(root))) return;
                }
                using (var bridge = new BridgeForm(launch)) Application.Run(bridge);
            }
        }
    }
}
