# Long-running Windows desktop host for NAS Agent Pro. It is started once by the daemon and answers one JSON request per line on stdin
# with one JSON line on stdout: { id, ok, result } or { id, ok: false, error }. Nothing else is ever written to stdout.
# It runs at the signed-in user's normal privilege. It reads the screen and windows, manages the windows of permitted applications (focus, size,
# position, launch, polite close), searches and operates their controls through UI Automation, and sends keyboard and mouse input to them
# (actions uia_find, uia_act, input). Input goes only to a window of a permitted application that is in the foreground after focusing it, at
# points inside that window that no other application's window covers, through SendInput: text as Unicode (any language, any keyboard layout),
# shortcuts as fixed virtual-key codes from an allowlist (never the Windows key, never Ctrl+Alt). The input and UI Automation helpers
# (desktop-input.cs, desktop-uia.cs) are compiled on the first such request, so screen pictures do not pay for them.
param()
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class NasWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(Point p, uint flags);

  public static Rectangle VisibleBounds(IntPtr h) {
    RECT r;
    // The frame the user sees (without the invisible resize border Windows 10 and 11 add).
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
    return new Rectangle(r.L, r.T, r.R - r.L, r.B - r.T);
  }
  public static string Title(IntPtr h) { var s = new System.Text.StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static double ScaleOf(Screen s) {
    try { uint x, y; var m = MonitorFromPoint(new Point(s.Bounds.X + 1, s.Bounds.Y + 1), 2); if (GetDpiForMonitor(m, 0, out x, out y) == 0 && x > 0) return Math.Round(x / 96.0, 2); } catch { }
    return 1.0;
  }
}

public class NasFit {
  public string Mime; public string Base64; public int Width; public int Height; public double Scale; public int Quality; public int Chars; public bool OverBudget;
}

public static class NasVision {
  class Entry { public Bitmap Bmp; public DateTime At; }
  static readonly Dictionary<string, Entry> store = new Dictionary<string, Entry>();
  public static int MaxEntries = 12;
  public static TimeSpan Ttl = TimeSpan.FromMinutes(5);

  static void Sweep() {
    var old = store.Where(kv => DateTime.UtcNow - kv.Value.At > Ttl).Select(kv => kv.Key).ToList();
    foreach (var k in old) Drop(k);
    while (store.Count >= MaxEntries) Drop(store.OrderBy(kv => kv.Value.At).First().Key);
  }
  public static void Drop(string id) { Entry e; if (store.TryGetValue(id, out e)) { e.Bmp.Dispose(); store.Remove(id); } }
  static string Put(Bitmap bmp) { Sweep(); var id = Guid.NewGuid().ToString("N").Substring(0, 12); store[id] = new Entry { Bmp = bmp, At = DateTime.UtcNow }; return id; }
  static Bitmap Get(string id) { Entry e; if (!store.TryGetValue(id, out e)) throw new Exception("The capture has expired or does not exist"); e.At = DateTime.UtcNow; return e.Bmp; }

  public static Rectangle VirtualScreen() { return SystemInformation.VirtualScreen; }

  public static string Capture(Rectangle r) {
    var v = VirtualScreen();
    r.Intersect(v);
    if (r.Width < 1 || r.Height < 1) throw new Exception("The area is outside every screen");
    var bmp = new Bitmap(r.Width, r.Height, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(r.X, r.Y, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
    return Put(bmp);
  }
  public static string AddExternal(byte[] data) {
    using (var ms = new MemoryStream(data)) using (var img = Image.FromStream(ms)) {
      var bmp = new Bitmap(img.Width, img.Height, PixelFormat.Format24bppRgb);
      using (var g = Graphics.FromImage(bmp)) { g.Clear(Color.White); g.DrawImage(img, 0, 0, img.Width, img.Height); }
      return Put(bmp);
    }
  }
  public static Size SizeOf(string id) { var b = Get(id); return b.Size; }
  /// Paints a screen rectangle black in a stored capture whose top-left corner was at (originX, originY); 1 if any part was covered.
  public static int Blackout(string id, int originX, int originY, Rectangle screen) {
    var b = Get(id);
    var r = new Rectangle(screen.X - originX, screen.Y - originY, screen.Width, screen.Height);
    r.Intersect(new Rectangle(0, 0, b.Width, b.Height));
    if (r.Width < 1 || r.Height < 1) return 0;
    using (var g = Graphics.FromImage(b)) g.FillRectangle(Brushes.Black, r);
    return 1;
  }

  static ImageCodecInfo Jpeg = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
  static byte[] Encode(Bitmap b, bool png, int quality) {
    using (var ms = new MemoryStream()) {
      if (png) b.Save(ms, ImageFormat.Png);
      else { var p = new EncoderParameters(1); p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality); b.Save(ms, Jpeg, p); }
      return ms.ToArray();
    }
  }
  static int Chars(byte[] bytes) { return (bytes.Length + 2) / 3 * 4; }
  static Bitmap Resize(Bitmap src, double scale) {
    if (scale >= 0.999) return src;
    int w = Math.Max(1, (int)Math.Round(src.Width * scale)), h = Math.Max(1, (int)Math.Round(src.Height * scale));
    var dst = new Bitmap(w, h, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(dst)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.SmoothingMode = SmoothingMode.HighQuality; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.DrawImage(src, 0, 0, w, h); }
    return dst;
  }

  /// Fits a region of a stored image under a size budget (base64 characters). Per size step it tries lossless PNG first, then JPEG at falling quality;
  /// it only shrinks the picture when quality alone cannot reach the budget, because legible text matters more than pixels.
  public static NasFit Fit(string id, Rectangle region, int budget, bool allowPng) {
    var full = Get(id);
    region.Intersect(new Rectangle(0, 0, full.Width, full.Height));
    if (region.Width < 1 || region.Height < 1) throw new Exception("The region is outside the capture");
    Bitmap crop = (region.Width == full.Width && region.Height == full.Height) ? full : full.Clone(region, PixelFormat.Format24bppRgb);
    try {
      double[] scales = { 1.0, 0.85, 0.72, 0.6, 0.5, 0.42, 0.35, 0.28, 0.22, 0.17 };
      int[] qualities = { 85, 72, 60, 48, 40 };
      bool pngHopeless = !allowPng;
      NasFit best = null;
      foreach (var s in scales) {
        var scaled = Resize(crop, s);
        try {
          if (!pngHopeless) {
            var png = Encode(scaled, true, 0); int c = Chars(png);
            if (c <= budget) return Make("image/png", png, scaled, s, 100, c, false);
            if (c > budget * 4L) pngHopeless = true;
          }
          foreach (var q in qualities) {
            var jpg = Encode(scaled, false, q); int c = Chars(jpg);
            if (best == null || c < best.Chars) best = Make("image/jpeg", jpg, scaled, s, q, c, true);
            if (c <= budget) return Make("image/jpeg", jpg, scaled, s, q, c, false);
          }
        } finally { if (!object.ReferenceEquals(scaled, crop)) scaled.Dispose(); }
      }
      return best; // smaller than anything else tried, but still over the budget (flagged)
    } finally { if (!object.ReferenceEquals(crop, full)) crop.Dispose(); }
  }
  static NasFit Make(string mime, byte[] bytes, Bitmap shown, double scale, int quality, int chars, bool over) {
    return new NasFit { Mime = mime, Base64 = Convert.ToBase64String(bytes), Width = shown.Width, Height = shown.Height, Scale = Math.Round(scale, 3), Quality = quality, Chars = chars, OverBudget = false };
  }
  public static NasFit MarkOver(NasFit f, int budget) { if (f != null) f.OverBudget = f.Chars > budget; return f; }
  /// The whole reply line for a stored capture as lossless PNG, scaled down to maxWidth when it is wider (200 or more; 0 keeps the size):
  /// the picture a computer_task screenshot step writes to its .png file. Like FitReply, every field is a number, a fixed word or base64.
  public static string PngReply(string rid, string id, int maxWidth) {
    var full = Get(id);
    var shown = (maxWidth >= 200 && full.Width > maxWidth) ? Resize(full, (double)maxWidth / full.Width) : full;
    try {
      var bytes = Encode(shown, true, 0);
      return "{\"rid\":" + rid + ",\"ok\":true,\"result\":{\"mime\":\"image/png\",\"width\":" + shown.Width + ",\"height\":" + shown.Height + ",\"data\":\"" + Convert.ToBase64String(bytes) + "\"}}";
    } finally { if (!object.ReferenceEquals(shown, full)) shown.Dispose(); }
  }
  /// The whole reply line for a fit, written directly: every field is a number, a fixed word or base64, so nothing needs escaping.
  public static string FitReply(string id, NasFit f, Rectangle region) {
    var inv = System.Globalization.CultureInfo.InvariantCulture;
    return "{\"rid\":" + id + ",\"ok\":true,\"result\":{\"mime\":\"" + f.Mime + "\",\"width\":" + f.Width + ",\"height\":" + f.Height + ",\"scale\":" + f.Scale.ToString(inv)
      + ",\"quality\":" + f.Quality + ",\"chars\":" + f.Chars + ",\"overBudget\":" + (f.OverBudget ? "true" : "false")
      + ",\"region\":[" + region.X + "," + region.Y + "," + region.Width + "," + region.Height + "],\"data\":\"" + f.Base64 + "\"}}";
  }
}
public class NasTop { public IntPtr Handle; public uint Pid; public IntPtr Owner; }

public static class NasMgr {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);

  /// Visible, unowned top-level windows: what the taskbar and Alt+Tab show.
  public static List<NasTop> TopWindows() {
    var list = new List<NasTop>();
    EnumWindows((h, l) => {
      // Unowned windows, and owned ones with a title: an application's dialogs (Photoshop's New Document, for example) are windows of their own.
      if (!NasWin.IsWindowVisible(h)) return true;
      var owner = GetWindow(h, 4);
      if (owner == IntPtr.Zero || NasWin.Title(h).Length > 0) { uint pid; NasWin.GetWindowThreadProcessId(h, out pid); list.Add(new NasTop { Handle = h, Pid = pid, Owner = owner }); }
      return true;
    }, IntPtr.Zero);
    return list;
  }

  /// Moves and sizes so that the visible frame (without the invisible resize border) gets exactly the requested rectangle.
  public static void Place(IntPtr h, int x, int y, int w, int hh) {
    if (NasWin.IsIconic(h) || IsZoomed(h)) ShowWindow(h, 9);
    NasWin.RECT full; NasWin.GetWindowRect(h, out full);
    var seen = NasWin.VisibleBounds(h);
    int left = seen.X - full.L, top = seen.Y - full.T, right = full.R - seen.Right, bottom = full.B - seen.Bottom;
    SetWindowPos(h, IntPtr.Zero, x - left, y - top, w + left + right, hh + top + bottom, 0x0004 | 0x0010); // no z-order change, no activation
  }

  /// Brings a window to the foreground without sending keys: the calling thread joins the foreground thread's input queue for the call.
  public static bool Focus(IntPtr h) {
    if (NasWin.IsIconic(h)) ShowWindow(h, 9);
    uint pid; var fg = GetForegroundWindow();
    uint fgThread = fg == IntPtr.Zero ? 0 : NasWin.GetWindowThreadProcessId(fg, out pid);
    uint me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(me, fgThread, false); }
    return GetForegroundWindow() == h;
  }

  /// Asks a window to close, as its close button would; the application may still ask to save.
  public static void RequestClose(IntPtr h) { PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); }
}
"@
[void][NasWin]::SetProcessDPIAware()

function Get-AllowedWindow($handle, $allowed) {
  $h = [IntPtr][int64]$handle
  if (-not [NasWin]::IsWindow($h)) { throw 'The window does not exist' }
  if (-not [NasWin]::IsWindowVisible($h)) { throw 'The window is not visible' }
  $procId = 0; [void][NasWin]::GetWindowThreadProcessId($h, [ref]$procId)
  $name = ((Get-Process -Id $procId -ErrorAction Stop).ProcessName + '.exe').ToLower()
  if (@($allowed | ForEach-Object { $_.ToLower() }) -notcontains $name) { throw 'The window belongs to an application that is not permitted' }
  [pscustomobject]@{ handle = $h; app = $name; pid = $procId }
}

function Get-WindowState($h, $app, $procId) {
  $b = [NasWin]::VisibleBounds($h)
  $screens = [System.Windows.Forms.Screen]::AllScreens
  $screen = [System.Windows.Forms.Screen]::FromHandle($h)
  @{ handle = [int64]$h; title = [NasWin]::Title($h); app = $app; pid = $procId; minimized = [NasWin]::IsIconic($h); maximized = [NasMgr]::IsZoomed($h)
     foreground = ([NasMgr]::GetForegroundWindow() -eq $h); display = [array]::IndexOf($screens, $screen); bounds = @($b.X, $b.Y, $b.Width, $b.Height) }
}

# Windows of the permitted applications, by process name (a launcher process may hand its window to another process of the same name).
function Get-AppWindows($allowed) {
  $names = @{}
  foreach ($p in Get-Process -ErrorAction SilentlyContinue) { $n = ($p.ProcessName + '.exe').ToLower(); if (@($allowed) -contains $n) { $names[[uint32]$p.Id] = $n } }
  @([NasMgr]::TopWindows() | Where-Object { $names.ContainsKey($_.Pid) } | ForEach-Object {
    $state = Get-WindowState $_.Handle $names[$_.Pid] ([int]$_.Pid)
    if ($_.Owner -ne [IntPtr]::Zero) { $state.owner = [int64]$_.Owner }
    $state
  })
}

# Where a permitted application is started from: a path the owner configured, the App Paths registration, or the Windows folders. The PATH
# variable is never searched, so a program placed in a user-writable folder on PATH cannot stand in for a permitted application.
function Resolve-AppPath($app, $launchPaths) {
  if ($launchPaths -and $launchPaths.$app) { $p = [string]$launchPaths.$app; if (Test-Path -LiteralPath $p -PathType Leaf) { return $p } }
  foreach ($root in 'HKCU:', 'HKLM:') {
    $key = "$root\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$app"
    if (Test-Path -LiteralPath $key) { $p = [Environment]::ExpandEnvironmentVariables(([string](Get-Item -LiteralPath $key).GetValue('')).Trim('"')); if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { return $p } }
  }
  foreach ($dir in [Environment]::SystemDirectory, $env:SystemRoot) { $p = Join-Path $dir $app; if (Test-Path -LiteralPath $p -PathType Leaf) { return $p } }
  return $null
}

# ---- input and UI Automation ---------------------------------------------------------------------------------------------------------
$script:InputReady = $false
function Initialize-Input {
  if ($script:InputReady) { return }
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
  Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'desktop-input.cs')))
  $refs = @([System.Windows.Automation.AutomationElement].Assembly.Location, [System.Windows.Automation.ControlType].Assembly.Location, [System.Windows.Rect].Assembly.Location)
  Add-Type -ReferencedAssemblies $refs -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'desktop-uia.cs')))
  $script:InputReady = $true
}

# The emergency stop is a file in the state directory; it is checked again between the parts of a long action.
function Assert-NotStopped($stopFile) { if ($stopFile -and (Test-Path -LiteralPath ([string]$stopFile))) { throw 'Desktop control was stopped by the emergency stop; input was not sent' } }

# Keys that may be pressed, by name; letters, digits and F1-F12 are handled below. Modifiers are Ctrl, Shift and Alt only (never the Windows key).
$script:NamedKeys = @{ enter = 0x0D; tab = 0x09; escape = 0x1B; backspace = 0x08; delete = 0x2E; insert = 0x2D; home = 0x24; end = 0x23
  pageup = 0x21; pagedown = 0x22; up = 0x26; down = 0x28; left = 0x25; right = 0x27; space = 0x20 }
$script:ModifierKeys = @{ ctrl = 0x11; shift = 0x10; alt = 0x12 }
function Get-KeySpec($mods, $key) {
  $m = @(@($mods) | Where-Object { $_ } | ForEach-Object { ([string]$_).ToLower() } | Select-Object -Unique)
  foreach ($x in $m) { if (-not $script:ModifierKeys.ContainsKey($x)) { throw "The modifier $x is not permitted (ctrl, shift and alt only)" } }
  $k = ([string]$key).ToLower()
  if ($k -match '^[a-z0-9]$') { $vk = [int][char]$k.ToUpper() }
  elseif ($k -match '^f([1-9]|1[0-2])$') { $vk = 0x6F + [int]$Matches[1] }
  elseif ($script:NamedKeys.ContainsKey($k)) { $vk = $script:NamedKeys[$k] }
  else { throw "The key $key is not in the permitted set" }
  if ($m -contains 'ctrl' -and $m -contains 'alt') { throw 'Ctrl+Alt combinations are not permitted' }
  if ($m -contains 'alt' -and @('f4', 'tab', 'escape', 'space') -contains $k) { throw "Alt+$k acts on windows, not inside one, and is not permitted" }
  if ($m -contains 'ctrl' -and $k -eq 'escape') { throw 'Ctrl+Escape is not permitted' }
  $codes = @(); foreach ($name in 'ctrl', 'shift', 'alt') { if ($m -contains $name) { $codes += $script:ModifierKeys[$name] } }
  @{ mods = [uint16[]]$codes; vk = [uint16]$vk }
}

# A screen point for input: an element id from uia_find, or x, y in window coordinates (screen coordinates when coords is 'screen').
# It must be inside the window, and the window at that point must belong to the same process (not covered by another application).
function Resolve-Point($w, $bounds, $element, $x, $y, $coords) {
  if ($element) { $p = [NasUia]::ClickPoint([int64]$w.handle, [int]$w.pid, [string]$element); $px = $p[0]; $py = $p[1] }
  elseif ($null -ne $x -and $null -ne $y) { $px = [int]$x; $py = [int]$y; if ([string]$coords -ne 'screen') { $px += $bounds.X; $py += $bounds.Y } }
  else { throw 'A point is needed: x and y, or an element id' }
  if (-not $bounds.Contains($px, $py)) { throw 'The point is outside the permitted window; no input was sent' }
  $owner = [NasSend]::Pid([NasSend]::RootAt($px, $py))
  if ($owner -ne [uint32]$w.pid) { throw 'A window of another application covers that point; no input was sent' }
  , @($px, $py)
}

function Assert-Foreground($w) {
  $fg = [NasSend]::GetForegroundWindow()
  if ($fg -ne $w.handle -and [NasSend]::Pid($fg) -ne [uint32]$w.pid) { throw 'The permitted window is no longer in the foreground; input was stopped' }
}

function Invoke-Input($a) {
  $w = Get-AllowedWindow $a.window $a.allowedApps
  Assert-NotStopped $a.stopFile
  if (-not [NasSend]::Focus($w.handle)) { throw 'The permitted window could not be brought to the foreground; no input was sent' }
  Start-Sleep -Milliseconds 40
  $b = [NasWin]::VisibleBounds($w.handle)
  $op = [string]$a.op
  $out = @{ op = $op; window = [int64]$w.handle; app = $w.app }
  switch ($op) {
    { @('click', 'double_click', 'right_click') -contains $_ } {
      $p = Resolve-Point $w $b $a.element $a.x $a.y $a.coords
      Assert-Foreground $w
      $button = 'left'; $count = 1
      if ($op -eq 'right_click') { $button = 'right' }
      if ($op -eq 'double_click') { $count = 2 }
      [NasSend]::Click($p[0], $p[1], $button, $count)
      $out.point = @($p[0], $p[1])
    }
    'drag' {
      $p1 = Resolve-Point $w $b $a.element $a.x $a.y $a.coords
      $p2 = Resolve-Point $w $b $a.toElement $a.toX $a.toY $a.coords
      Assert-Foreground $w
      [NasSend]::Drag($p1[0], $p1[1], $p2[0], $p2[1], 12)
      $out.from = @($p1[0], $p1[1]); $out.to = @($p2[0], $p2[1])
    }
    'scroll' {
      $amount = [int]$a.amount
      if ($amount -eq 0 -or [math]::Abs($amount) -gt 50) { throw 'scroll needs an amount from -50 to 50, not 0' }
      if ($a.element -or ($null -ne $a.x -and $null -ne $a.y)) { $p = Resolve-Point $w $b $a.element $a.x $a.y $a.coords }
      else { $p = Resolve-Point $w $b $null ([int]($b.Width / 2)) ([int]($b.Height / 2)) 'window' }
      Assert-Foreground $w
      [NasSend]::Wheel($p[0], $p[1], $amount, [bool]$a.horizontal)
      $out.point = @($p[0], $p[1]); $out.amount = $amount
    }
    'type' {
      $text = [string]$a.text
      if ($text.Length -eq 0) { throw 'type needs text' }
      # Sent in parts; between parts the stop and the foreground are checked again. A part never splits a surrogate pair or CR LF.
      $i = 0
      while ($i -lt $text.Length) {
        Assert-NotStopped $a.stopFile
        Assert-Foreground $w
        $n = [math]::Min(64, $text.Length - $i)
        $last = $text[$i + $n - 1]
        if ($i + $n -lt $text.Length -and ([char]::IsHighSurrogate($last) -or ($last -eq [char]13 -and $text[$i + $n] -eq [char]10))) { $n++ }
        [NasSend]::Text($text.Substring($i, $n))
        $i += $n
        if ($i -lt $text.Length) { Start-Sleep -Milliseconds 15 }
      }
      $out.typed = $text.Length
      # The application handles its input queue on its own time; a moment here lets a read-back right after see the text.
      Start-Sleep -Milliseconds ([math]::Min(1000, 60 + 2 * $text.Length))
    }
    'key' {
      $spec = Get-KeySpec $a.mods $a.key
      $repeat = [math]::Min([math]::Max([int]$a.repeat, 1), 20)
      Assert-Foreground $w
      [NasSend]::Keys($spec.mods, $spec.vk, $repeat)
      $out.repeat = $repeat
    }
    default { throw "Unknown input operation $op" }
  }
  Start-Sleep -Milliseconds 60
  $out.foreground = ([NasSend]::GetForegroundWindow() -eq $w.handle)
  $out.layout = [NasSend]::LayoutOf($w.handle)
  $out
}

# Requests are { rid, action, args }: the envelope never shares a name with an argument.
function Invoke-Request($action, $a, $rid) {
  switch ($action) {
    'ping' {
      $elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
      return @{ pong = $true; pid = $PID; powershell = $PSVersionTable.PSVersion.ToString(); elevated = $elevated }
    }
    'displays' {
      $v = [NasVision]::VirtualScreen()
      $screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object -Begin { $i = 0 } -Process {
        @{ index = $i; primary = $_.Primary; name = $_.DeviceName; scale = [NasWin]::ScaleOf($_)
           bounds = @($_.Bounds.X, $_.Bounds.Y, $_.Bounds.Width, $_.Bounds.Height); workArea = @($_.WorkingArea.X, $_.WorkingArea.Y, $_.WorkingArea.Width, $_.WorkingArea.Height) }; $i++ })
      return @{ displays = $screens; virtual = @($v.X, $v.Y, $v.Width, $v.Height) }
    }
    'window_bounds' {
      $w = Get-AllowedWindow $a.window $a.allowedApps
      $b = [NasWin]::VisibleBounds($w.handle)
      return @{ title = [NasWin]::Title($w.handle); app = $w.app; pid = $w.pid; minimized = [NasWin]::IsIconic($w.handle); visible = [NasWin]::IsWindowVisible($w.handle); bounds = @($b.X, $b.Y, $b.Width, $b.Height) }
    }
    'capture' {
      $wanted = New-Object System.Drawing.Rectangle ([int]$a.x), ([int]$a.y), ([int]$a.width), ([int]$a.height)
      $id = [NasVision]::Capture($wanted)
      $origin = [System.Drawing.Rectangle]::Intersect($wanted, [NasVision]::VirtualScreen())
      # Windows of denied applications (credential stores and prompts) are painted black before the picture is kept or fitted.
      $masked = 0
      if ($a.maskApps) {
        foreach ($w in @(Get-AppWindows @($a.maskApps | ForEach-Object { ([string]$_).ToLower() }))) {
          if ($w.minimized) { continue }
          $b = $w.bounds
          $masked += [NasVision]::Blackout($id, $origin.X, $origin.Y, (New-Object System.Drawing.Rectangle $b[0], $b[1], $b[2], $b[3]))
        }
      }
      $s = [NasVision]::SizeOf($id)
      return @{ id = $id; width = $s.Width; height = $s.Height; x = $origin.X; y = $origin.Y; masked = $masked }
    }
    'external' {
      $id = [NasVision]::AddExternal([Convert]::FromBase64String([string]$a.data))
      $s = [NasVision]::SizeOf($id)
      return @{ id = $id; width = $s.Width; height = $s.Height }
    }
    'fit' {
      $s = [NasVision]::SizeOf([string]$a.id)
      $region = New-Object System.Drawing.Rectangle 0, 0, $s.Width, $s.Height
      if ($a.region) { $region = New-Object System.Drawing.Rectangle ([int]$a.region.x), ([int]$a.region.y), ([int]$a.region.width), ([int]$a.region.height) }
      $png = $true; if ($a.png -eq $false) { $png = $false }
      $f = [NasVision]::Fit([string]$a.id, $region, [int]$a.budget, $png)
      $f = [NasVision]::MarkOver($f, [int]$a.budget)
      return [pscustomobject]@{ __raw = [NasVision]::FitReply([string][int64]$rid, $f, $region) }
    }
    'png' { return [pscustomobject]@{ __raw = [NasVision]::PngReply([string][int64]$rid, [string]$a.id, [int]$a.maxWidth) } }
    'windows' {
      # Only the open windows of the permitted applications (the computer_windows and list_windows step), without the launch-path lookups of apps.
      return @{ windows = @(Get-AppWindows @($a.allowedApps | ForEach-Object { ([string]$_).ToLower() })) }
    }
    'apps' {
      $allowed = @($a.allowedApps | ForEach-Object { ([string]$_).ToLower() })
      # @() keeps a single window a list: a PowerShell function returning one element hands back the element itself.
      $windows = @(Get-AppWindows $allowed)
      $apps = @($allowed | ForEach-Object {
        $name = $_
        $procs = @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($name)) -ErrorAction SilentlyContinue)
        @{ app = $name; launchPath = (Resolve-AppPath $name $a.launchPaths); running = $procs.Count; windows = @($windows | Where-Object { $_.app -eq $name }).Count }
      })
      return @{ apps = $apps; windows = $windows }
    }
    'launch' {
      $app = ([string]$a.app).ToLower()
      if (@($a.allowedApps | ForEach-Object { ([string]$_).ToLower() }) -notcontains $app) { throw 'The application is not permitted' }
      Assert-NotStopped $a.stopFile
      $path = Resolve-AppPath $app $a.launchPaths
      if (-not $path) { throw "No launch path is known for $app (configure computerUse.launchPaths)" }
      $before = @{}; foreach ($w in Get-AppWindows @($app)) { $before[[int64]$w.handle] = $true }
      $proc = Start-Process -FilePath $path -PassThru
      $deadline = [DateTime]::UtcNow.AddMilliseconds([math]::Min([math]::Max([int]$a.waitMs, 500), 20000))
      $new = $null
      while (-not $new -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 150
        Assert-NotStopped $a.stopFile
        $new = @(Get-AppWindows @($app) | Where-Object { -not $before.ContainsKey([int64]$_.handle) }) | Select-Object -First 1
      }
      return @{ app = $app; path = $path; pid = $proc.Id; window = $new }
    }
    'window' {
      $w = Get-AllowedWindow $a.window $a.allowedApps
      Assert-NotStopped $a.stopFile
      switch ([string]$a.op) {
        'focus' { if (-not [NasMgr]::Focus($w.handle)) { throw 'The window could not be brought to the foreground' } }
        'minimize' { [void][NasMgr]::ShowWindow($w.handle, 6) }
        'maximize' { [void][NasMgr]::ShowWindow($w.handle, 3) }
        'restore' { [void][NasMgr]::ShowWindow($w.handle, 9) }
        'place' {
          $r = New-Object System.Drawing.Rectangle ([int]$a.x), ([int]$a.y), ([int]$a.width), ([int]$a.height)
          # The top of the window (its title bar) must land on a display, so it can always be seen and dragged back.
          if ($r.Width -lt 120 -or $r.Height -lt 80) { throw 'The window would be too small to use (at least 120x80)' }
          if (-not @([System.Windows.Forms.Screen]::AllScreens | Where-Object { $_.WorkingArea.Contains($r.X + [int]($r.Width / 2), $r.Y + 10) }).Count) { throw 'The top of the window must be on a display' }
          [NasMgr]::Place($w.handle, $r.X, $r.Y, $r.Width, $r.Height)
        }
        default { throw "Unknown window operation $($a.op)" }
      }
      Start-Sleep -Milliseconds 120
      return Get-WindowState $w.handle $w.app ([int]$w.pid)
    }
    'close_app' {
      $app = ([string]$a.app).ToLower()
      if (@($a.allowedApps | ForEach-Object { ([string]$_).ToLower() }) -notcontains $app) { throw 'The application is not permitted' }
      Assert-NotStopped $a.stopFile
      $targets = @(Get-AppWindows @($app) | Where-Object { -not $a.window -or [int64]$_.handle -eq [int64]$a.window })
      if ($a.window -and $targets.Count -eq 0) { throw 'The window does not exist or does not belong to this application' }
      foreach ($t in $targets) { [NasMgr]::RequestClose([IntPtr][int64]$t.handle) }
      $deadline = [DateTime]::UtcNow.AddSeconds(5)
      do { Start-Sleep -Milliseconds 200; Assert-NotStopped $a.stopFile; $left = @(Get-AppWindows @($app) | Where-Object { $h = [int64]$_.handle; @($targets | Where-Object { [int64]$_.handle -eq $h }).Count -gt 0 }) } while ($left.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline)
      return @{ app = $app; asked = $targets.Count; stillOpen = @($left) }
    }
    'uia_find' {
      Initialize-Input
      $w = Get-AllowedWindow $a.window $a.allowedApps
      $r = [NasUia]::Find([int64]$w.handle, [string]$a.name, [string]$a.automationId, [string]$a.controlType, [string]$a.text, [int]$a.max, 3000)
      $b = [NasWin]::VisibleBounds($w.handle)
      $r['window'] = @($b.X, $b.Y, $b.Width, $b.Height)
      return $r
    }
    'uia_act' {
      Initialize-Input
      $w = Get-AllowedWindow $a.window $a.allowedApps
      Assert-NotStopped $a.stopFile
      $id = [string]$a.element
      if (-not $id) { $id = [NasUia]::FirstId([int64]$w.handle, [string]$a.name, [string]$a.automationId, [string]$a.controlType, '') }
      $r = [NasUia]::Act([int64]$w.handle, [int]$w.pid, $id, [string]$a.op, [string]$a.value, 5000)
      $b = [NasWin]::VisibleBounds($w.handle)
      $r['window'] = @($b.X, $b.Y, $b.Width, $b.Height)
      return $r
    }
    'input' { Initialize-Input; return Invoke-Input $a }
    'drop' { [NasVision]::Drop([string]$a.id); return @{ dropped = $true } }
    default { throw "Unknown action $action" }
  }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim().Length -eq 0) { continue }
  $rid = $null
  try {
    $req = $line | ConvertFrom-Json
    $rid = $req.rid
    $result = Invoke-Request ([string]$req.action) $req.args $rid
    if ($result -is [pscustomobject] -and $result.__raw) { [Console]::Out.WriteLine($result.__raw); [Console]::Out.Flush(); continue }
    $out = @{ rid = $rid; ok = $true; result = $result }
  } catch {
    # A .NET error raised inside a method call arrives wrapped ("Exception calling ..."); the inner message is the useful one.
    $ex = $_.Exception; while ($ex.InnerException) { $ex = $ex.InnerException }
    $out = @{ rid = $rid; ok = $false; error = ([string]$ex.Message).Split("`n")[0] }
  }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Depth 8 -Compress))
  [Console]::Out.Flush()
}
