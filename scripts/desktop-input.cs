// Keyboard and mouse input for NAS Agent Pro, shared by scripts/desktop-host.ps1 and scripts/computer-use.ps1 (compiled by both with Add-Type).
// Everything goes through SendInput:
// - text as KEYEVENTF_UNICODE (UTF-16 code units, surrogate pairs as two units), so any text arrives exactly, Arabic included, whatever the
//   keyboard layout of the target window; newline and tab are sent as the Enter and Tab keys;
// - shortcuts as fixed virtual-key codes with the modifiers pressed and released around them, never as characters, so the layout cannot
//   change them (Ctrl+A stays Ctrl+A under an Arabic layout);
// - the foreground is taken without sending any key (the calling thread joins the foreground thread's input queue for the call).
// The callers check which window may receive input; nothing here decides that.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public static class NasSend {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);

  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  const uint KEYUP = 0x0002, EXTENDED = 0x0001, UNICODE = 0x0004;
  const uint MOVE = 0x0001, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000, WHEEL = 0x0800, HWHEEL = 0x1000;

  /// The process that owns a window (0 when there is none).
  public static uint Pid(IntPtr h) { uint pid = 0; if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out pid); return pid; }

  /// The top-level window under a screen point: the window that would receive a click there.
  public static IntPtr RootAt(int x, int y) { var p = new POINT { X = x, Y = y }; var h = WindowFromPoint(p); return h == IntPtr.Zero ? h : GetAncestor(h, 2); }

  /// The keyboard layout of the thread that owns a window, as eight hex digits (04010801 is Arabic (Iraq), 04090409 English (US)).
  public static string LayoutOf(IntPtr h) { uint pid; uint thread = GetWindowThreadProcessId(h, out pid); return GetKeyboardLayout(thread).ToInt64().ToString("X8"); }

  /// Brings a window to the foreground without sending keys; true when it is the foreground window afterwards.
  public static bool Focus(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    var fg = GetForegroundWindow();
    if (fg == h) return true;
    uint pid; uint fgThread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out pid);
    uint me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(me, fgThread, false); }
    for (int i = 0; i < 10 && GetForegroundWindow() != h; i++) Thread.Sleep(20);
    return GetForegroundWindow() == h;
  }

  static INPUT Key(ushort vk, ushort scan, uint flags) {
    var i = new INPUT { type = INPUT_KEYBOARD };
    i.u.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags };
    return i;
  }
  static bool IsExtended(ushort vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E; }
  static INPUT VirtualKey(ushort vk, bool up) { return Key(vk, (ushort)MapVirtualKey(vk, 0), (up ? KEYUP : 0) | (IsExtended(vk) ? EXTENDED : 0)); }

  static void Send(List<INPUT> list) {
    if (list.Count == 0) return;
    var arr = list.ToArray();
    uint sent = SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    if (sent != arr.Length) throw new Exception("Windows did not accept the input (error " + Marshal.GetLastWin32Error() + "); the window may run with higher rights");
  }

  /// Presses a key with modifiers (virtual-key codes), repeat times, and always releases the modifiers in reverse order.
  public static void Keys(ushort[] modifiers, ushort vk, int repeat) {
    var list = new List<INPUT>();
    foreach (var m in modifiers) list.Add(VirtualKey(m, false));
    for (int r = 0; r < Math.Max(1, repeat); r++) { list.Add(VirtualKey(vk, false)); list.Add(VirtualKey(vk, true)); }
    for (int i = modifiers.Length - 1; i >= 0; i--) list.Add(VirtualKey(modifiers[i], true));
    try { Send(list); }
    catch {
      // Never leave a modifier held down when Windows refused part of the batch.
      var up = new List<INPUT>(); for (int i = modifiers.Length - 1; i >= 0; i--) up.Add(VirtualKey(modifiers[i], true));
      try { var a = up.ToArray(); SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))); } catch { }
      throw;
    }
  }

  /// Types text exactly as UTF-16 code units (KEYEVENTF_UNICODE); CR LF, CR and LF become Enter, TAB becomes Tab.
  public static void Text(string text) {
    var list = new List<INPUT>();
    for (int i = 0; i < text.Length; i++) {
      char c = text[i];
      if (c == '\r' || c == '\n') {
        if (c == '\r' && i + 1 < text.Length && text[i + 1] == '\n') i++;
        list.Add(VirtualKey(0x0D, false)); list.Add(VirtualKey(0x0D, true));
      } else if (c == '\t') {
        list.Add(VirtualKey(0x09, false)); list.Add(VirtualKey(0x09, true));
      } else {
        list.Add(Key(0, c, UNICODE)); list.Add(Key(0, c, UNICODE | KEYUP));
      }
    }
    Send(list);
  }

  static INPUT Mouse(int dx, int dy, uint data, uint flags) {
    var i = new INPUT { type = INPUT_MOUSE };
    i.u.mi = new MOUSEINPUT { dx = dx, dy = dy, mouseData = data, dwFlags = flags };
    return i;
  }

  /// Moves the pointer to a screen point (physical pixels of the virtual screen) and reports the move as input.
  public static void MoveTo(int x, int y) {
    SetCursorPos(x, y);
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    int nx = (int)Math.Round((x - vx) * 65535.0 / Math.Max(1, vw - 1)), ny = (int)Math.Round((y - vy) * 65535.0 / Math.Max(1, vh - 1));
    Send(new List<INPUT> { Mouse(nx, ny, 0, MOVE | ABSOLUTE | VIRTUALDESK) });
    SetCursorPos(x, y);
  }

  static uint[] ButtonFlags(string button) {
    bool swapped = GetSystemMetrics(23) != 0; // SM_SWAPBUTTON: injected buttons follow the swap, so swap back to mean the logical button
    string b = button;
    if (swapped && b == "left") b = "right"; else if (swapped && b == "right") b = "left";
    if (b == "right") return new uint[] { 0x0008, 0x0010 };
    if (b == "middle") return new uint[] { 0x0020, 0x0040 };
    return new uint[] { 0x0002, 0x0004 };
  }

  /// One or more clicks at a screen point, sent in one batch so a double click falls within the double-click time.
  public static void Click(int x, int y, string button, int count) {
    MoveTo(x, y);
    Thread.Sleep(30);
    var f = ButtonFlags(button);
    var list = new List<INPUT>();
    for (int i = 0; i < Math.Max(1, count); i++) { list.Add(Mouse(0, 0, 0, f[0])); list.Add(Mouse(0, 0, 0, f[1])); }
    Send(list);
  }

  /// Presses the left button at one point, moves in steps to another and releases it there.
  public static void Drag(int x1, int y1, int x2, int y2, int steps) {
    var f = ButtonFlags("left");
    MoveTo(x1, y1); Thread.Sleep(60);
    Send(new List<INPUT> { Mouse(0, 0, 0, f[0]) });
    try {
      Thread.Sleep(80);
      int n = Math.Max(2, steps);
      for (int i = 1; i <= n; i++) { MoveTo(x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n); Thread.Sleep(15); }
      Thread.Sleep(80);
    } finally { Send(new List<INPUT> { Mouse(0, 0, 0, f[1]) }); }
  }

  /// Turns the wheel at a screen point: amount notches, positive is down (or right when horizontal).
  public static void Wheel(int x, int y, int amount, bool horizontal) {
    MoveTo(x, y); Thread.Sleep(30);
    int step = amount > 0 ? 1 : -1;
    for (int i = 0; i < Math.Abs(amount); i++) {
      int delta = horizontal ? step * 120 : -step * 120;
      Send(new List<INPUT> { Mouse(0, 0, unchecked((uint)delta), horizontal ? HWHEEL : WHEEL) });
      Thread.Sleep(25);
    }
  }
}
