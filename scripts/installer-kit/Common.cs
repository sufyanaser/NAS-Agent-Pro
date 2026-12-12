// Install logic shared by Setup.exe and Uninstall.exe. Per-user only: nothing here needs administrator rights.
// C# 5 (the compiler that ships with Windows).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Management;
using System.Reflection;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

namespace NasKit
{
    static class Ids
    {
        public const string AppName = "NAS Agent Pro";
        public const string Publisher = "NAS CodeWorks";
        public const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\NASAgentPro";
        public const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        public const string RunName = "NASAgentPro";
        public const int DefaultPort = 4405;
        // The one scheduled task that keeps the single official daemon alive (logon + a 5 minute watchdog). Older installs and development
        // checkouts registered this same name pointing at their own folder; an install repoints it to this copy so only one daemon is ever supervised.
        public const string DaemonTask = "NASAgentPro-Daemon";

        public static string LocalApp { get { return Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData); } }
        public static string DefaultDir { get { return Path.Combine(LocalApp, @"Programs\NAS Agent Pro"); } }
        public static string StartMenuDir { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "NAS Agent Pro"); } }
        public static string DesktopLink { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "NAS Agent Pro.lnk"); } }
        public static string LogFile { get { return Path.Combine(Path.GetTempPath(), "NASAgentPro-setup.log"); } }
    }

    static class Sys
    {
        public static void Log(string text)
        {
            try { File.AppendAllText(Ids.LogFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + text + Environment.NewLine); } catch (Exception) { }
        }

        public static byte[] Resource(string name)
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            {
                if (s == null) return null;
                byte[] b = new byte[s.Length]; int o = 0;
                while (o < b.Length) { int n = s.Read(b, o, b.Length - o); if (n <= 0) break; o += n; }
                return b;
            }
        }

        public static string ExistingDir()
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Ids.UninstallKey))
                {
                    if (k != null) { string v = k.GetValue("InstallLocation") as string; if (!string.IsNullOrEmpty(v)) return v; }
                }
            }
            catch (Exception) { }
            return null;
        }

        public static string ExistingThumbprint()
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Ids.UninstallKey))
                {
                    if (k != null) { string v = k.GetValue("PublisherThumbprint") as string; if (!string.IsNullOrEmpty(v)) return v; }
                }
            }
            catch (Exception) { }
            return null;
        }

        public static bool HasCommandLineArg(string flag)
        {
            try
            {
                string[] argv = Environment.GetCommandLineArgs();
                for (int i = 1; i < argv.Length; i++)
                {
                    if (string.Equals(argv[i], flag, StringComparison.OrdinalIgnoreCase)) return true;
                }
            }
            catch (Exception) { }
            return false;
        }

        public static string JsonEsc(string s) { return s.Replace("\\", "\\\\").Replace("\"", "\\\""); }

        // Stops the daemon, the window and the launcher that belong to this install folder (matched by executable path or command line).
        public static int StopProcessesUnder(string dir)
        {
            int killed = 0;
            if (string.IsNullOrEmpty(dir)) return 0;
            int self = Process.GetCurrentProcess().Id;
            try
            {
                using (ManagementObjectSearcher q = new ManagementObjectSearcher("SELECT ProcessId, ExecutablePath, CommandLine FROM Win32_Process"))
                {
                    foreach (ManagementObject o in q.Get())
                    {
                        int pid = Convert.ToInt32(o["ProcessId"]);
                        if (pid == self) continue;
                        string exe = o["ExecutablePath"] as string;
                        string cmd = o["CommandLine"] as string;
                        bool match = (exe != null && exe.StartsWith(dir, StringComparison.OrdinalIgnoreCase))
                            || (cmd != null && cmd.IndexOf(dir, StringComparison.OrdinalIgnoreCase) >= 0);
                        if (!match) continue;
                        try { Process.GetProcessById(pid).Kill(); killed++; } catch (Exception) { }
                    }
                }
            }
            catch (Exception ex) { Log("stop processes: " + ex.Message); }
            if (killed > 0) Thread.Sleep(900);
            return killed;
        }

        // ---- the daemon's scheduled task (schtasks.exe ships with Windows; per-user, no elevation) ----
        static int Schtasks(string args, out string output)
        {
            ProcessStartInfo p = new ProcessStartInfo("schtasks.exe", args);
            p.UseShellExecute = false; p.CreateNoWindow = true; p.RedirectStandardOutput = true; p.RedirectStandardError = true;
            p.StandardOutputEncoding = Encoding.Default;
            using (Process proc = Process.Start(p))
            {
                string o = proc.StandardOutput.ReadToEnd(); string e = proc.StandardError.ReadToEnd();
                proc.WaitForExit();
                output = o + e;
                return proc.ExitCode;
            }
        }

        /// <summary>The task's current definition as XML, or null when there is none.</summary>
        public static string ExportTask(string name)
        {
            try { string xml; return Schtasks("/Query /TN \"" + name + "\" /XML", out xml) == 0 ? xml : null; }
            catch (Exception ex) { Log("export task: " + ex.Message); return null; }
        }

        public static bool ImportTask(string name, string xml)
        {
            string file = Path.Combine(Path.GetTempPath(), "NASAgentPro-task-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".xml");
            try
            {
                File.WriteAllText(file, xml, Encoding.Unicode); // schtasks reads UTF-16
                string output; int code = Schtasks("/Create /TN \"" + name + "\" /XML \"" + file + "\" /F", out output);
                Log("schtasks create " + name + " -> " + code + " " + output.Trim());
                return code == 0;
            }
            catch (Exception ex) { Log("import task: " + ex.Message); return false; }
            finally { DeleteFileRetry(file); }
        }

        public static void DeleteTask(string name)
        {
            try { string output; Schtasks("/Delete /TN \"" + name + "\" /F", out output); }
            catch (Exception ex) { Log("delete task: " + ex.Message); }
        }

        static string Xml(string s) { return s.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;"); }

        /// <summary>The supervising task for the daemon of the install folder: at logon and every 5 minutes, never a second copy (IgnoreNew; the daemon's own instance lock refuses a duplicate with exit code 3).</summary>
        public static string DaemonTaskXml(string dir)
        {
            string user = System.Security.Principal.WindowsIdentity.GetCurrent().Name;
            // The action is the windowless launcher, not node.exe: node is a console program, so a task that runs it directly shows a console window at logon.
            // The launcher (/background) starts the daemon with no window and appends its stdout and stderr to logs\daemon.log, and it does nothing when the daemon is already running.
            string launcher = Path.Combine(dir, "NAS Agent Pro.exe");
            string args = "/background";
            return "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n"
                + "<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">\r\n"
                + "  <RegistrationInfo><Description>NAS Agent Pro daemon (the single official instance, installed copy)</Description></RegistrationInfo>\r\n"
                + "  <Triggers>\r\n"
                + "    <LogonTrigger><Enabled>true</Enabled><UserId>" + Xml(user) + "</UserId></LogonTrigger>\r\n"
                + "    <TimeTrigger><StartBoundary>2026-01-01T00:00:00</StartBoundary><Repetition><Interval>PT5M</Interval></Repetition><Enabled>true</Enabled></TimeTrigger>\r\n"
                + "  </Triggers>\r\n"
                + "  <Principals><Principal id=\"Author\"><UserId>" + Xml(user) + "</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>\r\n"
                + "  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>"
                + "<StartWhenAvailable>true</StartWhenAvailable><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Hidden>true</Hidden><Enabled>true</Enabled>"
                + "<RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure></Settings>\r\n"
                + "  <Actions Context=\"Author\"><Exec><Command>" + Xml(launcher) + "</Command><Arguments>" + Xml(args) + "</Arguments><WorkingDirectory>" + Xml(dir) + "</WorkingDirectory></Exec></Actions>\r\n"
                + "</Task>\r\n";
        }

        public static void Link(string lnk, string target, string args, string workDir, string icon, string description)
        {
            Type t = Type.GetTypeFromProgID("WScript.Shell");
            object sh = Activator.CreateInstance(t);
            object l = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { lnk });
            Type lt = l.GetType();
            lt.InvokeMember("TargetPath", BindingFlags.SetProperty, null, l, new object[] { target });
            lt.InvokeMember("Arguments", BindingFlags.SetProperty, null, l, new object[] { args ?? "" });
            lt.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, l, new object[] { workDir });
            lt.InvokeMember("IconLocation", BindingFlags.SetProperty, null, l, new object[] { icon });
            lt.InvokeMember("Description", BindingFlags.SetProperty, null, l, new object[] { description });
            lt.InvokeMember("Save", BindingFlags.InvokeMethod, null, l, null);
        }

        public static void DeleteDirRetry(string dir, bool recursive)
        {
            for (int i = 0; i < 6; i++)
            {
                try { if (Directory.Exists(dir)) Directory.Delete(dir, recursive); return; }
                catch (Exception) { Thread.Sleep(450); }
            }
            // .NET Framework stops at 260 characters; a deep install folder puts the deepest packaged files past it. rd with the \\?\ prefix
            // does not, so a folder that can be moved can also be removed. Local drive paths only.
            if (recursive && Directory.Exists(dir) && dir.Length > 2 && dir[1] == ':' && dir.IndexOf('"') < 0)
            {
                try
                {
                    ProcessStartInfo rd = new ProcessStartInfo("cmd.exe", "/d /c rd /s /q \"\\\\?\\" + Path.GetFullPath(dir) + "\"");
                    rd.CreateNoWindow = true; rd.UseShellExecute = false;
                    using (Process p = Process.Start(rd)) { p.WaitForExit(120000); }
                }
                catch (Exception ex) { Log("long-path delete failed for " + dir + ": " + ex.Message); }
            }
            if (Directory.Exists(dir)) Log("could not delete " + dir);
        }

        public static void DeleteFileRetry(string file)
        {
            for (int i = 0; i < 6; i++)
            {
                try { if (File.Exists(file)) { File.SetAttributes(file, FileAttributes.Normal); File.Delete(file); } return; }
                catch (Exception) { Thread.Sleep(450); }
            }
        }

        public static void RemoveCertificate(string thumbprint)
        {
            if (string.IsNullOrEmpty(thumbprint)) return;
            foreach (StoreName n in new StoreName[] { StoreName.TrustedPublisher, StoreName.Root })
            {
                try
                {
                    X509Store s = new X509Store(n, StoreLocation.CurrentUser);
                    s.Open(OpenFlags.ReadWrite);
                    X509Certificate2Collection found = s.Certificates.Find(X509FindType.FindByThumbprint, thumbprint, false);
                    foreach (X509Certificate2 c in found) s.Remove(c);
                    s.Close();
                }
                catch (Exception ex) { Log("remove cert " + n + ": " + ex.Message); }
            }
        }
    }

    class InstallOptions
    {
        public string Dir = Ids.DefaultDir;
        public bool Desktop = true;
        public bool StartMenu = true;
        public bool Autostart = false;
        public bool Trust = false;
        public bool Launch = true;
    }

    static class Installer
    {
        // Steps reported to the UI: 0 stop old copy, 1 copy files, 2 default settings, 3 shortcuts, 4 register.
        public static string Normalize(string dir)
        {
            dir = Path.GetFullPath(dir.Trim().TrimEnd('\\'));
            if (Directory.Exists(dir))
            {
                bool ours = File.Exists(Path.Combine(dir, "Uninstall.exe")) || File.Exists(Path.Combine(dir, "NAS Agent Pro.exe")) || RetainedOwnData(dir);
                bool empty = Directory.GetFileSystemEntries(dir).Length == 0;
                if (!ours && !empty) dir = Path.Combine(dir, "NAS Agent Pro");
            }
            return dir;
        }

        // What an uninstall that kept the owner's data leaves behind: data\config.json, the shipped data\config.example.json and logs\, with a
        // config whose stateDir is this product's own state folder for this user (the value this installer writes). Then the folder is ours and a
        // reinstall goes back into it, keeping those settings. Anything else is not claimed: the install goes into a new subfolder and touches nothing.
        static bool RetainedOwnData(string dir)
        {
            try
            {
                string config = Path.Combine(dir, @"data\config.json");
                if (!File.Exists(config) || !File.Exists(Path.Combine(dir, @"data\config.example.json")) || !Directory.Exists(Path.Combine(dir, "logs"))) return false;
                Match m = Regex.Match(File.ReadAllText(config), "\"stateDir\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                if (!m.Success) return false;
                string stateDir = Regex.Unescape(m.Groups[1].Value);
                if (!Path.IsPathRooted(stateDir)) return false;
                string own = Path.Combine(Ids.LocalApp, @"NAS Agent Pro\state");
                return string.Equals(Path.GetFullPath(stateDir).TrimEnd('\\'), Path.GetFullPath(own).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
            }
            catch (Exception) { return false; }
        }

        // Creates a folder and proves it exists. Some PCs refuse new folders inside Documents (Controlled Folder Access, sync filters),
        // so the caller passes a fallback under %LOCALAPPDATA% that always works for the current user.
        static string EnsureDir(string primary, string fallback)
        {
            try { Directory.CreateDirectory(primary); if (Directory.Exists(primary)) return primary; }
            catch (Exception ex) { Sys.Log("cannot create " + primary + ": " + ex.Message); }
            Directory.CreateDirectory(fallback);
            if (!Directory.Exists(fallback)) throw new IOException("cannot create " + fallback);
            Sys.Log("using fallback folder " + fallback);
            return fallback;
        }

        public static string DefaultConfig()
        {
            string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            string home = Path.Combine(Ids.LocalApp, "NAS Agent Pro");
            string state = EnsureDir(Path.Combine(home, "state"), Path.Combine(home, "state"));
            string input = EnsureDir(Path.Combine(docs, @"NAS Agent Pro\Input"), Path.Combine(home, "Input"));
            string output = EnsureDir(Path.Combine(docs, @"NAS Agent Pro\Output"), Path.Combine(home, "Output"));
            // Git is optional. Only an absolute git.exe in a Program Files folder (writable by administrators only) is used; when there is none
            // the field is left out and Git tools stay off. Never a bare name looked up on PATH.
            string git = null;
            string[] roots = new string[] { Environment.GetEnvironmentVariable("ProgramW6432") ?? "", Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) };
            foreach (string root in roots)
            {
                if (string.IsNullOrEmpty(root) || !Path.IsPathRooted(root)) continue;
                string candidate = Path.Combine(root, @"Git\cmd\git.exe");
                if (File.Exists(candidate)) { git = candidate; break; }
            }
            Directory.CreateDirectory(state); Directory.CreateDirectory(input); Directory.CreateDirectory(output);
            StringBuilder b = new StringBuilder();
            b.AppendLine("{");
            b.AppendLine("  \"stateDir\": \"" + Sys.JsonEsc(state) + "\",");
            b.AppendLine("  \"readRoots\": [\"" + Sys.JsonEsc(input) + "\", \"" + Sys.JsonEsc(output) + "\"],");
            b.AppendLine("  \"writeRoots\": [\"" + Sys.JsonEsc(output) + "\"],");
            b.AppendLine("  \"mcpHttpPort\": " + Ids.DefaultPort + ",");
            b.AppendLine("  \"pollMs\": 250,");
            b.AppendLine("  \"maxAttempts\": 5,");
            b.AppendLine("  \"browserAllowPrivateNetwork\": false,");
            b.AppendLine("  \"browserAllowedHosts\": [],");
            b.AppendLine("  \"mcpServers\": [],");
            b.AppendLine("  \"protectedPaths\": [],");
            if (git != null) b.AppendLine("  \"gitExecutable\": \"" + Sys.JsonEsc(git) + "\",");
            if (Build.RelayUrl.Length > 0)
            {
                // The installer carries no key. On first start the copy makes its own key pair on this PC (protected by Windows for this
                // user), and it contacts the relay only after the owner turns the remote link on inside the app.
                // Conservative defaults: files in the two folders only; no browser, desktop control, shell or conversation bridge.
                b.AppendLine("  \"shell\": { \"enabled\": false, \"timeoutMs\": 120000 },");
                b.AppendLine("  \"remote\": {");
                b.AppendLine("    \"relayUrl\": \"" + Build.RelayUrl + "\",");
                b.AppendLine("    \"readRoots\": [\"" + Sys.JsonEsc(input) + "\", \"" + Sys.JsonEsc(output) + "\"],");
                b.AppendLine("    \"writeRoots\": [\"" + Sys.JsonEsc(output) + "\"],");
                b.AppendLine("    \"allowedKinds\": [\"verify_file\", \"copy_file\"],");
                b.AppendLine("    \"interactive\": { \"sessions\": true, \"memory\": true, \"git\": false, \"browser\": false, \"computer\": false, \"bridge\": false }");
                b.AppendLine("  }");
            }
            else b.AppendLine("  \"shell\": { \"enabled\": false, \"timeoutMs\": 120000 }");
            b.AppendLine("}");
            return b.ToString();
        }

        static readonly string[] Owned = new string[] { "app", "runtime" };
        static readonly string[] OwnedFiles = new string[] { "VERSION.json", "NAS Agent Pro.exe", "Uninstall.exe", "SHA256SUMS.txt" };

        // Fresh install, upgrade and reinstall are one path: the folders and top-level files this installer owns are moved aside first and put back if anything fails,
        // and the daemon's scheduled task is restored to what it was. data\ and logs\ are never touched.
        public static void Run(InstallOptions o, Action<double, int> progress)
        {
            string dir = Normalize(o.Dir);
            // A fresh name per run: a backup folder an earlier run could not delete is removed when it can be, and never blocks this run by
            // already holding app\ or runtime\. The name is kept short: the deepest packaged file is about 150 characters below the install
            // folder, and a longer backup name pushes it past the 260-character Windows limit, where the folder can be moved but not deleted.
            try { if (Directory.Exists(dir)) foreach (string pattern in new string[] { ".rollback*", ".rb-*" }) foreach (string stale in Directory.GetDirectories(dir, pattern)) Sys.DeleteDirRetry(stale, true); }
            catch (Exception ex) { Sys.Log("could not clear earlier backup folders: " + ex.Message); }
            string aside = Path.Combine(dir, ".rb-" + Guid.NewGuid().ToString("N").Substring(0, 6));
            string taskBefore = Sys.ExportTask(Ids.DaemonTask);
            if (taskBefore != null)
            {
                // Kept after a successful install too: it is the way back to the previous supervisor (see the rollback procedure).
                try
                {
                    string keep = Path.Combine(Ids.LocalApp, @"NAS Agent Pro\migration");
                    Directory.CreateDirectory(keep);
                    File.WriteAllText(Path.Combine(keep, Ids.DaemonTask + "." + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".xml"), taskBefore, Encoding.Unicode);
                }
                catch (Exception ex) { Sys.Log("could not keep the previous task definition: " + ex.Message); }
            }
            bool movedAside = false;
            bool extractingStarted = false;
            try { RunCore(o, progress, dir, aside, ref movedAside, ref extractingStarted); }
            catch (Exception ex)
            {
                Sys.Log("install failed, rolling back: " + ex);
                try { Rollback(dir, aside, movedAside, extractingStarted, taskBefore); } catch (Exception back) { Sys.Log("rollback failed: " + back); }
                throw;
            }
            Sys.DeleteDirRetry(aside, true);
        }

        // A folder that a just-stopped process still holds can refuse to move for a moment.
        static void MoveRetry(string from, string to)
        {
            Exception last = null;
            for (int i = 0; i < 8; i++)
            {
                try { Directory.Move(from, to); return; }
                catch (IOException ex) { last = ex; Thread.Sleep(500); }
                catch (UnauthorizedAccessException ex) { last = ex; Thread.Sleep(500); }
            }
            throw last;
        }

        static void MoveFileRetry(string from, string to)
        {
            Exception last = null;
            for (int i = 0; i < 8; i++)
            {
                try
                {
                    if (File.Exists(to)) { File.SetAttributes(to, FileAttributes.Normal); File.Delete(to); }
                    File.Move(from, to);
                    return;
                }
                catch (IOException ex) { last = ex; Thread.Sleep(500); }
                catch (UnauthorizedAccessException ex) { last = ex; Thread.Sleep(500); }
            }
            throw last;
        }

        static void Rollback(string dir, string aside, bool movedAside, bool extractingStarted, string taskBefore)
        {
            Sys.StopProcessesUnder(dir);
            foreach (string sub in Owned)
            {
                string target = Path.Combine(dir, sub);
                string kept = Path.Combine(aside, sub);
                bool hasKept = movedAside && Directory.Exists(kept);
                if (extractingStarted || hasKept) Sys.DeleteDirRetry(target, true); // whatever was half extracted
                if (hasKept) MoveRetry(kept, target);
            }
            foreach (string file in OwnedFiles)
            {
                string target = Path.Combine(dir, file);
                string kept = Path.Combine(aside, file);
                bool hasKept = movedAside && File.Exists(kept);
                if (extractingStarted || hasKept) Sys.DeleteFileRetry(target); // remove any new or partial top-level file
                if (hasKept) MoveFileRetry(kept, target);
            }
            if (taskBefore != null) Sys.ImportTask(Ids.DaemonTask, taskBefore); else Sys.DeleteTask(Ids.DaemonTask);
            Sys.DeleteDirRetry(aside, true);
            // The previous copy was running when we started (its processes were stopped above): bring it back.
            string launcher = Path.Combine(dir, "NAS Agent Pro.exe");
            if (movedAside && File.Exists(launcher))
            {
                ProcessStartInfo p = new ProcessStartInfo(launcher, "/background");
                p.WorkingDirectory = dir; p.UseShellExecute = false;
                Process.Start(p);
            }
            Sys.Log("rolled back to the previous copy");
        }

        static void RunCore(InstallOptions o, Action<double, int> progress, string dir, string aside, ref bool movedAside, ref bool extractingStarted)
        {
            Sys.Log("install -> " + dir);
            progress(0.02, 0);
            string old = Sys.ExistingDir();
            if (old != null) Sys.StopProcessesUnder(old);
            Sys.StopProcessesUnder(dir);
            Directory.CreateDirectory(dir);
            Sys.DeleteDirRetry(aside, true);
            Directory.CreateDirectory(aside);
            foreach (string sub in Owned)
            {
                string current = Path.Combine(dir, sub);
                if (Directory.Exists(current)) { MoveRetry(current, Path.Combine(aside, sub)); movedAside = true; }
            }
            foreach (string file in OwnedFiles)
            {
                string current = Path.Combine(dir, file);
                if (File.Exists(current)) { MoveFileRetry(current, Path.Combine(aside, file)); movedAside = true; }
            }

            progress(0.08, 1);
            extractingStarted = true;
            byte[] payload = Sys.Resource("payload.zip");
            if (payload == null) throw new InvalidOperationException("payload missing");
            using (MemoryStream ms = new MemoryStream(payload))
            using (ZipArchive zip = new ZipArchive(ms, ZipArchiveMode.Read))
            {
                long total = 0, done = 0;
                foreach (ZipArchiveEntry e in zip.Entries) total += e.Length;
                if (total < 1) total = 1;
                string root = dir.EndsWith("\\") ? dir : dir + "\\";
                foreach (ZipArchiveEntry e in zip.Entries)
                {
                    if (e.Name.Length == 0) continue; // directory entry
                    string dest = Path.GetFullPath(Path.Combine(dir, e.FullName.Replace('/', '\\')));
                    if (!dest.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("bad path in payload");
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    Exception last = null;
                    for (int i = 0; i < 4; i++)
                    {
                        try { e.ExtractToFile(dest, true); last = null; break; }
                        catch (IOException ex) { last = ex; Thread.Sleep(500); }
                    }
                    if (last != null) throw last;
                    done += e.Length;
                    progress(0.08 + 0.72 * ((double)done / total), 1);
                }
            }
            byte[] un = Sys.Resource("uninstall.exe");
            if (un != null) File.WriteAllBytes(Path.Combine(dir, "Uninstall.exe"), un);

            progress(0.82, 2);
            Directory.CreateDirectory(Path.Combine(dir, "data"));
            Directory.CreateDirectory(Path.Combine(dir, "logs"));
            string cfg = Path.Combine(dir, @"data\config.json");
            if (!File.Exists(cfg)) File.WriteAllText(cfg, DefaultConfig(), new UTF8Encoding(false));

            progress(0.88, 3);
            string launcher = Path.Combine(dir, "NAS Agent Pro.exe");
            if (o.StartMenu)
            {
                Directory.CreateDirectory(Ids.StartMenuDir);
                Sys.Link(Path.Combine(Ids.StartMenuDir, "NAS Agent Pro.lnk"), launcher, "", dir, launcher + ",0", "NAS Agent Pro");
                Sys.Link(Path.Combine(Ids.StartMenuDir, "Uninstall NAS Agent Pro.lnk"), Path.Combine(dir, "Uninstall.exe"), "", dir, launcher + ",0", "Uninstall NAS Agent Pro");
            }
            if (o.Desktop) Sys.Link(Ids.DesktopLink, launcher, "", dir, launcher + ",0", "NAS Agent Pro");

            progress(0.94, 4);
            bool silent = Sys.HasCommandLineArg("/S");
            bool autostartExplicit = Sys.HasCommandLineArg("/autostart");
            string thumb = "";
            if (o.Trust)
            {
                byte[] raw = Sys.Resource("publisher.cer");
                if (raw != null)
                {
                    X509Certificate2 c = new X509Certificate2(raw);
                    thumb = c.Thumbprint;
                    foreach (StoreName n in new StoreName[] { StoreName.TrustedPublisher, StoreName.Root })
                    {
                        X509Store s = new X509Store(n, StoreLocation.CurrentUser);
                        s.Open(OpenFlags.ReadWrite); s.Add(c); s.Close();
                    }
                }
            }
            if (string.IsNullOrEmpty(thumb))
            {
                // Preserve any previously recorded publisher certificate thumbprint when /trust is not passed on upgrade.
                string existingThumb = Sys.ExistingThumbprint();
                if (!string.IsNullOrEmpty(existingThumb)) thumb = existingThumb;
            }
            // One supervisor for the single daemon. A task left by an older install or a development checkout (same name, other folder) is repointed here;
            // when there was none, it is created only if the owner chose start-at-logon.
            if (Sys.ExportTask(Ids.DaemonTask) != null || o.Autostart)
            {
                if (!Sys.ImportTask(Ids.DaemonTask, Sys.DaemonTaskXml(dir))) throw new InvalidOperationException("could not register the scheduled task " + Ids.DaemonTask);
            }
            using (RegistryKey run = Registry.CurrentUser.CreateSubKey(Ids.RunKey))
            {
                if (o.Autostart) run.SetValue(Ids.RunName, "\"" + launcher + "\" /background");
                else if (!silent || autostartExplicit) run.DeleteValue(Ids.RunName, false);
                else
                {
                    // Silent upgrade without /autostart: never delete an existing HKCU Run autostart entry; refresh its path if present.
                    string existingRun = run.GetValue(Ids.RunName) as string;
                    if (!string.IsNullOrEmpty(existingRun)) run.SetValue(Ids.RunName, "\"" + launcher + "\" /background");
                }
            }
            long bytes = 0;
            foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) { try { bytes += new FileInfo(f).Length; } catch (Exception) { } }
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(Ids.UninstallKey))
            {
                k.SetValue("DisplayName", Ids.AppName);
                k.SetValue("DisplayVersion", Build.Version);
                k.SetValue("Publisher", Ids.Publisher);
                k.SetValue("InstallLocation", dir);
                k.SetValue("DisplayIcon", launcher + ",0");
                k.SetValue("UninstallString", "\"" + Path.Combine(dir, "Uninstall.exe") + "\"");
                k.SetValue("QuietUninstallString", "\"" + Path.Combine(dir, "Uninstall.exe") + "\" /S");
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                k.SetValue("EstimatedSize", (int)(bytes / 1024), RegistryValueKind.DWord);
                k.SetValue("PublisherThumbprint", thumb);
            }
            o.Dir = dir;
            progress(1.0, 4);
            Sys.Log("install done");
        }

        public static void Launch(string dir)
        {
            try
            {
                ProcessStartInfo p = new ProcessStartInfo(Path.Combine(dir, "NAS Agent Pro.exe"));
                p.WorkingDirectory = dir; p.UseShellExecute = false;
                Process.Start(p);
            }
            catch (Exception ex) { Sys.Log("launch: " + ex.Message); }
        }
    }
}
