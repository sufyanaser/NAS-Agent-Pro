import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { createWorkbenches } from '../src/workbench.js';
import { openStore } from '../src/store.js';
import type { Config } from '../src/types.js';

test('read activity is coalesced, ordered across origins, flushed on shutdown and cannot reopen a closed session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-read-activity-'));
  const stateDir = join(root, 'state');
  const workspace = join(root, 'work');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'hello.txt'), 'test');
  const config: Config = {
    stateDir, readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
    remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], allowedKinds: [],
      interactive: { sessions: true, commands: [], git: false, memory: false, browser: false, computer: false, bridge: false } },
  };
  const benches = createWorkbenches(config, new ExecutionPolicy(config), remotePolicy(config));
  const local = benches.local.sessions!;
  const remote = benches.remote!.sessions!;
  const old = '2020-01-01T00:00:00.000Z';
  const stamp = (id: string) => (benches.db.prepare('SELECT updated_at FROM sessions WHERE id = ?').get(id) as { updated_at: string }).updated_at;
  let savedId = '';
  let savedAt = '';
  try {
    const first = local.open({ workspace });
    const second = local.open({ workspace });
    const third = remote.open({ workspace });
    benches.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(old, first.id);
    benches.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run('2021-01-01T00:00:00.000Z', second.id);
    benches.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(old, third.id);
    for (let i = 0; i < 10; i++) local.search(first.id, { text: 'test', path: 'hello.txt' });
    assert.equal(stamp(first.id), old, 'read path must not write timestamp synchronously');
    assert.ok(local.session(first.id).updatedAt > old);
    assert.equal(local.list()[0]?.id, first.id);
    assert.equal(local.ensure(workspace).id, first.id, 'reuse most recently used session including queued timestamp');
    remote.readFile(third.id, 'hello.txt');
    const visible = local.activity().sessions as { id: string; updatedAt: string }[];
    assert.ok(visible.find(s => s.id === third.id)!.updatedAt > old);
    const effective = local.session(first.id).updatedAt;
    benches.readActivity.flush();
    assert.equal(stamp(first.id), effective);
    assert.equal(stamp(third.id), remote.session(third.id).updatedAt);
    remote.listDir(third.id);
    local.closeAny(third.id);
    const closedAt = stamp(third.id);
    benches.readActivity.record(third.id, 'remote', '2099-01-01T00:00:00.000Z');
    benches.readActivity.flush();
    assert.equal(stamp(third.id), closedAt, 'queued activity cannot change closed session');
    assert.equal(remote.session(third.id).status, 'closed');
    benches.readActivity.record(first.id, 'local', old);
    benches.readActivity.flush();
    assert.equal(stamp(first.id), effective, 'queued activity cannot regress durable timestamp');
    local.readFile(second.id, 'hello.txt');
    savedId = second.id; savedAt = local.session(second.id).updatedAt;
    assert.ok(savedAt > stamp(second.id));
  } finally {
    await benches.close();
    try {
      const db = openStore(stateDir);
      try {
        if (savedId) assert.equal((db.prepare('SELECT updated_at FROM sessions WHERE id = ?').get(savedId) as { updated_at: string }).updated_at, savedAt);
      } finally { db.close(); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
