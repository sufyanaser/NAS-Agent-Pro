import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { parseClaudeOutput, parseCodexOutput } from '../src/agent-adapters.js';
import { Ledger } from '../src/ledger.js';

test('local agent result parsers extract final text', () => {
  assert.equal(parseCodexOutput([
    JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', text: 'ignored' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Codex result' } }),
  ].join('\n')), 'Codex result');
  assert.equal(parseClaudeOutput(JSON.stringify({ result: 'Claude result', is_error: false })), 'Claude result');
  assert.throws(() => parseClaudeOutput(JSON.stringify({ result: 'failure', is_error: true })), /no successful result/);
});

test('ledger persists bounded local agent tasks', () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-adapter-test-'));
  const target = resolve(root);
  if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('nas-adapter-test-')) {
    throw new Error('Unsafe adapter test cleanup target');
  }
  try {
    const ledger = new Ledger(root);
    const id = ledger.submit({ kind: 'agent_task', source: root, engine: 'codex', prompt: 'Review this workspace.' });
    assert.equal(ledger.get(id)?.engine, 'codex');
    assert.equal(ledger.get(id)?.prompt, 'Review this workspace.');
    assert.throws(() => ledger.submit({ kind: 'agent_task', source: root, prompt: 'missing engine' }), /requires engine/);
    ledger.close();
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});
