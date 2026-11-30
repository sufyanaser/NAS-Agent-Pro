import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SessionService } from '../src/sessions.js';
import { ExecutionPolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import { REMOTE_INSTRUCTIONS_OPENING } from '../src/mcp-server.js';
import type { Config } from '../src/types.js';

type Read = { text: string; startLine: number; endLine: number; lineCount: number; more: boolean; remainingLines: number; truncated: boolean; next?: string };

test('fs_read says in words when a file is not fully read, and following its next step reads all of it', () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-read-test-'));
  const work = join(root, 'work'); mkdirSync(work);
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [] };
  const db = openStore(config.stateDir);
  try {
    const sessions = new SessionService({ db, stateDir: config.stateDir, policy: new ExecutionPolicy(config), config, origin: 'remote', commands: [] });
    const session = sessions.open({ workspace: work });
    const lines = Array.from({ length: 1739 }, (_, index) => `prompt ${index + 1}`);
    writeFileSync(join(work, 'library.md'), `${lines.join('\n')}\n`);

    const first = sessions.readFile(session.id, 'library.md') as unknown as Read;
    assert.deepEqual([first.startLine, first.endLine, first.lineCount, first.more, first.remainingLines], [1, 1000, 1739, true, 739]);
    assert.match(first.next ?? '', /739 of 1739 lines remain.*startLine 1001/);
    const second = sessions.readFile(session.id, 'library.md', { start: 1001 }) as unknown as Read;
    assert.deepEqual([second.startLine, second.endLine, second.more, second.remainingLines, second.next], [1001, 1739, false, 0, undefined]);
    assert.equal(`${first.text}\n${second.text}`, lines.join('\n'));

    // A tool that is given the folder instead of a session works in the session that folder already has.
    assert.equal(sessions.ensure(work).id, session.id);
    const other = join(root, 'other'); mkdirSync(other);
    const fresh = sessions.ensure(other);
    assert.notEqual(fresh.id, session.id);
    assert.equal(sessions.ensure(other).id, fresh.id);
    assert.throws(() => sessions.ensure(join(tmpdir(), 'nas-read-test-outside-roots')), /outside|ENOENT|no such/i);

    const part = sessions.readFile(session.id, 'library.md', { start: 1, end: 100 }) as unknown as Read;
    assert.deepEqual([part.endLine, part.more, part.remainingLines], [100, true, 1639]);
    assert.match(part.next ?? '', /startLine 101/);

    // Long lines: the answer is cut at a whole line, endLine is the line it really ends on, and the pieces add up to the file.
    const wide = Array.from({ length: 300 }, (_, index) => `${index + 1}:${'x'.repeat(500)}`);
    writeFileSync(join(work, 'wide.txt'), wide.join('\n'));
    const pieces: string[] = []; let from = 1; let calls = 0;
    for (;;) {
      const reply = sessions.readFile(session.id, 'wide.txt', { start: from }) as unknown as Read;
      calls += 1; pieces.push(reply.text);
      assert.ok(reply.text.length <= 60_000);
      assert.equal(reply.text.split('\n').length, reply.endLine - reply.startLine + 1, 'endLine matches the text');
      if (!reply.more) break;
      assert.equal(reply.truncated, true);
      from = reply.endLine + 1;
      assert.ok(calls < 10);
    }
    assert.equal(pieces.join('\n'), wide.join('\n'));
    assert.ok(calls >= 3);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('the opening of the relay-client instructions fits the 512 characters a client is sure to read', () => {
  assert.ok(REMOTE_INSTRUCTIONS_OPENING.length <= 512, `opening is ${REMOTE_INSTRUCTIONS_OPENING.length} characters`);
  for (const word of ['shell_run', 'every request', 'Do not stop']) assert.ok(REMOTE_INSTRUCTIONS_OPENING.includes(word), word);
});
