import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Ledger } from '../src/ledger.js';
import { ExecutionPolicy } from '../src/policy.js';
import { execute } from '../src/operations.js';
import type { Config } from '../src/types.js';

function fixture(): { root: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-agent-test-'));
  const input = join(root, 'input');
  const output = join(root, 'output');
  const state = join(root, 'state');
  mkdirSync(input); mkdirSync(output);
  return {
    root,
    config: { stateDir: state, readRoots: [input], writeRoots: [output], pollMs: 50, mcpServers: [] },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('ledger persists jobs, cancellation, halt and recovery audit', () => {
  const fx = fixture();
  try {
    let ledger = new Ledger(fx.config.stateDir);
    const first = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'a') });
    const second = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'b') });
    assert.equal(ledger.cancel(second), true);
    assert.equal(ledger.get(second)?.status, 'cancelled');
    ledger.setHalted(true);
    assert.equal(ledger.claim(), null);
    ledger.close();
    ledger = new Ledger(fx.config.stateDir);
    ledger.setHalted(false);
    assert.equal(ledger.claim()?.id, first);
    ledger.close();
    ledger = new Ledger(fx.config.stateDir);
    ledger.recover();
    assert.equal(ledger.get(first)?.status, 'queued');
    assert.equal(ledger.claim()?.attempts, 2);
    assert.ok(ledger.events(first).some((event) => event.event === 'recovered'));
    ledger.close();
  } finally { fx.cleanup(); }
});

test('policy blocks paths outside roots and symlink escapes', () => {
  const fx = fixture();
  try {
    const outside = join(fx.root, 'outside.txt');
    writeFileSync(outside, 'secret');
    const policy = new ExecutionPolicy(fx.config);
    assert.throws(() => policy.read(outside), /outside permitted roots/);
    assert.throws(() => policy.write(outside), /outside permitted roots/);
    const outsideDir = join(fx.root, 'outside');
    mkdirSync(outsideDir);
    writeFileSync(join(outsideDir, 'secret.txt'), 'secret');
    symlinkSync(outsideDir, join(fx.config.readRoots[0]!, 'junction'), 'junction');
    assert.throws(() => policy.read(join(fx.config.readRoots[0]!, 'junction', 'secret.txt')), /outside permitted roots/);
  } finally { fx.cleanup(); }
});

test('policy protects state even when whole parent is authorized', () => {
  const fx = fixture();
  try {
    mkdirSync(fx.config.stateDir);
    const privateFile = join(fx.config.stateDir, 'private.txt');
    writeFileSync(privateFile, 'private');
    const broad = { ...fx.config, readRoots: [fx.root], writeRoots: [fx.root] };
    const policy = new ExecutionPolicy(broad);
    assert.throws(() => policy.read(privateFile), /protected/);
    assert.throws(() => policy.write(join(fx.config.stateDir, 'other.txt')), /protected/);
  } finally { fx.cleanup(); }
});

test('copy verifies hash and never overwrites an existing destination', async () => {
  const fx = fixture();
  try {
    const source = join(fx.config.readRoots[0]!, 'source.txt');
    const destination = join(fx.config.writeRoots[0]!, 'copy.txt');
    writeFileSync(source, 'trusted content');
    const ledger = new Ledger(fx.config.stateDir);
    const id = ledger.submit({ kind: 'copy_file', source, destination });
    const job = ledger.claim();
    assert.equal(job?.id, id);
    const result = await execute(job!, new ExecutionPolicy(fx.config), new AbortController().signal);
    ledger.finish(id, 'succeeded', result, null);
    assert.equal(readFileSync(destination, 'utf8'), 'trusted content');
    assert.equal(JSON.parse(ledger.get(id)!.result!).verified, true);
    await assert.rejects(execute(job!, new ExecutionPolicy(fx.config), new AbortController().signal), /already exists/);
    ledger.close();
  } finally { fx.cleanup(); }
});

test('failed expected hash does not publish destination', async () => {
  const fx = fixture();
  try {
    const source = join(fx.config.readRoots[0]!, 'source.txt');
    const destination = join(fx.config.writeRoots[0]!, 'copy.txt');
    writeFileSync(source, 'different');
    const ledger = new Ledger(fx.config.stateDir);
    ledger.submit({ kind: 'copy_file', source, destination, expectedSha256: '0'.repeat(64) });
    await assert.rejects(execute(ledger.claim()!, new ExecutionPolicy(fx.config), new AbortController().signal), /mismatch/);
    assert.throws(() => readFileSync(destination));
    ledger.close();
  } finally { fx.cleanup(); }
});

test('recovered copy accepts an already published matching destination', async () => {
  const fx = fixture();
  try {
    const source = join(fx.config.readRoots[0]!, 'source.txt');
    const destination = join(fx.config.writeRoots[0]!, 'copy.txt');
    writeFileSync(source, 'recovery content');
    const ledger = new Ledger(fx.config.stateDir);
    ledger.submit({ kind: 'copy_file', source, destination });
    const first = ledger.claim()!;
    await execute(first, new ExecutionPolicy(fx.config), new AbortController().signal);
    ledger.close();
    const resumed = new Ledger(fx.config.stateDir);
    resumed.recover();
    const second = resumed.claim()!;
    const result = JSON.parse(await execute(second, new ExecutionPolicy(fx.config), new AbortController().signal));
    assert.equal(result.recovered, true);
    resumed.finish(second.id, 'succeeded', JSON.stringify(result), null);
    assert.equal(resumed.get(second.id)?.status, 'succeeded');
    resumed.close();
  } finally { fx.cleanup(); }
});
