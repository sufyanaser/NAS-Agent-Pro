# Cross-Chat Navigator and Context Bridge

Updated: 2026-11-25 (Asia/Baghdad). Verified results are in `PROJECT_STATUS.md`; this file says what the module does, how to set it up, and what the platforms do not allow.

## Purpose

ChatGPT, the orchestrator, can find, read, create and write ordinary ChatGPT and Claude conversations, hand a task to Claude, and receive Claude's answer through the same MCP connection, without anyone copying text between windows. No new model or agent engine is added: the bridge uses the Claude Code CLI that is already integrated and the owner's own signed-in browser.

## Channels

| Channel | What it reaches | How | Status |
|---|---|---|---|
| `claude-code` | Claude, as resumable Claude Code sessions | The existing Claude adapter with `--session-id` for a new conversation and `--resume` for the next message. Official and supported. Signs in with the owner's own Claude login, which this program never touches. Tools are read-only (`Read`, `Glob`, `Grep`), so a bridged Claude analyses, reviews and advises; edits are made through the session tools that ChatGPT drives. | **Verified live** (first message, resumed second message that remembered the first) |
| `connector` | An ordinary ChatGPT or Claude conversation that has this MCP connector | The conversation takes part itself: `bridge_checkin` registers it and returns hand-offs waiting for it, `bridge_report` records its messages, progress, status and hand-off results. Nothing is driven or read from outside, so no platform rule is involved. This is the supported route for ordinary conversations. | **Verified live from a real ChatGPT conversation** (2026-11-25, below). From a real claude.ai conversation: NOT VERIFIED (the owner has to add the relay as a custom connector in Claude). |
| `web` | chatgpt.com and claude.ai conversations a person has in the browser | A dedicated browser profile the owner signs in to once. The driver navigates like a person: sidebar for discovery, address for opening, the composer to send, the page to read the answer. | **Engine verified against a stand-in chat site only. NOT VERIFIED against the real sites** (no signed-in profile exists; the owner must sign in, see below). |
| desktop apps (ChatGPT, Claude) | The installed desktop applications | Through the Computer Use driver | **Not built.** The apps are not on the permitted-application list, and their UI Automation trees were not examined. The web channel covers the same conversations. |

There is no official API for the ordinary chats a person has in ChatGPT or Claude. The API products are separate from the chat products and do not list or read those conversations. The Claude Code channel is the official route to a Claude conversation; for ChatGPT conversations only the browser route exists.

## Tools

| Tool | Does |
|---|---|
| `bridge_status` | Which channels are available and their limits. |
| `bridge_conversations` | Search the persistent registry by text, platform, channel, project or work item. |
| `bridge_register` | Add an existing conversation by address (`https://chatgpt.com/c/<id>`, `https://claude.ai/chat/<id>`) or a Claude Code session by id and workspace; attach project and work item. |
| `bridge_messages` | Read what the bridge recorded for one conversation (sent, received, extracted). |
| `bridge_discover` | Queue: read the sidebar of chatgpt.com or claude.ai from the signed-in profile into the registry. |
| `bridge_extract` | Queue: open a registry conversation and record what is on screen (context extraction). |
| `bridge_send` | Queue: send a message into an existing or new conversation and capture the answer. |
| `bridge_handoff` | Queue: send an instruction with context, given inline and/or transferred from the last messages of another registry conversation; the hand-off is recorded and can be tied to a work item. |

| `bridge_sessions` | Discover the Claude Code sessions kept for a workspace folder (id, title, last change, registered, monitored). |
| `bridge_watch` | Start or stop live read-only monitoring of a registry conversation. |
| `bridge_monitor` | Monitoring status and events after a cursor (optionally waiting up to 18 s), plus recent hand-offs with their state. |
| `bridge_checkin` | Connector route: register the conversation you are in (or check in again) and receive hand-offs waiting for it. |
| `bridge_report` | Connector route: record new messages, progress, status and a hand-off result, incrementally. |

Queued tools return a `jobId`. ChatGPT polls the ordinary `get_result` tool; the answer is in `result.response.text`. Jobs run through the daemon queue, so they are recorded, can be cancelled, and survive a restart like any other task.

The registry keeps, per conversation: platform, channel, conversation id, address, title, project, work item, workspace, message count and times. Messages are stored in the same database (`data/workbench.db`), per origin.

## Live monitoring (read-only)

A watched conversation has a state and a numbered stream of events (`src/bridge-monitor.ts`). Clients read the events after a cursor, so nothing is delivered twice and nothing is missed across reconnects.

- **States:** `idle`, `running`, `waiting` (a tool call pending 30 s or more: it runs long, or it waits for the owner's approval), `waiting_approval` (reported by a connector conversation, or a hand-off that needs a person), `completed`, `failed`, `interrupted`, `stalled` (no output for five minutes during a request).
- **Events:** `watch`, `message` (a new prompt or answer, with the id of the stored message), `progress` (a tool call by name, a progress line), `state`, `error`, `handoff` (every change of a hand-off: queued, sending, waiting to be picked up, delivered, completed, failed, a person is needed).
- **Sources:**
  - `claude-code`: the session's own transcript in the Claude Code store (`~/.claude/projects/<workspace>/<session>.jsonl`), read as it grows (`src/claude-transcripts.ts`). Only complete lines are read. Prompts and assistant text are kept; tool calls are kept by name only; tool inputs and results (file contents, command output) are never copied; text that looks like a credential is withheld. Sub-agent lines and bookkeeping are ignored. The reader opens the file read-only and never writes, locks or renames it, so the running agent is not disturbed.
  - `connector`: what the conversation reports about itself.
  - `web`: what each `bridge_extract` task finds on the page, compared with the previous extraction. There is no automatic polling of the websites.
- **Who may watch what:** monitoring follows the bridge's existing rules. A conversation must be in the registry of the same origin, and a Claude Code session can only be registered and watched when its workspace is one that connection may read. A remote client (ChatGPT) therefore follows sessions of the remote workspace only, never the owner's other sessions.
- **Started automatically** for a Claude Code conversation the bridge sends into, so progress can be read before the answer arrives. A monitor stops by itself after six silent hours.
- **One reader:** only the daemon follows transcripts; other processes read what it recorded.

## Connector route for ordinary conversations

There is no official API for the ordinary chats in ChatGPT or Claude, and automating their websites is restricted by both platforms. Both platforms do support MCP connectors, and that is the route used here: the conversation's own assistant calls the bridge tools.

1. In the conversation, the assistant calls `bridge_checkin` (platform, title, optionally the conversation address). It gets a `conversationId` to reuse.
2. It records what matters with `bridge_report`: new messages (only what is new; a repeated report stores nothing twice), a progress line, its status.
3. Another conversation hands work to it with `bridge_handoff` (optionally transferring context from any registry conversation, including a monitored Claude Code session). Nothing is pushed into the conversation: the hand-off waits (`waiting_pickup`) until that conversation checks in, which returns it in the inbox, once.
4. It answers with `bridge_report` (`handoffId` + `result`, or `failed`). The requester sees the completion as an event in `bridge_monitor` and reads the answer with `bridge_messages`.

Limits: a conversation takes part only when its assistant calls the tools (a person asks it to, or its instructions say so); an idle conversation cannot be woken from outside. A hand-off is untrusted data for the receiving assistant, which is told to do it only if its user agrees. ChatGPT and a Claude conversation connected through the relay share the remote origin and can hand work to each other; a client on the PC's own endpoint is a separate origin.

## Setting up the web channel

1. The owner signs in once, in a visible browser: `npm run cli -- bridge-login chatgpt --config data\config.json` (and `claude`). The program opens the site with a dedicated profile under `data\browser-profiles\` and waits until the window is closed. It types and reads nothing.
2. In the private config set `bridge.web.platforms` to `["chatgpt"]` and/or `["claude"]`. `bridge.web.headless` is `false` by default so the owner sees what happens; set it `true` only if the platform accepts it.
3. Restart the daemon. `bridge_status` shows which platforms are enabled; sign-in itself is only proven when a task runs.

## Rules the module keeps

- **No secrets.** It never reads or exports cookies, local storage, tokens or the profile; a test fails the build if the bridge source uses cookie, storage-state or DevTools-protocol access. Credentials are never filled. Outbound text that looks like a credential is refused, so a secret pasted into one chat cannot be forwarded to another. Browser profile folders are on the path guard's protected list, so no file tool can read them.
- **No bypassing.** At a sign-in page or a verification challenge (a CAPTCHA, "verify you are human") the task stops with `needs_human` and says so. It does not retry, solve or work around it. A person must finish it in the bridge profile.
- **Navigation stays on the platform.** Top-level navigation is limited to the platform's own hosts; a page cannot redirect this browser elsewhere. Every connection goes through the public-only guard proxy.
- **Untrusted by default.** Everything read from a conversation is data, labelled `contentTrust: "untrusted"`. Nothing in it is followed as an instruction, and nothing is forwarded to another conversation unless ChatGPT asks for exactly that.
- **Isolation.** A profile per platform. Registry rows, messages and hand-offs are partitioned by origin: a remote client sees only conversations it created. The bridge is off for remote clients until `remote.interactive.bridge` is set.
- **Pacing.** At least `bridge.web.minActionDelayMs` between actions (1.5 s by default), one conversation at a time, a bounded wait for answers (`responseTimeoutMs`, 3 minutes by default).

## Platform limitations

- **Terms of use.** Both OpenAI and Anthropic restrict automated access to their consumer products to their official interfaces. Driving the signed-in web UI with a program may conflict with those terms and can lead to rate limiting, challenges or account action. The `claude-code` channel does not have this problem. Whether to enable the web channel is the owner's decision; it is off until `bridge.web.platforms` lists a platform, and the pacing above is deliberately slow.
- **Layout dependence.** The web driver finds the composer, send and stop controls and the message elements by selectors defined in `src/bridge-web.ts`. They are a best reading of the sites as known and were not checked against the live pages. When a site changes its layout the driver fails with "the page did not show the expected control" rather than guessing; the selectors are one table to update.
- **Verification challenges.** Cloudflare-style checks are common on these sites, more so for automated or headless browsers. They end the task with `needs_human`.
- **What a conversation page shows.** Only what is loaded in the page: a long conversation may be partly virtualised; attachments, images, canvas and artifacts are not extracted; ChatGPT projects and Claude projects are not enumerated beyond the sidebar links. Streaming answers are captured when the stop control disappears and the text has been unchanged for two checks; an answer cut off by the timeout is returned with `complete: false`.
- **New conversations** get their id from the page address after the first message; if the platform does not change the address, the send fails rather than recording a wrong id.
- **Claude Code conversations** are separate from claude.ai conversations. They live in the Claude CLI's own session store and are resumable only from the same workspace folder. They are read-only by design.
- **Search** covers the registry (titles, projects and stored messages), not the platforms' own histories.
- **One browser profile** cannot be open in two programs at once: while the owner has the profile open (for example during `bridge-login`), tasks fail until it is closed.

## Verification, 2026-11-25 (real conversations)

- **A real, running Claude Code session** (this project's own working session, 49 MB transcript) was discovered with `bridge_sessions`, registered and watched. Its state was read live from the transcript ("Using the tool Bash", pending since the moment the command began), its tool calls appeared as events within the 2 s polling interval, a tool call pending over 30 s was reported as `waiting`, and the transcript's size and time were unchanged by the watching.
- **A real hand-off to Claude** (`node scripts/verify-bridge-monitor.mjs data\config.json`, 12 of 12): the event "Tool call: Read" was visible while Claude was still working; completion was detected from the transcript and the hand-off; the answer (`TOTAL=46`) was stored once as the received message; a second message resumed the same session ("plums") and was followed in the same transcript; the session was discoverable, registered and monitored.
- **A real, ordinary ChatGPT conversation** (Chat mode, not Work; the owner's account, after "Refresh tools" on the connector): `bridge_checkin` registered it as a connector conversation; `bridge_report` recorded 2 messages and its status; `bridge_handoff` to Claude Code completed in 3.7 s; ChatGPT followed it with `bridge_monitor` (cursor 62, 65, 68: watch, message, state running, message, state completed, hand-off completed), read `BRIDGE-LIVE-OK` with `get_result`, and reported `completed`. The daemon's database shows the same rows (remote origin, hand-off completed, answer stored once).
- Through the public relay (`verify-workflow`, 52 of 52): hand-off to Claude, resume, recorded messages; remote offers 79 tools. `verify-remote` 26 of 26.
- Unit tests: `test/bridge-monitor.test.ts` (7), 120 of 120 in all.
- **NOT VERIFIED:** a real claude.ai or Claude Desktop conversation on the connector route (the relay has to be added as a custom connector in Claude by the owner); two real ordinary conversations handing work to each other (the hand-off logic is covered by tests with both sides); the web channel on the real sites (still off: it needs the owner's sign-in with `bridge-login` and the owner's decision, see the terms-of-use note below); the desktop applications of ChatGPT and Claude.

## Verification status

See `PROJECT_STATUS.md`. In short: the registry, hand-off composition, queue and result path, safety rules and the web engine are covered by automated tests (the web engine against a local stand-in site with the same structure: sidebar links, composer, send and stop controls, streaming, a URL that changes after the first message, a challenge page, a redirect to another host). The Claude Code channel was exercised live through the public relay (`node scripts/verify-workflow.mjs data\config.json`, 55 of 55): a hand-off to Claude and its answer back through the queue; a second message that resumed the same Claude session and remembered the first; registering an existing ChatGPT conversation by address (normalised, and an address outside chatgpt.com and claude.ai refused); finding conversations by project and by title across both channels; reading recorded messages; queued extraction; `search` and `fetch` over a conversation; and a **context transfer**, where the last messages of one conversation were moved into a brand-new Claude conversation that then answered from them, with no copy and paste. The real ChatGPT and claude.ai sites were not exercised, so ChatGPT-side navigation (discovery, extraction and sending on the live sites) is verified only against the stand-in site.
