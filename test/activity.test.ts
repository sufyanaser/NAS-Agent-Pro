import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SessionService } from '../src/sessions.js';
import { ExecutionPolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import type { Config } from '../src/types.js';

type Item = { kind: string; id: string; origin: string; title: string; detail: string; status: string };
type Activity = { items: Item[]; sessions: Array<{ id: string; origin: string; runCount: number; changeCount: number }> };

test("the owner's view shows the work of every origin, one run in full, and closes a session that is idle", async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-activity-test-'));
  const work = join(root, 'work'); mkdirSync(work);
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [] };
  const db = openStore(config.stateDir);
  try {
    const service = (origin: 'local' | 'remote'): SessionService => new SessionService({ db, stateDir: config.stateDir, policy: new ExecutionPolicy(config), config, origin, commands: [] });
    const remote = service('remote'); const local = service('local');
    const session = remote.open({ workspace: work });
    await remote.write(session.id, 'note.md', 'first\n');
    // A run as the daemon records it (no command is configured in this test).
    const runId = '11111111-1111-4111-8111-111111111111';
    db.prepare("INSERT INTO runs (id, session_id, command, args, status, exit_code, started_at, finished_at, output, change_seq) VALUES (?, ?, 'shell', ?, 'succeeded', 0, ?, ?, 'done', 0)")
      .run(runId, session.id, JSON.stringify(['Set-Content note.md x']), new Date(Date.now() - 5_000).toISOString(), new Date(Date.now() + 5_000).toISOString());

    // The local connection does not see the remote session through its own tools, but the owner's view does.
    assert.equal(local.list().length, 0);
    const activity = local.activity() as unknown as Activity;
    assert.deepEqual(activity.items.map((item) => item.kind).sort(), ['change', 'run']);
    const run = activity.items.find((item) => item.kind === 'run')!;
    assert.deepEqual([run.id, run.origin, run.title, run.detail, run.status], [runId, 'remote', 'shell', 'Set-Content note.md x', 'succeeded']);
    assert.equal(activity.items.find((item) => item.kind === 'change')!.detail, 'note.md');
    assert.deepEqual(activity.sessions.map((entry) => [entry.id, entry.origin, entry.runCount, entry.changeCount]), [[session.id, 'remote', 1, 1]]);

    const detail = local.activityRun(runId) as { args: string[]; output: string; origin: string; workspace: string; changes: Array<{ path: string }> };
    assert.deepEqual([detail.args, detail.output, detail.origin, detail.workspace], [['Set-Content note.md x'], 'done', 'remote', work]);
    assert.deepEqual(detail.changes.map((change) => change.path), ['note.md']);
    assert.throws(() => local.activityRun('22222222-2222-4222-8222-222222222222'), /Unknown run/);

    // A session with a command still running is left alone; an idle one closes, once.
    db.prepare("INSERT INTO runs (id, session_id, command, args, status, started_at, change_seq) VALUES ('33333333-3333-4333-8333-333333333333', ?, 'shell', '[]', 'running', ?, 0)").run(session.id, new Date().toISOString());
    assert.throws(() => local.closeAny(session.id), /still running/);
    db.prepare("UPDATE runs SET status = 'succeeded' WHERE status = 'running'").run();
    assert.equal(local.closeAny(session.id).status, 'closed');
    assert.throws(() => local.closeAny(session.id), /already closed/);
    assert.equal((local.activity() as unknown as Activity).sessions.length, 0);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});
