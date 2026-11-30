# Stage F — Local acceptance checkpoint

Date: 2026-11-25
Branch: `integrate/stage-d-fixes`
Baseline: `e590beb`

## Changes
- Combined daemon halt and desktop emergency stop checks for interactive tools.
- Invalidate queued browser and desktop operations across stop/resume; request cancellation of active desktop driver and hosted MCP calls, and do not retry an aborted MCP call.
- Pause daemon queue dispatch while desktop emergency stop is active; cancel an interrupted active job without automatically replaying it after desktop resume. Preserve the existing halt-only requeue behavior.
- Preserve owner-only resume and existing permissions, path protection, and connection-origin isolation.
- Harden session search with regex validation, wildcard bounds, line-length limits and a cooperative search budget.
- Add regression tests for emergency stop, queued work, cancellation of session commands, and unsafe search patterns.

## Verified in this session

| Gate | Result |
|---|---|
| Backend typecheck / lint | PASS |
| Backend build into isolated output | PASS |
| Backend tests after final code edits | 156/156 PASS |
| Stage F targeted tests at initial checkpoint (included in backend total) | 7/7 PASS |
| Follow-up daemon and emergency-stop suite (included in backend total) | 13/13 PASS |
| Relay typecheck | PASS |
| Relay OAuth E2E (local mock) | 16/16 PASS |
| Relay OAuth E2E (isolated Workers runtime, 5 flows) | 11/11 PASS |
| UI lint / typecheck | PASS |
| UI tests | 379/379 PASS |
| Isolated Vite and Electron TypeScript builds | PASS |
| Fresh isolated daemon and real Electron startup | PASS |
| Main window / daemon online / renderer Node isolation | PASS |
| Final revision live daemon queue stop and owner resume | PASS |
| Existing published connector capabilities / bridge / desktop status | PASS (runtime revision unconfirmed) |
| Git diff check | PASS |

Total distinct suite results: 562 passing test assertions across the backend, UI, and two relay suites. The initial live smoke failed because the VS Code process environment supplied ELECTRON_RUN_AS_NODE=1. Removing that variable only from the isolated Electron child fixed the test launch; the subsequent smoke passed on port 49969. The existing runtime ports 4395 and 4405 were not targeted.

The final revision 54c5749 was tested live in a fresh isolated daemon and Electron profile on port 55070. Main window, daemon connectivity, renderer isolation, real queue hold during desktop stop, and completion after owner resume all passed. The isolated Workers runtime on port 50138 passed all 11 checks, including five OAuth flows, 20 concurrent calls (all HTTP 200), refresh rotation, revocation and offline behavior. Local median MCP latency was 14 ms; this is not a production latency measurement. The existing published connector also answered read-only capability, bridge, and desktop status calls, but its exact Git revision was not exposed.

## Limits and remaining release gates
- This checkpoint is local acceptance, not production approval.
- Independent diff-only Red Team review was submitted to the existing read-only Claude Code channel (bridge job 5fc3d4e8-150d-4e06-a2b2-46977964257e); result pending at this checkpoint.
- The existing packaged RC1 and production relay were not rebuilt or deployed. The live smoke used a separate build and fresh test state.
- Live public relay / ChatGPT end-to-end acceptance of the updated NAS Agent Pro remains unverified.
- External MCP servers may already have executed an action when local cancellation is requested; cancellation is not a guarantee of reversal or remote termination.
- Regex validation and cooperative budgets reduce ReDoS risk; a single synchronous regex evaluation is not forcibly preempted.
- React act() warnings and a Vite bundle-size warning remain non-blocking.

No push, production deployment, merge to develop, or intentional change to existing production configuration or worktrees.
