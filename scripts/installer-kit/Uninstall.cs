// NAS Agent Pro Uninstall: same studio look as Setup. Keeps data\ and logs\ unless told otherwise.
// Silent mode: /S [/purge]. Test mode: --screenshot <out.png> [--page=0|2] [--lang=en]
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace NasKit
{
    class UninstallForm : StudioForm
    {
        int page; double pct; string error;
        Image logo; string dir; string self; bool relocated; bool working;
        PillButton btnRemove, btnCancel, btnFinish;
        Switch swKeep; Rail rail;

        public UninstallForm(bool arabic, string installDir, string selfPath, bool isRelocated)
            : base(640, 420)
        {
            Ar = arabic; dir = installDir; self = selfPath; relocated = isRelocated;
            Theme.InitScale();
            ClientSize = new Size(Theme.S(640), Theme.S(420));
            Region = Native.Rounded(ClientSize.Width, ClientSize.Height, Theme.S(22));
            Text = "NAS Agent Pro Uninstall";
            try { byte[] l = Sys.Resource("logo.png"); if (l != null) logo = Image.FromStream(new MemoryStream(l)); } catch (Exception) { }
            try { Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); } catch (Exception) { }
            btnRemove = new PillButton(); btnRemove.Ar = "إزالة"; btnRemove.En = "Uninstall"; btnRemove.Primary = true;
            btnCancel = new PillButton(); btnCancel.Ar = "إلغاء"; btnCancel.En = "Cancel";
            btnFinish = new PillButton(); btnFinish.Ar = "إنهاء"; btnFinish.En = "Finish"; btnFinish.Primary = true;
            swKeep = new Switch(); swKeep.Ar = "الاحتفاظ بإعداداتي وبياناتي"; swKeep.En = "Keep my settings and data";
            swKeep.HintAr = "المجلدان data و logs يبقيان، وتستطيع حذفهما يدويا"; swKeep.HintEn = "The data and logs folders stay; you can delete them yourself"; swKeep.Checked = true;
            rail = new Rail();
            btnRemove.Click += delegate { Start(); };
            btnCancel.Click += delegate { Close(); };
            btnFinish.Click += delegate { Close(); };
            foreach (Control c in new Control[] { btnRemove, btnCancel, btnFinish, swKeep, rail }) Controls.Add(c);
            ApplyLang();
        }

        string T(string ar, string en) { return Ar ? ar : en; }
        Rectangle Inner { get { int pad = Theme.S(44); return new Rectangle(pad, 0, Width - 2 * pad, Height); } }

        void ApplyLang()
        {
            btnRemove.SetLang(Ar); btnCancel.SetLang(Ar); btnFinish.SetLang(Ar); swKeep.SetLang(Ar); rail.Rtl = Ar;
            Layout2(); Invalidate(true);
        }

        void Layout2()
        {
            Rectangle inner = Inner; int bw = Theme.S(140), bh = Theme.S(46), by = Theme.S(340);
            Rectangle primary = Ar ? new Rectangle(inner.X, by, bw, bh) : new Rectangle(inner.Right - bw, by, bw, bh);
            Rectangle second = Ar ? new Rectangle(inner.X + bw + Theme.S(12), by, Theme.S(110), bh) : new Rectangle(inner.Right - bw - Theme.S(12) - Theme.S(110), by, Theme.S(110), bh);
            btnRemove.Bounds = primary; btnFinish.Bounds = primary; btnCancel.Bounds = second;
            btnRemove.Visible = btnCancel.Visible = swKeep.Visible = page == 0;
            btnFinish.Visible = page == 2; rail.Visible = page == 1;
            swKeep.Bounds = new Rectangle(inner.X, Theme.S(236), inner.Width, Theme.S(52));
            rail.Bounds = new Rectangle(inner.X, Theme.S(236), inner.Width, Theme.S(10));
        }

        protected override void OnCloseRequested() { if (!working) Close(); }

        public void ShowState(int p, double v, string err) { page = p; pct = v; rail.Value = v; error = err; Layout2(); Invalidate(true); }

        void Start()
        {
            bool keep = swKeep.Checked; page = 1; working = true; Layout2(); Invalidate(true);
            Thread t = new Thread(delegate()
            {
                try
                {
                    Remover.Run(dir, keep, delegate(double p) { BeginInvoke(new Action(delegate { pct = p; rail.Value = p; rail.Invalidate(); Invalidate(); })); });
                    BeginInvoke(new Action(delegate { working = false; page = 2; error = null; Layout2(); Invalidate(true); }));
                }
                catch (Exception ex)
                {
                    Sys.Log("uninstall failed: " + ex);
                    BeginInvoke(new Action(delegate { working = false; page = 2; error = ex.Message; Layout2(); Invalidate(true); }));
                }
            });
            t.IsBackground = true; t.Start();
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            base.OnFormClosed(e);
            if (relocated) Remover.DeleteSelfLater(self);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias; g.Clear(Theme.Canvas);
            Glow(g, new Rectangle(Width / 2 - Theme.S(300), -Theme.S(200), Theme.S(600), Theme.S(360)), Theme.Accent, 34);
            Rectangle inner = Inner;
            Font h1 = Theme.F(21f, FontStyle.Bold), body = Theme.F(10.5f, FontStyle.Regular);
            int ls = Theme.S(56);
            Rectangle lr = Ar ? new Rectangle(inner.Right - ls, Theme.S(56), ls, ls) : new Rectangle(inner.X, Theme.S(56), ls, ls);
            Logo(g, logo, lr);
            Rectangle tx = Ar ? new Rectangle(inner.X, Theme.S(60), inner.Width - ls - Theme.S(18), Theme.S(48)) : new Rectangle(inner.X + ls + Theme.S(18), Theme.S(60), inner.Width - ls - Theme.S(18), Theme.S(48));
            string title = page == 0 ? T("إزالة NAS Agent Pro", "Uninstall NAS Agent Pro") : (page == 1 ? T("جارٍ الإزالة", "Removing") : (error == null ? T("تمت الإزالة", "Removed") : T("تعذّرت الإزالة", "Uninstall failed")));
            Theme.Draw(g, title, h1, Theme.Text, tx, Ar, false, false);
            if (page == 0)
            {
                Theme.Draw(g, T("سيتم إيقاف البرنامج وحذف ملفاته واختصاراته وتسجيله في Windows.", "The program is stopped and its files, shortcuts and Windows registration are removed."), body, Theme.Muted, new Rectangle(inner.X, Theme.S(136), inner.Width, Theme.S(60)), Ar, false, true);
                Theme.Draw(g, dir, Theme.F(9.5f, FontStyle.Regular), Theme.Subtle, new Rectangle(inner.X, Theme.S(196), inner.Width, Theme.S(22)), false, false, false);
            }
            else if (page == 1)
            {
                Theme.Draw(g, ((int)Math.Round(pct * 100)) + "%", Theme.F(30f, FontStyle.Bold), Theme.Accent, new Rectangle(inner.X, Theme.S(150), inner.Width, Theme.S(56)), Ar, false, false);
            }
            else
            {
                Theme.Draw(g, error == null ? T("تمت إزالة البرنامج من هذا الجهاز.", "The program was removed from this PC.") : error, body, error == null ? Theme.Muted : Theme.Danger, new Rectangle(inner.X, Theme.S(150), inner.Width, Theme.S(100)), error == null && Ar, false, true);
            }
            PaintFrame(g);
        }
    }

    static class Remover
    {
        public static void Run(string dir, bool keep, Action<double> progress)
        {
            Sys.Log("uninstall " + dir + " keep=" + keep);
            progress(0.05);
            Sys.StopProcessesUnder(dir);
            progress(0.25);
            string thumb = null;
            try { using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Ids.UninstallKey)) { if (k != null) thumb = k.GetValue("PublisherThumbprint") as string; } } catch (Exception) { }
            Sys.DeleteFileRetry(Ids.DesktopLink);
            Sys.DeleteDirRetry(Ids.StartMenuDir, true);
            try { using (RegistryKey run = Registry.CurrentUser.OpenSubKey(Ids.RunKey, true)) { if (run != null) run.DeleteValue(Ids.RunName, false); } } catch (Exception) { }
            // The daemon's supervising task goes only when it is this copy's (another folder's task is not ours to remove).
            try { string task = Sys.ExportTask(Ids.DaemonTask); if (task != null && task.IndexOf(dir, StringComparison.OrdinalIgnoreCase) >= 0) Sys.DeleteTask(Ids.DaemonTask); } catch (Exception) { }
            progress(0.45);
            if (!string.IsNullOrEmpty(thumb)) Sys.RemoveCertificate(thumb);
            progress(0.6);
            if (Directory.Exists(dir))
            {
                foreach (string e in Directory.GetFileSystemEntries(dir))
                {
                    string name = Path.GetFileName(e);
                    if (keep && (name.Equals("data", StringComparison.OrdinalIgnoreCase) || name.Equals("logs", StringComparison.OrdinalIgnoreCase))) continue;
                    if (Directory.Exists(e)) Sys.DeleteDirRetry(e, true); else Sys.DeleteFileRetry(e);
                }
                if (!keep) Sys.DeleteDirRetry(dir, true);
            }
            if (!keep) Sys.DeleteDirRetry(Path.Combine(Ids.LocalApp, "NAS Agent Pro"), true);
            progress(0.9);
            try { Registry.CurrentUser.DeleteSubKeyTree(Ids.UninstallKey, false); } catch (Exception) { }
            progress(1.0);
            Sys.Log("uninstall done");
        }

        public static void DeleteSelfLater(string self)
        {
            try
            {
                ProcessStartInfo p = new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 >nul & del /f /q \"" + self + "\"");
                p.CreateNoWindow = true; p.UseShellExecute = false; Process.Start(p);
            }
            catch (Exception) { }
        }
    }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            bool silent = false, purge = false, arabic = true, relocated = false;
            string dir = null, shot = null; int shotPage = 0;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (string.Equals(a, "/S", StringComparison.OrdinalIgnoreCase)) silent = true;
                else if (string.Equals(a, "/purge", StringComparison.OrdinalIgnoreCase)) purge = true;
                else if (string.Equals(a, "/relocated", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) { relocated = true; dir = args[++i]; }
                else if (string.Equals(a, "/lang=en", StringComparison.OrdinalIgnoreCase) || string.Equals(a, "--lang=en", StringComparison.OrdinalIgnoreCase)) arabic = false;
                else if (string.Equals(a, "--screenshot", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) shot = args[++i];
                else if (a.StartsWith("--page=", StringComparison.OrdinalIgnoreCase)) int.TryParse(a.Substring(7), out shotPage);
            }
            string self = Assembly.GetExecutingAssembly().Location;
            if (dir == null) dir = Path.GetDirectoryName(self);
            if (shot != null && dir == null) dir = Ids.DefaultDir;

            // The running exe lives inside the folder it removes: continue from a temp copy.
            if (!relocated && shot == null && self.StartsWith(dir, StringComparison.OrdinalIgnoreCase))
            {
                string tmp = Path.Combine(Path.GetTempPath(), "NASAgentPro-uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
                File.Copy(self, tmp, true);
                string rest = silent ? " /S" : ""; if (purge) rest += " /purge"; if (!arabic) rest += " /lang=en";
                ProcessStartInfo p = new ProcessStartInfo(tmp, "/relocated \"" + dir + "\"" + rest);
                p.UseShellExecute = false; Process.Start(p);
                return 0;
            }

            if (silent)
            {
                try { Remover.Run(dir, !purge, delegate(double v) { }); if (relocated) Remover.DeleteSelfLater(self); return 0; }
                catch (Exception ex) { Sys.Log("silent uninstall failed: " + ex); return 1; }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            UninstallForm f = new UninstallForm(arabic, dir, self, relocated);
            if (shot != null)
            {
                f.Opacity = 0; f.ShowInTaskbar = false; f.Show(); Application.DoEvents();
                if (shotPage == 2) f.ShowState(2, 1.0, null);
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
