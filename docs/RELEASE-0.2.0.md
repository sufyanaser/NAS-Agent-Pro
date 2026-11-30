# NAS Agent Pro 0.2.0: release, deployment and rollback

Built 2026-11-30 from `integrate/stage-d-fixes` at `246fad2` (clean tree). Local only: nothing pushed, no Cloudflare Worker deployed, not code-signed.

## Artifacts (`release\`, ignored by Git)

| File | Notes |
|---|---|
| `NAS-Agent-Pro-0.2.0-win-x64.zip` | 209.6 MB; checksum in `NAS-Agent-Pro-0.2.0-win-x64.zip.sha256` |
| `NAS-Agent-Pro-0.2.0\` | The unpacked folder: `NAS Agent Pro.exe` (launcher), `app\NAS Agent Pro UI.exe` (window), `app\resources\daemon` (daemon + production dependencies), `runtime\node.exe`, `data\config.example.json`, `VERSION.json`, `SHA256SUMS.txt` |

Rebuild: `node scripts/build-release.mjs [--force]` on Windows (needs `ui\node_modules`, the NASai assets for the UI build, and network for `@electron/packager` and the Electron binary). The packager is fetched with `npx` and pinned in the script; no project dependency was added. Unsigned: SmartScreen may warn. A clean-machine install (no Node) was not tested; the zip was unpacked in a temp folder and the launcher started the bundled daemon and the window there.

## Deployment on this PC

The daemon runs from this checkout's `dist\` through the scheduled task `NASAgentPro-Daemon` (logon trigger plus 5-minute watchdog). Deployed 2026-11-30 06:23: `npm run build`, stop the old daemon process (the task does not end it), `Start-ScheduledTask NASAgentPro-Daemon`. The open desktop window (`electron .` in `ui\`) keeps running the old UI until it is restarted.

## Rollback

Everything before this work is in Git:

| What | Where |
|---|---|
| Previous HEAD | tag `rollback/pre-phase6-integration` (`54c5749`) |
| Previous HEAD plus the uncommitted work that was in this checkout, byte-identical | branch `snapshot/main-wip-2026-11-30` (`a9d06b9`), already built in `.claude\worktrees\snapshot-main-wip` |

Roll the daemon back (tree is clean, nothing is lost):

```powershell
cd "G:\PROJECTS\NAS Agent Pro"
git switch --detach a9d06b9
npm run build
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'dist\\src\\cli.js" daemon' } | ForEach-Object { Stop-Process -Id $_.ProcessId }
Start-ScheduledTask -TaskName NASAgentPro-Daemon
```

Return to this version: `git switch integrate/stage-d-fixes`, `npm run build`, restart the daemon the same way. Task data in the state folder is additive (new nullable columns), so an older daemon still opens it.
