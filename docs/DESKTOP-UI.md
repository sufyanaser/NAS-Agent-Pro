# NAS Agent Pro desktop UI and Mini & Pets

Updated: 2026-11-25 (Asia/Baghdad). Package: `ui/` (Electron, React, TypeScript, GSAP). Branch `feature/desktop-ui`. Requirements: `docs/ROADMAP.md`, Tracks C and D.

## Status by stage

| Stage | Scope | State |
|---|---|---|
| 1 | Design system, application shell, navigation, live daemon connection, Overview, Activity, Settings, Arabic RTL / English LTR, light / dark / system | **Built and verified** (below) |
| 2 | Tasks, MCP servers and Memory screens through the existing local MCP API | **Built and verified** (below) |
| 2b | Conversation bridge and Computer control screens | Not built |
| 3 | Agent workspace (sessions, files, commands), Skills manager | Not built. Skills: the daemon has no skills feature yet, so that screen needs an owner decision on what a "skill" is before any UI exists |
| 4 | Animated setup wizard | Not built |
| 5 | Mini & Pets companion: floating window, drag, dock, tray, compact commands, voice | Not built. Voice also needs the owner's choice of speech engines (open item in the roadmap) |

Every screen not built (workspace, bridge, computer control, skills) is in the navigation, marked "Soon", and opens a page that says it is not built, what it is for and which real daemon tools it will call. It shows no data and has no controls.

## Rules the package keeps

- **Separate process, daemon independent.** `ui/` is its own package with its own dependencies and scripts. The daemon never imports it and no daemon file was changed for it. Closing or never starting the UI changes nothing about the daemon.
- **Real data only.** Everything shown is read from the running daemon: the read-only event feed (`/events`, its own token, version 1) and `get_capabilities` through the existing local MCP endpoint, plus the relay's public `/health`. When the daemon is not reachable the window shows dashes and the reason, never zeros or sample data. Counts are the daemon's own numbers, re-read after every task event, not arithmetic on events.
- **Narrow main process, empty renderer.** Tokens and the daemon configuration are read only by the Electron main process (`electron/daemon-link.ts`). The renderer is sandboxed with context isolation and no Node access, a content security policy with no inline script or style, navigation and new windows refused, permissions denied, and a preload that exposes exactly five functions (`getSnapshot`, `onState`, `onEvent`, `setSettings`, `request`). `request` is not a generic tool call: it accepts eight fixed requests (`shared/api.ts`: tasks list, detail and cancel; hub servers and tools; memory search and get; work list), checks the shape of each in the main process (`electron/local-api.ts`: ids must be UUIDs, server names plain, queries at most 200 characters, anything else refused without calling the daemon) and re-validates every answer before returning it. Each maps to one existing tool of the daemon's local MCP endpoint, called with the local token that only the main process reads. IPC handlers accept calls only from the app's own window.
- **Identity.** The mascot and the mark come from `H:\Projects\NASai\assets\brand`, copied unmodified into `ui/public/nasai/` by `scripts/sync-assets.mjs`, which stops the build if any file differs from the pinned SHA-256 (values from `docs/ROADMAP.md`; the mono mark had none and is reported as `fe376e3cf81f`). The copies are build output and are not committed. The NASai application is only read.
- **Motion.** GSAP, with the five original NASai sequences reproduced value for value (`src/motion/mascot.ts`: arrive 380 ms, float 5 s, breathe 1.7 s, working 1.2 s, celebrate 580 ms, with the original easing curves) on the unmodified images, plus page transitions that enter from the reading-direction edge, a navigation indicator that slides, a status pulse on each daemon event and card entrances. With reduced motion everything is still, as in NASai.
- **Character states are the roadmap table.** `src/state/mascot-state.ts` maps real daemon state to pose and animation exactly as in "Mapping to real agent states" (idle, queued, agent running, other tasks running, succeeded, failed, cancelled, recovered, halt, relay down, daemon unreachable) and is tested row by row. States with no art (listening, speaking, sleeping, paused) stay covered by existing poses, as the roadmap says.
- **Themes.** Dark uses the NASai palette unchanged (a test pins every value). NASai has no light theme: the light palette is **derived** (same hues, inverted lightness) and is **pending the owner's approval**. Both palettes are contrast-checked in `test/renderer/palette.test.ts` (WCAG 2.1 AA, 4.5:1 for every text pair the components use). Fonts are the system stack (DM Sans if installed, Segoe UI otherwise); nothing is fetched from the web.
- **Arabic and English.** One typed dictionary per language with a test that the keys and placeholders match. Direction, `lang` and the logical CSS properties flip the whole window; ids, paths and numbers stay left-to-right inside Arabic text; digits are Latin in both languages. The Arabic text is a first translation by the assistant and should be read by a native speaker before release.
- **Accessibility.** Skip link, landmarks, a named navigation with `aria-current`, native radio groups, visible focus, 36 px targets, a live status region, reduced motion, and in the narrow icon rail the labels are visually hidden, not removed.

## Stage 2 screens

- **Tasks** (`list_tasks`, `get_status`, `get_result`, `cancel_task`): the daemon's 100 most recent tasks with status, origin and time, filtered by status and text; selecting one shows its id, source, destination, engine, checksum, attempts, times, the stored error and result. The list refetches after every task event, so a task started elsewhere appears as Running and its end shows without a manual refresh. **Cancel** is the one action in the window that changes the daemon: it asks for confirmation first, then calls `cancel_task`, and reports what the daemon answered. Text produced by websites or AI engines is flagged and shown as plain text; terminal colour codes in stored errors are removed for display.
- **MCP servers** (`hub_list_servers`, `hub_list_tools`): each hosted server with its transport, connection state and the tools agents may call. Tool descriptions are loaded only when asked, one server at a time, because that call starts the server if it is not running (the screen says so).
- **Memory** (`memory_search`, `memory_get`, `work_list`): work items by status and notes by search, a note opens in full as plain text with the untrusted notice. **Scope:** the daemon partitions records by connection origin and the window is a PC-origin client, so notes and work items that ChatGPT saved through the relay are **not visible here**. The screen says so. Showing them would need a daemon change and an owner decision.

## Run it

```powershell
cd ui
npm install          # once
npm run start        # asset sync, typecheck, build, then Electron
```

The window finds the daemon through `data\config.json` of this project (override with `NAS_AGENT_CONFIG`), reads `stateDir` and `mcpHttpPort`, and follows `/events` with `ui-events.token`. Start the daemon first or let the window reconnect by itself (1 s to 15 s back-off). `npm run verify` runs lint, typecheck, tests and build; `npm run verify:app` (after a build) starts the real app against the running daemon.

## Verification, 2026-11-25 (actual results)

- `npm run verify` in `ui/` after stage 2: lint, typecheck (renderer and main), **115 of 115 tests**, build PASS. The stage 1 figures were 84 of 84 tests, build: PASS. The tests cover the SSE parser, the daemon link against a fake daemon (hello, validated and malformed events, 401, missing token, a dropped stream with reconnection, version mismatch, capabilities refresh, relay health), settings storage, the contract validators and the preload channel names, palette contrast, dictionary parity, the character-state table, and the rendered shell (navigation, Arabic RTL, theme switching, routes, honest empty and planned states, accessible names).
- `node scripts/verify-app.mjs`: **31 of 31 PASS** against the live daemon (stage 1 had 19). Stage 2 added: the Tasks list equals `list_tasks` row for row (100 of 100, same order); opening a failed task shows the error the daemon stored; a task started through the daemon CLI appears as Running by itself; **Cancel in the window, after the confirmation, made the daemon cancel it** (daemon status `cancelled`) and the list then showed Cancelled; the MCP servers and permitted-tool counts equal `hub_list_servers`; the tool descriptions for `playwright` equal `hub_list_tools` (10 of 10); a note saved through the daemon appeared in the Memory search, its text was shown as plain text with markup not interpreted, and after the daemon deleted it it was gone; the scope note is shown. Stage 1 checks: the window connects by itself; its task counts equal the daemon's own (`0, 0, 213, 65, 31` at the time); version, MCP servers, permitted application and engines match; the relay state equals the relay's own health answer; one real `verify_file` task submitted through the daemon CLI produced its start and finish events in Activity, the character took the success pose and the Succeeded counter rose by exactly one; Arabic switched the window to right-to-left with the sidebar on the right; dark and light apply; no horizontal scrolling at 1040 px; all ten routes render; no console or page errors; the renderer has no `require` or `process`; navigating the window to a web page is blocked. Screenshots in `ui/.verify/` (not committed).
- Root project, unchanged: typecheck, lint, **53 of 53 tests**.
- That check changes the daemon only through real tasks and one note: one `verify_file` task (hashes `package.json` against itself), one browser task it then cancels from the window (it waits for an element that never exists), and one note it deletes again. Starting the `playwright` server to read its tool descriptions leaves that hosted server connected.

Found and fixed during stage 2: stored errors showed raw terminal colour codes (now stripped for display); the MCP card said "Connected" twice; two of my own tests had wrong expectations. Found and fixed during stage 1: the package `main` pointed at the wrong compiled path (Electron showed an error dialog); the icon-rail labels were `display:none` (names lost for screen readers); the local port wrapped in the narrow layout; Playwright's Electron launcher hangs on an ES-module main process, so `verify-app.mjs` drives the real app over the DevTools protocol instead.

## Not verified

- The visual result was reviewed by the assistant from screenshots; no designer or native Arabic reader has reviewed it.
- Running the packaged installer (no packaging is configured yet) and behaviour after a Windows restart.
- Keyboard-only walkthrough with a real screen reader; automated checks cover names, roles and contrast only.
- Behaviour when the daemon's tokens are rotated while the window is open (it reports "refused" and retries; not exercised live).
