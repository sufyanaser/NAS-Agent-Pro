// Shared look of the NAS Agent Pro installer and uninstaller: dark studio canvas, mint accent, Arabic first, right-to-left aware.
// C# 5 (the compiler that ships with Windows). No network, no external assets except the embedded logo.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace NasKit
{
    static class Theme
    {
        public static readonly Color Canvas = Color.FromArgb(8, 11, 16);
        public static readonly Color Surface = Color.FromArgb(13, 18, 24);
        public static readonly Color Raised = Color.FromArgb(18, 24, 32);
        public static readonly Color Border = Color.FromArgb(36, 45, 54);
        public static readonly Color BorderStrong = Color.FromArgb(52, 64, 75);
        public static readonly Color Text = Color.FromArgb(245, 247, 251);
        public static readonly Color Muted = Color.FromArgb(143, 153, 166);
        public static readonly Color Subtle = Color.FromArgb(98, 109, 121);
        public static readonly Color Accent = Color.FromArgb(98, 229, 182);
        public static readonly Color AccentStrong = Color.FromArgb(57, 204, 160);
        public static readonly Color AccentSoft = Color.FromArgb(21, 49, 41);
        public static readonly Color OnAccent = Color.FromArgb(7, 17, 14);
        public static readonly Color Danger = Color.FromArgb(255, 120, 133);

        public static double Scale = 1.0;
        public static int S(int v) { return (int)Math.Round(v * Scale); }
        public static Font F(float points, FontStyle style) { return new Font("Segoe UI", points, style, GraphicsUnit.Point); }

        public static void InitScale()
        {
            try { using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) Scale = g.DpiX / 96.0; } catch (Exception) { Scale = 1.0; }
            if (Scale < 1.0) Scale = 1.0;
        }

        public static GraphicsPath Round(Rectangle r, int radius)
        {
            int d = Math.Max(2, radius * 2);
            GraphicsPath p = new GraphicsPath();
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        // Text with the right reading order: Arabic runs right to left and aligns to the right edge; Latin text stays left to right.
        public static void Draw(Graphics g, string text, Font font, Color color, Rectangle r, bool rtl, bool center, bool wrap)
        {
            TextFormatFlags f = TextFormatFlags.NoPadding | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis;
            if (wrap) { f = TextFormatFlags.NoPadding | TextFormatFlags.WordBreak | TextFormatFlags.Top; }
            if (center) f |= TextFormatFlags.HorizontalCenter;
            else if (rtl) f |= TextFormatFlags.Right | TextFormatFlags.RightToLeft;
            else f |= TextFormatFlags.Left;
            if (center && rtl) f |= TextFormatFlags.RightToLeft;
            TextRenderer.DrawText(g, text, font, r, color, f);
        }
    }

    static class Native
    {
        [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);
        [DllImport("user32.dll")] static extern bool ReleaseCapture();
        [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int m, int w, int l);
        public static void Drag(Form f) { ReleaseCapture(); SendMessage(f.Handle, 0xA1, 2, 0); }
        public static Region Rounded(int w, int h, int r) { return Region.FromHrgn(CreateRoundRectRgn(0, 0, w + 1, h + 1, r, r)); }
    }

    class PillButton : Control
    {
        public bool Primary;
        public bool Rtl;
        public string Ar = "", En = "";
        bool hover, down;

        public PillButton()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
            Cursor = Cursors.Hand; TabStop = true; Font = Theme.F(10.5f, FontStyle.Bold);
        }
        public void SetLang(bool ar) { Rtl = ar; Text = ar ? Ar : En; Invalidate(); }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; down = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { down = true; Invalidate(); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { down = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
        protected override bool IsInputKey(Keys k) { return k == Keys.Enter || k == Keys.Space || base.IsInputKey(k); }
        protected override void OnKeyDown(KeyEventArgs e) { if (e.KeyCode == Keys.Enter || e.KeyCode == Keys.Space) { OnClick(EventArgs.Empty); e.Handled = true; } base.OnKeyDown(e); }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent != null ? Parent.BackColor : Theme.Canvas);
            Rectangle r = new Rectangle(0, 0, Width - 1, Height - 1);
            Color fill, line, ink;
            if (!Enabled) { fill = Theme.Raised; line = Theme.Border; ink = Theme.Subtle; }
            else if (Primary) { fill = down ? Theme.AccentStrong : (hover ? Color.FromArgb(124, 238, 197) : Theme.Accent); line = fill; ink = Theme.OnAccent; }
            else { fill = hover ? Theme.Raised : Theme.Surface; line = hover ? Theme.Accent : Theme.BorderStrong; ink = Theme.Text; }
            using (GraphicsPath p = Theme.Round(r, Theme.S(12)))
            {
                using (SolidBrush b = new SolidBrush(fill)) g.FillPath(b, p);
                using (Pen pen = new Pen(line, 1f)) g.DrawPath(pen, p);
            }
            if (Focused && Enabled) using (GraphicsPath p2 = Theme.Round(new Rectangle(2, 2, Width - 5, Height - 5), Theme.S(10))) using (Pen fp = new Pen(Color.FromArgb(140, Theme.Accent), 1f)) g.DrawPath(fp, p2);
            Theme.Draw(g, Text, Font, ink, new Rectangle(0, 0, Width, Height), Rtl, true, false);
        }
    }

    class Switch : Control
    {
        public bool Checked;
        public bool Rtl;
        public string Hint = "";
        public string Ar = "", En = "", HintAr = "", HintEn = "";
        public event EventHandler Changed;

        public Switch()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
            Cursor = Cursors.Hand; TabStop = true; Font = Theme.F(10f, FontStyle.Regular);
        }
        public void SetLang(bool ar) { Rtl = ar; Text = ar ? Ar : En; Hint = ar ? HintAr : HintEn; Invalidate(); }
        void Toggle() { Checked = !Checked; Invalidate(); if (Changed != null) Changed(this, EventArgs.Empty); }
        protected override void OnClick(EventArgs e) { Toggle(); base.OnClick(e); }
        protected override bool IsInputKey(Keys k) { return k == Keys.Space || base.IsInputKey(k); }
        protected override void OnKeyDown(KeyEventArgs e) { if (e.KeyCode == Keys.Space) { Toggle(); e.Handled = true; } base.OnKeyDown(e); }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent != null ? Parent.BackColor : Theme.Canvas);
            int tw = Theme.S(38), th = Theme.S(22);
            int ty = (Height - th) / 2;
            if (Hint.Length > 0) ty = Theme.S(2);
            int tx = Rtl ? Width - tw - 1 : 1;
            Rectangle track = new Rectangle(tx, ty, tw, th);
            using (GraphicsPath p = Theme.Round(track, th / 2))
            {
                using (SolidBrush b = new SolidBrush(Checked ? Theme.Accent : Theme.Raised)) g.FillPath(b, p);
                using (Pen pen = new Pen(Checked ? Theme.Accent : Theme.BorderStrong, 1f)) g.DrawPath(pen, p);
            }
            int kd = th - Theme.S(6);
            int kx = Checked ? track.Right - kd - Theme.S(3) : track.X + Theme.S(3);
            using (SolidBrush kb = new SolidBrush(Checked ? Theme.OnAccent : Theme.Muted)) g.FillEllipse(kb, kx, ty + Theme.S(3), kd, kd);
            if (Focused) using (Pen fp = new Pen(Color.FromArgb(140, Theme.Accent), 1f)) g.DrawRectangle(fp, 0, 0, Width - 1, Height - 1);
            int gap = Theme.S(14);
            int textX = Rtl ? 0 : tw + gap;
            int textW = Width - tw - gap;
            Rectangle tr = new Rectangle(textX, Hint.Length > 0 ? 0 : 0, textW, Hint.Length > 0 ? Theme.S(24) : Height);
            Theme.Draw(g, Text, Font, Theme.Text, tr, Rtl, false, false);
            if (Hint.Length > 0) Theme.Draw(g, Hint, Theme.F(8.5f, FontStyle.Regular), Theme.Muted, new Rectangle(textX, Theme.S(24), textW, Height - Theme.S(24)), Rtl, false, true);
        }
    }

    class Rail : Control
    {
        public double Value;
        public Rail()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }
        public bool Rtl;
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent != null ? Parent.BackColor : Theme.Canvas);
            Rectangle track = new Rectangle(0, 0, Width - 1, Height - 1);
            using (GraphicsPath p = Theme.Round(track, Height / 2)) using (SolidBrush b = new SolidBrush(Theme.Raised)) g.FillPath(b, p);
            int w = (int)Math.Round((Width - 1) * Math.Max(0, Math.Min(1, Value)));
            if (w > Height)
            {
                Rectangle fill = Rtl ? new Rectangle(Width - 1 - w, 0, w, Height - 1) : new Rectangle(0, 0, w, Height - 1);
                using (GraphicsPath p = Theme.Round(fill, Height / 2))
                using (LinearGradientBrush lb = new LinearGradientBrush(fill, Theme.AccentStrong, Theme.Accent, Rtl ? LinearGradientMode.Horizontal : LinearGradientMode.Horizontal))
                    g.FillPath(lb, p);
            }
        }
    }

    // Borderless window with the dark canvas, a drag area and a close mark. Pages are drawn by the derived form.
    class StudioForm : Form
    {
        public bool Ar = true;
        protected Rectangle CloseRect;
        public StudioForm(int w, int h)
        {
            FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(Theme.S(w), Theme.S(h)); BackColor = Theme.Canvas; DoubleBuffered = true; ShowInTaskbar = true;
            Font = Theme.F(10f, FontStyle.Regular);
            Region = Native.Rounded(ClientSize.Width, ClientSize.Height, Theme.S(22));
        }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                if (CloseRect.Contains(e.Location)) { OnCloseRequested(); return; }
                if (e.Y < Theme.S(56)) Native.Drag(this);
            }
            base.OnMouseDown(e);
        }
        protected virtual void OnCloseRequested() { Close(); }
        protected void PaintFrame(Graphics g)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (Pen p = new Pen(Theme.BorderStrong, 1f)) g.DrawPath(p, Theme.Round(new Rectangle(0, 0, Width - 1, Height - 1), Theme.S(22)));
            int s = Theme.S(30);
            int x = Ar ? Theme.S(18) : Width - s - Theme.S(18);
            CloseRect = new Rectangle(x, Theme.S(16), s, s);
            using (Pen cp = new Pen(Theme.Muted, 1.6f))
            {
                int pad = Theme.S(10);
                g.DrawLine(cp, CloseRect.X + pad, CloseRect.Y + pad, CloseRect.Right - pad, CloseRect.Bottom - pad);
                g.DrawLine(cp, CloseRect.Right - pad, CloseRect.Y + pad, CloseRect.X + pad, CloseRect.Bottom - pad);
            }
        }
        public static void Glow(Graphics g, Rectangle area, Color c, int alpha)
        {
            using (GraphicsPath gp = new GraphicsPath())
            {
                gp.AddEllipse(area);
                using (PathGradientBrush pg = new PathGradientBrush(gp))
                {
                    pg.CenterColor = Color.FromArgb(alpha, c); pg.SurroundColors = new Color[] { Color.FromArgb(0, c) };
                    g.FillEllipse(pg, area);
                }
            }
        }
        public static void Logo(Graphics g, Image logo, Rectangle r)
        {
            if (logo == null) return;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            using (GraphicsPath p = Theme.Round(r, r.Width / 4))
            {
                GraphicsState st = g.Save(); g.SetClip(p, CombineMode.Intersect);
                g.DrawImage(logo, r); g.Restore(st);
                using (Pen pen = new Pen(Color.FromArgb(90, Theme.Accent), 1f)) g.DrawPath(pen, p);
            }
        }
    }
}
