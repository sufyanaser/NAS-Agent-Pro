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

## Phase 6: finishing the original task after a recoverable failure

Recovery order for a recoverable step failure (`src/orchestrator.ts`):

1. Auto-retry when the step is read-only, or when the failure says `dispatched: false` (nothing reached the application: open breaker, host not running, no budget). Max 3, backoff, honours `retry_after_ms`.
2. `reconcile`: re-evaluate the plan's own window/text expectations for that step. `met` = the effect is visible, the step is recorded `via: "reconciled"` and is not replayed. `not_met` = absent. `unknown` = no expectation or an error.
3. Declared step `fallback {tool, args}`: runs through the same caller, tiers and approvals (an approval pause resumes the fallback). Allowed only when the step is read-only, `dispatched === false`, or the verdict is `not_met`.
4. Opt-in `replayIfAbsent` on a state-changing step with no fallback: one automatic replay when the verdict is `not_met`. Audited.
5. Otherwise the task is `interrupted` with a `recovery` instruction; `resume: "retry"` of a step that may have changed state needs `acknowledgeReplay: true` (not needed when `dispatched === 0`).

Other behaviour: `Failure.dispatched` (false = certainly not sent, true = sent and outcome unknown, absent = unknown) and a `recovery` text travel in every recoverable tool error. `desktop_task_start` is idempotent by `idempotencyKey` (race closed by a second lookup; same key with a different plan is refused). `desktop_task_list` shows `needsAction`, `error`, `approvalId`, so interrupted tasks are found again after a reconnect. A relay timeout answers with `operationId` and, for `desktop_task_*`, a hint to use `desktop_task_status` and to repeat `desktop_task_start` with the same key. After a daemon restart a task is resumed automatically only when every remaining step (and fallback) is read-only and it was not cancelled; `close()` never resumes. Cancellation and emergency stop end the wait and are never overridden.

Tests: `test/continuity.test.ts` (fault injection with a real `RoutedDesktopHost`, a fake host process and the real orchestrator).

### Live validation (read-only, `scripts/live-validate.mjs`, Windows, 2026-11-30)

| Application | Result |
|---|---|
| Premiere Pro | UIA `Find` hang reproduced 3/3 (8 s timeout). Single worker: independent `windows` calls blocked up to 8351 ms. Two lanes: 172 independent calls, 0 errors, max 41 ms. Open breaker answers follow-ups in 0 ms with `dispatched: false`. A probe after the 10 s pause hung again; behaviour afterwards was mixed (provider side, cause not diagnosed). |
| Chrome, Figma | Read-only host calls answered. |
| After Effects | BLOCKED (not permitted, not running). |
| Photoshop | PASS read-only (2026-11-30 06:2x, after the owner opened it): UIA answered in 851 ms, 2 rounds, no hang, independent calls kept answering, no breaker opened. |
| Illustrator | BLOCKED (not running; launching needs the manage tier). |
| Live `input` | NOT VERIFIED on purpose: `Invoke-Input` focuses the target window, a visible side effect on the owner's desktop. |

### Soak

Stand-in (`node scripts/soak.mjs --mode standin --seconds 300`): 488 tasks with injected hangFind, dieAct, hangAct, hangAfterApply. 488 succeeded, 0 duplicated effects, 0 claimed-but-missing, 0 lost, 488/488 duplicate submissions returned the same task. Default tasks were interrupted 87 times and needed a client continuation; tasks with `replayIfAbsent` 0 times. p50 464 ms, p95 1363 ms, max 1769 ms. 386 worker restarts. Memory: RSS 61 to 69 MB, workers 54 to 104 MB, no growth trend. This is a 5-minute soak, not a production-scale one.

Live (`--mode live --seconds 480`, Chrome, Figma and Premiere through the real host, read-only plans, one independent `windows` and one `capture` call per second): 954 independent calls, 0 errors (windows p50 13 ms, p95 30 ms, max 648 ms; capture p50 8 ms, max 43 ms), memory flat (RSS 61 to 62 MB), 6 worker restarts. Duplicate idempotent submissions: 6/6 returned the same task. Task continuity: 6 tasks, 4 completed; the 2 that included a Premiere UIA find did not complete. Premiere UIA hung 7/7 and never recovered during the 8 minutes (breaker open, cooldown grown to about 69 s), so those tasks stay interrupted with a recovery instruction, which is the designed outcome when the application itself stays unresponsive. Premiere recovery duration: not measurable (no recovery occurred). A first live run aborted because of a bug in the soak script (a new task started before the previous one ended); it was fixed and rerun, and the aborted run's numbers are not used.

## Limits and risks

- UIA `Find` has no in-process deadline: a hung provider can only be handled by killing the worker.
- A state-changing call abandoned at the budget may still complete afterwards; that is why such steps are never retried without confirmation.
- `host_unavailable` is treated like any recoverable failure; it may or may not have dispatched, so state-changing steps stay conservative.
- STA vs MTA for the PowerShell host was not changed: not evaluated against real applications. Process isolation is the protection.
- Not verified: live relay deployment (the Worker is unchanged and not deployed), live ChatGPT session, soak longer than minutes, MCP-level live run of this build (the deployed daemon is the old build).
- Reconcile can report `met` when the expected window/text was already true before the step, and `not_met` under UI lag; author-declared `withinMs` mitigates it and `replayIfAbsent` is opt-in for that reason.
- This branch was cut from `54c5749`; the main checkout holds ~42 uncommitted files from other sessions that will conflict in `orchestrator.ts`, `daemon.ts`, `mcp-http.ts` and others. Reconcile before merging.
