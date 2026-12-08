# NAS Agent Pro — Installation Guide

For version 0.4.0 and later. NAS Agent Pro lets an AI assistant you choose (ChatGPT or Claude) work on files on your own Windows PC, inside folders you permit, with your approval for anything sensitive.

## What you need

- Windows 10 or 11, 64-bit.
- Your own Windows user account. Administrator rights are not needed.
- About 600 MB of free disk space.
- For the remote link only: an internet connection, and a ChatGPT or Claude account whose plan allows custom connectors (check the provider's own documentation; this depends on the provider and can change).

You do not need Node.js, Git or any developer tool. Git is used only if you later turn the Git tools on.

## 1. Check the download (recommended)

The installer comes with a file ending in `.sha256`. In PowerShell, in the folder that holds both:

```powershell
(Get-FileHash .\NAS-Agent-Pro-Setup-0.4.0.exe -Algorithm SHA256).Hash.ToLower()
```

The result must equal the first value in `NAS-Agent-Pro-Setup-0.4.0.exe.sha256`. If it does not, do not run the file.

## 2. Install

1. Run `NAS-Agent-Pro-Setup-0.4.0.exe`.
2. Windows may show a SmartScreen warning. The installer is signed by `Sufyan Nasser Ali, NAS CodeWorks`, with a certificate Windows does not know yet. Choose **More info**, then **Run anyway**, only if you got the file from the publisher. The option "Trust the NAS CodeWorks publisher" in the installer removes the warning for later versions, for your account only.
3. Choose the options you want (Desktop shortcut, start with Windows) and install.

What the installer does:

- Installs to `%LOCALAPPDATA%\Programs\NAS Agent Pro`, for your Windows account only.
- Creates two folders the assistant may use: `Documents\NAS Agent Pro\Input` (read) and `Documents\NAS Agent Pro\Output` (write). If Windows refuses folders in Documents, they are made under `%LOCALAPPDATA%\NAS Agent Pro`.
- Writes the settings file `data\config.json` with safe defaults: no shell, no browser, no desktop control.
- Registers a scheduled task for your account that keeps the engine running.

It does not ask for, contain or create any password, key or account.

## 3. First start

Open **NAS Agent Pro**. The engine starts in the background and makes this PC's identity: a key pair whose private half is protected by Windows for your account and never leaves the PC. This happens by itself and sends nothing anywhere.

Open the **Connect** screen (the window opens on it by itself once the identity exists; on the very first start you may see the setup wizard first). The card **This PC** shows:

| Line | Meaning |
|---|---|
| Engine | Whether the background engine is running |
| Device identity | The first characters of this PC's identity |
| Device key | That the key was made here and is protected by Windows |
| Remote link | Off until you turn it on |

You can use the program locally without ever linking it.

## 4. Link an assistant (optional)

1. On the Connect screen choose **Link this PC** and confirm. Only now does the PC register with the relay. That alone lets nobody in.
2. Copy the connector link shown in step 1 of the screen.
3. In ChatGPT or Claude, add a custom connector and paste the link. The page that opens shows an approval code such as `ABCD-2345`.
4. Type the code into the Connect screen and choose **Approve**. That account is now linked to this PC, and to no other.

Repeat steps 2 to 4 for each account you want to link. A person who cannot type the code on your PC cannot link an account to it.

## 5. Decide what is allowed

Open **Permissions**. Everything is off except files in the two folders. Turn on only what you need. Changes that widen access ask you to confirm in a Windows dialog and apply after the engine restarts.

When the assistant asks for something sensitive, a small approval window appears. Nothing is approved unless you click **Approve**. If you turn on the countdown in Settings, a request you leave alone is denied after 30 seconds.

## 6. Stop, unlink, remove

| You want to | Do this |
|---|---|
| Pause all work now | The halt switch in the window |
| Cut remote access now | **Unlink this PC** on the Connect screen |
| End every linked account's access | `cli.js remote-revoke` (see "Command line" below) |
| Leave the relay for good | `cli.js remote-unregister`, then uninstall |
| Uninstall | Windows Settings, Apps, NAS Agent Pro. Your data, settings and identity stay unless you remove them |
| Remove your data too | Delete `%LOCALAPPDATA%\Programs\NAS Agent Pro\data`, `%LOCALAPPDATA%\NAS Agent Pro` and `Documents\NAS Agent Pro` after uninstalling |

## 7. Update

Updates are not installed by themselves. From a PowerShell window:

```powershell
cd "$env:LOCALAPPDATA\Programs\NAS Agent Pro"
.\runtime\node.exe .\app\resources\daemon\dist\src\cli.js update-check --config .\data\config.json
.\runtime\node.exe .\app\resources\daemon\dist\src\cli.js update-apply --config .\data\config.json
```

An update is installed only if it is signed by the publisher for the channel your copy belongs to, is newer than what you have, and matches its signed checksum. Your settings, data and identity are kept. Installing a newer installer by hand over the old one works too.

## 8. Command line

The same engine has a command line, for the commands the window does not show yet. Run them as in section 7, replacing the command:

| Command | What it does |
|---|---|
| `remote-identity` | Shows this PC's identity and link state (local, sends nothing) |
| `remote-link on` / `off` | Links or unlinks this PC |
| `remote-status` | Asks the relay whether the PC is connected and how many accounts are linked |
| `remote-revoke` | Ends the access of every linked account |
| `remote-unregister` | Removes this PC from the relay |
| `remote-rotate-key` | Replaces the device key; linked accounts keep working |
| `remote-reset-identity yes` | Sets the identity aside and makes a new one; every linked account must be linked again |
| `halt` / `resume` | The emergency stop |

## 9. If something does not work

| What you see | What to do |
|---|---|
| Engine: not reachable | Start NAS Agent Pro again. Check `%LOCALAPPDATA%\Programs\NAS Agent Pro\logs\daemon.log` |
| Device identity: not made yet | Wait a few seconds after the first start. If it stays, your PC may restrict Windows PowerShell, which protects the key; local use still works, the remote link does not |
| "the device key could not be opened" in the log | Happens after an administrator reset your Windows password or the profile was moved. Run `remote-reset-identity yes`, then link again |
| The relay refuses with `clock_skew` | Set the Windows clock; the engine tries again within ten minutes |
| "too many new devices from this network" | The relay limits new PCs per network per hour. Try again later |
| The approval code is refused | Codes last ten minutes and work once. Start again from the assistant |

## 10. What the publisher can and cannot see

The relay stores your PC's public key, an identity derived from it, and the grants you approved. It forwards requests between the assistant and your PC. It does not store your files or your key, and it cannot act on your PC without a grant you approved. The assistant's provider sees what its assistant reads and writes; that is between you and the provider.
