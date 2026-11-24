# Open-source comparative audit

Date: 2026-11-24. Scope: the fourteen projects named in `docs/ROADMAP.md`.

How far this audit goes: licence, default language, latest release, last push and archive state were read from the GitHub API on the date above. The capability column combines each repository's own description with general knowledge of the project; **no source code of these projects was read or run for this audit**, so capability statements are NOT VERIFIED against code. A decision marked "spike" needs that inspection before any dependency is added.

Decision words: `REUSE` (run or import it as is, behind an adapter), `ADAPT` (take the design, write our own), `REIMPLEMENT` (same capability, our code, no shared design), `SKIP`.

| Project (current repository) | Licence | Lang. | Latest release | Decision | What NAS Agent Pro takes |
|---|---|---|---|---|---|
| OpenClaw (`openclaw/openclaw`) | MIT | TypeScript | v2026.11.8, 2026-11-24 | ADAPT | Gateway and channel model for always-on service and sessions. Our daemon, ledger and relay already cover the service part; channels beyond MCP are a later adapter. No code import. |
| Hermes Agent (`NousResearch/hermes-agent`) | MIT | Python | v0.23.4, 2026-11-24 | ADAPT | Skills as files and memory that grows from finished tasks. Python runtime does not fit the Node daemon; the skill and memory format is the reusable part. |
| AionUi (`iOfficeAI/AionUi`) | Apache-2.0 | TypeScript | v2.2.2, 2026-09-09 | ADAPT (UI track) | Reference for managing several CLI agents, models and MCP servers from one Electron app. Relevant only when the desktop UI starts. Not a core dependency. |
| Goose (`aaif-goose/goose`, was `block/goose`) | Apache-2.0 | Rust | v1.60.2, 2026-11-20 | REUSE as engine, spike | Run as an external engine through ACP beside Codex and Claude. Recipes inform our task templates. Needs a spike on its ACP surface on Windows. |
| Eigent (`eigent-ai/eigent`) | Apache-2.0 | TypeScript | v1.0.8, 2026-11-17 | ADAPT | Task decomposition and parallel worker coordination as a design for our orchestrator. A full desktop product; nothing to import. |
| OpenCode (`anomalyco/opencode`, was `sst/opencode`) | MIT | TypeScript | v1.19.6, 2026-11-17 | REUSE as engine | Best fit as a second coding engine: same language family, permissive licence, headless mode. Goes behind the same adapter as Codex and Claude. The native harness stays the default so no outside agent is mandatory. |
| OpenHands (`OpenHands/OpenHands`) | MIT | TypeScript | v1.45.0, 2026-11-24 | REUSE optional, spike | Heavier software-engineering runs in its own sandbox. Optional engine adapter; not installed by default because of its runtime weight. |
| Cline (`cline/cline`) | Apache-2.0 | TypeScript | v4.1.27, 2026-11-21 | ADAPT | Edit strategy (exact-match replace with diff feedback, read-before-edit) is already mirrored in the native harness. Its SDK is a candidate engine adapter later. |
| Microsoft UFO (`microsoft/UFO`) | MIT | Python | v3.0.10, 2026-09-22 | REUSE as sidecar, spike | Windows UI Automation control. Strongest candidate for structured (non-pixel) control of Windows applications, run as a separate Python process behind the computer-use adapter. |
| Cua (`trycua/cua`) | MIT | Rust | cua-spaces-v0.41.9, 2026-11-24 | REUSE driver, spike | Desktop driver for screenshot, mouse and keyboard. Candidate for the pixel path of computer use; Windows host support must be confirmed. |
| Agent TARS (`bytedance/UI-TARS-desktop`) | Apache-2.0 | TypeScript | v0.3.1, 2026-10-08 | SKIP as dependency | **Repository is archived** (last push 2026-10-09). No dependency on an unmaintained stack; its vision-action loop remains a reference. |
| Agent S (`simular-ai/Agent-S`) | Apache-2.0 | Python | v0.3.2, 2025-12-16 | ADAPT | Plan, act, visually verify loop for computer use. Last release is almost a year old; take the loop design, not the code. |
| Open Interpreter (`openinterpreter/openinterpreter`) | Apache-2.0 | Rust | rust-v0.0.61, 2026-11-11 | SKIP for execution | Now describes itself as a coding agent for open models. Free-form local code execution conflicts with our rule that only configured programs run; the policy-bound command runner covers the need. Possible engine adapter later. |
| Playwright MCP (`microsoft/playwright-mcp`) | Apache-2.0 | TypeScript | v0.0.86, 2026-11-18 | REUSE through the hub | Host it as a downstream MCP server for interactive, multi-step browsing on local connections. Our own `browser_task` stays for bounded, guarded, remote-safe runs. Must be started with our guard proxy as its proxy. |

Licences: all fourteen are MIT or Apache-2.0, so reuse is permitted with attribution and, for Apache-2.0, the notice and patent terms. Nothing has been copied from any of them into this repository.

## What was built now instead of imported

- **Native coding harness** (`src/harness.ts`, `src/model.ts`): our own loop, so no outside agent is required. Design points shared with OpenCode, Cline and OpenHands: plan tool, read-before-edit, exact-match edits, tool errors fed back to the model, verification commands deciding acceptance, rollback on failure.
- **Policy-bound command runner** (`src/terminal.ts`): the answer to "advanced local terminal" without an open shell.
- **MCP hub as host, client and server** (`src/mcp-hub.ts`, hub tools in `src/mcp-server.ts`): the integration point for Playwright MCP, Desktop Commander and any future MCP server.
- **Typed event feed** (`src/events.ts`): the seam for the desktop UI and for computer-use adapters.

## Adapter seams (one interface per capability)

| Capability | Interface today | Planned adapters |
|---|---|---|
| Coding engine | `agent_task` (read-only Codex, Claude), `code_task` (native harness) | OpenCode, Goose through ACP, OpenHands, Cline SDK |
| Model | `ModelClient` over OpenAI-compatible chat completions | any local or cloud endpoint that speaks it |
| Tools | MCP hub | Playwright MCP, Desktop Commander, others |
| Browser | `browser_task` with guard proxy | Playwright MCP through the hub for interactive sessions |
| Computer use | not built; events and job model are ready | UFO sidecar (UI Automation), Cua driver (pixels), model-side planning after Agent S |
| Protocols | MCP as server, client and host | ACP server so editors can drive the daemon; ACP client for Goose |

## Order of the next spikes

1. OpenCode headless adapter (smallest step to a second full coding engine).
2. Playwright MCP through the hub with the guard proxy.
3. UFO sidecar on this PC: licence notice, install size, what it can drive without elevation.
4. Goose ACP on Windows.
5. Cua driver on a Windows host.

## Integration results (2026-11-24, later the same day)

| Item | Result |
|---|---|
| OpenCode as engine | Generic `engines` adapter built and tested. Live with OpenCode 2.3.2 and a real model (`anthropic/claude-haiku-4-5` through OpenCode's own stored sign-in): the file edit was correct, PASS. Its shell tool was not closed by `OPENCODE_CONFIG_CONTENT`, FAIL; a second attempt with `--standalone` and a project `opencode.json` hung and was stopped, inconclusive. Not enabled in the live config. |
| Playwright MCP | Integrated through the hub behind the shared guard proxy. Live: public page loads, loopback and a private address return the proxy's 403. PASS. |
| Desktop Commander | Hosted through the hub from the owner's build at `G:\PROJECTS\10- DC`, file tools only. Live listing call PASS; process tool refused PASS. |
| Microsoft UFO | Evaluated on paper only: MIT, Python, v3.0.10. Not installed, not run. It needs a Python environment, a vision-capable model and control of the live desktop; none was set up. NOT DONE. |
| Cua | Evaluated on paper only: MIT, Rust, driver releases current. Windows host support not confirmed. Not installed, not run. NOT DONE. |
| Goose | Not installed on this PC. Fits the `engines` entry shape through `goose run`; its ACP mode needs an ACP client that does not exist here yet. PREPARED, NOT VERIFIED. |
| OpenHands | Not installed. Docker is present, which its sandbox needs. Fits the `engines` entry shape through its headless CLI. PREPARED, NOT VERIFIED. |
| ACP | OpenCode offers `opencode acp`. No ACP client or server exists in this repository. NOT DONE. |

## Second round (2026-11-24, evening)

| Item | Result |
|---|---|
| OpenCode containment | Resolved with OpenCode's own supported mechanism: `opencode.json` `permissions` rules (2.x schema), delivered by the engine entry's `containment` file. Live through the daemon with a real model: edit PASS, shell refused PASS. Enabled in the live config. |
| Cua | Installed in an isolated virtual environment at `G:\PROJECTS\NAS Agent Pro\lab\cua-venv`: `cua-computer` 0.5.19, `cua-agent` 0.9.1, `cua-core` 0.3.2. Import works. Its `Computer` class is built around a managed machine (`os_type`, `image`, `provider_type`, `use_host_computer_server`): it drives a VM or a host through a separate computer server, and its agent package pulls in LiteLLM. Not run against the desktop. Verdict: suitable as a sandboxed driver behind `ComputerDriver` later; too heavy for controlling the owner's live desktop, which the native driver already does. |
| Microsoft UFO | Shallow clone at `G:\PROJECTS\NAS Agent Pro\lab\UFO` (69 MB, 48 pinned requirements including `pywinauto`, `uiautomation`, `pyautogui`, `langchain`, `faiss-cpu`, `sentence-transformers`, `openai`). Dependencies not installed and UFO not run: it needs a configured vision-capable model, which this PC does not have. Verdict: its value is the planning agent on top of UI Automation; the control layer itself overlaps with the native driver. Revisit once a vision model is available. |
| Unified computer-use adapter | Built natively: `ComputerDriver` interface with a Windows driver using UI Automation, window capture and input events. Live on a Notepad window opened by the check: control tree PASS (63 elements), click and window screenshot PASS, click outside the window refused PASS, other application refused PASS, typed text read back FAIL (the text control was not found for reading). |
| Goose, OpenHands | Neither is installed. The generic engine entry, containment file, detection and `auto` routing apply to them unchanged. No ACP client was written, so Goose's ACP mode is not reachable. NOT DONE beyond the shared adapter. |
