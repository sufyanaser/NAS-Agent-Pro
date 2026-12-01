# NAS Agent Pro 0.3.1 — Rollback Plan

Written 2026-12-01 before any daemon stop or upgrade. Branch `fix/daemon-unification`. Every fact in "State before" was read from this PC today (read-only inventory, report `%TEMP%\NAS-Inventory-20261201.txt`).

## 1. State before (actual)

| Item | Value |
|---|---|
| Dev daemon | PID 61128, port 4395, `G:\PROJECTS\NAS Agent Pro\dist\src\cli.js daemon --config G:\PROJECTS\NAS Agent Pro\data\config.json`, started by Scheduled Task `NASAgentPro-Daemon` (state Running) |
| Installed daemon | PID 20264, port 4405, `C:\Users\sufya\AppData\Local\Programs\NAS Agent Pro\app\resources\daemon\dist\src\cli.js daemon --config C:\Users\sufya\AppData\Local\Programs\NAS Agent Pro\data\config.json` |
| Installed version | 0.3.0 (to be upgraded to 0.3.1) |
| Auto-update | Scheduled Task `NASAgentPro-AutoUpdate`, Ready, every 10 min, `%LOCALAPPDATA%\NAS Agent Pro\auto-update.ps1` |
| Run key `NASAgentPro` | absent |
| `%LOCALAPPDATA%\NAS Agent Pro\instance` | absent (0.3.0 daemons write no instance record) |
| `%LOCALAPPDATA%\NAS Agent Pro\migration` | absent |

## 2. What the upgrade touches, and what it never touches

- Touched: `app` and `runtime` under the InstallDir, shortcuts, uninstall key, and the Scheduled Task `NASAgentPro-Daemon` (repointed to the installed copy when it exists).
- Never touched by the installer: `data` (config, relay device id and token, approvals, ledger, sessions, permission policies) and `logs` of the InstallDir; everything under `G:\PROJECTS\NAS Agent Pro\data`.
- The installer exports the task XML to `%LOCALAPPDATA%\NAS Agent Pro\migration` first and moves `app`/`runtime` to `.rollback` before extracting; any failure restores both and rethrows; success deletes `.rollback`.

## 3. Rules during the migration

1. Never stop both daemons. The dev daemon (4395) stays up until the installed 0.3.1 daemon is verified.
2. `NASAgentPro-AutoUpdate` is disabled before the upgrade and re-enabled only after verification (owner approval: scheduled-task change).
3. Metadata snapshot (name, size, LastWriteTime; never contents) of both `data` folders before and after; any difference other than files the daemon itself writes is a FAIL.
4. No push, no merge, no GitHub release until the field verification passes.

## 4. Checkpoints and triggers

| Checkpoint | Trigger | Action |
|---|---|---|
| C0 before installer | any pre-flight FAIL | stop, nothing changed |
| C1 installer ran | exit code not 0 or `.rollback` still present | installer already restored `app`/`runtime` and the task; verify `VERSION.json` says 0.3.0 and daemon 4405 answers `/health` |
| C2 installed 0.3.1 started | `/health` missing, version/commit differs from `VERSION.json` or `dist/build-info.json`, two instance records, or the footer shows a mismatch | go to R2 |
| C3 field verification | ChatGPT or Claude command does not reach the installed UI, approval executes twice or never, relay not connected | go to R2 |
| C4 cutover (stop dev daemon) | installed daemon does not serve ChatGPT after the stop | go to R3 |

## 5. Procedures

R1 (installer failure): confirm `.rollback` is gone and `app`/`runtime` are 0.3.0 again; confirm task `NASAgentPro-Daemon` equals the XML in `migration`; start the installed launcher; check `/health` on 4405.

R2 (installed 0.3.1 fails after a successful install): stop only the installed processes (verified PIDs under the InstallDir); reinstall the 0.3.0 installer (`NAS-Agent-Pro-Setup-0.3.0.exe`, GitHub release v0.3.0 asset; availability NOT VERIFIED, copy it locally before the upgrade); re-import the task XML from `migration` (`schtasks /Create /XML <file> /TN NASAgentPro-Daemon /F`); re-enable auto-update only after the owner decides.

R3 (cutover failure): the dev daemon command is recorded exactly in section 1; restart it with `schtasks /Run /TN NASAgentPro-Daemon` after restoring the old task XML, or run the recorded command. Data is untouched, so ChatGPT/2NAS reconnect on their own.

R4 (data): no restore is expected because no data is written by the installer. If a metadata difference is found, stop; do not copy files over `data` without the owner.

## 6. Decisions that belong to the owner

- Which relay identity serves ChatGPT after the cutover (the installed install's own device id, or the dev one). The identity files are protected state and are not read or copied by scripts.
- When to stop the dev daemon and its Scheduled Task, after C3 passes.
