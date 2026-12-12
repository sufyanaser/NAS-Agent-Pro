import { finishedShell } from './shell-run.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { SessionService } from '../src/sessions.js';
import { ExecutionPolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import { decideApproval, listApprovals, pendingApproval } from '../src/desktop-guard.js';
import type { Config } from '../src/types.js';

function fixture(): { root: string; work: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-hold-test-'));
  const work = join(root, 'work');
  mkdirSync(work);
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], shell: { enabled: true, timeoutMs: 120_000 } };
  return { root, work, config, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** The owner on the PC: decides the first request that appears. Returns the stop function. */
function ownerDecides(db: DatabaseSync, approve: boolean): () => void {
  const timer = setInterval(() => {
    const waiting = listApprovals(db, true)[0];
    if (waiting) { clearInterval(timer); decideApproval(db, waiting.id, approve); }
  }, 100);
  return () => clearInterval(timer);
}

// The owner's continuity rule (2026-11-26): a step that needs approval is recorded as pending and the work goes on; it never ends the conversation.
test('held shell: an approval never ends the call as an error; it runs in the same call when the owner decides in time', { skip: process.platform !== 'win32' }, async () => {
  const fx = fixture();
  const db = openStore(fx.config.stateDir);
  try {
    const policy = new ExecutionPolicy(fx.config);
    const sessions = new SessionService({ db, stateDir: fx.config.stateDir, policy, config: fx.config, origin: 'remote', commands: [], shell: true });
    const local = new SessionService({ db, stateDir: fx.config.stateDir, policy, config: fx.config, origin: 'local', commands: [], shell: true });
    const session = await sessions.open({ workspace: fx.work });
    const victim = join(fx.work, 'victim'); mkdirSync(victim);
    const risky = 'Remove-Item .\\victim -Recurse -Force';

    // Nobody decides in time: the call comes back pending (not thrown), nothing ran.
    const started = Date.now();
    const waiting = await sessions.shellHeld(session.id, risky, 1);
    assert.ok('pending' in waiting, 'pending, not an error');
    assert.equal(waiting.pending.status, 'pending');
    assert.ok(Date.now() - started >= 900, 'the call was held for the owner');
    assert.ok(existsSync(victim), 'nothing ran before the approval');
    const approvalId = waiting.pending.id;
    // The owner's window reads the waiting request from the local connection (approvals_pending), with no desktop host configured at all.
    const listed = local.pendingApprovals();
    assert.deepEqual(listed.map((item) => item.id), [approvalId]);
    assert.equal(listed[0]?.origin, 'remote');
    assert.equal(listed[0]?.action, 'shell');
    assert.match(listed[0]?.detail ?? '', /Remove-Item \.\\victim -Recurse -Force/);
    const answer = pendingApproval(waiting.pending);
    assert.equal(answer.status, 'pending_approval');
    assert.equal(answer.approvalId, approvalId);
    assert.ok(!('error' in answer), 'a waiting approval is not reported as an error');
    assert.match(String(answer.next), /approval_wait/);

    // The request can be waited on by its own connection only, and the wait ends as soon as the owner decides.
    assert.equal((await sessions.awaitApproval(approvalId, 0)).status, 'pending');
    await assert.rejects(local.awaitApproval(approvalId, 0), /No such approval/);
    setTimeout(() => decideApproval(db, approvalId, true), 300);
    const waitStarted = Date.now();
    assert.equal((await sessions.awaitApproval(approvalId, 10)).status, 'approved');
    assert.ok(Date.now() - waitStarted < 5_000, 'the wait ends at the decision, not at its limit');
    const done = await sessions.shellHeld(session.id, risky, 15, approvalId);
    assert.ok(!('pending' in done));
    assert.equal((await finishedShell(sessions, done)).status, 'succeeded');
    assert.equal(existsSync(victim), false);

    // Approved while the first call is held: the script runs in that same call, no second call needed.
    writeFileSync(join(fx.work, '.env'), 'KEY=value');
    const secret = 'Get-Content .\\.env';
    let stop = ownerDecides(db, true);
    const same = await sessions.shellHeld(session.id, secret, 15);
    stop();
    assert.ok(!('pending' in same), 'ran in the held call');
    assert.match((await finishedShell(sessions, same)).output, /KEY=value/);

    // Denied while held: a refusal with the reason, not a pending request.
    stop = ownerDecides(db, false);
    await assert.rejects(sessions.shellHeld(session.id, secret, 15), /denied/);
    stop();
    await sessions.idle();
  } finally { db.close(); fx.cleanup(); }
});
