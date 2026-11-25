# Windows driver for the NAS Agent computer-use adapter. One JSON request on stdin, one JSON answer on stdout.
# It acts only on top-level windows whose process name is in the allow list passed by the daemon.
param()
$ErrorActionPreference = 'Stop'
# The request and the answer are UTF-8 (the console code page would turn Arabic text into other characters).
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class NasInput {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}
"@
# Keyboard and mouse input through SendInput (shared with desktop-host.ps1): text as Unicode, keys as virtual-key codes, focus without keys.
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'desktop-input.cs')))
[void][NasInput]::SetProcessDPIAware()
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$allowed = @($request.allowedApps | ForEach-Object { $_.ToLower() })
function Reply($value) { $value | ConvertTo-Json -Depth 8 -Compress; exit 0 }
function Get-Windows {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($w in $all) {
    try { $p = Get-Process -Id $w.Current.ProcessId -ErrorAction Stop } catch { continue }
    $name = ($p.ProcessName + '.exe').ToLower()
    if ($allowed -notcontains $name) { continue }
    [pscustomobject]@{ element = $w; handle = $w.Current.NativeWindowHandle; title = $w.Current.Name; app = $name; pid = $p.Id
      bounds = @([int]$w.Current.BoundingRectangle.X, [int]$w.Current.BoundingRectangle.Y, [int]$w.Current.BoundingRectangle.Width, [int]$w.Current.BoundingRectangle.Height) }
  }
}
function Find-Window { $w = Get-Windows | Where-Object { $_.handle -eq [int]$request.window } | Select-Object -First 1; if (-not $w) { throw 'Window not found or its application is not permitted' }; $w }
function Find-Element($window) {
  if (-not $request.name -and -not $request.automationId -and -not $request.controlType) { return $window.element }
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $queue = New-Object System.Collections.Generic.Queue[object]; $queue.Enqueue($window.element); $seen = 0
  while ($queue.Count -gt 0 -and $seen -lt 2000) {
    $parent = $queue.Dequeue(); $e = $walker.GetFirstChild($parent)
    while ($e -ne $null -and $seen -lt 2000) {
      $seen++
      try {
        $type = $e.Current.ControlType.ProgrammaticName.Replace('ControlType.', '')
        if ((-not $request.name -or $e.Current.Name -eq [string]$request.name) -and (-not $request.automationId -or $e.Current.AutomationId -eq [string]$request.automationId) -and (-not $request.controlType -or $type -eq [string]$request.controlType)) { return $e }
        $queue.Enqueue($e)
      } catch { }
      $e = $walker.GetNextSibling($e)
    }
  }
  throw 'Element not found'
}
function Require-Foreground($window) {
  $h = [IntPtr]$window.handle
  # No key is sent to take the foreground (an ALT tap once left windows in menu mode, which swallowed the next shortcut's modifier):
  # the thread joins the foreground thread's input queue for the call instead.
  [void][NasSend]::Focus($h); Start-Sleep -Milliseconds 40
  if ([NasInput]::GetForegroundWindow() -ne $h) { throw 'The permitted window is not in the foreground; input was not sent' }
}
# The old SendKeys notation ({ENTER}, ^a, %f, +{TAB} is not accepted) read as virtual keys: ^ Ctrl, % Alt, + Shift. Ctrl+Alt is refused.
function Get-LegacyKey($key) {
  if ([string]$key -notmatch '^(?<mods>[\^%+]{0,3})(?:\{(?<named>ENTER|TAB|ESC|BACKSPACE|DELETE|UP|DOWN|LEFT|RIGHT|HOME|END|PGUP|PGDN|F\d{1,2})\}|(?<char>[a-z0-9]))$') { throw 'Key is not in the permitted set' }
  if ($Matches.named -and $Matches.mods) { throw 'Key is not in the permitted set' }
  $mods = @(); $codes = @()
  if ($Matches.mods.Contains('^')) { $mods += 'ctrl'; $codes += 0x11 }
  if ($Matches.mods.Contains('+')) { $mods += 'shift'; $codes += 0x10 }
  if ($Matches.mods.Contains('%')) { $mods += 'alt'; $codes += 0x12 }
  if ($mods -contains 'ctrl' -and $mods -contains 'alt') { throw 'Ctrl+Alt combinations are not permitted' }
  $named = @{ ENTER = 0x0D; TAB = 0x09; ESC = 0x1B; BACKSPACE = 0x08; DELETE = 0x2E; UP = 0x26; DOWN = 0x28; LEFT = 0x25; RIGHT = 0x27; HOME = 0x24; END = 0x23; PGUP = 0x21; PGDN = 0x22 }
  if ($Matches.char) { $vk = [int][char]([string]$Matches.char).ToUpper() }
  elseif ($Matches.named -match '^F(\d{1,2})$') { $n = [int]$Matches[1]; if ($n -lt 1 -or $n -gt 12) { throw 'Key is not in the permitted set' }; $vk = 0x6F + $n }
  else { $vk = $named[([string]$Matches.named).ToUpper()] }
  @{ mods = [uint16[]]$codes; vk = [uint16]$vk }
}
switch ($request.action) {
  'list_windows' { Reply @{ windows = @(Get-Windows | Select-Object handle, title, app, pid, bounds) } }
  'tree' {
    $w = Find-Window; $items = New-Object System.Collections.Generic.List[object]
    # Walk the raw tree by hand: on WinUI windows a single FindAll over descendants can come back empty.
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $queue = New-Object System.Collections.Generic.Queue[object]; $queue.Enqueue($w.element)
    while ($queue.Count -gt 0 -and $items.Count -lt 200) {
      $parent = $queue.Dequeue(); $e = $walker.GetFirstChild($parent)
      while ($e -ne $null -and $items.Count -lt 200) {
        try { $r = $e.Current.BoundingRectangle
          $items.Add(@{ type = $e.Current.ControlType.ProgrammaticName.Replace('ControlType.', ''); name = [string]$e.Current.Name; id = [string]$e.Current.AutomationId; enabled = $e.Current.IsEnabled
            bounds = @([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height) }); $queue.Enqueue($e) } catch { }
        $e = $walker.GetNextSibling($e)
      }
    }
    Reply @{ window = $w.title; elements = $items }
  }
  'read_text' {
    $e = Find-Element (Find-Window); $p = $null; $text = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { $text = $p.Current.Value }
    elseif ($e.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$p)) { $text = $p.DocumentRange.GetText(20000) }
    else { $text = [string]$e.Current.Name }
    Reply @{ text = [string]$text }
  }
  'set_value' {
    $e = Find-Element (Find-Window); $p = $null
    if (-not $e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) { throw 'Element does not accept a value; use type_text' }
    $p.SetValue([string]$request.text); Reply @{ done = $true }
  }
  'invoke' {
    $e = Find-Element (Find-Window); $p = $null
    if (-not $e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { throw 'Element cannot be invoked' }
    $p.Invoke(); Reply @{ done = $true }
  }
  'type_text' { $w = Find-Window; Require-Foreground $w
    # Unicode input: the text arrives exactly (Arabic included) whatever the window's keyboard layout. Sent in parts, checking the foreground.
    $text = [string]$request.text; $i = 0
    while ($i -lt $text.Length) {
      if ([NasInput]::GetForegroundWindow() -ne [IntPtr]$w.handle) { throw "The permitted window left the foreground after $i characters; typing stopped" }
      $n = [math]::Min(64, $text.Length - $i); $last = $text[$i + $n - 1]
      if ($i + $n -lt $text.Length -and ([char]::IsHighSurrogate($last) -or ($last -eq [char]13 -and $text[$i + $n] -eq [char]10))) { $n++ }
      [NasSend]::Text($text.Substring($i, $n)); $i += $n
    }
    Reply @{ done = $true } }
  'press_key' {
    $spec = Get-LegacyKey $request.key
    $w = Find-Window; Require-Foreground $w
    [NasSend]::Keys($spec.mods, $spec.vk, 1); Reply @{ done = $true } }
  'click' { $w = Find-Window
    $x = [int]$request.x; $y = [int]$request.y; $b = $w.bounds
    if ($x -lt $b[0] -or $y -lt $b[1] -or $x -ge ($b[0] + $b[2]) -or $y -ge ($b[1] + $b[3])) { throw 'Point is outside the permitted window' }
    Require-Foreground $w
    if ([NasSend]::Pid([NasSend]::RootAt($x, $y)) -ne [uint32]$w.pid) { throw 'A window of another application covers that point; input was not sent' }
    [NasSend]::Click($x, $y, 'left', 1); Reply @{ done = $true } }
  'screenshot' { $w = Find-Window; $b = $w.bounds
    if ($b[2] -le 0 -or $b[3] -le 0) { throw 'Window has no visible area' }
    $bmp = New-Object System.Drawing.Bitmap($b[2], $b[3]); $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b[0], $b[1], 0, 0, $bmp.Size); $g.Dispose()
    # An optional width limit scales the image down before it leaves the machine (the relay carries about 1 MB per reply).
    $max = 0; if ($request.maxWidth) { $max = [int]$request.maxWidth }
    if ($max -ge 200 -and $b[2] -gt $max) {
      $nh = [int][Math]::Round($b[3] * $max / $b[2]); $small = New-Object System.Drawing.Bitmap($max, $nh)
      $g2 = [System.Drawing.Graphics]::FromImage($small); $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g2.DrawImage($bmp, 0, 0, $max, $nh); $g2.Dispose(); $bmp.Dispose(); $bmp = $small }
    $stream = New-Object System.IO.MemoryStream; $bmp.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png); $outW = $bmp.Width; $outH = $bmp.Height; $bmp.Dispose()
    Reply @{ width = $b[2]; height = $b[3]; imageWidth = $outW; imageHeight = $outH; pngBase64 = [Convert]::ToBase64String($stream.ToArray()) } }
  'close_window' { $w = Find-Window; $p = $null
    # A polite close request, the same as the window's own close button; the application may still ask about unsaved work.
    if (-not $w.element.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$p)) { throw 'Window cannot be closed this way' }
    $p.Close(); Reply @{ done = $true } }
  default { throw "Unknown action $($request.action)" }
}
