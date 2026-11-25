// UI Automation search and patterns for scripts/desktop-host.ps1 (compiled once, on the first input or UI Automation request).
// Elements found are kept in the host for ten minutes under a short id, so a later call can act on exactly that element; an id is tied to
// the window it was found in, and every use checks again that the element still exists and belongs to that window's process.
// The caller checks that the window belongs to a permitted application before anything here runs.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Threading;
using System.Windows.Automation;

public static class NasUia {
  class Entry { public AutomationElement El; public long Hwnd; public DateTime At; public string Key; }
  static readonly Dictionary<string, Entry> byId = new Dictionary<string, Entry>();
  static readonly Dictionary<string, string> byKey = new Dictionary<string, string>();
  static readonly TimeSpan Ttl = TimeSpan.FromMinutes(10);
  const int MaxEntries = 4000;

  static void Sweep() {
    var old = new List<string>();
    foreach (var kv in byId) if (DateTime.UtcNow - kv.Value.At > Ttl) old.Add(kv.Key);
    foreach (var id in old) Forget(id);
    while (byId.Count >= MaxEntries) {
      string oldest = null; DateTime at = DateTime.MaxValue;
      foreach (var kv in byId) if (kv.Value.At < at) { at = kv.Value.At; oldest = kv.Key; }
      Forget(oldest);
    }
  }
  static void Forget(string id) { Entry e; if (byId.TryGetValue(id, out e)) { byKey.Remove(e.Key); byId.Remove(id); } }

  /// The same element (same runtime id in the same window) keeps the same id across searches.
  static string Put(AutomationElement el, long hwnd) {
    string key;
    try { key = hwnd + ":" + string.Join(".", Array.ConvertAll(el.GetRuntimeId(), x => x.ToString())); } catch { key = hwnd + ":" + Guid.NewGuid().ToString("N"); }
    string id;
    if (byKey.TryGetValue(key, out id) && byId.ContainsKey(id)) { byId[id].El = el; byId[id].At = DateTime.UtcNow; return id; }
    Sweep();
    id = "e" + Guid.NewGuid().ToString("N").Substring(0, 10);
    byId[id] = new Entry { El = el, Hwnd = hwnd, At = DateTime.UtcNow, Key = key };
    byKey[key] = id;
    return id;
  }

  static AutomationElement Get(long hwnd, int pid, string id) {
    Entry e;
    if (!byId.TryGetValue(id ?? "", out e)) throw new Exception("Unknown or expired element id; call desktop_find again");
    if (e.Hwnd != hwnd) throw new Exception("The element was found in another window");
    try {
      if (e.El.Current.ProcessId != pid) throw new Exception("The element no longer belongs to the window's application");
    } catch (ElementNotAvailableException) { Forget(id); throw new Exception("The element no longer exists; call desktop_find again"); }
    e.At = DateTime.UtcNow;
    return e.El;
  }

  static string TypeName(AutomationElement e) { return e.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""); }
  static string Cut(string s, int n) { if (s == null) return ""; return s.Length > n ? s.Substring(0, n) : s; }
  static bool Has(string hay, string needle) { return (hay ?? "").IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0; }

  static string ValueOf(AutomationElement e) {
    object p;
    if (e.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return ((ValuePattern)p).Current.Value;
    return null;
  }

  static Hashtable Describe(AutomationElement e, long hwnd) {
    var c = e.Current;
    var r = c.BoundingRectangle;
    var h = new Hashtable();
    h["id"] = Put(e, hwnd);
    h["name"] = Cut(c.Name, 300);
    h["automationId"] = Cut(c.AutomationId, 200);
    h["controlType"] = TypeName(e);
    h["className"] = Cut(c.ClassName, 100);
    h["enabled"] = c.IsEnabled;
    h["offscreen"] = c.IsOffscreen;
    h["bounds"] = r.IsEmpty ? new int[] { 0, 0, 0, 0 } : new int[] { (int)r.X, (int)r.Y, (int)r.Width, (int)r.Height };
    var names = new List<string>();
    foreach (var p in e.GetSupportedPatterns()) {
      var n = p.ProgrammaticName.Replace("PatternIdentifiers.Pattern", "");
      names.Add(n.Length > 0 ? char.ToLowerInvariant(n[0]) + n.Substring(1) : n);
    }
    h["patterns"] = names.ToArray();
    object pat;
    if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) { h["value"] = Cut(((ValuePattern)pat).Current.Value, 300); h["readOnly"] = ((ValuePattern)pat).Current.IsReadOnly; }
    if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) h["toggle"] = ((TogglePattern)pat).Current.ToggleState.ToString();
    if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) h["selected"] = ((SelectionItemPattern)pat).Current.IsSelected;
    if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) h["expand"] = ((ExpandCollapsePattern)pat).Current.ExpandCollapseState.ToString();
    if (e.TryGetCurrentPattern(RangeValuePattern.Pattern, out pat)) h["range"] = new double[] { ((RangeValuePattern)pat).Current.Value, ((RangeValuePattern)pat).Current.Minimum, ((RangeValuePattern)pat).Current.Maximum };
    return h;
  }

  /// Searches a window breadth-first (raw view: a single FindAll can come back empty on WinUI windows). Name and text match as substrings,
  /// ignoring case; automationId and controlType match exactly, ignoring case. No filter lists the first elements.
  public static Hashtable Find(long hwnd, string name, string automationId, string controlType, string text, int max, int maxVisit) {
    var root = AutomationElement.FromHandle(new IntPtr(hwnd));
    var found = new ArrayList();
    var walker = TreeWalker.RawViewWalker;
    var queue = new Queue<AutomationElement>(); queue.Enqueue(root);
    int visited = 0; bool truncated = false;
    max = Math.Max(1, Math.Min(max, 200));
    while (queue.Count > 0 && visited < maxVisit) {
      var parent = queue.Dequeue();
      AutomationElement e = null;
      try { e = walker.GetFirstChild(parent); } catch { }
      while (e != null && visited < maxVisit) {
        visited++;
        try {
          var c = e.Current;
          bool ok = (string.IsNullOrEmpty(name) || Has(c.Name, name))
            && (string.IsNullOrEmpty(automationId) || string.Equals(c.AutomationId, automationId, StringComparison.OrdinalIgnoreCase))
            && (string.IsNullOrEmpty(controlType) || string.Equals(TypeName(e), controlType, StringComparison.OrdinalIgnoreCase))
            && (string.IsNullOrEmpty(text) || Has(c.Name, text) || Has(ValueOf(e), text));
          if (ok) {
            if (found.Count >= max) { truncated = true; break; }
            found.Add(Describe(e, hwnd));
          }
          queue.Enqueue(e);
        } catch { }
        try { e = walker.GetNextSibling(e); } catch { e = null; }
      }
      if (truncated) break;
    }
    if (visited >= maxVisit) truncated = true;
    var result = new Hashtable();
    result["elements"] = found; result["visited"] = visited; result["truncated"] = truncated;
    return result;
  }

  /// The id of the first element that matches, for calls that name an element instead of passing an id.
  public static string FirstId(long hwnd, string name, string automationId, string controlType, string text) {
    var r = Find(hwnd, name, automationId, controlType, text, 1, 3000);
    var list = (ArrayList)r["elements"];
    if (list.Count == 0) throw new Exception("No element matches; call desktop_find to see what the window contains");
    return (string)((Hashtable)list[0])["id"];
  }

  /// A screen point to click an element: its clickable point, else the centre of its bounds.
  public static int[] ClickPoint(long hwnd, int pid, string id) {
    var e = Get(hwnd, pid, id);
    System.Windows.Point p;
    if (e.TryGetClickablePoint(out p)) return new int[] { (int)Math.Round(p.X), (int)Math.Round(p.Y) };
    var r = e.Current.BoundingRectangle;
    if (r.IsEmpty || r.Width < 1 || r.Height < 1) throw new Exception("The element has no visible area to click");
    return new int[] { (int)(r.X + r.Width / 2), (int)(r.Y + r.Height / 2) };
  }

  /// Runs a pattern call with a time limit: an application that opens a modal dialog from it may not return until the dialog closes.
  static bool Timed(Action action, int ms) {
    Exception error = null;
    var t = new Thread(() => { try { action(); } catch (Exception ex) { error = ex; } });
    t.IsBackground = true; t.Start();
    if (!t.Join(ms)) return false;
    if (error != null) throw error;
    return true;
  }

  static object Need(AutomationElement e, AutomationPattern pattern, string op) {
    object p;
    if (!e.TryGetCurrentPattern(pattern, out p)) throw new Exception("The element does not support " + op);
    return p;
  }

  public static Hashtable Act(long hwnd, int pid, string id, string op, string value, int timeoutMs) {
    var e = Get(hwnd, pid, id);
    bool done = true;
    switch (op) {
      case "read": break;
      case "read_text": break; // the computer_act read_text step: the same as read, with the value first (see below)
      case "invoke": { var p = (InvokePattern)Need(e, InvokePattern.Pattern, "invoke"); done = Timed(() => p.Invoke(), timeoutMs); break; }
      case "toggle": {
        var p = (TogglePattern)Need(e, TogglePattern.Pattern, "toggle");
        if (string.IsNullOrEmpty(value)) { done = Timed(() => p.Toggle(), timeoutMs); break; }
        var want = string.Equals(value, "on", StringComparison.OrdinalIgnoreCase) ? ToggleState.On : string.Equals(value, "off", StringComparison.OrdinalIgnoreCase) ? ToggleState.Off : ToggleState.Indeterminate;
        if (want == ToggleState.Indeterminate) throw new Exception("toggle takes value on or off, or no value to switch once");
        for (int i = 0; i < 3 && done && p.Current.ToggleState != want; i++) done = Timed(() => p.Toggle(), timeoutMs);
        break;
      }
      case "select": { var p = (SelectionItemPattern)Need(e, SelectionItemPattern.Pattern, "select"); done = Timed(() => p.Select(), timeoutMs); break; }
      case "expand": { var p = (ExpandCollapsePattern)Need(e, ExpandCollapsePattern.Pattern, "expand"); done = Timed(() => p.Expand(), timeoutMs); break; }
      case "collapse": { var p = (ExpandCollapsePattern)Need(e, ExpandCollapsePattern.Pattern, "collapse"); done = Timed(() => p.Collapse(), timeoutMs); break; }
      case "scroll_into_view": { var p = (ScrollItemPattern)Need(e, ScrollItemPattern.Pattern, "scroll_into_view"); done = Timed(() => p.ScrollIntoView(), timeoutMs); break; }
      case "set_value": {
        object p; double number;
        if (e.TryGetCurrentPattern(ValuePattern.Pattern, out p)) {
          var v = (ValuePattern)p;
          if (v.Current.IsReadOnly) throw new Exception("The element's value is read-only");
          done = Timed(() => v.SetValue(value ?? ""), timeoutMs);
        } else if (e.TryGetCurrentPattern(RangeValuePattern.Pattern, out p) && double.TryParse(value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out number)) {
          var rv = (RangeValuePattern)p;
          done = Timed(() => rv.SetValue(number), timeoutMs);
        } else throw new Exception("The element does not accept a value; use desktop_input type");
        break;
      }
      default: throw new Exception("Unknown element operation " + op);
    }
    var result = new Hashtable();
    result["op"] = op; result["done"] = done;
    if (!done) result["pending"] = "The application has not returned yet (it may have opened a dialog); look at the window again";
    try {
      result["element"] = Describe(e, hwnd);
      if (op == "read") {
        object p; string text = null;
        if (e.TryGetCurrentPattern(TextPattern.Pattern, out p)) text = ((TextPattern)p).DocumentRange.GetText(20000);
        if (text == null) text = ValueOf(e);
        if (text == null) text = e.Current.Name;
        result["text"] = text ?? "";
      } else if (op == "read_text") {
        // The order of the old per-call driver: value, then text, then name. A RichEdit document reports an empty value as "" where its
        // text range still holds the closing paragraph mark.
        object p; string text = ValueOf(e);
        if (text == null && e.TryGetCurrentPattern(TextPattern.Pattern, out p)) text = ((TextPattern)p).DocumentRange.GetText(20000);
        if (text == null) text = e.Current.Name;
        result["text"] = text ?? "";
      }
    } catch (ElementNotAvailableException) { result["gone"] = true; }
    return result;
  }
}
