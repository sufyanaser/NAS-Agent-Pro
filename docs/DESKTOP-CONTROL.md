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
