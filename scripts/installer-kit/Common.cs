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
                bool ours = File.Exists(Path.Combine(dir, "Uninstall.exe")) || File.Exists(Path.Combine(dir, "NAS Agent Pro.exe"));
                bool empty = Directory.GetFileSystemEntries(dir).Length == 0;
                if (!ours && !empty) dir = Path.Combine(dir, "NAS Agent Pro");
            }
            return dir;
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
            string git = @"C:\Program Files\Git\cmd\git.exe";
            if (!File.Exists(git)) git = "git";
            Directory.CreateDirectory(state); Directory.CreateDirectory(input); Directory.CreateDirectory(output);
            StringBuilder b = new StringBuilder();
            b.AppendLine("{");
            b.AppendLine("  \"stateDir\": \"" + Sys.JsonEsc(state) + "\",");
            b.AppendLine("  \"readRoots\": [\"" + Sys.JsonEsc(input) + "\"],");
            b.AppendLine("  \"writeRoots\": [\"" + Sys.JsonEsc(output) + "\"],");
            b.AppendLine("  \"mcpHttpPort\": " + Ids.DefaultPort + ",");
            b.AppendLine("  \"pollMs\": 250,");
            b.AppendLine("  \"maxAttempts\": 5,");
            b.AppendLine("  \"browserAllowPrivateNetwork\": false,");
            b.AppendLine("  \"browserAllowedHosts\": [],");
            b.AppendLine("  \"mcpServers\": [],");
            b.AppendLine("  \"protectedPaths\": [],");
            b.AppendLine("  \"gitExecutable\": \"" + Sys.JsonEsc(git) + "\",");
            if (Build.EnrollKey.Length > 0)
            {
                // The copy registers itself on the shared relay with this key and shows the owner the ChatGPT link inside the app.
                // Conservative defaults: files in the two folders only; no browser, desktop control, shell or conversation bridge.
                b.AppendLine("  \"shell\": { \"enabled\": false, \"timeoutMs\": 120000 },");
                b.AppendLine("  \"remote\": {");
                b.AppendLine("    \"relayUrl\": \"" + Build.RelayUrl + "\",");
                b.AppendLine("    \"enrollKey\": \"" + Build.EnrollKey + "\",");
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

        public static void Run(InstallOptions o, Action<double, int> progress)
        {
            string dir = Normalize(o.Dir);
            Sys.Log("install -> " + dir);
            progress(0.02, 0);
            string old = Sys.ExistingDir();
            if (old != null) Sys.StopProcessesUnder(old);
            Sys.StopProcessesUnder(dir);
            Directory.CreateDirectory(dir);
            // Upgrade: replace only the folders this installer owns. data\ and logs\ are never touched.
            foreach (string sub in new string[] { "app", "runtime" }) Sys.DeleteDirRetry(Path.Combine(dir, sub), true);

            progress(0.08, 1);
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
            using (RegistryKey run = Registry.CurrentUser.CreateSubKey(Ids.RunKey))
            {
                if (o.Autostart) run.SetValue(Ids.RunName, "\"" + launcher + "\" /background");
                else run.DeleteValue(Ids.RunName, false);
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
