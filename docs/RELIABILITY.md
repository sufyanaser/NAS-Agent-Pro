# Reliability and fault tolerance

Branch `feature/reliability-fault-tolerance` (from `54c5749`). Goal: one failing tool, a hung UI Automation call, a crashed worker, a dropped relay or an HTTP timeout must not end the user's whole task, and nothing may be replayed blindly.

## Architecture map (request path)

```
ChatGPT -> Cloudflare relay (DO, waits 25 s then 504)
        -> relay-client.ts (one outbound WebSocket, rpcTimeoutMs 20 s)   [request budget starts here]
        -> MCP handler (SDK 2.4)  -> tool handler
              -> desktop_task_* (orchestrator.ts, SQLite desktop_tasks / desktop_task_steps)   [task lifecycle, outside the budget]
              -> computer_* / desktop_* / vision_* facades (interactive.ts, serialized, 35 s step abort)
              -> RoutedDesktopHost (host-lanes.ts)
                    lane "uia": PowerShell worker  (uia_find, uia_act, element-based input)
                    lane "io" : PowerShell worker  (capture, window, launch, apps, coordinate input)
```

## Root causes found

| Symptom | Cause | Evidence |
|---|---|---|
| HTTP 499 | The MCP SDK answers `Response(null, 499)` when the connection closes. We closed it ourselves: our abort at `rpcTimeoutMs`, or a socket drop, while the tool was still running. The client saw an empty body and ended the workflow. | Reproduced deterministically (`scripts/measure-resilience.mjs`, scenario C). Older 499s in `data/relay-refused.log` cannot be attributed: those lines carried no tool or rpc id. |
| One hung UIA call blocked everything | A single single-threaded PowerShell host served UIA and capture/input: one `uia_find` hang queued every other call behind it. | Measured: unrelated capture waited 2862 ms behind a hang. |
| Repeated hangs multiplied | Each call paid the full timeout again, and the host was restarted in a tight loop. | Measured: 3 calls = 9099 ms. |
| Task ended on a transient failure | Any failed step failed the task. An interrupted step was replayed by `resume: "retry"` without checking what it had done. | `orchestrator.ts` before the change. |

## What changed

- `src/request-budget.ts`: the relay RPC budget travels with the request (AsyncLocalStorage). Lower layers give up before the outer abort. Background work (tasks) leaves the budget with `withoutBudget`.
- `src/relay-client.ts`: a `tools/call` that outlives the budget gets HTTP 200 with a structured recoverable tool result (`code: transport_timeout`, same shape the SDK gives for 2026-07-28 and older clients), not an empty 499. `relay-rpc.log` / `relay-refused.log` carry rpc id, method, tool name, cause and duration (never arguments). Reconnect uses exponential backoff with jitter, reset after a successful connection.
- `src/resilience.ts`: classified `Failure` (code, recoverable, retryAfterMs, fallback), `backoffDelay` (equal jitter), `CircuitBreakers` (per lane and per application, half-open probe, doubling cooldown), `effectOf` (read_only / state_changing / destructive; unknown = state_changing).
- `src/desktop-host.ts`, `src/host-lanes.ts`: two restartable workers (uia, io). A hang kills the worker (`taskkill /T /F` escalation), opens that application's breaker, and restarts with backoff after repeated crashes. The other lane and other applications are unaffected. Error messages are preserved.
- `src/orchestrator.ts` (extended, not duplicated): additive schema migration; `idempotencyKey` on `desktop_task_start` (a repeated request returns the first task; same key with a different plan is refused); per-attempt `operationId`; per-step `effect`; recoverable failures: read-only steps retry automatically (max 3, backoff, honours `retryAfterMs`, cancel and emergency stop interrupt the wait), state-changing steps are never retried automatically; either way the task becomes `interrupted`, not `failed`; `resume: "retry"` of a step that may have changed state needs `acknowledgeReplay: true`; `resume: "skip"` never replays.
- Fallback is a hint (`fallback` on the failure and on the step): screenshot or coordinate input remain available under the same tiers and approvals. No engine is switched automatically, no permission is widened.

## Security boundaries (unchanged)

Approvals, tiers, path guard, emergency stop, loopback-only MCP and secrets handling are untouched. A retry runs through the same tool handlers and therefore the same checks. `approval_required` still pauses the task. The new `acknowledgeReplay` is an extra confirmation, not a bypass.

## Verification

- `npm run typecheck`, `npm run lint`, `npm run build`: PASS.
- `npm test`: 188/188 PASS. New: `test/host-lanes.test.ts` (10), `test/relay-resilience.test.ts` (7), `test/orchestrator-resilience.test.ts` (15). One existing test was updated on purpose: a state-changing step's `resume: "retry"` now needs `acknowledgeReplay`.
- Live check of the real `scripts/desktop-host.ps1` (Windows PowerShell 5.1): two distinct worker processes; killing the UIA worker left the io lane answering in 1 ms; the first UIA call after the kill returned recoverable `host_unavailable` in 5 ms; the next call restarted the worker (712 ms) and was answered.

## Before / after (`node scripts/measure-resilience.mjs --mode single|routed`, hard timeout 3000 ms)

| Scenario | Before | After |
|---|---|---|
| Unrelated capture issued during a UIA hang | 2862 ms | 31 ms |
| 3 consecutive calls to a hanging application | 9099 ms | 3046 ms (calls 2 and 3 fail at once on the open breaker) |
| Tool call that outlives the relay budget | HTTP 499, empty body | HTTP 200, structured recoverable result, logged with rpc id and tool |

The 499 "before" is the behaviour of the baseline commit reproduced earlier in this work; the "single" mode of the script only isolates the host change.

## Limits and risks

- UIA `Find` has no in-process deadline: a hung provider can only be handled by killing the worker.
- A state-changing call abandoned at the budget may still complete afterwards; that is why such steps are never retried without confirmation.
- `host_unavailable` is treated like any recoverable failure; it may or may not have dispatched, so state-changing steps stay conservative.
- STA vs MTA for the PowerShell host was not changed: not evaluated against real applications. Process isolation is the protection.
- Not verified: live relay deployment (the Worker is unchanged and not deployed), live ChatGPT session, long-running soak.
- This branch was cut from `54c5749`; the main checkout holds ~42 uncommitted files from other sessions that will conflict in `orchestrator.ts`, `daemon.ts`, `mcp-http.ts` and others. Reconcile before merging.
