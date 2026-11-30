import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ActivityLog, activityLogDir, redact, renderEntry, type ActivityEntry } from '../src/activity-log.js';
import { AgentEvents, type AgentEvent } from '../src/events.js';
import { ExecutionPolicy } from '../src/policy.js';
import { SessionService } from '../src/sessions.js';
import { openStore } from '../src/store.js';
import type { Config } from '../src/types.js';

const SESSION = '11111111-2222-4333-8444-555555555555';
const at = (second: number): string => new Date(Date.UTC(2026, 10, 27, 9, 0, second)).toISOString();

function started(id: string, over: Partial<Extract<AgentEvent, { type: 'run.started' }>> = {}): AgentEvent {
  return { type: 'run.started', at: at(0), id, sessionId: SESSION, origin: 'remote', command: 'shell', workspace: 'G:\\PROJECTS\\NNS Reels', detail: 'Get-ChildItem', project: 'NNS Reels', label: 'NNS Reels / LocalSend', via: 'direct', ...over };
}

function fixture(): { dir: string; log: ActivityLog; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'nas-activity-test-'));
  const log = new ActivityLog(join(dir, 'logs', 'activity'));
  return { dir: log.dir, log, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('redact removes credentials and keeps ordinary text', () => {
  const text = 'curl -H "Authorization: Bearer abcdefghijklmnop1234" https://x ; $env:API_KEY = "supersecretvalue"; token=abc123def; key sk-abcdefghijklmnopqrstu; ghp_abcdefghijklmnopqrstuvwxyz0123; Get-Process';
  const out = redact(text);
  for (const secret of ['abcdefghijklmnop1234', 'supersecretvalue', 'abc123def', 'sk-abcdefghijklmnopqrstu', 'ghp_abcdefghijklmnopqrstuvwxyz0123']) assert.ok(!out.includes(secret), secret);
  assert.ok(out.includes('Get-Process') && out.includes('https://x'));
  assert.equal(redact('sha256 of the file is 3f1a'), 'sha256 of the file is 3f1a');
});

test('a finished run is logged once, with its project, conversation, output and how it was allowed', () => {
  const fx = fixture();
  try {
    fx.log.handle(started('r1', { via: 'approved', detail: 'Remove-Item .\\_work -Recurse; $token = "hunter2hunter2"' }));
    fx.log.handle({ type: 'run.output', at: at(1), id: 'r1', tail: 'partial' });
    fx.log.handle({ type: 'run.output', at: at(2), id: 'r1', tail: 'done: 3 items' });
    assert.equal(fx.log.entries().length, 0, 'nothing is written before the run ends');
    fx.log.handle({ type: 'run.finished', at: at(3), id: 'r1', status: 'succeeded', exitCode: 0, durationMs: 3_000 });

    const entry = fx.log.entries().at(-1)!;
    assert.equal(entry.kind, 'run');
    assert.equal(entry.project, 'NNS Reels');
    assert.equal(entry.label, 'NNS Reels / LocalSend');
    assert.equal(entry.via, 'approved');
    assert.equal(entry.output, 'done: 3 items');
    assert.ok(!JSON.stringify(entry).includes('hunter2hunter2'), 'the script is redacted');

    const day = readdirSync(fx.dir).find((name) => name.endsWith('.jsonl'))!;
    const lines = readFileSync(join(fx.dir, day), 'utf8').trim().split('\n');
    assert.equal(lines.length, 1);
    assert.equal((JSON.parse(lines[0]!) as ActivityEntry).id, 'r1');

    const latest = readFileSync(join(fx.dir, 'latest.md'), 'utf8');
    assert.match(latest, /recent activity \(handoff\)/);
    assert.match(latest, /Project: NNS Reels · Conversation: NNS Reels \/ LocalSend/);
    assert.match(latest, /SUCCEEDED \(exit 0\) in 3\.0 s/);
    assert.match(latest, /approved for this script/);

    const conversation = readdirSync(join(fx.dir, 'conversations'));
    assert.equal(conversation.length, 1);
    assert.match(conversation[0]!, /^NNS-Reels-LocalSend-11111111\.md$/);
    assert.match(readFileSync(join(fx.dir, 'conversations', conversation[0]!), 'utf8'), /^# NNS Reels \/ LocalSend — NNS Reels/);
  } finally { fx.cleanup(); }
});

test('an approval request is logged with why it was held; the decision is not claimed', () => {
  const fx = fixture();
  try {
    fx.log.handle({ type: 'approval.requested', at: at(5), id: 'a1', origin: 'remote', action: 'shell', detail: '[deletes recursively] in G:\\x: Remove-Item .\\a -Recurse', sessionId: SESSION, project: 'x',
      reasons: ['deletes recursively, by force or by wildcard'], standing: true });
    const text = renderEntry(fx.log.entries().at(-1)!);
    assert.match(text, /approval requested \(shell\)/);
    assert.match(text, /held because it deletes recursively/);
    assert.match(text, /covers later scripts of this kind/);
    assert.match(text, /the decision is the owner's, on the PC/);
  } finally { fx.cleanup(); }
});

test('a run still open when the log closes is recorded as interrupted; latest.md survives a restart', () => {
  const fx = fixture();
  try {
    fx.log.handle(started('r2'));
    fx.log.close();
    const entry = fx.log.entries().at(-1)!;
    assert.equal(entry.status, 'interrupted');
    assert.match(entry.output ?? '', /the daemon stopped while it ran/);

    const again = new ActivityLog(fx.dir);
    assert.equal(again.entries().length, 1, 'the newest entries are read back from the daily file');
    assert.match(readFileSync(join(fx.dir, 'latest.md'), 'utf8'), /INTERRUPTED/);
  } finally { fx.cleanup(); }
});

test('the log follows an event source, never throws, and keeps only the newest entries', () => {
  const fx = fixture();
  try {
    const events = new AgentEvents();
    fx.log.attach(events);
    for (let index = 0; index < 55; index += 1) {
      events.emit(started(`n${index}`, { at: at(index % 60) }));
      events.emit({ type: 'run.finished', at: at(index % 60), id: `n${index}`, status: 'failed', exitCode: 1, durationMs: 10 });
    }
    assert.equal(fx.log.entries().length, 40);
    fx.log.close();
    events.emit({ type: 'run.finished', at: at(1), id: 'after-close', status: 'succeeded', exitCode: 0, durationMs: 1 });
    assert.ok(existsSync(join(fx.dir, 'latest.md')));
    const broken = new ActivityLog(join(fx.dir, 'latest.md', 'cannot', 'exist'));
    assert.doesNotThrow(() => broken.handle(started('x')));
    assert.doesNotThrow(() => broken.handle({ type: 'run.finished', at: at(1), id: 'x', status: 'succeeded', exitCode: 0, durationMs: 1 }));
  } finally { fx.cleanup(); }
});

test('the log directory is beside the state directory unless the environment names one', () => {
  assert.equal(activityLogDir({ stateDir: join('G:\\', 'proj', 'data') }, {}), join('G:\\', 'proj', 'logs', 'activity'));
  assert.equal(activityLogDir({ stateDir: join('G:\\', 'proj', 'data') }, { NAS_AGENT_ACTIVITY_DIR: 'D:\\logs' }), 'D:\\logs');
});

test('sessions: a client names the conversation once, and runs carry project, conversation and work item', () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-activity-session-'));
  const work = join(root, 'NNS Reels');
  mkdirSync(work);
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [] };
  const db = openStore(config.stateDir);
  try {
    const sessions = new SessionService({ db, stateDir: config.stateDir, policy: new ExecutionPolicy(config), config, origin: 'remote', commands: [] });
    const first = sessions.ensure(work);
    assert.equal(first.label, null);
    assert.deepEqual(sessions.contextOf(first), { project: 'NNS Reels' });
    const named = sessions.ensure(work, '  NNS Reels / LocalSend port 33317 error  ');
    assert.equal(named.id, first.id, 'the folder keeps its session');
    assert.equal(named.label, 'NNS Reels / LocalSend port 33317 error');
    assert.equal(sessions.ensure(work).label, 'NNS Reels / LocalSend port 33317 error', 'a later call without a name keeps it');
    assert.deepEqual(sessions.contextOf(named), { project: 'NNS Reels', label: 'NNS Reels / LocalSend port 33317 error' });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});
