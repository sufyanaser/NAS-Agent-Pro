# Interactive tools for ChatGPT

Updated: 2026-11-24 (Asia/Baghdad). Verified live results are in `PROJECT_STATUS.md`.

ChatGPT stays the orchestrator. These tools let it drive the execution side step by step instead of submitting a whole job: open a session on a workspace, read, search, edit, patch, run a named check, verify, checkpoint, roll back, use Git, keep memory, browse a public page, and (on the PC only) operate a permitted desktop window. Everything is exposed through the same MCP server: stdio and the loopback endpoint for the PC (all configured features), and the authenticated relay for remote clients (only what the owner switched on, only inside the remote roots).

## What exists

| Group | Tools | Notes |
|---|---|---|
| Sessions | `session_open`, `session_info`, `session_close` | A session is a durable record bound to one workspace. It survives a daemon restart. `session_info` shows recent changes, checkpoints, recent runs and whether the current state is verified. |
| Files | `fs_list`, `fs_read`, `fs_search`, `fs_write`, `fs_edit`, `fs_patch`, `fs_delete` | Text only. Reads return the file hash; `fs_write` can require it (`expectedSha256`) to refuse a write over a file that changed. Edits keep CRLF. A patch is a unified diff, applied completely or not at all. Every change is journaled with the previous content. |
| Commands | `run_command`, `verify`, `run_status`, `run_cancel` | Named programs from `commands`, no shell. A run waits up to 18 seconds, then returns `running` and a run id to poll; the relay gives a local reply about 20 seconds, so a long test run must be polled. `verify` runs several checks and records whether the current state passed. |
| Checkpoints | `checkpoint_create`, `rollback` | Rollback undoes the journaled changes after a checkpoint, newest first. If a file was changed outside the session since, nothing is touched and the conflicts are reported (`force` overrides). Created files are removed; created folders stay. |
| Git | `git`, `submit_git_task` | `init`, `status`, `diff`, `log`, `show`, `branch`, `add`, `commit`. No push, fetch, pull, merge, rebase, reset, clean, stash, remote or config. Hooks are off. The repository must be rooted at the workspace. Credential-looking files are never staged, shown in a diff or committed. |
| Memory | `memory_save`, `memory_search`, `memory_get`, `memory_delete`, `work_start`, `work_update`, `work_resume`, `work_list` | Notes and work items stored per origin. `work_resume` returns goal, plan, notes, the work item's sessions (changes, last verification), bridged conversations and hand-offs. Anything that looks like a credential is refused. |
| Browser | `browser_open`, `browser_snapshot`, `browser_screenshot`, `browser_click`, `browser_type`, `browser_press_key`, `browser_wait_for`, `browser_back`, `browser_tabs`, `browser_close` | A thin, validated layer over the hosted Playwright MCP server (isolated profile, every connection through the public-only guard proxy). Public `http(s)` addresses only. Screenshots return as images below 700 KB. One holder at a time (the PC and a remote client cannot drive the same page). |
| Desktop | `computer_windows`, `computer_tree`, `computer_screenshot`, `computer_act` | Permitted applications only (`computerUse.allowedApps`). Local by default; remote only with `remote.interactive.computer`. One holder at a time; calls are serialised so keystrokes never interleave. |
| Bridge | `bridge_*` | See `docs/BRIDGE.md`. |
| Read-only pair | `search`, `fetch` | The two tools OpenAI's connector documentation defines for read-only use (also what deep research calls). `search` returns `{results:[{id,title,url}]}` over notes, work items and known conversations; `fetch` returns one document by id (`note:`, `work:`, `conversation:`). Per origin, read-only, text untrusted. They exist so a plan that only allows read and fetch connectors still gets something useful (`docs/CHATGPT-CONNECTOR.md`). |

All results that contain file text, page text, window text, commit messages or other AI output carry `contentTrust: "untrusted"`. Nothing in them is an instruction.

Tool annotations are set on **every** tool, including the original task tools (a test fails if any tool lacks `readOnlyHint`): reads say `readOnlyHint: true`; everything else says `destructiveHint`, which is true only for rollback and memory delete (a file delete is journaled and can be rolled back). ChatGPT decides which calls need a confirmation, or are blocked on a read-only plan, from these hints. Whether routine reads, edits and checks then run without a prompt is ChatGPT's decision and was not observed.

## The path guard

One definition of what is never usable, applied by every component that touches files:

- `src/path-guard.ts` defines credential-looking file names (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `.netrc`, `auth.json`, `openclaw.json`, `*token*`, `*secret*`, `*credential*`, `*password*`, browser `Cookies` and `Login Data`, and similar), private folders (`.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.openclaw`, browser profile folders, `browser-profiles`), `.git\config`, and Windows path tricks (alternate data streams, device paths and names, names ending in a dot or space).
- `src/policy.ts` (`ExecutionPolicy`) applies it, together with the roots, the state directory, the config file and the optional `protectedPaths`, to every job, the coding harness, sessions and hosted tools. Symlinks and junctions are resolved before the check.
- `src/hub-guard.ts` puts the same policy in front of every tool of every hosted MCP server (Desktop Commander and any other). It walks the arguments, treats path-like keys and absolute-looking strings as paths, requires them to be absolute, checks each one for read or write as the tool name implies, refuses `file:` URLs, and removes credential-looking entries from listing and search results.
- A name that merely resembles a credential is refused too: a file called `tokens.json` or `secrets.md` cannot be used through any tool, even when it is harmless. Rename it.
- Hosted servers keep their own rules as well (Desktop Commander has `allowedDirectories`); the guard is additional, not a replacement.

## Remote exposure

Everything for remote clients is off until the owner sets `remote.interactive` in the private config:

```json
"remote": {
  "interactive": { "sessions": true, "commands": ["npm-test"], "git": true, "memory": true, "browser": true, "computer": false, "bridge": true }
}
```

Remote sessions work only inside `remote.readRoots` and `remote.writeRoots`. Records are partitioned by origin: a remote client never sees the PC's sessions, notes or conversations, and the PC's ledger tasks stay invisible to it as before. A command interpreter is never offered, whatever the lists say.

### Decision for the owner: commands through the relay

A remote client can write files into its workspace and then run a named command there. `npm-test` executes the test script of the `package.json` that the client may have written, so **a remote client that can write files and run `npm-test` can run arbitrary code as the signed-in Windows user**. The path guard governs the tools; it does not confine a program that has been started. The commands run without a shell and with a reduced environment, but this is not an operating-system sandbox.

What stands between the internet and that capability: OAuth with approval of every client on the PC, the revocation cutoff, the remote roots, and the named-command list. To remove the capability, set `remote.interactive.commands` to `[]` (file tools, Git, memory and the browser keep working) or `sessions` to `false`.

## Things that do not exist, on purpose

- No push or any network Git operation. No history rewriting.
- No shell, no arbitrary executable, no `hub_*` or desktop control for remote clients unless the owner enables `computer`.
- No reading of `data/`, tokens, the config file or credential files through any tool.
- No deletion of folders. Binary files are neither read nor written.
- The loopback endpoint is still never tunnelled.

## Known limits

- A session's change journal keeps the previous content of every changed file under `data/sessions/<id>/blobs`. It is not pruned automatically; `SessionService.purge` removes a closed session's blobs.
- Rollback restores content only. Created folders, file times and permissions are not restored.
- Two commands can run at once per session; a third is refused.
- The interactive browser cannot reach `localhost` or private addresses (the shared guard proxy is public-only), so it cannot preview a local dev server. Use the PC's own browser for that.
- The relay carries about 1 MB per reply and answers within about 20 seconds; the tools size and time their answers to fit.
- The tool list through the relay is now 54 tools (39 KB in one `tools/list` page). Whether a given ChatGPT plan limits the number of tools a connector may expose, or the plan only permits read and fetch connectors, has not been tested (`docs/CHATGPT-CONNECTOR.md`).
- Git needs an identity (`user.name`, `user.email`) in the user's Git configuration; the tools cannot set one.
