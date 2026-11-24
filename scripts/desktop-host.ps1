# Long-running Windows desktop host for NAS Agent Pro. It is started once by the daemon and answers one JSON request per line on stdin
# with one JSON line on stdout: { id, ok, result } or { id, ok: false, error }. Nothing else is ever written to stdout.
# It runs at the signed-in user's normal privilege. It reads the screen and windows and manages the windows of permitted applications (focus, size,
# position, launch, polite close); it never sends keyboard or mouse input (that stays in computer-use.ps1).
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
  /// The whole reply line for a fit, written directly: every field is a number, a fixed word or base64, so nothing needs escaping.
  public static string FitReply(string id, NasFit f, Rectangle region) {
    var inv = System.Globalization.CultureInfo.InvariantCulture;
    return "{\"rid\":" + id + ",\"ok\":true,\"result\":{\"mime\":\"" + f.Mime + "\",\"width\":" + f.Width + ",\"height\":" + f.Height + ",\"scale\":" + f.Scale.ToString(inv)
      + ",\"quality\":" + f.Quality + ",\"chars\":" + f.Chars + ",\"overBudget\":" + (f.OverBudget ? "true" : "false")
      + ",\"region\":[" + region.X + "," + region.Y + "," + region.Width + "," + region.Height + "],\"data\":\"" + f.Base64 + "\"}}";
  }
}
public class NasTop { public IntPtr Handle; public uint Pid; }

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
      if (NasWin.IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero) { uint pid; NasWin.GetWindowThreadProcessId(h, out pid); list.Add(new NasTop { Handle = h, Pid = pid }); }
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
  @([NasMgr]::TopWindows() | Where-Object { $names.ContainsKey($_.Pid) } | ForEach-Object { Get-WindowState $_.Handle $names[$_.Pid] ([int]$_.Pid) })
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
      $path = Resolve-AppPath $app $a.launchPaths
      if (-not $path) { throw "No launch path is known for $app (configure computerUse.launchPaths)" }
      $before = @{}; foreach ($w in Get-AppWindows @($app)) { $before[[int64]$w.handle] = $true }
      $proc = Start-Process -FilePath $path -PassThru
      $deadline = [DateTime]::UtcNow.AddMilliseconds([math]::Min([math]::Max([int]$a.waitMs, 500), 20000))
      $new = $null
      while (-not $new -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 150
        $new = @(Get-AppWindows @($app) | Where-Object { -not $before.ContainsKey([int64]$_.handle) }) | Select-Object -First 1
      }
      return @{ app = $app; path = $path; pid = $proc.Id; window = $new }
    }
    'window' {
      $w = Get-AllowedWindow $a.window $a.allowedApps
      switch ([string]$a.op) {
        'focus' { [void][NasMgr]::Focus($w.handle) }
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
      $targets = @(Get-AppWindows @($app) | Where-Object { -not $a.window -or [int64]$_.handle -eq [int64]$a.window })
      if ($a.window -and $targets.Count -eq 0) { throw 'The window does not exist or does not belong to this application' }
      foreach ($t in $targets) { [NasMgr]::RequestClose([IntPtr][int64]$t.handle) }
      $deadline = [DateTime]::UtcNow.AddSeconds(5)
      do { Start-Sleep -Milliseconds 200; $left = @(Get-AppWindows @($app) | Where-Object { $h = [int64]$_.handle; @($targets | Where-Object { [int64]$_.handle -eq $h }).Count -gt 0 }) } while ($left.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline)
      return @{ app = $app; asked = $targets.Count; stillOpen = @($left) }
    }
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
