# NAS Agent Pro desktop UI: Windows speech helper.
#
# Started by the UI's main process (electron/voice-host.ts) as one persistent, hidden Windows PowerShell 5.1 process. It uses only what
# Windows already has: System.Speech (SAPI desktop voices and the on-device SAPI recognizer). No network, no files, no audio kept.
#
# Protocol: one JSON object per line on stdin, one JSON object per line on stdout.
#   in : {"id":1,"op":"hello"} | {"id":2,"op":"speak","text":"...","voice":"Microsoft Zira Desktop","rate":0}
#        {"id":3,"op":"stop-speaking"} | {"id":4,"op":"listen","culture":"en-US","phrases":["status",...],"maxSeconds":15}
#        {"id":5,"op":"stop-listening"}
#   out: {"type":"ready"} | {"type":"reply","id":1,"ok":true,"value":{...}} | {"type":"reply","id":2,"ok":false,"error":"..."}
#        {"type":"partial","session":4,"text":"..."} | {"type":"final","session":4,"text":"...","confidence":0.8}
#        {"type":"end","session":4,"reason":"done|silence|unrecognized|stopped|timeout|no-microphone|error","detail":"..."}
#        {"type":"speak-end","id":2}
# The operations are fixed. Text is data: it is never put into a command line. Listening uses a fixed phrase list (a command grammar),
# runs once (single utterance), and the microphone is released as soon as it ends.

$ErrorActionPreference = 'Stop'

Add-Type -ReferencedAssemblies System.Speech, System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace NasVoice {
  public static class Helper {
    static readonly object Gate = new object();
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static StreamWriter Out;
    static SpeechSynthesizer Synth;
    static SpeechRecognitionEngine Engine;
    static int Session;
    static string EndReason;
    static bool Heard;
    static Timer Cap;

    static void Emit(Dictionary<string, object> message) {
      string line = Json.Serialize(message);
      lock (Gate) { Out.Write(line); Out.Write("\n"); Out.Flush(); }
    }

    static Dictionary<string, object> Msg(string type) { var m = new Dictionary<string, object>(); m["type"] = type; return m; }

    static void Reply(object id, bool ok, object value, string error) {
      var m = Msg("reply"); m["id"] = id; m["ok"] = ok;
      if (ok) m["value"] = value; else m["error"] = error;
      Emit(m);
    }

    static string Str(Dictionary<string, object> m, string key, int max) {
      object v; if (!m.TryGetValue(key, out v) || !(v is string)) return null;
      string s = (string)v; return s.Length > max ? null : s;
    }

    static List<object> Voices() {
      var list = new List<object>();
      foreach (InstalledVoice v in Synth.GetInstalledVoices()) {
        if (!v.Enabled) continue;
        var d = new Dictionary<string, object>(); d["name"] = v.VoiceInfo.Name; d["culture"] = v.VoiceInfo.Culture.Name; list.Add(d);
      }
      return list;
    }

    static List<object> Recognizers() {
      var list = new List<object>();
      foreach (RecognizerInfo r in SpeechRecognitionEngine.InstalledRecognizers()) {
        var d = new Dictionary<string, object>(); d["name"] = string.IsNullOrEmpty(r.Description) ? r.Name : r.Description; d["culture"] = r.Culture.Name; list.Add(d);
      }
      return list;
    }

    public static void Run() {
      Out = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
      var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      Synth = new SpeechSynthesizer();
      Synth.SetOutputToDefaultAudioDevice();
      Synth.SpeakCompleted += delegate(object sender, SpeakCompletedEventArgs e) {
        var m = Msg("speak-end"); m["id"] = e.Prompt == null ? null : (object)PromptIds.Take(e.Prompt); Emit(m);
      };
      Emit(Msg("ready"));
      string line;
      while ((line = input.ReadLine()) != null) {
        if (line.Length == 0) continue;
        Dictionary<string, object> m = null;
        try { m = Json.DeserializeObject(line) as Dictionary<string, object>; } catch (Exception) { }
        if (m == null) { Reply(null, false, null, "Not a JSON object."); continue; }
        object id; m.TryGetValue("id", out id);
        string op = Str(m, "op", 40);
        try { Handle(id, op, m); }
        catch (Exception ex) { Reply(id, false, null, ex.Message); }
      }
      StopListening("stopped");
      Synth.SpeakAsyncCancelAll();
      Synth.Dispose();
    }

    static void Handle(object id, string op, Dictionary<string, object> m) {
      if (op == "hello") {
        var v = new Dictionary<string, object>(); v["voices"] = Voices(); v["recognizers"] = Recognizers();
        Reply(id, true, v, null);
      } else if (op == "speak") {
        string text = Str(m, "text", 500); string voice = Str(m, "voice", 200);
        if (string.IsNullOrEmpty(text) || string.IsNullOrEmpty(voice)) { Reply(id, false, null, "Text and voice are required."); return; }
        int rate = 0; object r; if (m.TryGetValue("rate", out r) && r is int) rate = Math.Max(-10, Math.Min(10, (int)r));
        Synth.SpeakAsyncCancelAll();
        Synth.SelectVoice(voice);
        Synth.Rate = rate;
        var prompt = new Prompt(text);
        PromptIds.Put(prompt, id);
        Synth.SpeakAsync(prompt);
        Reply(id, true, null, null);
      } else if (op == "stop-speaking") {
        Synth.SpeakAsyncCancelAll();
        Reply(id, true, null, null);
      } else if (op == "listen") {
        Listen(id, m);
      } else if (op == "stop-listening") {
        StopListening("stopped");
        Reply(id, true, null, null);
      } else {
        Reply(id, false, null, "Unknown operation.");
      }
    }

    static void Listen(object id, Dictionary<string, object> m) {
      lock (Gate) { if (Engine != null) { Reply(id, false, null, "busy"); return; } }
      string culture = Str(m, "culture", 20);
      RecognizerInfo chosen = null;
      foreach (RecognizerInfo r in SpeechRecognitionEngine.InstalledRecognizers())
        if (culture != null && string.Equals(r.Culture.Name, culture, StringComparison.OrdinalIgnoreCase)) { chosen = r; break; }
      if (chosen == null) { Reply(id, false, null, "unavailable"); return; }
      object raw; m.TryGetValue("phrases", out raw);
      var phrases = new Choices(); int count = 0;
      var list = raw as ArrayList; var array = raw as object[];
      IEnumerable items = (IEnumerable)list ?? array;
      if (items != null) foreach (object p in items) { var s = p as string; if (s != null && s.Length > 0 && s.Length <= 60 && count < 300) { phrases.Add(s); count++; } }
      if (count == 0) { Reply(id, false, null, "No phrases."); return; }
      int maxSeconds = 15; object ms; if (m.TryGetValue("maxSeconds", out ms) && ms is int) maxSeconds = Math.Max(2, Math.Min(30, (int)ms));

      var engine = new SpeechRecognitionEngine(chosen);
      var builder = new GrammarBuilder(phrases); builder.Culture = chosen.Culture;
      engine.LoadGrammar(new Grammar(builder));
      engine.InitialSilenceTimeout = TimeSpan.FromSeconds(6);
      engine.BabbleTimeout = TimeSpan.FromSeconds(5);
      engine.EndSilenceTimeout = TimeSpan.FromMilliseconds(700);
      try { engine.SetInputToDefaultAudioDevice(); }
      catch (Exception ex) { engine.Dispose(); Reply(id, false, null, "no-microphone: " + ex.Message); return; }

      int session = Convert.ToInt32(id, CultureInfo.InvariantCulture);
      engine.SpeechHypothesized += delegate(object s, SpeechHypothesizedEventArgs e) {
        var p = Msg("partial"); p["session"] = session; p["text"] = e.Result.Text; Emit(p);
      };
      engine.SpeechRecognized += delegate(object s, SpeechRecognizedEventArgs e) {
        Heard = true;
        var f = Msg("final"); f["session"] = session; f["text"] = e.Result.Text; f["confidence"] = Math.Round(e.Result.Confidence, 3); Emit(f);
      };
      engine.RecognizeCompleted += delegate(object s, RecognizeCompletedEventArgs e) {
        string reason = EndReason;
        string detail = null;
        if (reason == null) {
          if (e.Error != null) { reason = "error"; detail = e.Error.Message; }
          else if (e.InitialSilenceTimeout) reason = "silence";
          else if (e.Cancelled) reason = "stopped";
          else if (Heard) reason = "done";
          else reason = "unrecognized";
        }
        Finish(session, reason, detail);
      };
      lock (Gate) { Engine = engine; Session = session; EndReason = null; Heard = false; }
      // The reply comes first, so the main process knows the session before any of its events arrive.
      Reply(id, true, null, null);
      Cap = new Timer(delegate(object state) { StopListening("timeout"); }, null, maxSeconds * 1000, Timeout.Infinite);
      try { engine.RecognizeAsync(RecognizeMode.Single); }
      catch (Exception ex) { Finish(session, "error", ex.Message); }
    }

    static void StopListening(string reason) {
      SpeechRecognitionEngine engine;
      lock (Gate) { engine = Engine; if (engine != null && EndReason == null) EndReason = reason; }
      if (engine != null) { try { engine.RecognizeAsyncCancel(); } catch (Exception) { } }
    }

    // The microphone is released (input set to none) and the engine disposed as soon as one utterance ends.
    static void Finish(int session, string reason, string detail) {
      SpeechRecognitionEngine engine;
      lock (Gate) { engine = Engine; Engine = null; EndReason = null; }
      if (Cap != null) { Cap.Dispose(); Cap = null; }
      if (engine != null) {
        ThreadPool.QueueUserWorkItem(delegate(object state) { try { engine.SetInputToNull(); } catch (Exception) { } engine.Dispose(); });
      }
      var m = Msg("end"); m["session"] = session; m["reason"] = reason; if (detail != null) m["detail"] = detail; Emit(m);
    }
  }

  static class PromptIds {
    static readonly Dictionary<Prompt, object> Ids = new Dictionary<Prompt, object>();
    public static void Put(Prompt p, object id) { lock (Ids) Ids[p] = id; }
    public static object Take(Prompt p) { lock (Ids) { object id; if (Ids.TryGetValue(p, out id)) { Ids.Remove(p); return id; } return null; } }
  }
}
'@

[NasVoice.Helper]::Run()
