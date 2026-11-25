# NAS Agent Pro desktop UI and Mini & Pets

Updated: 2026-11-25, early morning (Asia/Baghdad). Package: `ui/` (Electron, React, TypeScript, GSAP). Integration branch `ui-integration` (stage branches `feature/desktop-ui`, `ui-computer-bridge`, `ui-wizard-workspace`, `ui-voice`, `ui-skills`, merged). Requirements: `docs/ROADMAP.md`, Tracks C and D.

## Status by stage

| Stage | Scope | State |
|---|---|---|
| 1 | Design system, application shell, navigation, live daemon connection, Overview, Activity, Settings, Arabic RTL / English LTR, light / dark / system | **Built and verified** |
| 2 | Tasks, MCP servers and Memory screens through the existing local MCP API | **Built and verified** |
| 2b | Conversation bridge and Computer control screens | **Built**; verified in tests and in the live capture and app checks of the consistency pass (below) |
| 3 | Agent workspace (sessions, files, commands, checkpoints, Git) and the **Skills Manager** (over the daemon's `skills_*` tools) | **Built**. The workspace is verified in tests and the live capture; the Skills Manager is verified in tests, and live only in its "off" state (this PC's config has no `skills` section) |
| 4 | Animated setup wizard (first run and from Settings) | **Built**; verified in tests and the live capture |
| 5 | Mini & Pets companion: floating window, drag, dock, tray, compact commands, spoken status, push-to-talk voice input | **Built and verified** (companion live check 36 of 36). Voice input is English only on this PC (no Arabic recognizer or voice installed) |

There are no "not built yet" pages any more: every item in the navigation opens a working screen.

## Rules the package keeps

- **Separate process, daemon independent.** `ui/` is its own package with its own dependencies and scripts. The daemon never imports it and no daemon file was changed for it. Closing or never starting the UI changes nothing about the daemon.
- **Real data only.** Everything shown is read from the running daemon: the read-only event feed (`/events`, its own token, version 1), the daemon's local MCP tools, its own command line, and the relay's public `/health`. When the daemon is not reachable the window shows dashes and the reason, never zeros or sample data. Counts are the daemon's own numbers, re-read after task events, not arithmetic on events. A value the daemon does not report is said to be "not reported", never filled in.
- **Narrow main process, empty renderer.** Tokens and the daemon configuration are read only by the Electron main process (`electron/daemon-link.ts`). The renderer is sandboxed with context isolation and no Node access, a content security policy with no inline script or style, navigation and new windows refused, permissions denied, and a preload that exposes exactly **ten** members: `getSnapshot`, `onState`, `onEvent`, `onSettings`, `setSettings`, `request`, `control`, `openApp`, `companion`, `voice`. None is a generic tool call (inventory below). IPC handlers accept calls only from the app's own windows, and the main process checks which window is asking.
- **Identity.** The mascot and the mark come from `H:\Projects\NASai\assets\brand`, copied unmodified into `ui/public/nasai/` by `scripts/sync-assets.mjs`, which stops the build if any file differs from the pinned SHA-256 (values from `docs/ROADMAP.md`; the mono mark had none and is reported as `fe376e3cf81f`). The copies are build output and are not committed. The NASai application is only read.
- **Motion.** GSAP, with the five original NASai sequences reproduced value for value (`src/motion/mascot.ts`: arrive 380 ms, float 5 s, breathe 1.7 s, working 1.2 s, celebrate 580 ms, with the original easing curves) on the unmodified images, driven only by real daemon events. Empty states show the character in its still pose, never floating, so an empty list never looks busy. With reduced motion everything is still, as in NASai.
- **Character states are the roadmap table.** `src/state/mascot-state.ts` maps real daemon state to pose and animation exactly as in "Mapping to real agent states" and is tested row by row.
- **Themes.** Dark uses the NASai palette unchanged (a test pins every value). The light palette is **derived** (same hues, inverted lightness) and is **pending the owner's approval**. Both are contrast-checked in `test/renderer/palette.test.ts`.
- **Arabic and English.** One typed dictionary per language with a test that the keys match. Direction, `lang` and logical CSS properties flip the whole window. Identifiers, paths and numbers inside an Arabic cell sit in an inner `<bdi class="ltr">`, so they stay left-to-right while the cell keeps the column's alignment. The daemon is "الخدمة" throughout. The Arabic text is a first translation by the assistant and should be read by a native speaker before release.
- **Accessibility.** Skip link, landmarks, a named navigation with `aria-current`, native radio groups, `aria-pressed` for the selected row of every list, visible focus, 36 px targets (24 px minimum for small links and the range slider), reduced motion, visually hidden (not removed) labels in the icon rail. Selecting an item moves the focus to its detail heading; whole detail sections are not live regions (only short status lines are).

## One product: the shared parts

These are the only implementations; screens do not draw their own.

- **Tone map** (`src/components/Badge.tsx`, `STATUS_TONE`, `StatusBadge`): green = healthy or finished; **active** (neutral, outlined dot) = in progress; amber = needs the owner (halted, blocked, waiting for approval, partly verified, interrupted); red = failed or danger; grey = nothing to do. Used for tasks, desktop tasks and steps, command runs, work items, sessions, routes, the hub, skills and the wizard.
- **Confirmation** (`src/components/Confirm.tsx`, `Confirm` and `ConfirmButton`): an inline `alertdialog` described by its question; the focus moves onto the safe answer; Escape takes the safe answer; when it closes the focus returns to the control that opened it. Used by task cancel, the emergency stop (one click and one confirmation, with an optional reason inside it) and its resume, approve and deny, the workspace (close, delete, rollback, cancel a run), the wizard's resume, the Skills Manager (discard, conflict, scripts on import), and the Overview's halt and resume.
- **Empty state** (`src/components/Empty.tsx`): a compact in-list form and a full form with the still character.
- **Notices**: a note is neutral; `role="alert"` is a failure and drawn as danger; `data-tone="ok"` is a success; `data-tone="warn"` needs the owner.
- **Card header**: title (`.grow`) at the start, its actions at the inline end; a Refresh sits on what it refreshes (page toolbar for page data, card header for card data).
- **Layout**: `.page` is an inline-size container; list and detail sit side by side until the page itself is narrower than 760 px (at 1040 px with the icon rail the page is about 920 px wide), then stack, and a stacked detail pane is tall enough to be scrolled to its heading at once. `.content` is the only scroll area: nothing makes the window itself scroll.
- **Remote data** (`src/state/remote.ts`): with `keepPrevious`, the last good answer stays on screen during a refresh and after a failed one, and the failure is reported beside it.
- **Daemon reads used by several screens** (`electron/daemon-reads.ts`): one call and one parser each for `desktop_status`, `mcp_hub_status` and `hub_list_servers` (Computer control, MCP servers, the setup wizard and the approvals count all show the same thing).
- **Labels** (`src/state/labels.ts`): task kinds, transports and the bridge's `needs_human` in words, with the raw identifier as the fallback (and shown next to the name in the task detail).

## What the window can ask and do

**Read requests** (`request`, 50 fixed shapes, each validated in the main process and each answer re-validated; every one maps to one existing daemon tool):

| Group | Requests | Daemon tools |
|---|---|---|
| Tasks, MCP, memory (`shared/api.ts`) | `tasks.list`, `tasks.detail`, `tasks.cancel`, `hub.servers`, `hub.tools`, `memory.search`, `memory.get`, `work.list` | `list_tasks`, `get_status` + `get_result`, `cancel_task`, `hub_list_servers`, `hub_list_tools` (starts that server), `memory_search`, `memory_get`, `work_list` |
| Computer control and bridge (`shared/desktop-api.ts`) | `desktop.status`, `desktop.displays`, `desktop.apps`, `desktop.capture`, `desktop.tasks`, `desktop.task`, `desktop.integrations`, `hub.health`, `bridge.status`, `bridge.conversations`, `bridge.messages` | `desktop_status`, `desktop_displays`, `desktop_apps`, `desktop_capture` (one window), `desktop_task_status`, `desktop_integrations`, `mcp_hub_status`, `bridge_status`, `bridge_conversations`, `bridge_messages` |
| Workspace (`shared/api-workbench.ts`, main window only) | `ws.sessions`, `ws.session`, `ws.open`, `ws.close`, `ws.list`, `ws.read`, `ws.search`, `ws.write`, `ws.edit`, `ws.patch`, `ws.delete`, `ws.run`, `ws.verify`, `ws.runStatus`, `ws.runCancel`, `ws.checkpoint`, `ws.rollback`, `ws.git` | `session_info`, `session_open`, `session_close`, `fs_*`, `run_command`, `verify`, `run_status`, `run_cancel`, `checkpoint_create`, `rollback`, `git` |
| Setup wizard (main window only) | `setup.local`, `setup.config`, `setup.remote`, `setup.hub`, `setup.desktop`, `setup.task` | `get_capabilities`; fixed non-secret switches of the config file; `cli.js remote-status` (read-only); `hub_list_servers` or `mcp_hub_status`; `desktop_status`; `Get-ScheduledTask` (read-only) |
| Skills Manager (`shared/skills-api.ts`) | `skills.list`, `skills.get`, `skills.save`, `skills.setEnabled`, `skills.setCategories`, `skills.setProjects`, `skills.import` | `skills_list`, `skills_get`, `skills_update` (SKILL.md only, with the expected SHA-256), `skills_set_enabled`, `skills_set_categories`, `skills_set_projects`, `skills_import` |

**What changes something, and how** (the security model, as built):

- **Through the daemon's own tools, under its policy, path guard, journal and audit:** cancelling a task (`cancel_task`, after a confirmation, on the Tasks screen or `/cancel <id> yes` in the companion); workspace execution in the daemon's own sessions (open and close sessions, file writes, edits, patches and deletes, named commands, verification, checkpoints and rollback, Git without network operations; owner decision of 2026-11-25); Skills Manager edits and imports (`skills_*`, only in roots the config marks writable).
- **Through the daemon's own command line, never MCP** (`electron/control.ts` and `ownerControlSpec` in `electron/desktop-api.ts`; fixed words, arguments built in the main process, approval ids must be UUIDs, a stop reason at most 200 characters without control characters): the halt switch (`cli.js halt`, `cli.js resume`: Overview, wizard, companion `/halt yes` and `/resume yes`); the desktop emergency stop and its resume (`cli.js desktop-stop [reason]`, `cli.js desktop-resume`: Computer control and companion `/stop yes`); deciding desktop approvals (`cli.js desktop-approve <id>`, `cli.js desktop-deny <id>`: Computer control). These are the owner's actions on the PC, so a local AI client on the MCP endpoint cannot take them. The emergency stop is a file the daemon reads, so the stop and its resume work, and are offered, while the daemon is unreachable.
- **Nothing else.** The wizard runs no command that changes anything except the halt switch's resume; everything else it shows as a copyable command. Cancelling, the halt switch, the emergency stop and its resume, approvals, and the workspace's close, delete, rollback and run cancel ask first (the window's confirmation, or `yes` in the companion); routine workspace and Skills edits are the owner's own explicit actions in forms and are not asked twice.

**The other preload members**: `openApp` (one of ten fixed screen names), `companion` (move, drop, mode, dock: the companion window only), `voice` (six fixed operations, below), settings and the event feed.

## Screens

- **Overview**: the character and the daemon's state in one hero, with one status line (relay, "Accepting tasks" or "Halted"), a line when desktop requests wait for approval (with a link to Computer control), and halt and resume (confirmed). Task counts link to the Tasks screen with that filter (`#/tasks?status=failed`). One "Daemon" card holds the version, port, last event and capabilities.
- **Tasks**: the daemon's 100 most recent tasks, filtered by status and text; the detail stays on screen while it refreshes after task events; refetches after task events wait for a burst to settle (500 ms). Cancel is confirmed.
- **MCP servers**, **Memory** (PC-origin records only; each card's Refresh refreshes that card), **Activity** (live events, task kinds in words).
- **Computer control** (stop and approvals, applications and displays, desktop tasks, integration routes, hub health): the emergency stop card is always there, polled every 5 s while the window is visible; one failed poll keeps the last state with the failure above it; while the daemon is unreachable the stop and resume are still offered with a plain explanation. Tiers are shown one application per row. The audit trail has no reader in the daemon yet; each desktop task step lists its audit record ids instead of a placeholder card.
- **Conversation bridge**: channels (enabled as plain status words), conversations and recorded messages (plain text, untrusted notice), and the bridge tasks among the daemon's 100 most recent tasks.
- **Agent workspace**: the daemon's own sessions for this PC, step by step (files, commands, checks, checkpoints, Git).
- **Skills**: the Skills Manager over `skills_*`; when the config has no `skills` section it says so once (the daemon's own explanation) and shows the daemon's example for this PC.
- **Settings**: appearance, the companion, the setup wizard, voice (including "speak important status aloud") and the daemon connection.
- **Setup wizard** (`#/setup`, Settings stays the current navigation item): seven read-only checks with the exact command for each fix.

**Waiting approvals everywhere**: one desktop_status poll per window (every 15 s, only while the daemon reports computer use, paused while the window is hidden) drives a count badge on the Computer control item, the Overview line, and the companion (a count in its status and panel, and "a desktop request is waiting for your approval" spoken only when the count really goes up and spoken status is on).

## Mini & Pets companion (stage 5)

A second Electron window running the same React app (`?view=companion`): frameless, transparent, always on top, drawn only as the original NASai character and, when opened, a small command panel.

- **Live status.** The pose and animation follow the roadmap table from real daemon state; a badge shows the real number of running plus queued tasks; waiting approvals are shown and said in words.
- **Drag, dock, panel.** Pointer drag reported to the main process, docking within 28 px of a screen edge (`electron/geometry.ts`, pure and tested, multi-screen aware), a 360 by 470 panel, Escape or the close button (an icon button with a name) returns it, a distinct Dock button. Position and dock edge are remembered.
- **Compact commands** (`src/companion/commands.ts`): `/status`, `/tasks` (`all`), `/open <screen>`, `/cancel <id> yes`, `/halt yes`, `/resume yes`, `/stop yes [reason]`, `/approvals`, `/help`. **A command that changes something asks first and runs only with `yes`**, like the confirmations of the main window. **There is no AI behind the box**: other text is answered "not a command". The empty log says to type `/help`.
- **Tray mode** and the companion settings are unchanged (Settings, Mini & Pets companion).
- **Spoken status.** One speech path: the voice registry (`src/voice/registry.ts`) chooses the provider, voice and rate. With "speak important status aloud" on (Settings, Voice), the companion says six state changes (task finished, task failed, halted, relay down, daemon unreachable, task recovered) and a newly waiting desktop approval. Never on first display, never for routine work, silent when no voice of the interface language is installed.

## Voice (provider interface, Windows speech, push-to-talk)

- `shared/voice.ts` defines a provider interface with privacy flags (on device, sends audio, stores audio), validated requests and events, the voice settings and the fixed spoken-command table. Only providers that keep audio on this PC take part.
- Two on-device providers: the renderer's `speechSynthesis` (the Windows voices Chromium sees), and a persistent Windows PowerShell 5.1 helper (`electron/voice-helper.ps1`, hosted by `electron/voice-host.ts` and `electron/voice-service.ts`) using System.Speech for SAPI voices and for **push-to-talk** recognition with a fixed command grammar. The microphone is used only after the owner presses a speak button, for one utterance, and is released after it; the renderer never gets the microphone.
- The `voice` preload member accepts six operations (`status`, `speak`, `stop-speaking`, `listen`, `stop-listening`, `open-settings` for the Windows speech or language page), checked again in the main process.
- **A spoken command is only put in the companion's command box; it runs when the owner presses Run**, and changing commands still need `yes`.
- This PC: English voices and an English recognizer only; **no Arabic voice and no Arabic recognizer**. The Voice card says so and offers the Windows settings pages to add them. Nothing is sent or stored, and no dependency was added.

## Run it

```powershell
cd ui
npm install          # once
npm run start        # asset sync, typecheck, build, then Electron
```

The window finds the daemon through `data\config.json` of this project (override with `NAS_AGENT_CONFIG`), reads `stateDir` and `mcpHttpPort`, and follows `/events` with `ui-events.token`. `npm run verify` runs lint, typecheck, tests and build. After a build, with the daemon running: `node scripts/verify-app.mjs`, `node scripts/verify-companion.mjs` and `node scripts/capture-screens.mjs <outDir>` (every screen in both languages and themes at 1280 and 1040, list/detail selection, a stacked 860 px case and the companion; reports overflow, a window that scrolls by itself, a detail heading out of view or without focus, unnamed controls, missing alt text and console errors). All three honour `NAS_AGENT_CONFIG`.

## Verification

### Consistency pass after the Red Team review (2026-11-25, early morning) (branch `ui-integration`)

- `npm run verify` in `ui/`: lint, typecheck (renderer and main), **341 of 341 tests**, build PASS. New tests cover the tone map, the shared confirmation (safe focus, Escape, focus return, alertdialog description), the empty state (still character), `useRemote` keeping the last good answer beside an error, the layout rules in the stylesheet (container query, positioned scroll area, notice colours), the approvals badge and Overview line, the emergency stop offered while the daemon is unreachable and kept after a failed poll, the wizard's "not reported" facts, the companion's `yes` rule, the approval announcement (only on a real increase), the Overview's halt control and count links, Settings as the current item during setup, and the detail heading taking the focus.
- Live, against the running daemon: `capture-screens.mjs` **0 findings over 108 views** (every screen, both languages and themes, 1280 and 1040, list/detail selection on Tasks and Bridge, the 860 px stacked case, the companion); every 1280 screenshot, Bridge and Computer included, is exactly 1280 by 800 (the window never scrolls); the selected detail heading is in view and focused at 1280, 1040 and 860. `verify-app.mjs` **32 of 32 PASS**; `verify-companion.mjs` **36 of 36 PASS** (it also showed one real desktop request waiting for approval in the companion's status). Screenshots reviewed by the assistant in both themes and languages.

### 2026-11-25, stages 1, 2 and 5 (historical figures)

- `npm run verify` in `ui/` after stage 2: lint, typecheck (renderer and main), **115 of 115 tests**, build PASS. The stage 1 figures were 84 of 84 tests, build: PASS. The tests cover the SSE parser, the daemon link against a fake daemon (hello, validated and malformed events, 401, missing token, a dropped stream with reconnection, version mismatch, capabilities refresh, relay health), settings storage, the contract validators and the preload channel names, palette contrast, dictionary parity, the character-state table, and the rendered shell (navigation, Arabic RTL, theme switching, routes, honest empty and planned states, accessible names).
- `node scripts/verify-app.mjs`: **31 of 31 PASS** against the live daemon (stage 1 had 19). Stage 2 added: the Tasks list equals `list_tasks` row for row (100 of 100, same order); opening a failed task shows the error the daemon stored; a task started through the daemon CLI appears as Running by itself; **Cancel in the window, after the confirmation, made the daemon cancel it** (daemon status `cancelled`) and the list then showed Cancelled; the MCP servers and permitted-tool counts equal `hub_list_servers`; the tool descriptions for `playwright` equal `hub_list_tools` (10 of 10); a note saved through the daemon appeared in the Memory search, its text was shown as plain text with markup not interpreted, and after the daemon deleted it it was gone; the scope note is shown. Stage 1 checks: the window connects by itself; its task counts equal the daemon's own (`0, 0, 213, 65, 31` at the time); version, MCP servers, permitted application and engines match; the relay state equals the relay's own health answer; one real `verify_file` task submitted through the daemon CLI produced its start and finish events in Activity, the character took the success pose and the Succeeded counter rose by exactly one; Arabic switched the window to right-to-left with the sidebar on the right; dark and light apply; no horizontal scrolling at 1040 px; all ten routes render; no console or page errors; the renderer has no `require` or `process`; navigating the window to a web page is blocked. Screenshots in `ui/.verify/` (not committed).
- Root project, unchanged: typecheck, lint, **53 of 53 tests**.
- Companion (`npm run build && node scripts/verify-companion.mjs`), **33 of 33 PASS** against the live daemon and the real Windows desktop (this PC: one 3840 by 1080 screen at 100 percent scale): no window when disabled; enabling it in Settings creates it; **the app owns a real tray icon** (its notification-area host window, matched by process id); the window is visible, always on top and exactly where the settings said (400, 300) at 220 by 250; **real transparency**, measured by capturing the desktop with and without it (the four corners unchanged, the middle 68 percent different); the status text and the active count equal the daemon's own; a click opens the panel (360 by 470); `/status`, `/help` and free text behave; a task the daemon starts changes the character to Working by itself, `/tasks` lists it and `/cancel` makes the daemon cancel exactly that task; `/halt` turns the daemon's halt switch on (read back from the daemon), the character changes to Halted, the halt is announced through an English voice (3 installed), and `/resume` turns it off again; Escape closes the panel; a pointer drag moves the window (312 px for a requested 300); letting go away from an edge leaves it floating; dropping it 10 px from the right edge docks it flush (3748 to 3840); opening a docked companion keeps it on the edge; closing returns it to the tab; dragging a docked tab takes it off; the Dock button docks; position and edge are written to the profile; closing the main window (the real close message) hides it to the tray while the companion stays; `/open settings` brings it back on Settings; turning the companion off and on in Settings hides and shows it; no console errors in either window; after a restart the companion is in the same place and docked. The app check also proves the main window is refused the companion-window controls.
- That check changes the daemon only through real tasks and one note: one `verify_file` task (hashes `package.json` against itself), one browser task it then cancels from the window (it waits for an element that never exists), and one note it deletes again. Starting the `playwright` server to read its tool descriptions leaves that hosted server connected.

Found and fixed during stage 2: stored errors showed raw terminal colour codes (now stripped for display); the MCP card said "Connected" twice; two of my own tests had wrong expectations. Found and fixed during stage 1: the package `main` pointed at the wrong compiled path (Electron showed an error dialog); the icon-rail labels were `display:none` (names lost for screen readers); the local port wrapped in the narrow layout; Playwright's Electron launcher hangs on an ES-module main process, so `verify-app.mjs` drives the real app over the DevTools protocol instead.

## Not verified

- **The Skills Manager with a real `skills` section**: this PC's config has none, so only the "off" state was seen live; the screen with skills is covered by tests on recorded daemon answers.
- **The emergency stop while the daemon is really down**: covered by tests (the stop and resume are offered and run the CLI, the printed state is shown); not exercised live, because that needs the daemon stopped, which this round did not do.
- **Voice in Arabic** (no Arabic voice or recognizer on this PC) and **listening through the real microphone**.
- **Taskbar absence of the companion** (set through Electron's `skipTaskbar`, not readable from outside).
- **Multiple screens and mixed scaling** (geometry unit-tested; one 3840 by 1080 screen at 100 percent available).
- **Dragging with a physical mouse** (driven through the DevTools protocol).
- The visual result was reviewed by the assistant from screenshots; no designer or native Arabic reader has reviewed it. Keyboard-only walkthrough with a real screen reader; automated checks cover names, roles, focus and contrast only.
- Running a packaged installer (none is configured) and behaviour after a Windows restart; tokens rotated while the window is open.
