// NAS Agent Pro launcher: starts the daemon (hidden, with the bundled Node runtime) if it is not running, then opens the desktop window.
// Built by scripts/build-release.mjs with the C# 5 compiler that ships with Windows. It reads nothing from the network and changes no setting.
using System;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Windows.Forms;

static class Program
{
    static bool DaemonRunning(string cli)
    {
        try
        {
            using (var search = new ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE Name = 'node.exe'"))
            {
                foreach (ManagementObject item in search.Get())
                {
                    var line = item["CommandLine"] as string;
                    if (line != null && line.IndexOf(cli, StringComparison.OrdinalIgnoreCase) >= 0 && line.IndexOf(" daemon", StringComparison.OrdinalIgnoreCase) >= 0) return true;
                }
            }
        }
        catch (Exception) { /* cannot tell: start it; a second daemon refuses to bind the same port */ }
        return false;
    }

    static void Fail(string text)
    {
        MessageBox.Show(text, "NAS Agent Pro", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    [STAThread]
    static int Main(string[] args)
    {
        bool background = false;
        foreach (string a in args) if (string.Equals(a, "/background", StringComparison.OrdinalIgnoreCase)) background = true;
        string root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        string cfg = Path.Combine(root, "data", "config.json");
        string example = Path.Combine(root, "data", "config.example.json");
        string node = Path.Combine(root, "runtime", "node.exe");
        string cli = Path.Combine(root, "app", "resources", "daemon", "dist", "src", "cli.js");
        string ui = Path.Combine(root, "app", "NAS Agent Pro UI.exe");
        string logs = Path.Combine(root, "logs");

        if (!File.Exists(node) || !File.Exists(cli) || !File.Exists(ui)) { if (background) return 2; Fail("This installation is incomplete (runtime, daemon or window is missing). Unpack the release again."); return 2; }
        if (!File.Exists(cfg))
        {
            if (background) return 1;
            Directory.CreateDirectory(Path.Combine(root, "data"));
            if (File.Exists(example)) File.Copy(example, cfg);
            Fail("First run: data\\config.json was created from the template. Set stateDir, readRoots and writeRoots to your own folders, save it, then start NAS Agent Pro again.");
            try { Process.Start("notepad.exe", "\"" + cfg + "\""); } catch (Exception) { }
            return 1;
        }

        if (!DaemonRunning(cli))
        {
            Directory.CreateDirectory(logs);
            var daemon = new ProcessStartInfo("cmd.exe", "/c \"\"" + node + "\" \"" + cli + "\" daemon --config \"" + cfg + "\" >> \"" + Path.Combine(logs, "daemon.log") + "\" 2>&1\"");
            daemon.WorkingDirectory = root;
            daemon.UseShellExecute = false;
            daemon.CreateNoWindow = true;
            daemon.EnvironmentVariables["NAS_AGENT_CONFIG"] = cfg;
            daemon.EnvironmentVariables["NAS_AGENT_NODE"] = node;
            Process.Start(daemon);
        }

        if (background) return 0; // start-at-logon: daemon only, no window

        var window = new ProcessStartInfo(ui);
        window.WorkingDirectory = Path.GetDirectoryName(ui);
        window.UseShellExecute = false;
        window.EnvironmentVariables["NAS_AGENT_CONFIG"] = cfg;
        window.EnvironmentVariables["NAS_AGENT_NODE"] = node;
        Process.Start(window);
        return 0;
    }
}
