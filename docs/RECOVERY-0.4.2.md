# NAS Agent Pro 0.4.2 — Recovery checkpoint

Date: 2026-12-11 (Baghdad). Local develop, base HEAD 1099089, ahead 1; working tree intentionally not committed. Candidate version only; no tag, publish, deployment, installation, runtime permission changes or update channel changes.

## Completed and verified

- Preserved the interrupted Antigravity changes. Repaired setup wizard asynchronous permission state handling and updated outdated tests to assert the actual scoped permission and approval contracts.
- Fixed the trusted local monitor's manual approval-window action, which the main-process IPC handler previously rejected. Added recovery of pending approvals on online transition and popup re-enable; respects local notification settings and does not decide requests. Clamps the reopened window to available screens.
- Added local-only read-only emergency-stop status fallback when desktop host is unavailable; UI distinguishes unavailable control from emergency stop. No desktop permissions are granted by the fallback.
- Set root/UI packages, both npm lockfiles, connector manifests and changelog to candidate 0.4.2. Wired version consistency checks into CI/release workflows, including lockfile versions.

## Evidence

- Engine lint and build/tests: 320/320, exit 0, at candidate version.
- UI verify (lint/typecheck/tests/build): 560/560, exit 0, at candidate version.
- Portal QA: 47/47, exit 0; relay typecheck exit 0.
- Relay E2E: 134/134 across five suites, exit 0 during integration before candidate version bump.
- Secret scan: exit 0 during integration before final changes. Must rerun before release.
- Version checker: 9 PASS, 0 FAIL, 1 SKIP (plugin manifest has no version field); --tag argument comparison is not evidence that a tag exists.
- git diff --check exit 0; line-ending normalization warnings remain.
- TEMP reports: NAS-Agent-Pro-0.4.2-engine-final.txt, NAS-Agent-Pro-0.4.2-ui-version-final.txt, NAS-Agent-Pro-0.4.2-relay-check.txt, NAS-Agent-Pro-0.4.2-integration-summary.txt.

## 2026-12-12 — P0 session activity and continuity recovery

- Added workbench-owned SessionReadActivity; only last-read metadata is buffered, with a one-second scheduled flush and orderly shutdown flush. Session listing, owner activity and reuse incorporate pending timestamps. Updates cannot resurrect closed sessions or overwrite newer timestamps. Authorization, audit, journals and command state keep their existing durable paths. An abrupt process crash can lose the most recent buffered read-activity timestamp; this is not a task/audit record.
- Atomic replacement of the synthetic continuity fixture's JSON file; duplicate-start test now waits for terminal status and asserts one recorded effect. The observed parse failure was in the fixture; this is not proof of a production exactly-once guarantee.
- Focused tests: 20/20 PASS. First uninstrumented full run: 320/322 (desktop capture timeout at 300 ms and search 697 ms against the unchanged 100 ms threshold). Subsequent instrumented full run: 322/322 PASS, measured search 1.2015 ms vs prior 108.3977 ms; subsequent uninstrumented full run: 322/322 PASS. Intermittent performance failure has not been eliminated with certainty.
- Lint/typecheck/build/diff check: PASS. No runtime permissions changed, no installed service stopped, no tag/commit/push/publish. UI/Relay/Portal evidence above predates this P0 batch.
- TEMP reports: NAS-Agent-Pro-0.4.2-p0-static.txt, NAS-Agent-Pro-0.4.2-p0-targeted.txt, NAS-Agent-Pro-0.4.2-p0-full.txt, NAS-Agent-Pro-0.4.2-after-fix-profile.txt, NAS-Agent-Pro-0.4.2-p0-default-retest.txt.
- Existing session reuse ordering is improved. Automatic idle-session expiration/closure remains unimplemented; the 20-session limit is unchanged.
- A resource diagnostic was held for local approval (10959f5a-9938-4271-960b-22bfafe41efa); not executed. The root cause of the intermittent environment-wide latency is not yet isolated.

## 2026-12-12 — Desktop policy safety and final source validation

- Confirmed two separate prerequisites: the remote computer switch is not a local computerUse configuration, and desktop facades are constructed from the startup config. Legacy app-grant writes to config.json are overridden by an approved permissions policy. Added explicit local-scope prerequisite and fail-closed rejection of new grants through the obsolete base-config path while an approved policy is active.
- Invalidate existing desktop facades after relevant desktop-policy changes; stop active desktop work, report restart required and refuse desktop operations against the stale scope. No automatic scope expansion or runtime permission changes. Emergency-stop marker cannot clear itself through its contents.
- Targeted engine tests: 25/25. Final full engine suite: 326/326 twice. UI verify: 561/561. Relay E2E: 134/134 (18+52+53+8+3); portal QA: 47/47. Lint, typecheck, build, version source check, secret scan (tracked files/history), content gate self-test, macOS script syntax, diff check: PASS.
- Canonical Windows ICO SHA-256 matches expected value; public certificate file present. This does not verify the private signing capability or a newly signed installer.
- Live 2NAS connection reports v0.4.0, no computer-use applications or desktop features. Other paired desktop devices reported offline, so no independent installed-device or physical macOS E2E was performed.
- Reports in TEMP: NAS-Agent-Pro-0.4.2-desktop-policy-gates.txt, NAS-Agent-Pro-0.4.2-final-engine-and-version.txt, NAS-Agent-Pro-0.4.2-release-readiness.txt.
- Remaining limitation: this is a conservative restart-required correction, not a full new application-scope editor or verified persistence on a freshly installed PC. New application scope under approved policy requires local review. No live settings, release artifacts, update channels, deployment or published release were changed. Untracked files still need release-content review; no stable packaging from dirty sources.

## Release blockers / not verified

- Desktop enablement and persistence in installed application. Policy switch and hot reload do not yet prove recreation of desktop host/facades when enabled after startup; verify local consent, configured app scope, emergency stop, restart and upgrade without widening access.
- Native approval popup on an actual installed device and manual button E2E; automated regression tests are not an installed-device test.
- Clean second-device setup and access to explicitly selected workspace; no test on D:\\NAS on the second PC.
- Actual ChatGPT plugin directory/composer icon and registration; package exists, platform display not verified.
- Smart approval UX for scoped low-risk actions remains separate design/implementation work; sensitive approvals must not be bypassed.
- Fresh package/signature/checksum, signed update E2E, independent red-team review, remote CI and publication have not been completed. Keep existing live runtime and production untouched until validated and authorized.
- Release workflow and version checker require final policy review, including preventing replacement of published versioned artifacts. No release tag or GitHub Release was created.
