# NAS Agent Pro desktop UI and Mini & Pets

Updated: 2026-11-25 (Asia/Baghdad). Package: `ui/` (Electron, React, TypeScript, GSAP). Branch `feature/desktop-ui`. Requirements: `docs/ROADMAP.md`, Tracks C and D.

## Status by stage

| Stage | Scope | State |
|---|---|---|
| 1 | Design system, application shell, navigation, live daemon connection, Overview, Activity, Settings, Arabic RTL / English LTR, light / dark / system | **Built and verified** (below) |
| 2 | Tasks, MCP servers, Memory, Conversation bridge, Computer control screens through the existing local MCP API | Not built |
| 3 | Agent workspace (sessions, files, commands), Skills manager | Not built. Skills: the daemon has no skills feature yet, so that screen needs an owner decision on what a "skill" is before any UI exists |
| 4 | Animated setup wizard | Not built |
| 5 | Mini & Pets companion: floating window, drag, dock, tray, compact commands, voice | Not built. Voice also needs the owner's choice of speech engines (open item in the roadmap) |

Every screen not built is in the navigation, marked "Soon", and opens a page that says it is not built, what it is for and which real daemon tools it will call. It shows no data and has no controls.

## Rules the package keeps

- **Separate process, daemon independent.** `ui/` is its own package with its own dependencies and scripts. The daemon never imports it and no daemon file was changed for it. Closing or never starting the UI changes nothing about the daemon.
- **Real data only.** Everything shown is read from the running daemon: the read-only event feed (`/events`, its own token, version 1) and `get_capabilities` through the existing local MCP endpoint, plus the relay's public `/health`. When the daemon is not reachable the window shows dashes and the reason, never zeros or sample data. Counts are the daemon's own numbers, re-read after every task event, not arithmetic on events.
- **Narrow main process, empty renderer.** Tokens and the daemon configuration are read only by the Electron main process (`electron/daemon-link.ts`). The renderer is sandboxed with context isolation and no Node access, a content security policy with no inline script or style, navigation and new windows refused, permissions denied, and a preload that exposes exactly four functions (`getSnapshot`, `onState`, `onEvent`, `setSettings`). IPC handlers accept calls only from the app's own window.
- **Identity.** The mascot and the mark come from `H:\Projects\NASai\assets\brand`, copied unmodified into `ui/public/nasai/` by `scripts/sync-assets.mjs`, which stops the build if any file differs from the pinned SHA-256 (values from `docs/ROADMAP.md`; the mono mark had none and is reported as `fe376e3cf81f`). The copies are build output and are not committed. The NASai application is only read.
- **Motion.** GSAP, with the five original NASai sequences reproduced value for value (`src/motion/mascot.ts`: arrive 380 ms, float 5 s, breathe 1.7 s, working 1.2 s, celebrate 580 ms, with the original easing curves) on the unmodified images, plus page transitions that enter from the reading-direction edge, a navigation indicator that slides, a status pulse on each daemon event and card entrances. With reduced motion everything is still, as in NASai.
- **Character states are the roadmap table.** `src/state/mascot-state.ts` maps real daemon state to pose and animation exactly as in "Mapping to real agent states" (idle, queued, agent running, other tasks running, succeeded, failed, cancelled, recovered, halt, relay down, daemon unreachable) and is tested row by row. States with no art (listening, speaking, sleeping, paused) stay covered by existing poses, as the roadmap says.
- **Themes.** Dark uses the NASai palette unchanged (a test pins every value). NASai has no light theme: the light palette is **derived** (same hues, inverted lightness) and is **pending the owner's approval**. Both palettes are contrast-checked in `test/renderer/palette.test.ts` (WCAG 2.1 AA, 4.5:1 for every text pair the components use). Fonts are the system stack (DM Sans if installed, Segoe UI otherwise); nothing is fetched from the web.
- **Arabic and English.** One typed dictionary per language with a test that the keys and placeholders match. Direction, `lang` and the logical CSS properties flip the whole window; ids, paths and numbers stay left-to-right inside Arabic text; digits are Latin in both languages. The Arabic text is a first translation by the assistant and should be read by a native speaker before release.
- **Accessibility.** Skip link, landmarks, a named navigation with `aria-current`, native radio groups, visible focus, 36 px targets, a live status region, reduced motion, and in the narrow icon rail the labels are visually hidden, not removed.

## Run it

```powershell
cd ui
npm install          # once
npm run start        # asset sync, typecheck, build, then Electron
```

The window finds the daemon through `data\config.json` of this project (override with `NAS_AGENT_CONFIG`), reads `stateDir` and `mcpHttpPort`, and follows `/events` with `ui-events.token`. Start the daemon first or let the window reconnect by itself (1 s to 15 s back-off). `npm run verify` runs lint, typecheck, tests and build; `npm run verify:app` (after a build) starts the real app against the running daemon.

## Verification, 2026-11-25 (actual results)

- `npm run verify` in `ui/`: lint, typecheck (renderer and main), **84 of 84 tests**, build: PASS. The tests cover the SSE parser, the daemon link against a fake daemon (hello, validated and malformed events, 401, missing token, a dropped stream with reconnection, version mismatch, capabilities refresh, relay health), settings storage, the contract validators and the preload channel names, palette contrast, dictionary parity, the character-state table, and the rendered shell (navigation, Arabic RTL, theme switching, routes, honest empty and planned states, accessible names).
- `node scripts/verify-app.mjs`: **19 of 19 PASS** against the live daemon: the window connects by itself; its task counts equal the daemon's own (`0, 0, 213, 65, 31` at the time); version, MCP servers, permitted application and engines match; the relay state equals the relay's own health answer; one real `verify_file` task submitted through the daemon CLI produced its start and finish events in Activity, the character took the success pose and the Succeeded counter rose by exactly one; Arabic switched the window to right-to-left with the sidebar on the right; dark and light apply; no horizontal scrolling at 1040 px; all ten routes render; no console or page errors; the renderer has no `require` or `process`; navigating the window to a web page is blocked. Screenshots in `ui/.verify/` (not committed).
- Root project, unchanged: typecheck, lint, **53 of 53 tests**.
- That check adds one successful `verify_file` task to the daemon's ledger each run (it hashes `package.json` against itself).

Found and fixed during the work: the package `main` pointed at the wrong compiled path (Electron showed an error dialog); the icon-rail labels were `display:none` (names lost for screen readers); the local port wrapped in the narrow layout; Playwright's Electron launcher hangs on an ES-module main process, so `verify-app.mjs` drives the real app over the DevTools protocol instead.

## Not verified

- The visual result was reviewed by the assistant from screenshots; no designer or native Arabic reader has reviewed it.
- Running the packaged installer (no packaging is configured yet) and behaviour after a Windows restart.
- Keyboard-only walkthrough with a real screen reader; automated checks cover names, roles and contrast only.
- Behaviour when the daemon's tokens are rotated while the window is open (it reports "refused" and retries; not exercised live).
