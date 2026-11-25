# Universal Desktop Control

Started 2026-11-25 (Asia/Baghdad). Branch `feature/universal-desktop-control`, from `develop` (rollback tag `rollback/pre-desktop-control`). Brief: let ChatGPT operate the owner's desktop and local applications through NAS Agent Pro, with evidence returned to the conversation. ChatGPT stays the intelligence; NAS Agent Pro stays the local execution platform. No new AI engine, no Rust, no change of the base architecture, the Desktop UI and Mini & Pets are kept.

Status labels used below and in the reports: **VERIFIED** (observed working, evidence named), **FAILED**, **NOT VERIFIED** (built but not observed, or observed only partly), **PENDING** (not started).

## 1. What exists today (read 2026-11-25)

| Part | Where | What it does | Limit that matters |
|---|---|---|---|
| Windows driver | `scripts/computer-use.ps1`, `src/computer-use.ts` | `list_windows`, `tree` (200 controls), `read_text`, `set_value`, `invoke`, `type_text`, `press_key`, `click` (inside the window), `screenshot`, `close_window`, on windows of `computerUse.allowedApps` only | A **new PowerShell process per call** (slow, no reuse, no telemetry); one PNG window shot, scaled by width only; no displays, regions, tiling or JPEG; the live config permits `notepad.exe` only |
| Interactive facade | `src/interactive.ts` (`ComputerFacade`) | `computer_windows`, `computer_tree`, `computer_screenshot`, `computer_act`; one lease so the PC and a remote client never drive the desktop together; calls serialised; audit rows; untrusted labelling | The remote switch `remote.interactive.computer` is **off**; remote images above 70,000 base64 characters were silently dropped by ChatGPT (measured: 69,224 arrived, 97,440 did not) so a PNG window shot rarely arrives |
| Browser | `src/interactive.ts` (`BrowserFacade`), hosted Playwright MCP | `browser_*` on public pages | A page image over the limit is replaced by a note, not made smaller |
| Hub | `src/mcp-hub.ts`, `src/hub-guard.ts` | Hosts stdio/HTTP MCP servers (`dc`, `playwright`), lists their permitted tools | Local only; no health check, no latency, connects lazily |
| Policy | `src/policy.ts`, `src/path-guard.ts` | Path guard for files, commands without a shell | Nothing for applications, windows or input |
| Audit | `src/store.ts` (`interactive_audit`) | One row per call (time, origin, tool, 300 characters) | No duration, outcome, approval or window |

## 2. Gaps against the brief

1. **Application Manager**: no discovery of installed applications, no launch, no status monitoring, close only as a polite window close. *Done in phase 2 for permitted applications (`desktop_apps`, `desktop_launch`, `desktop_close_app`), behind `computerUse.manage`; continuous monitoring PENDING.*
2. **Window Manager**: list and close only; no focus as a tool, move, resize, minimise, maximise. *Done in phase 2 (`desktop_window`), behind `computerUse.manage`.*
3. **Display Manager**: none. *Reading displays done in phase 1 (`desktop_displays`); moving a window to another display done in phase 2 (`desktop_window` op `display`).*
4. **Screen Vision**: window PNG only; no display, region, tiling, adaptive compression; images are dropped by ChatGPT above ~70k characters. *Done in phase 1, see section 7; arrival inside the ChatGPT interface NOT VERIFIED.*
5. **UI Automation**: tree, read, set value, invoke exist; no search by query, toggle, select, expand, scroll, element capture. *PENDING.*
6. **Input Control**: left click, typed text, a small key set; no double or right click, drag and drop, scroll, wider shortcuts. *PENDING.*
7. **Application Integration**: no registry that prefers a native API or an MCP server over screen driving. *PENDING.*
8. **MCP Hub Manager**: no health, latency or integration view. *PENDING.*
9. **Task Orchestrator**: `computer_task` runs up to 30 declared steps, no expectations, no evidence bundle, no multi-application plans. *PENDING.*
10. **Remote model**: desktop control cannot be given to a remote client in any graded way; no approvals, no emergency stop, no protection against capturing credentials on screen. *Done in phase 3 (section 9); enabling it remotely stays the owner's decision.*
11. **Invocation experience**: per-call process start, no session reuse, no reconnect, no latency telemetry. *Done in phase 1 for pictures (persistent host, replaced automatically, `desktop_status`); the input steps still start one PowerShell per call until phase 4.*

## 3. Permission model for remote desktop control (design)

Rule: **nothing the current restrictions block is opened until its safe replacement exists and has been tested.** Enabling any of this for a remote client is a change to the owner's private config and needs the owner's approval.

- **Per-application grants**, not one global switch: each permitted application is named by process (`desktop.apps`), with a tier: `observe` (list windows, screenshots, read text), `interact` (UI Automation actions, input inside that application's windows), `manage` (launch, close, move, resize). A tier never implies the one above it.
- **Origin is separate from grant**: the PC always has what is configured; a remote client has only the tiers listed under `remote.interactive.desktop`, per application.
- **Local approvals** for sensitive operations (launch, close, typing into an unnamed field, anything the owner marks `approval: always`): a pending request is recorded and shown to the owner (Mini & Pets panel, CLI); the remote call answers `approval_required` with an id and does not wait past the relay's 25 s limit.
- **Emergency stop**: one switch, separate from the job halt, that refuses every desktop call at once, ends the host process, and can be thrown from the CLI and the companion.
- **Audit**: every call is recorded with origin, tool, application, window, duration, outcome and approval id; the Activity screen shows it.
- **Concurrency**: one desktop lease (already present); a second origin is refused with who holds it and until when.
- **Credential and private data protection**: configured `deniedApps` (password managers and similar) are never captured, listed with titles, or typed into; a display or region capture that overlaps such a window is refused or has the window masked. Window titles and control text are untrusted data.
- **No Administrator by default**: the host runs at the signed-in user's normal integrity; an elevated window is reported as not controllable instead of being forced.

## 4. Order of integration for an application

Native API, then MCP, then UI Automation, then visual computer use. The registry (phase 5) records, per application, which of these exist **and have been tested**; no application is claimed as supported before a real test on it. Target applications named in the brief (Figma and Figwright, Photoshop, Illustrator, Premiere Pro, After Effects, DaVinci Resolve, Cubase Pro, VS Code, Claude Desktop, Codex): **NOT VERIFIED, none tested.** Testing starts with test applications (Notepad, a test window of our own) and moves to these only after the owner approves.

## 5. Phases and what proves each

| Phase | Scope | Proof required |
|---|---|---|
| 1 | Persistent desktop host (session reuse, auto reconnect, latency telemetry); Display Manager (read); Screen Vision: display, window and region capture, adaptive compression, resizing and tiling; browser screenshots fitted the same way | Real captures of a test window with known colours survive compression (pixels checked); every output within its budget; tiles cover the capture; a rich-page browser screenshot that was dropped before arrives in ChatGPT |
| 2 | Application Manager and Window Manager (permitted applications) | Launch and close a test application, move and resize its window, read it back |
| 3 | Permission tiers, approvals, emergency stop, audit, denied applications | Each refusal and the stop tested; no regression of the existing tools |
| 4 | UI Automation search and patterns, Input Control (double and right click, drag and drop, scroll, shortcuts) | A scripted edit in Notepad and a drag in a test window, verified |
| 5 | Integration registry and Hub Manager (health, latency) | Registry reports only tested routes; hub health matches a deliberately stopped server |
| 6 | Task Orchestrator (multi-step, expectations, evidence, more than one application) | A plan across two applications with a deliberate failure that is reported with evidence |
| 7 | From ChatGPT: end-to-end acceptance on test applications, then target applications after approval | Evidence from inside ChatGPT conversations |

## 6. Constraints kept

Typecheck, lint, build and tests after each effective phase; no commit when they fail; no push or deploy without approval; documentation and `DEVELOPMENT_LOG.md` updated; Arabic and right-to-left for anything shown to the owner (the Desktop UI already does this; tool results stay machine-readable English with fields the assistant can render in Arabic).

## 7. Phase 1 result (2026-11-25)

**What was built**

- `scripts/desktop-host.ps1`: one long-running, hidden Windows PowerShell host. Its C# helpers (System.Drawing, user32, dwmapi, shcore) are compiled once. It is DPI-aware and speaks JSON lines `{rid, action, args}`. Actions: `ping`, `displays`, `window_bounds` (permitted applications only), `capture`, `external`, `fit`, `drop`. Captures are kept in memory: 12 at most, for 5 minutes.
- `src/desktop-host.ts`: the client.
  - Starts on first use and serialises calls.
  - Replaces a host that hangs (timeout) or exits, on the next call.
  - Keeps latency telemetry per action (count, errors, p50, p95, max).
- `src/vision.ts`: budgets per connection, 66,000 base64 characters for remote and 600,000 for the PC.
  - **Fitting:** PNG first, then JPEG at quality 85 down to 40, and only then a smaller size.
  - **Tiles:** a grid of tiles of at most 1280x720 capture pixels.
  - **Ownership:** a connection sees only its own captures.
  - **Coordinate mapping:** every picture comes with a text block that maps it back to the screen.
- **Tools.**
  - `desktop_displays`, `desktop_capture` (a window, plus a display or region only when `computerUse.screenCapture` is true), `vision_view` (a tile or region of a capture) and `desktop_status`.
  - `computer_screenshot` and `browser_screenshot` now return fitted pictures with a `captureId`. A page picture is fitted instead of being dropped.
  - The desktop tools follow the existing `computer` switch, so they stay local while `remote.interactive.computer` is off.
  - `vision_view` and `desktop_status` appear remotely because the remote browser is on.

**Evidence**

- Unit tests (`test/vision.test.ts`): tiles cover every pixel exactly once, invalid tiles and regions are refused, the remote budget cannot be raised by the caller, another connection's capture is unknown, and an over-budget result is refused. The host client handles noise, keeps order, recovers from a hang and from a crash, and a permanent stop is final. These tests found and fixed a real defect: the late exit of a replaced host failed the new host's start.
- Live (`node scripts/verify-vision.mjs`, 12/12):
  - **Known colours:** a test window's pure red, green, blue, white and black came back exactly after fitting.
  - **Budgets and tiles:**
    - Display 0 (3840x1080) arrives at 1344x378, JPEG, about 64k characters.
    - Display 1 (2560x1080) and display 2 (1920x1080, at negative coordinates) also fit within the remote budget.
    - Six 1280x540 tiles of display 0 each fit at full scale.
    - The PC gets display 0 at full scale, about 468k characters.
  - **Refusals:** a window of an application that is not permitted is refused, and so is a capture owned by the other connection.
  - **Latency:** host start about 0.4 s, capture 20–30 ms, fit 20–500 ms.
- Through the public relay (`verify-workflow`, 41/41): `browser_screenshot` arrives as a fitted 40 KB PNG. Relay regression is 25/25.

**Not verified or open**

- Seeing the picture inside the ChatGPT interface. Claude in Chrome refused every page action in this session (its tab-group check failed), so it could not be driven.
- Two input checks fail in this session:
  - `verify-interactive-local` 7/8: `^a` arrived as a literal "a", so the test Notepad was not emptied.
  - `verify-local`: a typed-text read-back.
  - Both are in `scripts/computer-use.ps1` (SendKeys), which phase 1 did not change. The owner's desktop also appeared to be in use during the runs.
  - This is carried into phase 4, which replaces SendKeys with SendInput and virtual keys.

## 8. Phase 2 result (2026-11-25)

**What was built**

- Desktop host actions:
  - `apps`: the permitted applications, their launch path, running processes and open windows with state, display and frame.
  - `launch`: path from `computerUse.launchPaths`, the App Paths registration or the Windows folders; **never from PATH**, so a program planted in a user-writable folder on PATH cannot stand in for a permitted application. It waits for the application's new window.
  - `window`: focus without sending keys (joins the foreground thread's input queue for the call), minimise, maximise, restore, and place. Place sets the visible frame exactly, compensating for the invisible resize border. The title must land on a display and the window must be at least 120x80.
  - `close_app`: a polite close (WM_CLOSE) and a report of what is still open. Nothing is forced.
  - Every window is checked against the permitted applications by its process.
- `src/window-manager.ts`: client and display placement.
- Tools:
  - `desktop_apps` is always offered with the computer tools.
  - `desktop_launch`, `desktop_window` (`focus`, `minimize`, `maximize`, `restore`, `place`, `display`) and `desktop_close_app` exist only when `computerUse.manage` is true, which is off by default and off in the owner's config.
  - Each managed call takes the desktop lease and writes an audit record with its outcome and duration, including refusals.
- Config:
  - `computerUse.manage` is a boolean.
  - `computerUse.launchPaths` is accepted only for a permitted application, and only as an absolute path whose file name is that application.

**Evidence**

- Unit tests (`test/window-manager.test.ts`, 4): the tools are hidden without `manage`; a non-permitted launch never reaches the host; requests carry the permitted list and launch paths; refusals and successes are audited; display placement is centred and shrunk to the work area; config validation works.
- Live (`node scripts/verify-windows.mjs`, 16/16, real Notepad through the MCP tools, temporary config):
  - **Launch:** Notepad is found and launched in about 320 ms.
  - **Placement:** place reads back exactly (320,240,960,620); maximise and restore return to the same frame; minimise, then focus, restores it to the foreground.
  - **Displays:** the window moved to displays 0, 1 and 2 and was read back on each.
  - **Refusals:** an off-screen placement; a real window of another application (the PowerShell test window), for both place and close; a launch of `cmd.exe`.
  - **Picture and close:** a picture of the managed window; a polite close with nothing left open; 15 audit records.
- Defect found by the live run and fixed: a PowerShell function returning a one-element list hands back the element itself, so a single open window was not listed. The host now keeps lists with `@()`, and the client also reads a lone object as a one-element list.
- No regression: 61/61 tests, `verify-vision` 12/12, `verify-remote` 25/25, `verify-workflow` 41/41. Remote still has no desktop tool.

**Not done**

- Continuous monitoring of applications.
- Applications other than Notepad. Each target application stays NOT VERIFIED until it is tested with the owner's approval.
- Enabling `manage` in the owner's config, which is the owner's decision.

## 9. Phase 3 result (2026-11-25)

**What was built** (`src/desktop-guard.ts`, used by every desktop tool and by the `computer_task` job)

- **Tiers per application and per connection.**
  - The tiers are `observe` < `interact` < `manage`.
  - On the PC an application has `computerUse.apps[app]`, or `interact` (`manage` with `computerUse.manage`), so today's rights are unchanged.
  - A remote client gets `remote.interactive.desktop[app]`, **`observe` when it names none**, and never more than the PC.
  - Tiers are enforced by narrowing the permitted-application list handed to the existing per-process checks, so there is no second path.
- **Denied applications.**
  - A built-in list of credential stores and Windows prompts, plus `computerUse.deniedApps`. These can never be in `allowedApps`; the config is refused.
  - Their visible windows are painted black in every picture before it is kept.
- **Emergency stop.**
  - The switch is the file `desktop-stop.json` in the state directory.
  - The `desktop_stop` tool (any connection) or `nas-agent desktop-stop [reason]` throws it.
  - While it exists, every desktop tool and `vision_view` refuse, the running `computer_task` stops between steps, and the workbench ends the desktop host within a second.
  - **Only the owner resumes**, with `nas-agent desktop-resume`; no MCP tool can.
- **Approvals.**
  - A remote call to an operation in `computerUse.approve` (default launch and close; window and act can be added) records a pending request and answers `approval_required` with an `approvalId` immediately.
  - The owner approves or denies on the PC (`desktop-approvals`, `desktop-approve <id>`, `desktop-deny <id>`); no MCP tool can approve, because a local MCP client is also an AI.
  - The same call repeated with the `approvalId` runs once. It must match the same connection, operation and arguments, within 15 minutes.
- **Audit.** Every call, refusal, pending approval, decision, stop and resume is recorded. `desktop_status` shows the stop, the tiers of the connection and, on the PC, the pending approvals.
- **No Administrator.** An elevated desktop host refuses to start unless `computerUse.allowElevated` is set. The daemon's task runs at `Limited`.
- **Other changes.**
  - Remote pictures of whole displays or regions are refused; windows only.
  - The desktop lease message no longer promises a release on close.

**Evidence**

- Unit tests (`test/desktop-guard.test.ts`, 6):
  - tier defaults and the remote cap;
  - denied applications and tier validation in the config;
  - observe allows reading but refuses acting, before the driver is reached;
  - the approval lifecycle: pending, a mismatched use refused, approved, used once, denied, expired;
  - remote display pictures refused;
  - the emergency stop refuses six tools on both connections and the `computer_task` job, no resume tool exists, and calls work again after the owner resumes;
  - an elevated host is refused unless allowed.
- Live (`node scripts/verify-guard.mjs`, 16/16, real host, real CLI, real Notepad, temporary config):
  - a denied application's window came out pure black in a region picture;
  - a remote display picture was refused;
  - a remote launch answered `approval_required` and started nothing;
  - the CLI listed and approved it, the repeated call launched Notepad, and a second use was refused;
  - a remote place ran at the granted tier;
  - the PC was refused while the remote session held the desktop;
  - the CLI stop ended the running host within 1.6 s and refused calls from both connections;
  - after resume the window was untouched;
  - a remote close needed and used its own approval;
  - 15 audit records.
- No regression:
  - 67/67 tests;
  - `verify-windows` 16/16 and `verify-vision` 12/12;
  - after a daemon restart, `verify-remote` 25/25 and `verify-workflow --skip-bridge` 41/41, with remote still offering no desktop tool;
  - `verify-interactive-local` 7/8, the same SendKeys `^a` failure as before (phase 4).

**Not done**

- Approvals in the companion UI; the CLI only for now.
- Masking of owned or child windows of denied applications (only top-level windows are blacked out).
- Remote desktop enablement in the owner's config, which is the owner's decision.

## 10. Phase 4 result: UI Automation and Input Control (2026-11-25, agent branch `phase4-input`, merged)

**What was built** (`src/input-control.ts`, `scripts/desktop-input.cs`, `scripts/desktop-uia.cs`, and new actions `uia_find`, `uia_act` and `input` in the persistent host)

- **`desktop_find` (observe).**
  - Searches a window's controls with UI Automation. Name and text match as parts, ignoring case; automationId and controlType match exactly.
  - Each element comes with an id, screen bounds, patterns, state and `center`, its click point in window coordinates.
  - Ids last ten minutes. Every use checks again that the element exists and belongs to that window's process.
- **`desktop_element`.**
  - `read` needs observe.
  - `invoke`, `toggle`, `select`, `expand`, `collapse`, `set_value` and `scroll_into_view` need interact and count as the `act` approval action.
  - The state is read back after each operation. A pattern call that hangs because of a modal dialog is answered as pending after 5 s.
- **`desktop_input` (interact, `act` approval).**
  - Actions: click, double click and right click at window coordinates or on an element; drag; scroll; type; key combinations.
  - Everything goes through SendInput:
    - **Text** is sent as Unicode (`KEYEVENTF_UNICODE`; surrogate pairs as two units; newline as Enter, tab as Tab), so any text arrives exactly, **Arabic included, whatever the keyboard layout**.
    - **Shortcuts** are fixed virtual-key codes with the modifiers pressed and released around them, so **Ctrl+A stays Ctrl+A under an Arabic layout**.
  - Keys are an allowlist checked by both the daemon and the host: Ctrl, Shift and Alt with letters, digits, F1–F12 and the navigation and editing keys. Never the Windows key, any Ctrl+Alt, Alt+F4, Alt+Tab, Alt+Esc, Alt+Space or Ctrl+Esc.
- **Checks in the host on every input call.**
  - The window belongs to a permitted application at interact.
  - It is in the foreground after a keyless focus.
  - Every point is inside the window and not covered by another application's window.
  - Text goes in parts of 64 characters, with the foreground and the emergency stop checked again between parts.
- **The phase 1 defect.** `computer_act` and `computer_task` keep their per-call driver, which now uses the same SendInput helper (`^a` is Ctrl+A), focuses without a key tap, and reads and writes UTF-8 so Arabic survives.

**Evidence**

- Unit tests (`test/input-control.test.ts`, 6).
- Live (`node scripts/verify-input.mjs`, **19/19**, run again on the merged build):
  - Notepad: type, Ctrl+A, Delete, then "مرحبا بالعالم 123 NAS" plus a mixed line, read back exactly.
  - `computer_act ^a` selects all, and its typed Arabic reads back.
  - In the test window, under its own Arabic layout (04010801) and again under English (04090409): Ctrl+A arrived as Control+A and the retyped Arabic and mixed text read back exactly; the layout was restored.
  - Toggle, select, double and right click, scroll, and a drag of exactly (150,100) were all read back.
  - Refused: a point outside the window, five forbidden combinations, a non-permitted application, an observe-tier application, the emergency stop before a call and in the middle of typing.
  - Host latency p50 about 0.12–0.17 s.
- **The two defects carried since phase 1 are gone on the daemon.**
  - `verify-interactive-local` passed 8/8 on three runs. A fourth, the first after a restart, failed once because the old per-call driver stalled for about 30 s on one `list_windows`; the audit log shows the same stalls before phase 4 (see section 13).
  - `verify-local`: the keyboard read-back now passes (22/23; the one failure is the optional local model `bonsai-local`, which is started by hand).

**Not verified**

- Remote input approval through the relay.
- A point covered by another application's window, live.
- Swapped mouse buttons.
- Elevated target windows (Windows may drop their input silently).
- Applications other than Notepad and the test window.

## 11. Phase 5 result: integration registry and MCP hub health (2026-11-25, agent branch `phase5-integrations`, merged)

**What was built** (`src/integrations.ts`, `src/app-probe.ts`, `src/hub-health.ts`, and `McpHub.advertisedTools()`)

- **Registry.**
  - Covers the owner's ten target applications plus Notepad.
  - For each application, the routes in the required order: native API → MCP → UI Automation → visual. Each route shows whether it is available on this PC now (and why) and its status from evidence: VERIFIED, PARTLY VERIFIED, FAILED or NOT VERIFIED.
  - The recommended route is the first verified available one; otherwise a labelled unverified one.
  - Evidence is stored in `integration_evidence`. **No MCP tool can write evidence:** an AI saying something works is not a test.
- **Read-only detection.**
  - Sources: uninstall keys, App Paths, packaged applications, processes with their paths, known folders, and the configured paths.
  - It also notes which hub servers relate to each application and the PC and remote tiers.
- **Hub health.** Per hosted server: reachable, tools advertised, permitted tools missing, tools/list latency, cold start, last error, last healthy time. Results are cached for 30 s.
- **Tools.** `desktop_integrations` and `mcp_hub_status`, both read-only and **on the PC connection only**. They name installed programs and the hosted servers, and the hub is never exposed through the relay.

**Evidence**

- Unit tests (`test/integrations.test.ts`, 8).
- Live (`node scripts/verify-integrations.mjs`, **11/11**, run again on the merged build):
  - Hub: `dc` 25 tools, 16 ms warm; `playwright` 25 tools, 2 ms warm. A deliberately stopped server was reported UNREACHABLE.
  - **Installed:** Figma 126.12.7, Photoshop, Illustrator, Premiere Pro and After Effects 2027, Claude Desktop, Codex (CLI and the packaged app), Notepad.
  - **Not found:** DaVinci Resolve, Cubase, VS Code.
  - Every target route is **NOT VERIFIED**. Notepad recommends UI Automation (VERIFIED).

**Not done**

- Testing the target applications, which needs the owner's approval.
- A CLI to record evidence.
- Native API adapters.
- Figwright in the hub configuration.

## 12. Phase 6 result: Task Orchestrator (2026-11-25, agent branch `phase6-orchestrator`, merged)

**What was built** (`src/orchestrator.ts`, `src/mcp-orchestrator.ts`)

- **Tools:** `desktop_task_start`, `desktop_task_status` (read-only), `desktop_task_continue` and `desktop_task_cancel`. They exist only where the computer facade exists, so remote gets them only with `remote.interactive.computer`, and then at the remote tiers.
- **Plans.**
  - Up to 40 steps. Each step names one desktop tool of the connection with its arguments; any argument can refer to an earlier result with `{"fromStep": "<id>.result.<path>"}`.
  - Expectations per step:
    - `window`: a window of an application exists or does not, its title contains or matches a pattern;
    - `result`: a result field equals, contains, matches or exists;
    - `text`: a control's text equals, contains or matches; `withinMs` keeps checking.
  - Evidence per step: a picture kept as a captureId.
- **Steps run through the real tools.** An in-process MCP client calls the same tools a direct call would, so tiers, the emergency stop, approvals, the lease and the audit all apply with no second path. Only desktop tools are allowed in plans, and the orchestrator cannot call itself or `desktop_stop`.
- **Running in the background.** A call waits at most 18 s (the relay allows about 25 s), then answers `running`. Only one running plan per connection.
- **Approvals.** A step that needs one pauses the plan with its `approvalId`; `desktop_task_continue` resumes it once the owner has approved.
- **Emergency stop.** It ends the plan.
- **Restarts.** Tasks are kept in the workbench database. A task that was running when its process ended becomes `interrupted` and continues with `resume: retry` or `skip`.

**Integration change after the merge (lead).** Text expectations read through `desktop_element read` in the persistent host when the connection has it. The old route, `computer_act read_text`, starts PowerShell for each read and failed a live plan once by stalling.

**Evidence**

- Unit tests (`test/orchestrator.test.ts`, 11).
- Live (`node scripts/verify-orchestrator.mjs`, **10/10**, real host, real Notepad and the input test window):
  - **Two applications:** a plan launched Notepad, typed Arabic, placed the window, found and typed into the second application, cleared and closed. 6/6 expectations met, 2 evidence pictures.
  - **Remote approvals:** a remote plan paused for two CLI approvals (launch, then close) and finished.
  - **Emergency stop:** thrown with the CLI, it ended a running plan after 1 of 6 steps; no plan starts while the stop is on.
  - **Recovery:** a task running when its workbench closed (a simulated daemon restart) was reported `interrupted` and completed with `resume: retry`.

**Not verified**

- The orchestrator from inside ChatGPT: whether ChatGPT fills the nested plan schema.
- A real daemon restart in the middle of a task.

## 13. Integration, ChatGPT and readiness (2026-11-25)

**Merge**

- `phase5-integrations`, `phase6-orchestrator` and `phase4-input` were merged into `feature/universal-desktop-control`.
- One conflict, additive, in `src/workbench.ts`.
- The Phase 4 input tools are registered inside `ComputerFacade.register`, so plans can use them; the orchestrator's reachability test confirms it.

**Gates on the merged build**

- Typecheck, lint, build and relay typecheck: PASS.
- Tests: **93/93**.
- Live:

  | Check | Result |
  |---|---|
  | `verify-vision` | 12/12 |
  | `verify-windows` | 16/16 |
  | `verify-guard` | 16/16 |
  | `verify-input` | 19/19 |
  | `verify-orchestrator` | 10/10 |
  | `verify-integrations` | 11/11 |
  | `verify-interactive-local` | 8/8 on three of four runs |
  | `verify-local` | 22/23; `bonsai-local` not started |
  | `verify-remote` | 25/25 |
  | `verify-workflow --skip-bridge` | 41/41 |

- Remote still offers 56 tools and no desktop tool.

**Known limit of the old per-call driver**

- `computer_*` steps start PowerShell and compile C# for every call: about 4.2–4.5 s each, with rare stalls of about 30 s. The stalls were seen before phase 4 too (31 s at 23:18 the previous day).
- The new tools in the persistent host avoid it, and the orchestrator now reads text through them.

**From an ordinary ChatGPT conversation (Chrome, the owner's account)**

- ChatGPT used the NAS Agent Pro connector by itself: it opened en.wikipedia.org/wiki/Baghdad through the relay and took two full-page screenshots. The audit log shows the remote `browser_navigate` and two `browser_take_screenshot` calls.
- **Defect found and fixed:**
  - Both full-page captures hit Playwright's 5 s action limit, so no picture arrived.
  - Measured: full page times out as PNG and as JPEG; the visible part takes 3.3 s as PNG and 45 ms as JPEG.
  - Fix: the browser is asked for JPEG again, and a full page that cannot be captured returns the visible part with a note (commit 56a16ad).
  - After the fix, `verify-workflow` returned a 59 KB JPEG through the relay. The repeat from ChatGPT is **NOT VERIFIED**: the Chrome extension stopped answering, and the built-in browser is not signed in to ChatGPT.
- **ChatGPT does not see the tools added since its last tool refresh** (`vision_view`, `desktop_status`). Its connector needs a "Refresh tools" in ChatGPT's settings, which is the owner's action.
- **Desktop control from ChatGPT stays off.** `remote.interactive.computer` is false in the owner's config, so no desktop tool reaches ChatGPT. Turning it on, and choosing tiers and approvals, is the owner's decision.

## 14. Legacy per-call driver replaced by the persistent host (2026-11-25, agent branch `legacy-driver-host`, merged bb24c9b)

`computer_windows`, `computer_tree`, `computer_screenshot`, `computer_act` and `computer_task` jobs now run on the persistent desktop host through `hostDriver` (`src/host-driver.ts`). Before, each step started a new Windows PowerShell and compiled C#, taking about 4.2–4.5 s, with stalls of about 30 s.

| Step | Host action(s) | Result (shape unchanged) |
|---|---|---|
| `list_windows` | `windows` (new) | `{ windows: [{ handle, title, app, pid, bounds }] }`, plus window state; dialogs now listed with `owner` |
| `tree` | `window_bounds`, `uia_find` (up to 200) | `{ window, elements: [{ type, name, id, enabled, bounds }] }` |
| `read_text` | `uia_find` (exact name), `uia_act read_text` (value, then text, then name) | `{ text }` |
| `set_value`, `invoke` | `uia_find`, `uia_act` | `{ done }` |
| `type_text` | `input type` (Unicode SendInput) | `{ done }` |
| `press_key` | SendKeys notation translated to the `desktop_input` allowlist, then `input key` | `{ done }` |
| `click` | `window_bounds` (inside check), `input click` | `{ done }` |
| `close_window` | `close_app` for that window | `{ done }` |
| `screenshot` | `window_bounds`, `capture` (denied applications blacked out), `png` (new), `drop` | `{ width, height, imageWidth, imageHeight, pngBase64 }` |

- **Unchanged checks:** the per-window permission check, the foreground check, the point-inside and not-covered checks, the emergency stop (before every host call and between typed parts), and the facade's tiers, lease, approvals and audit. `computer_task` jobs use the daemon's shared host.
- **`windowsDriver` and `scripts/computer-use.ps1`** remain only as the default for code without a host. Nothing in the daemon or the MCP servers uses them any more.
- **Evidence:**
  - Unit tests (`test/host-driver.test.ts`, 7); 101/101 in all.
  - **Live on the final build, daemon restarted:**
    - `verify-interactive-local` 8/8.
    - `verify-local`: every computer-use check passes, including Ctrl+A and Delete emptying the editor (`""`); the one failure is `bonsai-local`, which is not started.
    - `verify-input` 19/19, `verify-orchestrator` 10/10, `verify-guard` 16/16, `verify-windows` 16/16, `verify-vision` 12/12.
  - **Gaps between `computer_*` calls** on the daemon after the switch: 0–2.7 s, including the verifier's own waits. Before: 4.2–4.5 s each.

## 15. Real applications and owner configuration (2026-11-25)

**Owner configuration** (on the owner's request; backup `data/config.backup-2026-11-25-pre-desktop.json`)

- `computerUse`: `notepad.exe`, `figma.exe` and `photoshop.exe` permitted; `screenCapture` and `manage` on, on the PC.
- `remote.interactive.computer` on, with `desktop`: Notepad at `manage`, Figma and Photoshop at `interact`. ChatGPT cannot launch or close them.
- Approvals stay the default (launch and close). Remote display and region pictures stay refused.
- Remote now offers 74 tools. `verify-workflow` checks desktop tools against this switch (43/43).

**Photoshop 2027: VERIFIED (UI route), isolated document**

1. Restored and focused.
2. On the Home screen (a web view, which ignores Ctrl+N), clicked "New file".
3. In the New Document dialog (a web view, which ignores Enter), clicked "Create": an isolated `Untitled-1` was created.
4. Typed through the Type tool: the type layer was named exactly "اختبار NAS Agent Pro ١٢٣".
5. Ctrl+W, then "No" in the native save dialog pressed through UI Automation (`desktop_find` + `desktop_element invoke`). The document closed unsaved, and Photoshop was minimised as it was.

Recorded as evidence in the registry: visual window, capture, click, type_text, keys; UIA invoke.

**Defect found and fixed** (52637f1): Photoshop's dialogs are windows owned by its main window and were not listed. Owned windows with a title are now listed with `owner`; the per-process permission check is unchanged.

**Figma: PARTLY VERIFIED, stopped by the guard**

- Focus, Ctrl+N (a new `Untitled` file in its own tab, confirmed by the window title) and pictures worked. Recorded as visual window and capture evidence.
- Before typing, the active tab had switched back to the owner's document, while the Figwright plugin showed activity from another session on that file. The run stopped without input.
- The empty `Untitled` tab created by the test is still open.
- Typing in Figma remains NOT VERIFIED until Figma is free.

## 16. Acceptance from an ordinary ChatGPT conversation (2026-11-25)

Run in ChatGPT's ordinary Chat mode (not Work), on the owner's account, after "Refresh tools" on the NAS Agent Pro connector. Each claim below was checked against the daemon's audit log or database.

| Step | Result |
|---|---|
| `desktop_status` | PASS: budget 66,000, stop off, tiers Notepad manage, Figma and Photoshop interact |
| `desktop_apps` | PASS: the test Notepad window found (handle, title, display) |
| Arabic input | PASS: `desktop_find`, `desktop_input` type, `desktop_element` read returned exactly "مرحبا من ChatGPT ١٢٣ — NAS Agent Pro" (36 characters, Arabic digits and the long dash included) |
| Picture delivery | PASS: `desktop_capture` of the window arrived (793x674 PNG, 27,288 characters); ChatGPT described the window, the typed line and the status bar; `vision_view` tile 0,0 arrived |
| Multi-step task | PASS: `desktop_task_start` with four steps (Ctrl+A, type an Arabic sentence with a text expectation and evidence, Ctrl+A, Delete): 4 of 4 succeeded in 986 ms, expectation met, evidence capture kept, audit ids returned. The document read back empty afterwards (checked on the PC). |
| Browser picture of a long page | First FAIL, then PASS after two fixes (below): the picture of en.wikipedia.org/wiki/Baghdad arrived (922x518, 65,504 characters) with the note that the whole page was not captured, and `vision_view` showed its tile |
| Approval gate | PASS: `desktop_launch notepad.exe` answered `approval_required` with an id; nothing was launched; ChatGPT did not retry |

**Defect found and fixed in this run:** after a full-page capture of a long page times out, the page stays busy and later captures time out too. The first fix (retry the visible part) still failed from ChatGPT. The visible part is now captured first, while the page is free, and returned with a note when the whole page cannot be captured (commit f28cad6).

**Notes from ChatGPT, open:** `approval_required` is returned as a tool error, which ChatGPT shows as an error code although it is an expected state; pictures arrive in a separate content item from the text block. Neither blocks use.

**Not verified from ChatGPT:** Figma and Photoshop (Photoshop was verified through the same tools on the PC, section 15; Figma typing was stopped by the guard); an approved launch or close (the owner approves on the PC); the emergency stop thrown from ChatGPT (verified through the same tool on the PC, section 9).
