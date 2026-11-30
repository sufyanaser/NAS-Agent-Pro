import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { Daemon } from '../src/daemon.js';
import { Ledger } from '../src/ledger.js';
import { clearStop, setStop } from '../src/desktop-guard.js';
import type { Config, Job } from '../src/types.js';

function fixture(extra: Partial<Config> = {}): { root: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-daemon-test-'));
  const input = join(root, 'input');
  const output = join(root, 'output');
  mkdirSync(input); mkdirSync(output);
  return {
    root,
    config: { stateDir: join(root, 'state'), readRoots: [input], writeRoots: [output], pollMs: 50, mcpServers: [], ...extra },
    cleanup: () => {
      const target = resolve(root);
      if (target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('nas-daemon-test-')) rmSync(target, { recursive: true, force: true });
    },
  };
}

async function until(check: () => boolean, label: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

/** Runs until aborted, like a long copy or browser task would. */
const blocking = (_job: Job, _policy: unknown, signal: AbortSignal): Promise<string> => new Promise((_, reject) => {
  if (signal.aborted) { reject(new Error('aborted')); return; }
  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
});

test('daemon loop executes a real copy job and releases its lock on stop', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  try {
    const source = join(fx.config.readRoots[0]!, 'a.txt');
    const destination = join(fx.config.writeRoots[0]!, 'b.txt');
    writeFileSync(source, 'daemon content');
    const id = ledger.submit({ kind: 'copy_file', source, destination });
    const daemon = new Daemon(fx.config, { handleSignals: false });
    const seen: string[] = [];
    daemon.events.subscribe((event) => seen.push(event.type));
    const running = daemon.run();
    await until(() => ledger.get(id)?.status === 'succeeded', 'copy to succeed');
    assert.equal(readFileSync(destination, 'utf8'), 'daemon content');
    assert.equal(existsSync(join(fx.config.stateDir, 'daemon.lock')), true);
    daemon.stop();
    await running;
    assert.equal(existsSync(join(fx.config.stateDir, 'daemon.lock')), false);
    assert.deepEqual(ledger.events(id).map((event) => event.event), ['submitted', 'started', 'succeeded']);
    assert.deepEqual(seen, ['daemon.started', 'task.started', 'task.finished', 'daemon.stopping']);
  } finally { ledger.close(); fx.cleanup(); }
});

test('cancel during execution ends the job as cancelled, not requeued', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  try {
    const id = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'x') });
    const daemon = new Daemon(fx.config, { handleSignals: false, execute: blocking });
    const running = daemon.run();
    await until(() => ledger.get(id)?.status === 'running', 'job to start');
    assert.equal(ledger.cancel(id), true);
    await until(() => ledger.get(id)?.status === 'cancelled', 'job to cancel');
    daemon.stop();
    await running;
    assert.equal(ledger.get(id)?.status, 'cancelled');
  } finally { ledger.close(); fx.cleanup(); }
});

test('halt returns the running job to the queue and resume completes it', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  try {
    const id = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'x') });
    const daemon = new Daemon(fx.config, { handleSignals: false,
      execute: (job, policy, signal) => job.attempts === 1 ? blocking(job, policy, signal) : Promise.resolve('{"verified":true}') });
    const running = daemon.run();
    await until(() => ledger.get(id)?.status === 'running', 'job to start');
    ledger.setHalted(true);
    await until(() => ledger.get(id)?.status === 'queued', 'job to return to queue');
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(ledger.get(id)?.status, 'queued', 'halted daemon must not claim work');
    ledger.setHalted(false);
    await until(() => ledger.get(id)?.status === 'succeeded', 'job to finish after resume');
    assert.equal(ledger.get(id)?.attempts, 2);
    assert.ok(ledger.events(id).some((event) => event.event === 'requeued'));
    daemon.stop();
    await running;
  } finally { ledger.close(); fx.cleanup(); }
});

test('graceful stop requeues the running job and the next daemon resumes it', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  try {
    const id = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'x') });
    const first = new Daemon(fx.config, { handleSignals: false, execute: blocking });
    const firstRun = first.run();
    await until(() => ledger.get(id)?.status === 'running', 'job to start');
    first.stop();
    await firstRun;
    assert.equal(ledger.get(id)?.status, 'queued');
    const second = new Daemon(fx.config, { handleSignals: false, execute: async () => '{"verified":true}' });
    const secondRun = second.run();
    await until(() => ledger.get(id)?.status === 'succeeded', 'job to finish in second daemon');
    second.stop();
    await secondRun;
    assert.equal(ledger.get(id)?.attempts, 2);
  } finally { ledger.close(); fx.cleanup(); }
});

test('startup recovers a job left running by a crash and the retry limit bounds it', async () => {
  const fx = fixture({ maxAttempts: 2 });
  let ledger = new Ledger(fx.config.stateDir, { maxAttempts: 2 });
  try {
    const id = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'x') });
    assert.equal(ledger.claim()?.id, id);
    ledger.close();
    // The process died here: the row is still 'running' and nothing owns it.
    const crashing = new Daemon(fx.config, { handleSignals: false, execute: blocking });
    const crashRun = crashing.run();
    ledger = new Ledger(fx.config.stateDir, { maxAttempts: 2 });
    await until(() => ledger.get(id)?.attempts === 2 && ledger.get(id)?.status === 'running', 'recovered job to restart');
    assert.ok(ledger.events(id).some((event) => event.event === 'recovered'));
    crashing.stop();
    await crashRun;
    assert.equal(ledger.get(id)?.status, 'failed', 'second interruption reaches the limit');
    assert.match(ledger.get(id)?.error ?? '', /Retry limit reached after 2 attempts/);
    const idle = new Daemon(fx.config, { handleSignals: false, execute: async () => '{}' });
    const idleRun = idle.run();
    await new Promise((done) => setTimeout(done, 200));
    idle.stop();
    await idleRun;
    assert.equal(ledger.get(id)?.status, 'failed', 'a failed job is never retried');
  } finally { ledger.close(); fx.cleanup(); }
});

test('an execution error fails the job once and the daemon keeps serving', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  try {
    const bad = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'missing.txt') });
    const good = join(fx.config.readRoots[0]!, 'present.txt');
    writeFileSync(good, 'ok');
    const next = ledger.submit({ kind: 'verify_file', source: good });
    const daemon = new Daemon(fx.config, { handleSignals: false });
    const running = daemon.run();
    await until(() => ledger.get(next)?.status === 'succeeded', 'second job to succeed');
    daemon.stop();
    await running;
    assert.equal(ledger.get(bad)?.status, 'failed');
    assert.equal(ledger.get(bad)?.attempts, 1);
  } finally { ledger.close(); fx.cleanup(); }
});


test('desktop emergency stop blocks queued jobs until both owner stop switches are cleared', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  let calls = 0;
  const daemon = new Daemon(fx.config, { handleSignals: false, execute: async () => { calls += 1; return '{}'; } });
  setStop(fx.config.stateDir, 'PC', 'test stop');
  const id = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'x') });
  const running = daemon.run();
  try {
    await new Promise((done) => setTimeout(done, 180));
    assert.equal(ledger.get(id)?.status, 'queued');
    assert.equal(calls, 0);
    ledger.setHalted(true);
    clearStop(fx.config.stateDir);
    await new Promise((done) => setTimeout(done, 180));
    assert.equal(ledger.get(id)?.status, 'queued');
    assert.equal(calls, 0);
    ledger.setHalted(false);
    await until(() => ledger.get(id)?.status === 'succeeded', 'job after owner resume');
    assert.equal(calls, 1);
  } finally {
    daemon.stop();
    await running;
    ledger.close();
    fx.cleanup();
  }
});

test('desktop emergency stop cancels an active queued job without automatically retrying it on resume', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  let calls = 0;
  const daemon = new Daemon(fx.config, { handleSignals: false, execute: (job, policy, signal) => { calls += 1; return blocking(job, policy, signal); } });
  const id = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'x') });
  const running = daemon.run();
  try {
    await until(() => calls === 1, 'job execution');
    setStop(fx.config.stateDir, 'PC', 'test active stop');
    await until(() => ledger.get(id)?.status === 'cancelled', 'desktop stop cancellation');
    assert.match(ledger.get(id)?.error ?? '', /desktop emergency stop/);
    clearStop(fx.config.stateDir);
    await new Promise((done) => setTimeout(done, 180));
    assert.equal(ledger.get(id)?.status, 'cancelled');
    assert.equal(calls, 1);
  } finally {
    daemon.stop();
    await running;
    ledger.close();
    fx.cleanup();
  }
});


test('halt observed after executor completion never automatically replays the completed job', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  let calls = 0;
  const daemon = new Daemon(fx.config, { handleSignals: false, execute: async () => {
    calls += 1; ledger.setHalted(true); return '{"completed":true}';
  } });
  const id = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'x') });
  const running = daemon.run();
  try {
    await until(() => ledger.get(id)?.status === 'cancelled', 'terminal completion after halt');
    assert.match(ledger.get(id)?.error ?? '', /no automatic retry/);
    ledger.setHalted(false);
    await new Promise((done) => setTimeout(done, 180));
    assert.equal(calls, 1);
    assert.equal(ledger.get(id)?.attempts, 1);
  } finally { daemon.stop(); await running; ledger.close(); fx.cleanup(); }
});

test('shutdown observed after executor completion does not requeue completed work', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const daemon: Daemon = new Daemon(fx.config, { handleSignals: false, execute: async () => {
    daemon.stop(); return '{"completed":true}';
  } });
  const id = ledger.submit({ kind: 'verify_file', source: join(fx.config.readRoots[0]!, 'x') });
  try {
    await daemon.run();
    assert.equal(ledger.get(id)?.status, 'cancelled');
    assert.match(ledger.get(id)?.error ?? '', /no automatic retry/);
    assert.equal(ledger.get(id)?.attempts, 1);
  } finally { ledger.close(); fx.cleanup(); }
});
