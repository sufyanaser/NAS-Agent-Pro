# NAS Agent Pro {{version}} (Windows x64)

Build: commit `{{commit}}`. Node runtime {{node}} (bundled), Electron {{electron}}. No Node.js or developer tools are needed on the PC.

`VERSION.json` says which update channel this copy belongs to and whether its binaries were signed. A signed build carries the publisher `CN=Sufyan Nasser Ali, O=NAS CodeWorks`; the certificate is self-signed, so Windows SmartScreen may still warn on a PC that has not chosen to trust it. Check the files against `SHA256SUMS.txt`.

This package holds no key, token or account of anyone. Each copy makes its own identity on its own PC.

## Install

Use `NAS-Agent-Pro-Setup-{{version}}.exe`. It installs for the current Windows user only, needs no administrator rights, and creates the settings file with safe defaults. See `app\resources\daemon\docs\PUBLIC_INSTALLATION_GUIDE.md` in this folder.

## Run this folder without installing (portable)

1. Unpack the zip to a folder you control (for example `C:\NAS-Agent-Pro`). Do not run it from inside the zip.
2. Start `NAS Agent Pro.exe`.
3. First run: it creates `data\config.json` from the template and opens it. Set `stateDir`, `readRoots` and `writeRoots` to your own folders (keep them narrow), save, and start `NAS Agent Pro.exe` again.
4. The launcher starts the engine hidden (log: `logs\daemon.log`) if it is not already running, then opens the window. Closing the window does not stop the engine.

## First start

- The engine makes this PC's identity: an Ed25519 key pair whose private half is protected by Windows for your user account and never leaves the PC.
- Nothing is sent anywhere. The PC is not registered with the relay until you choose **Link this PC** on the Connect screen and confirm.
- After linking, add the connector link shown there to ChatGPT or Claude and type the approval code the page shows into the app. Each account needs its own approval.
- What a linked account may do is set on the Permissions page. The defaults allow files in the two folders the installer made, and nothing else.

## Stop the engine

Task Manager: end the `node.exe` whose command line contains `daemon\dist\src\cli.js`, or run `runtime\node.exe app\resources\daemon\dist\src\cli.js halt --config data\config.json` for the emergency stop.

## What is inside

| Path | Contents |
|---|---|
| `NAS Agent Pro.exe` | Launcher |
| `app\NAS Agent Pro UI.exe` | Desktop window (Electron) |
| `app\resources\daemon\` | The engine: compiled code, production dependencies, four Windows helper scripts, three documents (the installation guide, the interactive tools, permissions) |
| `runtime\node.exe` | Node runtime for the engine |
| `data\config.example.json` | Template, no secrets |
| `VERSION.json`, `SHA256SUMS.txt` | Build facts (version, channel, commit, signed) and checksums |

## Limits

- Desktop control, the browser, the bridge and the shell are off unless the settings enable them.
- The relay is a separate service run by the publisher. A linked PC depends on it being reachable; local use does not.
- Updates are owner-run: `cli.js update-check` and `cli.js update-apply`. Only a release signed for this copy's channel is accepted.
- Not verified by the publisher on every setup: PCs that restrict Windows PowerShell (the device key is protected through it), and control of Photoshop, Illustrator, After Effects and Premiere Pro.
