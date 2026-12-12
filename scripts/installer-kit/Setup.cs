// NAS Agent Pro Setup: a custom studio-style installer window (not a classic wizard).
// Per-user install, Arabic first with an English toggle. Silent mode: /S /D=<dir> /nolaunch /noshortcuts /autostart /trust /lang=en
// Test mode: --screenshot <out.png> [--page=0|1|2] [--lang=en]
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Security.Cryptography.X509Certificates;
using System.Threading;
using System.Windows.Forms;

namespace NasKit
{
    class PathBox : Control
    {
        public TextBox Box;
        public PathBox()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Box = new TextBox();
            Box.BorderStyle = BorderStyle.None; Box.BackColor = Theme.Raised; Box.ForeColor = Theme.Text;
            Box.Font = Theme.F(10f, FontStyle.Regular); Box.RightToLeft = RightToLeft.No;
            Box.GotFocus += delegate { Invalidate(); }; Box.LostFocus += delegate { Invalidate(); };
            Controls.Add(Box);
        }
        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            Box.SetBounds(Theme.S(16), (Height - Box.Height) / 2, Math.Max(10, Width - Theme.S(32)), Box.Height);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent != null ? Parent.BackColor : Theme.Canvas);
            using (GraphicsPath p = Theme.Round(new Rectangle(0, 0, Width - 1, Height - 1), Theme.S(12)))
            {
                using (SolidBrush b = new SolidBrush(Theme.Raised)) g.FillPath(b, p);
                using (Pen pen = new Pen(Box.Focused ? Theme.Accent : Theme.BorderStrong, 1f)) g.DrawPath(pen, p);
            }
        }
    }

    class SetupForm : StudioForm
    {
        int page;            // 0 options, 1 progress, 2 done
        int step = -1; double pct; string error; bool installing;
        Image logo; bool signedBuild, trustedHere; string signerName = "", thumbShort = "";
        // A build signed by a public CA embeds no self-signed publisher.cer, so there is nothing to trust and the option is hidden.
        readonly bool hasPublisherCert = Sys.Resource("publisher.cer") != null;
        PillButton btnInstall, btnCancel, btnLang, btnBrowse, btnFinish, btnLog;
        Switch swDesktop, swAuto, swTrust, swLaunch;
        PathBox pathBox; Rail rail;
        InstallOptions opts = new InstallOptions();

        public SetupForm(bool arabic)
            : base(900, 580)
        {
            Ar = arabic;
            Theme.InitScale();
            // StudioForm was built before the scale was known on some machines; size it again.
            ClientSize = new Size(Theme.S(900), Theme.S(580));
            Region = Native.Rounded(ClientSize.Width, ClientSize.Height, Theme.S(22));
            Text = "NAS Agent Pro Setup";
            try { byte[] l = Sys.Resource("logo.png"); if (l != null) logo = Image.FromStream(new MemoryStream(l)); } catch (Exception) { }
            try { Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); } catch (Exception) { }
            ReadSignature();
            string existing = Sys.ExistingDir();
            opts.Dir = existing ?? Ids.DefaultDir;

            btnInstall = Btn("تثبيت", "Install", true);
            btnCancel = Btn("إلغاء", "Cancel", false);
            btnLang = Btn("English", "عربي", false); btnLang.Font = Theme.F(9.5f, FontStyle.Bold);
            btnBrowse = Btn("تصفّح", "Browse", false);
            btnFinish = Btn("إنهاء", "Finish", true);
            btnLog = Btn("عرض السجل", "Open log", false);
            btnInstall.Click += delegate { StartInstall(); };
            btnCancel.Click += delegate { Close(); };
            btnFinish.Click += delegate { Finish(); };
            btnLog.Click += delegate { try { System.Diagnostics.Process.Start("notepad.exe", Ids.LogFile); } catch (Exception) { } };
            btnLang.Click += delegate { Ar = !Ar; ApplyLang(); };
            btnBrowse.Click += delegate
            {
                using (FolderBrowserDialog d = new FolderBrowserDialog())
                {
                    d.Description = Ar ? "اختر مجلد التثبيت" : "Choose the install folder";
                    d.SelectedPath = pathBox.Box.Text;
                    if (d.ShowDialog(this) == DialogResult.OK) pathBox.Box.Text = d.SelectedPath;
                }
            };

            pathBox = new PathBox(); pathBox.Box.Text = opts.Dir;
            swDesktop = Sw("اختصار على سطح المكتب", "Desktop shortcut", "", ""); swDesktop.Checked = true;
            swAuto = Sw("تشغيل الوكيل تلقائيا عند تسجيل الدخول", "Start the agent at sign-in", "الخدمة الخلفية فقط، بدون نافذة", "Background service only, no window");
            swTrust = Sw("الوثوق بناشر NAS CodeWorks على هذا الجهاز", "Trust the NAS CodeWorks publisher on this PC", "يضيف الشهادة العامة فقط، وسيطلب Windows تأكيدك", "Adds the public certificate only; Windows will ask you to confirm");
            swLaunch = Sw("تشغيل البرنامج بعد التثبيت", "Launch after install", "", ""); swLaunch.Checked = true;
            rail = new Rail();
            Control[] all = new Control[] { btnInstall, btnCancel, btnLang, btnBrowse, btnFinish, btnLog, pathBox, swDesktop, swAuto, swTrust, swLaunch, rail };
            foreach (Control c in all) Controls.Add(c);
            ApplyLang();
        }

        PillButton Btn(string ar, string en, bool primary) { PillButton b = new PillButton(); b.Ar = ar; b.En = en; b.Primary = primary; return b; }
        Switch Sw(string ar, string en, string ha, string he) { Switch s = new Switch(); s.Ar = ar; s.En = en; s.HintAr = ha; s.HintEn = he; return s; }

        void ReadSignature()
        {
            try
            {
                string me = Assembly.GetExecutingAssembly().Location;
                X509Certificate2 c = new X509Certificate2(X509Certificate.CreateFromSignedFile(me));
                signedBuild = true;
                signerName = c.GetNameInfo(X509NameType.SimpleName, false);
                thumbShort = c.Thumbprint.Substring(0, 8);
                X509Chain chain = new X509Chain();
                chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
                trustedHere = chain.Build(c);
            }
            catch (Exception) { signedBuild = false; }
        }

        string T(string ar, string en) { return Ar ? ar : en; }

        Rectangle Brand { get { int w = Theme.S(300); return Ar ? new Rectangle(Width - w, 0, w, Height) : new Rectangle(0, 0, w, Height); } }
        Rectangle Inner { get { int w = Theme.S(300), pad = Theme.S(44); int x = Ar ? pad : w + pad; return new Rectangle(x, 0, Width - w - 2 * pad, Height); } }

        void Place(Control c, int y, int h) { c.Bounds = new Rectangle(Inner.X, Theme.S(y), Inner.Width, Theme.S(h)); }

        void ApplyLang()
        {
            btnInstall.SetLang(Ar); btnCancel.SetLang(Ar); btnLang.SetLang(Ar); btnBrowse.SetLang(Ar); btnFinish.SetLang(Ar); btnLog.SetLang(Ar);
            swDesktop.SetLang(Ar); swAuto.SetLang(Ar); swTrust.SetLang(Ar); swLaunch.SetLang(Ar);
            rail.Rtl = Ar;
            Layout2();
            Invalidate(true);
        }

        void Layout2()
        {
            Rectangle inner = Inner; int bw = Theme.S(150), bh = Theme.S(46), by = Theme.S(506);
            Rectangle primary = Ar ? new Rectangle(inner.X, by, bw, bh) : new Rectangle(inner.Right - bw, by, bw, bh);
            Rectangle second = Ar ? new Rectangle(inner.X + bw + Theme.S(12), by, Theme.S(120), bh) : new Rectangle(inner.Right - bw - Theme.S(12) - Theme.S(120), by, Theme.S(120), bh);
            btnInstall.Bounds = primary; btnFinish.Bounds = primary; btnCancel.Bounds = second; btnLog.Bounds = second;
            btnLog.Width = Theme.S(150); if (!Ar) btnLog.Left = inner.Right - bw - Theme.S(12) - Theme.S(150);
            int lw = Theme.S(92), lh = Theme.S(32);
            btnLang.Bounds = Ar ? new Rectangle(Theme.S(64), Theme.S(15), lw, lh) : new Rectangle(Width - Theme.S(64) - lw, Theme.S(15), lw, lh);
            bool p0 = page == 0, p1 = page == 1, p2 = page == 2;
            btnInstall.Visible = p0; btnCancel.Visible = p0; btnLang.Visible = p0;
            btnFinish.Visible = p2; btnLog.Visible = p2 && error != null;
            // options page
            int pbw = Theme.S(118), gap = Theme.S(10);
            pathBox.Visible = p0; btnBrowse.Visible = p0;
            if (Ar)
            {
                btnBrowse.Bounds = new Rectangle(inner.X, Theme.S(200), pbw, Theme.S(46));
                pathBox.Bounds = new Rectangle(inner.X + pbw + gap, Theme.S(200), inner.Width - pbw - gap, Theme.S(46));
            }
            else
            {
                pathBox.Bounds = new Rectangle(inner.X, Theme.S(200), inner.Width - pbw - gap, Theme.S(46));
                btnBrowse.Bounds = new Rectangle(inner.Right - pbw, Theme.S(200), pbw, Theme.S(46));
            }
            swDesktop.Visible = swAuto.Visible = swLaunch.Visible = p0; swTrust.Visible = p0 && hasPublisherCert;
            Place(swDesktop, 274, 28); Place(swAuto, 318, 52); Place(swTrust, 386, 52); Place(swLaunch, 454, 28);
            rail.Visible = p1; Place(rail, 232, 10);
        }

        protected override void OnCloseRequested() { if (!installing) Close(); }

        void StartInstall()
        {
            opts.Dir = pathBox.Box.Text; opts.Desktop = swDesktop.Checked; opts.StartMenu = true;
            opts.Autostart = swAuto.Checked; opts.Trust = swTrust.Checked; opts.Launch = swLaunch.Checked;
            page = 1; installing = true; step = 0; pct = 0; Layout2(); Invalidate(true);
            Thread t = new Thread(delegate()
            {
                try
                {
                    Installer.Run(opts, delegate(double p, int s) { BeginInvoke(new Action(delegate { pct = p; step = s; rail.Value = p; rail.Invalidate(); Invalidate(); })); });
                    BeginInvoke(new Action(delegate { installing = false; page = 2; error = null; Layout2(); Invalidate(true); }));
                }
                catch (Exception ex)
                {
                    Sys.Log("install failed: " + ex);
                    BeginInvoke(new Action(delegate { installing = false; page = 2; error = ex.Message; Layout2(); Invalidate(true); }));
                }
            });
            t.IsBackground = true; t.Start();
        }

        void Finish()
        {
            if (error == null && opts.Launch) Installer.Launch(opts.Dir);
            Close();
        }

        // Used by --screenshot to show a state without running the install.
        public void ShowState(int p, int s, double v, string err) { page = p; step = s; pct = v; rail.Value = v; error = err; Layout2(); Invalidate(true); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Theme.Canvas);
            PaintBrand(g);
            PaintPage(g);
            PaintFrame(g);
        }

        void PaintBrand(Graphics g)
        {
            Rectangle b = Brand;
            using (SolidBrush sb = new SolidBrush(Theme.Surface)) g.FillRectangle(sb, b);
            using (Pen p = new Pen(Theme.Border, 1f)) { int x = Ar ? b.X : b.Right - 1; g.DrawLine(p, x, 0, x, Height); }
            GraphicsState st = g.Save(); g.SetClip(b);
            Glow(g, new Rectangle(b.X - Theme.S(60), -Theme.S(120), b.Width + Theme.S(120), Theme.S(420)), Theme.Accent, 46);
            g.Restore(st);
            int ls = Theme.S(92);
            Logo(g, logo, new Rectangle(b.X + (b.Width - ls) / 2, Theme.S(86), ls, ls));
            Rectangle ctr = new Rectangle(b.X + Theme.S(20), 0, b.Width - Theme.S(40), 0);
            Theme.Draw(g, "NAS Agent Pro", Theme.F(21f, FontStyle.Bold), Theme.Text, new Rectangle(ctr.X, Theme.S(196), ctr.Width, Theme.S(36)), false, true, false);
            Theme.Draw(g, T("وكيل تنفيذ على الحاسوب", "Desktop execution agent"), Theme.F(10.5f, FontStyle.Regular), Theme.Muted, new Rectangle(ctr.X, Theme.S(236), ctr.Width, Theme.S(24)), Ar, true, false);
            Rectangle chip = new Rectangle(b.X + (b.Width - Theme.S(86)) / 2, Theme.S(274), Theme.S(86), Theme.S(28));
            using (GraphicsPath cp = Theme.Round(chip, Theme.S(14))) { using (SolidBrush cb = new SolidBrush(Theme.AccentSoft)) g.FillPath(cb, cp); }
            Theme.Draw(g, "v" + Build.Version, Theme.F(9.5f, FontStyle.Bold), Theme.Accent, chip, false, true, false);

            int x0 = b.X + Theme.S(32), w = b.Width - Theme.S(64), y = Theme.S(398);
            using (Pen p = new Pen(Theme.Border, 1f)) g.DrawLine(p, x0, y, x0 + w, y);
            Theme.Draw(g, T("الناشر", "PUBLISHER"), Theme.F(8f, FontStyle.Bold), Theme.Subtle, new Rectangle(x0, y + Theme.S(14), w, Theme.S(18)), Ar, false, false);
            string who = signedBuild && signerName.Length > 0 ? signerName : "Sufyan Nasser Ali";
            Theme.Draw(g, who, Theme.F(12.5f, FontStyle.Bold), Theme.Text, new Rectangle(x0, y + Theme.S(34), w, Theme.S(26)), Ar, false, false);
            Theme.Draw(g, Ids.Publisher, Theme.F(10f, FontStyle.Regular), Theme.Muted, new Rectangle(x0, y + Theme.S(60), w, Theme.S(22)), Ar, false, false);
            Color dot = signedBuild ? Theme.Accent : Theme.Danger;
            int dy = y + Theme.S(98);
            int dx = Ar ? x0 + w - Theme.S(10) : x0;
            using (SolidBrush db = new SolidBrush(dot)) g.FillEllipse(db, dx, dy + Theme.S(5), Theme.S(8), Theme.S(8));
            Rectangle tr = Ar ? new Rectangle(x0, dy, w - Theme.S(18), Theme.S(18)) : new Rectangle(x0 + Theme.S(18), dy, w - Theme.S(18), Theme.S(18));
            string line1 = signedBuild ? T("موقّع رقميا", "Digitally signed") : T("نسخة غير موقّعة", "Unsigned build");
            Theme.Draw(g, line1, Theme.F(9f, FontStyle.Bold), signedBuild ? Theme.Text : Theme.Danger, tr, Ar, false, false);
            if (signedBuild)
            {
                string line2 = trustedHere ? T("الشهادة موثوقة على هذا الجهاز", "Certificate trusted on this PC") : T("الشهادة غير مثبّتة كموثوقة على هذا الجهاز", "Certificate not yet trusted on this PC");
                Theme.Draw(g, line2, Theme.F(8.5f, FontStyle.Regular), Theme.Muted, new Rectangle(tr.X, dy + Theme.S(20), tr.Width, Theme.S(18)), Ar, false, false);
                Theme.Draw(g, "SHA-1  " + thumbShort + "…", Theme.F(8.5f, FontStyle.Regular), Theme.Subtle, new Rectangle(tr.X, dy + Theme.S(38), tr.Width, Theme.S(18)), false, false, false);
            }
        }

        string[] Steps()
        {
            return Ar
                ? new string[] { "إيقاف النسخة السابقة إن وجدت", "نسخ ملفات البرنامج", "تجهيز الإعدادات الافتراضية", "إنشاء الاختصارات", "تسجيل البرنامج في Windows" }
                : new string[] { "Stopping any previous copy", "Copying program files", "Preparing default settings", "Creating shortcuts", "Registering with Windows" };
        }

        void PaintPage(Graphics g)
        {
            Rectangle inner = Inner;
            Font h1 = Theme.F(23f, FontStyle.Bold), body = Theme.F(10.5f, FontStyle.Regular), label = Theme.F(8.5f, FontStyle.Bold);
            if (page == 0)
            {
                Theme.Draw(g, T("تثبيت NAS Agent Pro", "Install NAS Agent Pro"), h1, Theme.Text, new Rectangle(inner.X, Theme.S(66), inner.Width, Theme.S(44)), Ar, false, false);
                Theme.Draw(g, T("يتم التثبيت للمستخدم الحالي فقط ودون صلاحيات المسؤول. تستطيع الاحتفاظ ببياناتك وإعداداتك عند الإزالة.", "Installs for the current user only, with no administrator rights. Your data and settings can stay on uninstall."), body, Theme.Muted, new Rectangle(inner.X, Theme.S(116), inner.Width, Theme.S(48)), Ar, false, true);
                Theme.Draw(g, T("مجلد التثبيت", "INSTALL LOCATION"), label, Theme.Subtle, new Rectangle(inner.X, Theme.S(176), inner.Width, Theme.S(18)), Ar, false, false);
            }
            else if (page == 1)
            {
                Theme.Draw(g, T("جارٍ التثبيت", "Installing"), h1, Theme.Text, new Rectangle(inner.X, Theme.S(66), inner.Width, Theme.S(44)), Ar, false, false);
                string[] st = Steps(); int cur = Math.Max(0, Math.Min(st.Length - 1, step));
                Theme.Draw(g, st[cur], body, Theme.Muted, new Rectangle(inner.X, Theme.S(120), inner.Width, Theme.S(26)), Ar, false, false);
                Theme.Draw(g, ((int)Math.Round(pct * 100)) + "%", Theme.F(34f, FontStyle.Bold), Theme.Accent, new Rectangle(inner.X, Theme.S(158), inner.Width, Theme.S(60)), Ar, false, false);
                for (int i = 0; i < st.Length; i++)
                {
                    int y = Theme.S(276 + i * 40); bool done = i < step || pct >= 1.0, now = i == step && pct < 1.0;
                    int cx = Ar ? inner.Right - Theme.S(11) : inner.X + Theme.S(11);
                    Rectangle ring = new Rectangle(cx - Theme.S(11), y, Theme.S(22), Theme.S(22));
                    using (SolidBrush fb = new SolidBrush(done ? Theme.Accent : Theme.Raised)) g.FillEllipse(fb, ring);
                    using (Pen rp = new Pen(done ? Theme.Accent : (now ? Theme.Accent : Theme.BorderStrong), 1.4f)) g.DrawEllipse(rp, ring);
                    if (done) using (Pen ck = new Pen(Theme.OnAccent, 2f)) { g.DrawLines(ck, new Point[] { new Point(ring.X + Theme.S(6), ring.Y + Theme.S(11)), new Point(ring.X + Theme.S(10), ring.Y + Theme.S(15)), new Point(ring.X + Theme.S(16), ring.Y + Theme.S(7)) }); }
                    else if (now) using (SolidBrush nb = new SolidBrush(Theme.Accent)) g.FillEllipse(nb, ring.X + Theme.S(7), ring.Y + Theme.S(7), Theme.S(8), Theme.S(8));
                    int tx = Ar ? inner.X : inner.X + Theme.S(38); int tw = inner.Width - Theme.S(38);
                    Theme.Draw(g, st[i], body, done || now ? Theme.Text : Theme.Subtle, new Rectangle(tx, y, tw, Theme.S(22)), Ar, false, false);
                }
            }
            else
            {
                bool ok = error == null;
                Color c = ok ? Theme.Accent : Theme.Danger;
                Rectangle ring = new Rectangle(Ar ? inner.Right - Theme.S(72) : inner.X, Theme.S(76), Theme.S(72), Theme.S(72));
                Glow(g, new Rectangle(ring.X - Theme.S(40), ring.Y - Theme.S(40), ring.Width + Theme.S(80), ring.Height + Theme.S(80)), c, 40);
                using (SolidBrush fb = new SolidBrush(ok ? Theme.AccentSoft : Color.FromArgb(52, 20, 26))) g.FillEllipse(fb, ring);
                using (Pen rp = new Pen(c, 2f)) g.DrawEllipse(rp, ring);
                using (Pen ck = new Pen(c, 4f))
                {
                    ck.StartCap = LineCap.Round; ck.EndCap = LineCap.Round; ck.LineJoin = LineJoin.Round;
                    if (ok) g.DrawLines(ck, new Point[] { new Point(ring.X + Theme.S(22), ring.Y + Theme.S(37)), new Point(ring.X + Theme.S(32), ring.Y + Theme.S(47)), new Point(ring.X + Theme.S(51), ring.Y + Theme.S(25)) });
                    else { g.DrawLine(ck, ring.X + Theme.S(24), ring.Y + Theme.S(24), ring.X + Theme.S(48), ring.Y + Theme.S(48)); g.DrawLine(ck, ring.X + Theme.S(48), ring.Y + Theme.S(24), ring.X + Theme.S(24), ring.Y + Theme.S(48)); }
                }
                Theme.Draw(g, ok ? T("اكتمل التثبيت", "Installation complete") : T("تعذّر التثبيت", "Installation failed"), h1, Theme.Text, new Rectangle(inner.X, Theme.S(176), inner.Width, Theme.S(44)), Ar, false, false);
                if (ok)
                {
                    Theme.Draw(g, T("تم تثبيت NAS Agent Pro في:", "NAS Agent Pro was installed to:"), body, Theme.Muted, new Rectangle(inner.X, Theme.S(232), inner.Width, Theme.S(24)), Ar, false, false);
                    Theme.Draw(g, opts.Dir, Theme.F(10.5f, FontStyle.Bold), Theme.Text, new Rectangle(inner.X, Theme.S(260), inner.Width, Theme.S(26)), false, false, false);
                    Theme.Draw(g, T("عند أول تشغيل يبدأ الوكيل في الخلفية ثم تفتح النافذة. إعداداتك في مجلد data داخل مجلد التثبيت.", "On first launch the agent starts in the background and the window opens. Your settings live in the data folder inside the install folder."), body, Theme.Muted, new Rectangle(inner.X, Theme.S(310), inner.Width, Theme.S(72)), Ar, false, true);
                }
                else
                {
                    Theme.Draw(g, error ?? "", body, Theme.Muted, new Rectangle(inner.X, Theme.S(232), inner.Width, Theme.S(120)), false, false, true);
                }
            }
        }
    }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            bool silent = false, nolaunch = false, noshort = false, auto = false, trust = false, arabic = true;
            string dir = null, shot = null; int shotPage = 0;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (string.Equals(a, "/S", StringComparison.OrdinalIgnoreCase)) silent = true;
                else if (string.Equals(a, "/nolaunch", StringComparison.OrdinalIgnoreCase)) nolaunch = true;
                else if (string.Equals(a, "/noshortcuts", StringComparison.OrdinalIgnoreCase)) noshort = true;
                else if (string.Equals(a, "/autostart", StringComparison.OrdinalIgnoreCase)) auto = true;
                else if (string.Equals(a, "/trust", StringComparison.OrdinalIgnoreCase)) trust = true;
                else if (a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase)) dir = a.Substring(3).Trim('"');
                else if (string.Equals(a, "/lang=en", StringComparison.OrdinalIgnoreCase) || string.Equals(a, "--lang=en", StringComparison.OrdinalIgnoreCase)) arabic = false;
                else if (string.Equals(a, "--screenshot", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) shot = args[++i];
                else if (a.StartsWith("--page=", StringComparison.OrdinalIgnoreCase)) int.TryParse(a.Substring(7), out shotPage);
            }

            if (silent)
            {
                InstallOptions o = new InstallOptions();
                if (dir != null) o.Dir = dir;
                o.Desktop = !noshort; o.StartMenu = !noshort; o.Autostart = auto; o.Trust = trust; o.Launch = !nolaunch;
                try
                {
                    Installer.Run(o, delegate(double p, int s) { });
                    if (o.Launch) Installer.Launch(o.Dir);
                    Console.WriteLine("installed: " + o.Dir);
                    return 0;
                }
                catch (Exception ex) { Sys.Log("silent install failed: " + ex); return 1; }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            SetupForm f = new SetupForm(arabic);
            if (shot != null)
            {
                f.Opacity = 0; f.ShowInTaskbar = false; f.Show(); Application.DoEvents();
                if (shotPage == 1) f.ShowState(1, 2, 0.46, null);
                else if (shotPage == 2) f.ShowState(2, 4, 1.0, null);
                else if (shotPage == 3) f.ShowState(2, 4, 1.0, "Access to the path is denied.");
                using (Bitmap bmp = new Bitmap(f.ClientSize.Width, f.ClientSize.Height))
                {
                    f.DrawToBitmap(bmp, new Rectangle(0, 0, bmp.Width, bmp.Height));
                    bmp.Save(shot, ImageFormat.Png);
                }
                return 0;
            }
            Application.Run(f);
            return 0;
        }
    }
}
