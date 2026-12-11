# NAS Agent Pro (2NAS)

**Publisher:** NAS CodeWorks · **Official Portal:** https://agent.nascw.net · **Downloads:** https://agent.nascw.net/downloads · **MCP Endpoint:** https://agent.nascw.net/mcp · **Updates:** https://agent.nascw.net/updates

Local Windows & macOS execution platform for **ChatGPT** and **Claude** via **MCP** and **OAuth 2.1**. Standalone installers bundle the runtime and desktop application with independent per-device Ed25519 identity (Windows DPAPI / macOS Keychain), zero embedded secrets, signed update channels, and a unified Permissions Center.

- **Install & Activate:** see [PUBLIC_INSTALLATION_GUIDE.md](PUBLIC_INSTALLATION_GUIDE.md) or visit https://agent.nascw.net/activate
- **Official Integrations:** [integrations/chatgpt/](integrations/chatgpt/SUBMISSION.md) · [integrations/claude/](integrations/claude/SUBMISSION.md)
- **Releases:** https://github.com/sufyanaser/NAS-Agent-Pro/releases/latest

---

## Architecture & developer notes

Local execution daemon (Node.js 24 / TypeScript) storing jobs in SQLite and executing bounded job kinds: `verify_file`, `copy_file`, `agent_task` (read-only local Codex/Claude), `browser_task` (declared headless browser steps), `command_task` (one configured program), `code_task` (native coding harness), `git_task` (one fixed Git operation), `computer_task` (permitted desktop windows) and `bridge_task` (conversation bridge). On top of the queue, ChatGPT and Claude can work interactively: sessions with journaled file tools, patching, named commands, verification, checkpoints and rollback, Git, task memory, a guarded browser and a cross-chat bridge. It has no unrestricted shell and no elevated privilege.

See `docs/CHATGPT-CONNECTOR.md` (connecting ChatGPT: what it requires, the owner's steps, a first test conversation, troubleshooting), `docs/INTERACTIVE-TOOLS.md` (the tools, the path guard, the remote switches and one decision for the owner), `docs/BRIDGE.md` (the conversation bridge and the platforms' limits) and `docs/OAUTH-INVESTIGATION.md` (the intermittent OAuth failure, the reviewed and runtime-tested fix, and its deployment runbook). `node scripts/verify-chatgpt-readiness.mjs data\config.json` checks the live relay the way ChatGPT's client behaves.

## Setup

Requires Node.js 24 or newer.

1. Run `npm ci`, `npm run build`, `npm run lint`, and `npm test`.
2. Copy `config.example.json` to a private location. Replace its absolute paths with existing directories you authorize. Keep the state directory and configuration private; jobs cannot access either through the scoped file policy.
3. Run `npm run daemon -- --config C:\path\to\config.json` in a persistent terminal or a Windows service wrapper under your normal user account.
4. In another terminal, run `npm run cli -- submit '{"kind":"verify_file","source":"C:\\authorized\\file.txt"}' --config C:\path\to\config.json`.
5. Use `status <id>`, `list`, `events [id]`, `cancel <id>`, `halt`, and `resume` with the same `--config` argument.

`copy_file` also requires an absolute `destination` in a write root, a pre-existing destination directory, and a destination file that does not already exist. Both jobs may set `expectedSha256`. The daemon checks copied bytes against the source hash before publishing the destination. A persistent halt switch prevents new claims and interrupts the active job. Job details, status, attempts, verification results, and audit events live in `stateDir/ledger.db`.

Access to the config and state directory is controlled by the local Windows user account. Keep them private. Phase 01 does not expose a remote API.

## MCP control and hub

Run `npm run mcp-server -- --config C:\path\to\config.json` as a local stdio MCP server. Its tools are `get_capabilities`, `submit_task`, `submit_browser_task`, `submit_agent_task`, `submit_code_task`, `submit_command_task`, `get_status`, `get_result`, `list_tasks`, `cancel_task`, and, when `mcpServers` is not empty, `hub_list_servers`, `hub_list_tools` and `hub_call_tool`. Remote connections never receive `submit_command_task` or the `hub_*` tools, and receive `submit_code_task` only if `remote.allowedKinds` lists `code_task`. The daemon must run separately to process queued tasks. Submitted paths are checked against the configured roots before they enter the queue. This MCP server is suitable for a trusted local host that launches it; no remote endpoint or ChatGPT ordinary-chat connection is configured.

`mcpServers` in the config is an explicit list of servers the local hub may contact. Each entry lists the tools NAS Agent may call. The CLI commands are `mcp-servers`, `mcp-tools <name>`, and `mcp-call <name> <tool> [json-arguments]`, all with `--config`.

Example stdio server entry:

```json
{
  "name": "trusted-local-server",
  "transport": "stdio",
  "command": "C:\\absolute\\path\\to\\server.exe",
  "args": [],
  "allowedTools": ["safe-tool-name"],
  "envAllowlist": []
}
```

HTTP entries use `"transport": "http"` and an `"url"` with HTTPS, or HTTP on loopback. Authenticated remote OAuth connections, server management UI, and remote exposure are not implemented. Do not put access tokens in URLs or the configuration file.

## Local engines and Windows startup

Set `agentExecutables.codex` and `agentExecutables.claude` to absolute paths of the installed programs. Submit `{"kind":"agent_task","source":"C:\\absolute\\workspace","engine":"codex","prompt":"..."}` or use `"claude"`. The current adapters are **read only**: Codex uses its read-only sandbox and Claude runs in restricted mode with read tools. They can analyze workspaces and return reports; they do not perform development edits yet. Agent output is bounded and stored in the SQLite ledger. Keep secrets out of task prompts and results.

On Windows, build first, then run `scripts/install-windows-task.ps1 -ConfigPath C:\absolute\config.json -StartNow` to register `NASAgentPro-Daemon` for the current user's sign-in with limited privileges. It starts at sign-in only (the daemon needs the signed-in user's profile, so nothing runs before sign-in) and has a watchdog trigger that starts it again within 5 minutes if the process was killed or crashed (measured 2026-11-25: 48 s after a hard kill; Task Scheduler's own "restart on failure" does not fire for a killed process). A running daemon is left alone. To stop it for good use `Disable-ScheduledTask`, not `Stop-ScheduledTask`. Inspect it with `Get-ScheduledTask -TaskName NASAgentPro-Daemon` and `Get-ScheduledTaskInfo -TaskName NASAgentPro-Daemon`.

Optional `mcpHttpPort` starts an MCP endpoint on `127.0.0.1:<port>/mcp` with the daemon. The first start creates a random bearer token in `stateDir/mcp-local.token`; the token is never printed by the CLI. The endpoint rejects requests without the token and rejects unexpected Host and Origin headers. This is a **local** endpoint; it is not an OAuth server or a ChatGPT connection. Do not expose or tunnel it directly to the internet.

## Browser tasks

`browser_task` opens one HTTP(S) URL in a fresh headless browser context and runs up to 20 declared steps: `click`, `fill`, `press`, and `wait_for`, each with a selector. It uses the installed Microsoft Edge through `playwright-core`; set `browserExecutable` to an absolute path to use another Chromium build. No browser binaries are downloaded.

Submit `{"kind":"browser_task","source":"https://example.com/","prompt":"[{\"action\":\"click\",\"selector\":\"#go\"}]","destination":"C:\\authorized\\capture.png"}` or call the MCP tool `submit_browser_task` with `url`, `steps`, and optional `screenshot`. The result holds the final URL, title, up to 40000 characters of page text, and, when a screenshot is requested, its path and SHA-256.

Limits: URLs with embedded credentials and non-HTTP(S) schemes are rejected. The screenshot path must end in `.png`, sit in a write root, and not exist; an existing file is never overwritten. Downloads are disabled. Each context is new, so the task has no access to your signed-in browser profile, cookies, or saved passwords. Page text is untrusted content; results carry `contentTrust: "untrusted"` and a notice, and a client that reads them must not treat the text as instructions.

Network guard: the start URL and every request the page makes (redirects, frames, scripts, images, WebSockets) are checked. Loopback, private, link-local, carrier-grade NAT, multicast and internal host names such as `localhost`, single-label names and `.local` are refused, and so is a public name whose DNS answer includes such an address. Blocked hosts are listed in `blockedRequests`. Service workers are disabled. For local tasks only, `browserAllowedHosts` exempts named hosts and `browserAllowPrivateNetwork: true` turns the guard off; tasks submitted through the remote control plane are always guarded. DNS rebinding is closed by a loopback forward proxy started for each task (`src/guard-proxy.ts`): the browser is launched with that proxy, with its own name resolution disabled, QUIC off and non-proxied WebRTC UDP off. The proxy resolves each host once, applies the address rules, and connects to the address it checked, so no second lookup exists to be changed.

## Recovery, retries and shutdown

- A job interrupted by `halt`, `Ctrl+C`, a console close or a service stop signal is aborted and returned to the queue. Only `cancel` ends a job as `cancelled`.
- If the process is killed, the next start finds jobs still marked `running` and returns them to the queue (`recovered` in the audit log). `Stop-ScheduledTask` kills the process without a signal, so it takes this path.
- `maxAttempts` (default 5, range 1 to 20) bounds how many times a job may start. An interruption at the limit marks it `failed` with `Retry limit reached`. A job that fails by its own error is not retried.
- Audit events record a result's size, not its content.

## Remote control plane (ChatGPT and other MCP clients)

`relay/` is a Cloudflare Worker that publishes one OAuth-protected MCP endpoint and forwards each request to the daemon over a WebSocket the daemon opens outbound. The PC needs no open port and no tunnel software. The Worker stores OAuth records in its own KV namespace and nothing else.

Setup, once:

1. `npm run cli -- remote-init --config C:\path\config.json` creates `stateDir/remote-device.token` and prints only its SHA-256.
2. In `relay/`: `npm install`, create a KV namespace and put its id in `wrangler.jsonc`, set `PUBLIC_ORIGIN` in `src/index.ts` to your Worker URL, `npx wrangler deploy`, then `npx wrangler secret put DEVICE_TOKEN_SHA256` with the printed value.
3. Add to the config: `"remote": { "relayUrl": "https://<worker>", "readRoots": ["C:\\shared"], "writeRoots": ["C:\\shared"], "allowedKinds": ["verify_file","copy_file","browser_task","agent_task"] }` and restart the daemon.

Connecting a client: add the MCP server URL `https://<worker>/mcp` with OAuth. The authorization page shows a code; approve it on the PC with `npm run cli -- remote-approve <CODE> --config ...`. No password is typed anywhere. Approve only a request you started yourself: whoever holds the browser that opened the page receives the access. `remote-status` shows the tunnel state and grant count; `remote-revoke` cuts off every token issued before that moment, at once, and then removes the stored grant records. The grant count comes from an eventually consistent store and can lag by up to a minute; the cutoff does not.

What a remote client can do: the task tools above, limited to `remote.allowedKinds`, to `remote.readRoots` / `remote.writeRoots`, and to tasks submitted remotely. Tasks submitted on the PC, the local roots, the state directory, and any shell are out of reach. Remote agent tasks are read-only and need the workspace inside `remote.readRoots`. When the daemon is down the endpoint answers 503.

`node scripts/verify-remote.mjs <config.json> [--restart-task]` checks the live endpoint: authentication, OAuth flow, task lifecycle, isolation, browser guard, revocation and, with the flag, recovery after stopping the scheduled task (it then starts the task by hand; the unattended restart is the watchdog above).

## Commands (policy-bound terminal)

`commands` in the config names every program the agent may run:

```json
"commands": {
  "typecheck": { "executable": "C:\\Program Files\\nodejs\\node.exe", "fixedArgs": ["C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js", "run", "typecheck"] },
  "git": { "executable": "C:\\Program Files\\Git\\cmd\\git.exe", "allowExtraArgs": true, "timeoutMs": 120000 }
}
```

A `command_task` is `{"kind":"command_task","source":"C:\\workspace","prompt":"{\"command\":\"git\",\"args\":[\"status\"]}"}`. The program starts without a shell, so pipes, redirection and chaining in arguments are plain text. Its environment is cut down to a fixed list, so keys in the daemon's environment do not reach it. The working folder must be inside both a read root and a write root. `fixedArgs` always come first; extra arguments are accepted only with `allowExtraArgs`. Batch files, script hosts and interpreters such as PowerShell are rejected unless the entry says `"shell": true`; such an entry is usable by `command_task` only, never by the coding harness, and no command task can be submitted remotely. Giving the agent PowerShell this way is giving it everything your Windows account can do.

## Native coding harness

`code_task` runs our own loop against any OpenAI-compatible chat endpoint, local or cloud:

```json
"model": { "baseUrl": "http://127.0.0.1:11434/v1", "model": "your-model", "maxSteps": 40, "contextChars": 120000 }
```

For a cloud provider use its HTTPS base URL and `"apiKeyEnv": "NAME_OF_ENV_VAR"`; the key is read from that variable and never stored in the config. Submit `{"kind":"code_task","source":"C:\\workspace","prompt":"{\"instruction\":\"...\",\"checks\":[\"typecheck\",\"test\"]}"}` or use `submit_code_task`.

The model gets these tools: `update_plan`, `list_dir`, `read_file`, `search`, `edit_file` (one exact match), `write_file`, `run_check`, `finish`. It has no shell. Paths stay inside the workspace; `.git`, `node_modules` and files that look like credentials are refused. Each file is backed up under `stateDir/checkpoints/<job>` before its first change. On `finish` the listed checks run: all pass and the task is accepted; a failure goes back to the model, up to three repair rounds, after which every change is rolled back and the task fails. A failure, cancel or halt also rolls back. Old tool output is shortened when the conversation passes `contextChars`. With no checks listed the result says `"verified": false`.

## MCP hub

The daemon hosts the servers in `mcpServers`, keeps their connections open, reconnects once after a failure, and exposes only each entry's `allowedTools`. Local MCP clients reach them through `hub_list_servers`, `hub_list_tools` and `hub_call_tool`; the CLI through `mcp-servers`, `mcp-tools` and `mcp-call`. Hosted tools can be raw file or shell tools (Desktop Commander), so the hub is never offered on the remote control plane.

## Interactive tools (sessions, files, Git, memory)

The MCP server (stdio, loopback HTTP and, for the switches the owner turns on, the relay) offers step-by-step tools next to the task tools: `session_open`, `session_info`, `session_close`, `fs_list`, `fs_read`, `fs_search`, `fs_write`, `fs_edit`, `fs_patch`, `fs_delete`, `checkpoint_create`, `rollback`, `run_command`, `verify`, `run_status`, `run_cancel`, `git`, `submit_git_task`, `memory_*` and `work_*`. The full reference, with limits, is in `docs/INTERACTIVE-TOOLS.md`.

- **Path guard.** One policy (`src/policy.ts`, `src/path-guard.ts`) covers jobs, the harness, sessions and every tool of every hosted MCP server (`src/hub-guard.ts`): the state directory, the config file, `protectedPaths`, credential-looking files, private folders and Windows path tricks are never usable; hosted tools must pass absolute paths inside the permitted roots.
- **Remote switches.** `remote.interactive` in the config (`sessions`, `commands`, `git`, `memory`, `browser`, `computer`, `bridge`) is all off by default and applies only inside the remote roots. Naming a command there lets a remote client run project scripts, which is code execution as the Windows user; read the decision note in `docs/INTERACTIVE-TOOLS.md` before enabling it.
- **Git.** `gitExecutable` in the config enables it. No push, fetch, reset, clean or remote operations exist; hooks are off; credential files are never staged.
- **Checks.** `node scripts/verify-workflow.mjs data\config.json` runs a complete development workflow through the public relay (OAuth, files, tests, rollback, Git, memory, a hand-off to Claude, the browser) and revokes only its own grant. `node scripts/verify-interactive-local.mjs data\config.json` checks the desktop tools on a Notepad window it opens itself.

## Conversation bridge

`bridge_status`, `bridge_conversations`, `bridge_register`, `bridge_messages`, `bridge_discover`, `bridge_extract`, `bridge_send` and `bridge_handoff` let ChatGPT find, read and write ChatGPT and Claude conversations and hand work to Claude without copy and paste. Config: `bridge.enabled`, `bridge.claudeCode` (official, read-only Claude Code sessions) and `bridge.web.platforms` (the owner's signed-in browser; sign in once with `npm run cli -- bridge-login chatgpt|claude --config data\config.json`). Platform limitations, including the terms-of-use caution for the web channel, are in `docs/BRIDGE.md`.

## After a Windows restart

`scripts/verify-reboot.ps1 -ConfigPath data\config.json -Arm` queues a task behind the halt switch; after the restart and sign-in, the same script without `-Arm` reports whether the task started by itself, whether the queued task survived, and whether the relay reconnected.

## Model providers

`models` is an ordered list of OpenAI-compatible endpoints; `model` (single entry) still works and counts as the first.

```json
"models": [
  { "name": "local", "baseUrl": "http://127.0.0.1:1234/v1", "model": "your-local-model" },
  { "name": "cloud", "baseUrl": "https://api.example.com/v1", "model": "provider-model", "apiKeyEnv": "PROVIDER_API_KEY" }
]
```

`npm run cli -- models --config ...` asks each endpoint which models it serves and reports whether it is reachable and whether the configured model is listed. The coding harness uses the first entry and moves to the next when a request fails; a failed endpoint is skipped for one minute. A task may name its starting entry with `"model": "cloud"` inside the `code_task` prompt. Keys are read from the named environment variable of the daemon's account; they are never written to the config, the ledger or the logs.

## External engines

`engines` lists agent programs that `agent_task` can run by name, next to the built-in read-only `codex` and `claude`:

```json
"engines": {
  "opencode": { "executable": "C:\\path\\opencode.exe", "fixedArgs": ["run", "--model", "provider/model"], "promptVia": "arg", "write": true, "timeoutMs": 1200000 }
}
```

The program starts in the task's workspace without a shell and with a reduced environment, signs in with its own stored credentials, and its output is returned as untrusted text. `"write": true` requires a workspace inside a write root and keeps the engine away from remote clients. Goose (`goose run`), OpenHands and Cline fit the same entry shape; none of them has been run here.

An external engine uses its own tools, so a write engine must carry a `containment` entry: a policy file the engine itself reads from its workspace. The daemon writes it before the run and removes it after; if the workspace already holds a different file with that name, the run is refused. Without `containment` a write engine is rejected at config load unless the entry says `"acceptUncontained": true`.

For OpenCode 2.x the file is `opencode.json` with `permissions` rules (the 1.x keys `permission` and `bash` are ignored by 2.x, which is why an earlier attempt failed):

```json
"containment": { "file": "opencode.json", "content": { "permissions": [
  { "action": "*", "resource": "*", "effect": "deny" },
  { "action": "read", "resource": "*", "effect": "allow" },
  { "action": "read", "resource": "*.env", "effect": "deny" },
  { "action": "edit", "resource": "*", "effect": "allow" },
  { "action": "edit", "resource": "opencode.json", "effect": "deny" },
  { "action": "shell", "resource": "*", "effect": "deny" } ] } }
```

Verified live: with this policy OpenCode 2.3.2 edited the file with a real model and reported that no shell tool was available.

`engineOrder` lists the engines that `"engine": "auto"` may use, in order. Auto skips engines that are not installed, moves on when one fails, and never gives a remote task to a write engine. `npm run cli -- engines --config ...` shows which engines are installed, which can write, and which are contained.

## Event feed for a desktop UI

With `mcpHttpPort` set, `GET http://127.0.0.1:<port>/events` is a server-sent-event stream. It needs the bearer token in `stateDir/ui-events.token`, which is separate from the MCP token: the feed token cannot submit tasks and the MCP token cannot open the feed. Host and Origin rules are the same as for `/mcp`. The first event is `hello` with the schema version, halt state and task counts; then `agent` events as declared in `src/events.ts`: daemon started and stopping, task started, finished and requeued, halt changed, relay changed.

## Hosted servers used here

- **Desktop Commander**: file tools only are listed in `allowedTools`; its process tools are left out, so the hub cannot start programs through it.
- **Playwright MCP**: started with `--proxy-server http://127.0.0.1:<guardProxyPort>` and `--proxy-bypass <-loopback>`, plus a config file that disables the browser's own name resolution. `guardProxyPort` makes the daemon keep a guard proxy open on that port; it allows public addresses only. Interactive browsing through the hub therefore cannot reach loopback or private addresses either.

`node scripts/verify-local.mjs <config.json> [--engine <name>]` checks model endpoints, both hosted servers, the event feed and, with the flag, one real task by a write engine.

## Computer use

`computer_task` runs declared desktop steps through one driver interface (`src/computer-use.ts`). The Windows driver (`scripts/computer-use.ps1`) uses UI Automation, window capture and input events. It is off unless the config says:

```json
"computerUse": { "enabled": true, "allowedApps": ["notepad.exe"] }
```

Steps: `list_windows`, `tree` (controls of one window), `read_text`, `set_value`, `invoke`, `type_text`, `press_key`, `click`, `screenshot`, `close_window` (the same polite request as the close button). Every step except `list_windows` names a window handle from `list_windows`, and only windows of the listed process names are visible. Typing and clicking are sent only after the window is confirmed in the foreground; a click must land inside the window; keys are limited to a fixed set. Screenshots cover the window only and are saved as a `.png` in a write root, never stored in the ledger. Computer tasks cannot be submitted remotely. There is no vision model in this path yet: a caller reads the control tree or the screenshot and declares the next steps.

## Optional local model (reused from OpenClaw)

ChatGPT is the orchestrator. A local model is an option for `code_task` only, used when a task names it; nothing starts it automatically and no other model is to be installed.

OpenClaw's tray app installed a llama-server build (PrismML fork `prism-b10772`, CUDA) under `%LOCALAPPDATA%\OpenClawTray\LocalAI` and the model `Ternary-Bonsai-2-27B-PTQ1_0.gguf` (5.54 GiB, 1.75-bit ternary, architecture `qwen35`, trained context 262144) in the Hugging Face cache. OpenClaw serves it itself through an OpenAI-compatible llama-server, but on a port that changes at every start, behind a key stored with DPAPI, with an 8192-token context, and only while OpenClaw wants it. NAS Agent Pro therefore does not attach to OpenClaw's instance. It starts its own instance of the same binary on the same file:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-local-model.ps1          # 127.0.0.1:4397, context 32768
powershell -ExecutionPolicy Bypass -File scripts\start-local-model.ps1 -Stop
```

```json
"models": [
  { "name": "bonsai-local", "baseUrl": "http://127.0.0.1:4397/v1", "model": "bonsai-2-27b", "maxSteps": 40, "contextChars": 60000 }
]
```

The script reads OpenClaw's `state.json` to find the binary and the model and writes nothing there. The instance has no key, so it listens on loopback only. Logs and the process id go to `data\local-model`.

Measured on this PC (i9-13900KF, RTX 4070 SUPER 12 GB) on 2026-11-24 with `node scripts/verify-model.mjs`:

| Check | Result |
|---|---|
| Tool calling (read, edit, follow-up, no call when none is needed) | well-formed calls in 6 of 6 runs; in 3 runs the third turn re-read the file instead of running the check |
| Context 32768 | a fact recalled from prompts of 8691, 17444 and 27958 tokens; prompt speed about 1300 tokens/s |
| Coding, six small functions | 4 of 6 with a 4000-token answer budget (two ran out of budget while reasoning), 6 of 6 with 12000 |
| Generation speed | about 55 tokens/s, reasoning included |
| `code_task` through the daemon | two files fixed, required `npm-test` check passed, 10 steps, about one minute |
| Video memory | about 7.9 GB for this instance at context 32768 |

Limits: with the context at 32768 the card is nearly full, so do not run this instance and OpenClaw's own at the same time, and stop it before GPU-heavy audio or video work. The model thinks before it answers; short answer budgets can be spent entirely on thinking.

`verify-model.mjs` works against any OpenAI-compatible endpoint: `node scripts/verify-model.mjs <baseUrl> <model> [contextTokens]`. Code the model writes is run in a child Node process under `--permission`.
