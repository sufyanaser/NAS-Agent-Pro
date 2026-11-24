# NAS Agent Pro — shared development instructions

This repository at `G:\PROJECTS\nas-agent` is the single source of truth for Codex and Claude. Work on the current checkout; do not copy the project to another directory for ordinary development.

## Before every development task

1. Read `PROJECT_STATUS.md` and the latest entries in `DEVELOPMENT_LOG.md`.
2. Inspect `git status --short --branch`, the current branch, and recent commits. Preserve changes made by the other tool or the user. Do not overwrite, reset, or revert them without an explicit request.
3. Compare the requested work with the status file and actual code. Treat the status file as a handoff, not proof that a feature works.
4. If Codex and Claude work at the same time, coordinate file ownership before editing the same files. Use separate branches or worktrees for overlapping changes, then reconcile and test before merging.

## After every development or modification task

1. Add a dated entry to `DEVELOPMENT_LOG.md` for each coherent change. Include tool/author, branch, changed area, why, checks and their actual PASS/FAIL/NOT VERIFIED result, commit if made, and remaining work or blocker. Do not record credentials or secrets.
2. Update `PROJECT_STATUS.md` with the current implemented state, verification evidence, branch, known limitations, and the next actionable step. If a check fails, say so plainly and do not mark the feature complete.
3. Run relevant typecheck, lint, build, and tests. Do not commit or push when required checks fail. Never push or deploy unless the user authorizes that action.
4. Leave a clean handoff: report changed files, checks, commit or uncommitted status, and blockers. Commit the status and log with the implementation when committing.

## Phase boundaries

Phase 01 is the local Node.js/TypeScript modular monolith with a persistent job daemon, SQLite ledger, scoped file policy, audit, cancellation, and verification. It exposes only `verify_file` and `copy_file`. Do not add unrestricted shell execution or admin access. MCP Hub, native workers, Codex/Claude adapters, ordinary ChatGPT chat control, browser control, and desktop control belong to later phases unless the user changes scope.

## UI work

For any UI creation, review, change, or fix, read the NAS UI/UX Guardian skill. Its currently verified location is `G:\SKILLS\skills\nas-ui-ux-guardian\SKILL.md`; the previous `C:\Users\sufya\.agents\skills\nas-ui-ux-guardian\SKILL.md` path was absent on 2026-11-24. Follow its responsive, accessibility, RTL/LTR, design system, and quality instructions. Preserve branding and business logic, make the smallest safe correction, and report PASS, FAIL, or NOT VERIFIED. For UI, copy, people, mobile layout, or code comments, also read `C:\Users\sufya\.agents\skills\antislop\SKILL.md` and follow its mode selection instructions.
