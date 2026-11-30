# NAS Agent Pro {{version}} (Windows x64)

Build: commit `{{commit}}`. Node runtime {{node}} (bundled), Electron {{electron}}. **Not code-signed**: Windows SmartScreen may warn on first run; choose "More info" and "Run anyway" only if you got this folder from the owner. Check the zip against `*.zip.sha256` and the files against `SHA256SUMS.txt`.

## Run

1. Unpack the zip to a folder you control (for example `C:\NAS-Agent-Pro`). Do not run it from inside the zip.
2. Start `NAS Agent Pro.exe`.
3. First run: it creates `data\config.json` from the template and opens it. Set `stateDir`, `readRoots` and `writeRoots` to your own folders (keep them narrow), save, and start `NAS Agent Pro.exe` again.
4. The launcher starts the daemon hidden (log: `logs\daemon.log`) if it is not already running, then opens the window. Closing the window does not stop the daemon.

## Stop the daemon

Task Manager: end the `node.exe` whose command line contains `daemon\dist\src\cli.js`, or run `runtime\node.exe app\resources\daemon\dist\src\cli.js halt --config data\config.json` for the emergency stop.

## What is inside

| Path | Contents |
|---|---|
| `NAS Agent Pro.exe` | Launcher |
| `app\NAS Agent Pro UI.exe` | Desktop window (Electron) |
| `app\resources\daemon\` | The daemon: compiled code, production dependencies, Windows helper scripts, docs |
| `runtime\node.exe` | Node runtime for the daemon |
| `data\config.example.json` | Template, no secrets |
| `VERSION.json`, `SHA256SUMS.txt` | Build facts and checksums |

## Reliability changes in this version

UIA hangs in one application no longer block screenshots, input or application discovery (two worker lanes, per-application circuit breakers). Recoverable desktop failures carry `dispatched` and a `recovery` instruction; interrupted tasks are listed after a reconnect; read-only steps retry on their own; state-changing steps are reconciled against the plan's expectations before any replay. Details: `app\resources\daemon\docs\RELIABILITY.md`.

## Limits

- Desktop control, the browser, the bridge and the relay are off unless the config enables them. The relay (Cloudflare Worker) is a separate deployment and is not part of this package.
- Not verified: a live ChatGPT session against this build, installation on a clean machine without Node, behaviour after a Windows restart, Photoshop, Illustrator and After Effects control.
- Premiere Pro's UI Automation provider can stay unresponsive for minutes; the daemon isolates it but cannot make it answer.
