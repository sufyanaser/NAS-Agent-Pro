# NAS Agent Pro (2NAS) — Installation Guide

For version 0.4.1 and later. NAS Agent Pro by **NAS CodeWorks** connects ChatGPT and Claude to authorized folders, Git repositories, browser sessions, and desktop applications on your Windows or macOS computer, with independent per-device identity and local approval for sensitive actions.

- **Official Website & Downloads:** https://agent.nascw.net/downloads
- **Official Activation Portal:** https://agent.nascw.net/activate
- **Official MCP Endpoint:** https://agent.nascw.net/mcp
- **Update Service:** https://agent.nascw.net/updates

## Requirements

- **Windows:** Windows 11 or Windows 10 (64-bit, x64). Standard user account (Administrator rights are not required).
- **macOS:** Apple Silicon (ARM64) or Intel (x64), macOS 13 or newer.
- About 600 MB of free disk space.
- For remote AI connectors: an internet connection and a ChatGPT or Claude account supporting custom MCP connectors.
- No pre-installed Node.js, Git, or developer tools are needed.

## 1. Verify the download (recommended)

Every official release includes `SHA256SUMS.txt` and per-file `.sha256` checksums on https://agent.nascw.net/downloads and GitHub Releases.

Windows (PowerShell):
```powershell
(Get-FileHash .\NAS-Agent-Pro-Setup-0.4.1-win-x64.exe -Algorithm SHA256).Hash.ToLower()
```

macOS (Terminal):
```bash
shasum -a 256 NAS-Agent-Pro-0.4.1-mac-arm64.dmg
```

## 2. Install

### Windows
1. Run `NAS-Agent-Pro-Setup-0.4.1-win-x64.exe`.
2. Because this release is signed with NAS CodeWorks' self-signed publisher certificate (`CN=Sufyan Nasser Ali, O=NAS CodeWorks, C=IQ`), Windows SmartScreen may warn that the publisher is unrecognized on a new PC. Verify the SHA-256 checksum from GitHub Releases or `https://agent.nascw.net/downloads` before choosing **More info → Run anyway**.
3. Installs per-user under `%LOCALAPPDATA%\Programs\NAS Agent Pro` with safe deny-by-default permissions and a per-user scheduled task (`NASAgentPro-Daemon`).

### macOS
1. Open `NAS-Agent-Pro-0.4.1-mac-arm64.dmg` (Apple Silicon) or `NAS-Agent-Pro-0.4.1-mac-x64.dmg` (Intel) and drag **NAS Agent Pro** to **Applications**.
2. If this build is not Apple-notarized yet, macOS Gatekeeper may ask for confirmation in **System Settings → Privacy & Security** before first launch. Never disable Gatekeeper globally.
3. Device keys are protected with your macOS user Keychain.

## 3. First start & automatic device identity

Launch **NAS Agent Pro**. On first run, the local engine starts and automatically generates a unique Ed25519 key pair for this device:
- On Windows: private key wrapped by Windows DPAPI for your user account.
- On macOS: private key wrapped with a key stored in your macOS Keychain.

Nothing contacts the relay until you explicitly turn on **Link this PC** on the **Connect** screen.

## 4. Connect ChatGPT or Claude

1. Open **Connect** in NAS Agent Pro and click **Link this PC** (confirming the native system dialog).
2. In ChatGPT (**Settings → Apps / Connectors**) or Claude (**Settings → Connectors**), add a custom MCP server with:
   `https://agent.nascw.net/mcp`
3. Complete the OAuth 2.1 browser authorization screen; it displays a one-time 8-character pairing code valid for 10 minutes.
4. Enter that code in NAS Agent Pro and click **Approve**.

For Claude Code:
```bash
claude mcp add --transport http nas-agent-pro https://agent.nascw.net/mcp
```

## 5. Permissions & safety

Open **Permissions** to enable only the folders and capabilities you want (Project Access, File Read/Write, Git, Sessions, Browser, Computer, Remote).
- Sensitive requests display an approval window; if the countdown is enabled, timeout always defaults to **Deny**.
- You can pause all work with the **Halt** switch or cut remote connectivity immediately via **Unlink this PC**.

## 6. Updates

Installed copies check signed Stable manifests at `https://agent.nascw.net/updates` and verify the Ed25519 signature, release channel, version order (no downgrade), SHA-256 hash, and publisher signature before installing. Configure your update policy (**Automatic**, **Notify only**, **Manual**, or **Paused**) in **Settings → Updates**. Your device identity, permissions, and settings are preserved across updates.
