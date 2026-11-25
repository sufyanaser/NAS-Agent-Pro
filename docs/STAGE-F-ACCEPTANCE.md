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
| UI lint / typecheck | PASS |
| UI tests | 379/379 PASS |
| Isolated Vite and Electron TypeScript builds | PASS |
| Fresh isolated daemon and real Electron startup | PASS |
| Main window / daemon online / renderer Node isolation | PASS |
| Git diff check | PASS |

Total distinct suite results: 551 passing tests. The initial live smoke failed because the VS Code process environment supplied ELECTRON_RUN_AS_NODE=1. Removing that variable only from the isolated Electron child fixed the test launch; the subsequent smoke passed on port 49969. The existing runtime ports 4395 and 4405 were not targeted.

The isolated Electron live smoke predates the follow-up daemon queue correction. The follow-up passed typecheck, lint, isolated build and all 156 backend tests, including two new daemon regression tests. A fresh live smoke on the final revision remains pending.

## Limits and remaining release gates
- This checkpoint is local acceptance, not production approval.
- Independent Red Team review of the final Stage F changes remains pending.
- The existing packaged RC1 and production relay were not rebuilt or deployed. The live smoke used a separate build and fresh test state.
- Live public relay / ChatGPT end-to-end acceptance of the updated NAS Agent Pro remains unverified.
- External MCP servers may already have executed an action when local cancellation is requested; cancellation is not a guarantee of reversal or remote termination.
- Regex validation and cooperative budgets reduce ReDoS risk; a single synchronous regex evaluation is not forcibly preempted.
- React act() warnings and a Vite bundle-size warning remain non-blocking.

No push, production deployment, merge to develop, or intentional change to existing production configuration or worktrees.
