# NAS Agent Pro — roadmap

Updated: 2026-11-24 (Asia/Baghdad). Current state lives in `PROJECT_STATUS.md`; this file holds what is planned and in which order.

## Direction (owner, 2026-11-24, replaces the earlier "independent engine" goal)

ChatGPT is the primary intelligence and orchestration engine. NAS Agent Pro is its local execution platform. The roadmap therefore builds hands, eyes and memory for ChatGPT, not another brain.

- Cancelled: the Qwen/Ollama model download, Goose, OpenHands, ACP, any further model or agent engine.
- Frozen as they are: Claude, Codex and OpenCode integrations.
- Kept as an option only: one local provider (`bonsai-local`) that reuses the model and llama-server binary OpenClaw installed. Never the default.
- UFO and Cua: computer-control technology only.

## Order of work

1. **Track A — execution platform for ChatGPT** (in progress). Status of each step, 2026-11-24:
   1. A real ChatGPT conversation drives a task through the relay. **Open.** The owner connects the connector (`https://nas-agent-relay.sufianaser.workers.dev/mcp`, approve the code on the PC); then verify which tools the plan lets ChatGPT call. **Readiness verified with scripts** (`scripts/verify-chatgpt-readiness.mjs`, 29 of 29; guide in `docs/CHATGPT-CONNECTOR.md`). The relay offers 54 tools, every one annotated, plus the read-only `search`/`fetch` pair; whether a plan limits that number or allows only read and fetch connectors is untested.
   2. Session tools. **Built and verified live through the relay** (files, patch, commands with polling, verification, checkpoints, rollback). Behind `remote.interactive`, off by default; the PC always has them. Decision pending for the owner: remote commands run project scripts (code execution as the Windows user), see `docs/INTERACTIVE-TOOLS.md`.
   3. Git as a job kind and as a tool. **Built and verified live** (`git_task`, `git`). No push without the owner; no network operation exists.
   4. Task memory. **Built and verified live** (notes, work items, `work_resume`).
   5. Computer use. **Screenshots return to ChatGPT as images; interactive desktop tools built and verified live on Notepad.** Still open: more permitted applications chosen by the owner; UFO or Cua behind `ComputerDriver` only if the native driver proves insufficient.
   6. Unified path guard. **Built and verified live** for jobs, harness, sessions and hosted MCP tools.
   7. Cross-chat navigator and context bridge. **Built.** Claude Code channel verified live; web channel verified against a stand-in site only. Navigation, registry search, extraction and context transfer into a new Claude conversation verified live on the Claude Code channel. Open: the owner's one-time sign-in and a check against the real chatgpt.com and claude.ai (`docs/BRIDGE.md`); a channel for the desktop apps.
   8. OAuth reliability. **Fix deployed and verified live** (Worker version `448f39d3-e233-4df3-9e7e-5fcef7adb568`, rollback target `c8a167a6-6edf-4bcc-965a-0831ee7240e3`): OAuth records moved from KV to the Durable Object; grant listing and revocation are exact immediately (4 of 4 revoked, 0 left; the old Worker left 5 of 21). The earlier 1-in-7 failure never recurred and remains unexplained. Details: `docs/OAUTH-INVESTIGATION.md` sections 9 and 10.
   9. Recovery and verification: reboot check, hub health checks, one chained task across hub, browser and computer use. **Open.**
2. **Track B — open-source evolution** (audit done 2026-11-24, see `docs/OSS-AUDIT.md`). Narrowed by the direction above: only execution-side components remain candidates.
3. **Track C — desktop UI** and **Track D — Mini & Pets** (documented now, built later).

Tracks C and D start only after the core is stable. "Stable" means: the event interface in this file exists and is tested, a real ChatGPT conversation has driven a task through the relay, reboot recovery of the scheduled task is verified, and typecheck, lint, build and tests pass on `develop`. UI work must not change daemon behaviour or block core tasks.

## Release map (owner, 2026-12-11)

| Version | Scope |
|---|---|
| `v0.4.2` | Stability: device permissions and first-run wizard, desktop control, native approval window, emergency stop, ChatGPT plugin identity, signed updates, website. |
| `v0.5.0` | Smart Permissions & Approval Center (below). An architectural change to the approval system, so it ships separately and only after `v0.4.2` is stable. |
| `v0.5.x` | Fixes and refinements. |

## Track E — Smart Permissions & Approval Center (target `v0.5.0`, not started; owner brief of 2026-12-11)

Goal: fewer needless approval prompts without weakening local control. Not a switch that removes approvals or protections. A PowerShell call that only reads reference files must not raise the same prompt as one that changes the system, so risk is classified from the operation itself (arguments, target paths, scope), never from the tool name alone.

Approval modes: **Strict** (ask for everything that needs authorization), **Trusted Workspace** (low-risk operations inside approved folders run automatically), **Smart Approval** (recommended default: safe operations run, sensitive ones ask), **Session Trust** (named operations trusted for one approved work session).

Work items:
1. **Permission Center screen**: effective permissions as the engine enforces them (not form settings) for file read, write inside approved folders, projects, Git, terminal, applications, desktop control, and each connected MCP client.
2. **Smart Approval engine**: classifies by nature, scope and risk. Always explicit: sensitive operations, permission changes, secret access, system-affecting changes.
3. **Approval window**: Allow Once, Deny, Remember Decision, Allow for This Session, Manage Permissions, each only where it fits the operation. Remembered decisions are narrowly scoped, listed in the app, and revocable.
4. **Trust management** by device, user, MCP client, project, folder, operation type and duration. Trust never moves between devices; a remote client cannot grant itself more.
5. **Safety and audit** unchanged: Emergency Stop, immediate revocation, activity log, sensitive-path protection, device isolation, deny on timeout. Every automatic execution is logged with the reason and the policy that allowed it.

Acceptance: fewer needless prompts; repeated safe operations run without interruption; approved permissions apply at once; trust can be revoked; sensitive operations never run without the required approval; engine, UI and integration tests pass; no regression in the approval window or the emergency stop. Ships under `RELEASE_POLICY.md` as its own SemVer release.

## Track B — open-source evolution (owner brief of 2026-11-24)

Original goal (superseded on 2026-11-24 by the direction at the top of this file): an independent agent platform that can stand in for Codex and Claude Code. What remains valid: reuse proven open-source parts for execution capabilities instead of rewriting them. Status after the direction change — Goose, OpenHands: cancelled. Cline, Eigent, Hermes Agent, AionUi, Agent TARS, Agent S, Open Interpreter: not pursued as engines; ideas only. OpenCode: integrated, frozen. Playwright MCP: integrated. UFO, Cua: computer control only. OpenClaw: its installed llama-server and model are reused for the optional local provider; OpenClaw itself is not modified.

Projects to audit, with the capability the owner wants from each:

| Project | Capability of interest |
|---|---|
| OpenClaw | always-on service, sessions, tasks, channels |
| Hermes Agent | persistent memory, skills, learning from past runs |
| AionUi | agent, model and MCP management, desktop UI |
| Goose | autonomous execution, tools, ACP, recipes |
| Eigent | task distribution, multi-agent coordination, parallel runs |
| OpenCode | independent coding engine, context and session handling |
| OpenHands | software-engineering task execution |
| Cline | development tools, code editing |
| Microsoft UFO | Windows application control, UI Automation |
| Cua Driver | desktop and application control |
| Agent TARS | vision, screen analysis, multimodal control |
| Agent S | planning, visual verification |
| Open Interpreter | local execution, system interaction |
| Playwright MCP | browser control |

Required outcome of the audit: for each project, current release, licence, what it actually does today, and one decision — `REUSE`, `ADAPT`, `REIMPLEMENT` or `SKIP` — followed by an updated architecture and phased implementation. The first pass is in `docs/OSS-AUDIT.md`: releases, licences and decisions are recorded; capabilities are not yet verified against source code, and every `REUSE` needs its spike.

Constraints from the brief: keep everything that works now; take a component, not a whole project, when one component is what is needed; check licence, compatibility and security before merging; one adapter interface per capability, no duplicate engines; keep ChatGPT, Claude, Codex and Desktop Commander integration; MCP (ACP and an engine of our own for local and cloud models were part of the brief and are cancelled); skills, plugins, memory, context, tasks, recovery, verification and multi-agent coordination; wide read/write inside the authorised workspace without repeated prompts, with credentials and sensitive operations protected; no raw system tools on the internet; phased work with real tests; no commit on failed checks; no push without approval.

Resolved on 2026-11-24 by the owner's instruction: local terminal capability is provided through an enforceable policy. Only programs named in `commands` run, without a shell, inside a permitted workspace, never for remote clients; an interpreter must be marked `"shell": true` by the owner and is still refused to the coding harness.

## Track C — desktop UI (stage 1 built 2026-11-25, see `docs/DESKTOP-UI.md`)

Started on the owner's instruction of 2026-11-25 although the stability gate above (reboot recovery verified) is still open; the UI changes nothing in the daemon. Built: design system, shell, navigation, live connection, Overview, Activity, Settings, RTL and LTR, three themes. Not built: the other screens, wizard, companion, voice.

Requirements, as given by the owner:

- Animated installation and configuration wizard.
- Floating Nasai desktop companion.
- Compact command and voice interface.
- Full agent workspace.
- Control center for MCP servers, models, workers, skills, tasks and settings.
- Character animations driven by real agent events.
- Light and dark themes.
- Electron, React and TypeScript.
- GSAP for interface and character motion that carries meaning.
- Inspiration: the OpenClaw setup flow and ChatGPT Mini & Pets. Inspiration only; no assets or layouts are copied from them.

Identity rules:

- The Nasai character and the existing visual assets are the official product identity. Original colours and proportions are kept.
- Inspect the existing asset package before making anything new. Reuse every suitable existing animation and resource.
- New assets are made only for a documented gap, and only after the owner approves the gap list.

Architecture rules:

- The UI is a separate package (planned: `ui/`) and a separate process. The daemon never imports UI code and runs without it.
- The two talk through one typed, authenticated event interface (next section). The UI gets no direct access to the ledger file, the policy, or tokens other than its own.
- The UI/UX Guardian skill named in `AGENTS.md` applies when implementation starts: RTL and LTR, keyboard access, contrast, reduced motion.

### Event interface (to design in Track A before any UI code)

Shape of the interface. Built so far is listed at the end of this section.

- Transport: loopback only, on the daemon, with its own bearer token in the state directory. Never routed through the relay.
- Direction: daemon to UI for events; UI to daemon for commands through the existing job API (submit, cancel, halt, resume, approve), so the policy stays the single gate.
- Types: one shared TypeScript module with runtime-validated schemas, versioned, imported by both sides.
- Events the character and the workspace need: daemon started and stopping; task submitted, started, requeued, recovered, succeeded, failed, cancelled; phase within a task (planning, acting, verifying); halt switch changed; relay connected and disconnected; authorization code waiting for approval; retry limit reached; engine availability.
- Built so far: `src/events.ts`, a typed feed (version 1) with daemon, task, halt and relay events, served as server-sent events on loopback `/events` with its own read-only token. Not built: phase events inside a task, authorization-waiting and engine-availability events.

### Decisions (owner, 2026-11-24)

- The desktop UI is a separate package inside this repository (`ui/`). The existing NASai application at `H:\Projects\NASai` is not modified.
- Mini & Pets reuses the original NASai assets, animations and identity.
- Voice: local and cloud providers, Arabic and English, push-to-talk, wake word optional.
- The daemon stays independent of the UI. The core is finished before UI work starts.

### Still open

1. Which speech engines: no local or cloud provider has been chosen or tested for Arabic.
2. Theme tokens. Light and dark palettes are to be taken from the existing NASai styles, not invented. The extraction has not been done.

## Track D — Mini & Pets (built 2026-11-25 except voice input; see `docs/DESKTOP-UI.md`)

The floating companion, drag, docking, tray mode, compact commands and live status are built and verified; spoken status uses installed Windows voices. Voice input is open until the owner chooses speech engines. The original requirements follow.

A floating desktop companion with text commands, voice interaction and task status, using the official NASai pet assets.

Rules:

- The existing NASai assets are the single source of truth for the Mini & Pets identity.
- Reuse the original icons, sprites, frames, transparency, colours and proportions. Keep existing animation sequences and timing.
- Do not redesign, regenerate, redraw or replace the character. Do not modify the original files: they are copied as-is at build time and their hashes are checked against the table below.
- GSAP is for interface transitions and supplementary motion (position, scale, rotation, opacity) on the unmodified images.
- Missing animations are documented and covered by an existing state until the owner supplies or approves new art.

### Asset inventory (inspected 2026-11-24, read-only)

Source: `H:\Projects\NASai\assets\assets.zip` (10,291,926 bytes, 13 entries) and the same files unpacked beside it in `H:\Projects\NASai\assets\`. The folder also holds `NASai.ico` (372,526 bytes), which is not in the archive. Sizes and pixel formats were read from the archive; the images themselves have not been looked at for this document, so every description of what a file shows is taken from its name and from how the NASai app uses it.

| File | Size | Format | SHA-256 (first 12) | Use |
|---|---|---|---|---|
| `brand/nasai-mascot.png` | 1254×1254 | 32-bit, alpha | `a1d23d159ea7` | base pose |
| `brand/nasai-thinking.png` | 1254×1254 | 32-bit, alpha | `caf37506c9f5` | state pose |
| `brand/nasai-working.png` | 1254×1254 | 32-bit, alpha | `b581f44570de` | state pose |
| `brand/nasai-success.png` | 1254×1254 | 32-bit, alpha | `a2206e88db2a` | state pose |
| `brand/nasai-attention.png` | 1254×1254 | 32-bit, alpha | `d3dce3ef5142` | state pose |
| `brand/nasai-app-icon.png` | 1024×1024 | 32-bit, alpha | `85d406b68606` | application icon |
| `brand/nasai-mark-mono.svg` | 64×64 viewBox | vector, `currentColor` | — | one-colour mark for tray and small sizes |
| `brand/AI Assistant Mascot Icon Grid.png` | 1448×1086 | 24-bit, no alpha | `7fa9a5f4aece` | reference sheet, not a sprite |
| `brand/Icon Set.png` | 1448×1086 | 24-bit, no alpha | `e304550bf5b0` | reference sheet, not a sprite |
| `exec-c589e0ac-….png` | 1205×1305 | 32-bit, alpha | `4995f4e18782` | purpose unknown |
| `exec-6a4b7b0e-….png` | 2170×725 | 24-bit, no alpha | `b69781bb82e4` | purpose unknown |
| `exec-b63ee8f1-….png` | 2172×724 | 24-bit, no alpha | `f8cc352e0008` | purpose unknown |

What the package does not contain: no frame sequences, no sprite sheets with transparency, no Lottie or Rive files, no audio. The character has five still poses. All motion that exists today is CSS in the NASai app.

### Existing animations and timing (from `H:\Projects\NASai\src\styles.css`)

These are the sequences to preserve. They transform the still image; they do not redraw it.

| Name | Motion | Timing |
|---|---|---|
| `reaction-arrive` | opacity 0 to 1, scale 0.88 to 1, rise 8px | 380ms, `cubic-bezier(0.2, 0.8, 0.2, 1)`, once on pose change |
| `mascot-float` | drift 2px to −7px, tilt ±0.6° | 5s, ease-in-out, infinite, starts after 380ms |
| `mascot-breathe` | scale 0.985 to 1.02, ±2px | 1.7s, ease-in-out, infinite |
| `mascot-working` | drift 1px to −3px, tilt ±0.5° | 1.2s, ease-in-out, infinite |
| `mascot-celebrate` | scale 0.86 to 1.07, tilt −3° to 1°, fade in | 580ms, `cubic-bezier(0.2, 0.9, 0.2, 1)`, once |
| reduced motion | all character animation off | `prefers-reduced-motion: reduce` |

Existing pose mapping in the NASai app: idle uses the base pose, thinking and verifying use the thinking pose, working uses the working pose, success and attention use their own poses.

### Mapping to real agent states

| Agent state (daemon) | Pose | Animation |
|---|---|---|
| Idle, queue empty | mascot | `mascot-float` |
| Task queued or just submitted | mascot | `reaction-arrive`, then `mascot-float` |
| `agent_task` running, or planning phase | thinking | `mascot-breathe` |
| `copy_file`, `verify_file`, `browser_task` running | working | `mascot-working` |
| Verifying a result | thinking | `mascot-breathe` |
| Task succeeded | success | `mascot-celebrate`, then back to idle |
| Task failed, retry limit reached | attention | `reaction-arrive`, status text shown |
| Authorization code waiting for approval | attention | `reaction-arrive`, status text shown |
| Halt switch on | attention | static |
| Relay disconnected or daemon unreachable | attention | static |
| Task requeued or recovered | working | `reaction-arrive` |
| Task cancelled | mascot | `reaction-arrive` |

### Missing animations (documented, not created)

No art exists for these. Until the owner supplies or approves it, the state in the right column is used.

| Wanted state | Covered by |
|---|---|
| Listening (voice input open) | thinking pose, `mascot-breathe` |
| Speaking (voice output) | working pose, `mascot-working` |
| Sleeping or offline | attention pose, static |
| Paused (halt) distinct from error | attention pose, static |
| Error distinct from "needs you" | attention pose |
| Cancelled | base pose |
| Being dragged, dropped, docked | base pose, GSAP position only |
| Installation wizard steps | base, working and success poses in sequence |
| Blink, look-around, idle variety | `mascot-float` only |

Open items before implementation: look at the three `exec-*.png` files and the two reference sheets and record what they are; confirm that the unpacked folder and the archive stay identical; decide whether the 24-bit sheets are sources for future cut-outs, which would be new assets and need approval.
