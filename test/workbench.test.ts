import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { assertNotSensitive, isSecretName, sensitiveReason } from '../src/path-guard.js';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { guardArguments, redactListing, redactResult } from '../src/hub-guard.js';
import { applyHunks, parsePatch } from '../src/patch.js';
import { createWorkbenches } from '../src/workbench.js';
import { Ledger } from '../src/ledger.js';
import { createNasMcpServer } from '../src/mcp-server.js';
import { McpHub } from '../src/mcp-hub.js';
import { looksLikeSecret } from '../src/memory.js';
import type { CommandSpec, Config } from '../src/types.js';

const GIT = 'C:\\Program Files\\Git\\cmd\\git.exe';

function fixture(extra: Partial<Config> = {}): { root: string; work: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-bench-test-'));
  const work = join(root, 'work');
  mkdirSync(work);
  const node = (name: string, script: string, timeoutMs = 20_000): [string, CommandSpec] =>
    [name, { executable: process.execPath, fixedArgs: ['-e', script], allowExtraArgs: false, shell: false, timeoutMs }];
  const commands: Record<string, CommandSpec> = Object.fromEntries([
    node('check-ok', "console.log('all good')"),
    node('check-fail', "console.error('broken'); process.exit(3)"),
    node('slow', "setTimeout(()=>console.log('finished slowly'),2500)"),
    ['cmd-shell', { executable: 'C:\\Windows\\System32\\cmd.exe', fixedArgs: [], allowExtraArgs: true, shell: true, timeoutMs: 5_000 }],
  ]);
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], commands, ...extra };
  return { root, work, config, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const text = (reply: { content: unknown }): Record<string, unknown> => JSON.parse(((reply.content as { text: string }[])[0])!.text) as Record<string, unknown>;

test('path guard recognises credentials and tricky Windows path shapes', () => {
  for (const name of ['.env', '.env.local', 'id_rsa', 'server.pem', 'api-token.json', 'tokens.txt', 'credentials.json', '.npmrc', 'auth.json', 'openclaw.json', 'remote-device.token', 'Login Data']) {
    assert.equal(isSecretName(name), true, name);
  }
  for (const name of ['index.ts', 'tokenizer.ts', 'README.md', 'package.json', 'environment.ts', 'secretary.md']) assert.equal(isSecretName(name), false, name);
  assert.ok(sensitiveReason('C:\\Users\\x\\.ssh\\config'));
  assert.ok(sensitiveReason('C:\\Users\\x\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cookies'));
  assert.ok(sensitiveReason('G:\\proj\\data\\browser-profiles\\chatgpt\\x'));
  assert.ok(sensitiveReason('G:\\proj\\.git\\config'));
  assert.equal(sensitiveReason('G:\\proj\\src\\index.ts'), undefined);
  assert.throws(() => assertNotSensitive('C:\\proj\\.env.'), /dot or space/);
  assert.throws(() => assertNotSensitive('C:\\proj\\file.txt:hidden'), /alternate data/);
  assert.throws(() => assertNotSensitive('\\\\?\\C:\\proj\\a.txt'), /device and extended/);
  assert.throws(() => assertNotSensitive('C:\\proj\\NUL'), /device names/);
});

test('policy refuses credential files and configured protected paths even inside permitted roots', () => {
  const fx = fixture();
  try {
    const secret = join(fx.work, '.env'); writeFileSync(secret, 'KEY=value');
    const keep = join(fx.work, 'private'); mkdirSync(keep); writeFileSync(join(keep, 'notes.txt'), 'x');
    writeFileSync(join(fx.work, 'ok.txt'), 'fine');
    const policy = new ExecutionPolicy({ ...fx.config, protectedPaths: [keep] });
    assert.throws(() => policy.read(secret), /Protected/);
    assert.throws(() => policy.existingWrite(secret), /Protected/);
    assert.throws(() => policy.writable(join(fx.work, '.npmrc')), /Protected/);
    assert.throws(() => policy.read(join(keep, 'notes.txt')), /protected/);
    assert.equal(policy.read(join(fx.work, 'ok.txt')).endsWith('ok.txt'), true);
  } finally { fx.cleanup(); }
});

test('hub guard checks every path argument and hides credential entries from listings', () => {
  const fx = fixture();
  try {
    const outside = mkdtempSync(join(tmpdir(), 'nas-bench-outside-'));
    const small: Config = { ...fx.config, readRoots: [fx.work], writeRoots: [fx.work] };
    const policy = new ExecutionPolicy(small);
    writeFileSync(join(fx.work, 'a.txt'), 'a');
    guardArguments(policy, 'read_file', { path: join(fx.work, 'a.txt') });
    guardArguments(policy, 'write_file', { path: join(fx.work, 'new.txt'), content: 'x' });
    guardArguments(policy, 'create_directory', { path: join(fx.work, 'deep', 'er', 'dir') });
    assert.throws(() => guardArguments(policy, 'read_file', { path: join(outside, 'x.txt') }), /outside|exist|ENOENT/);
    assert.throws(() => guardArguments(policy, 'write_file', { path: join(outside, 'x.txt'), content: 'x' }), /outside permitted/);
    assert.throws(() => guardArguments(policy, 'write_file', { path: join(fx.work, '.env'), content: 'x' }), /Protected/);
    assert.throws(() => guardArguments(policy, 'move_file', { source: join(fx.work, 'a.txt'), destination: join(outside, 'b.txt') }), /outside permitted/);
    assert.throws(() => guardArguments(policy, 'read_multiple_files', { paths: [join(fx.work, 'a.txt'), join(fx.work, 'a.txt', '..', '..', 'x.txt')] }), /outside|exist/);
    assert.throws(() => guardArguments(policy, 'browser_navigate', { url: 'file:///C:/Windows/win.ini' }), /file: URLs/);
    assert.throws(() => guardArguments(policy, 'read_file', { path: 'relative\\x.txt' }), /absolute path/);
    // A bare word would be resolved by the hosted server against its own folder (which can be the state folder).
    assert.throws(() => guardArguments(policy, 'list_directory', { path: 'data' }), /absolute path/);
    assert.throws(() => guardArguments(policy, 'read_file', { path: 'package.json' }), /absolute path/);
    assert.throws(() => guardArguments(policy, 'write_file', { path: 'x.txt', content: 'x' }), /absolute path/);
    assert.throws(() => guardArguments(policy, 'tool_x', { nested: { deeper: [{ cwd: 'C:\\Windows' }] } }), /outside permitted/);
    guardArguments(policy, 'browser_take_screenshot', { filename: 'shot.png' });
    guardArguments(policy, 'browser_click', { element: 'Send', ref: 'e12' });
    const listing = ['[DIR] src', '[FILE] .env', '[FILE] package.json', 'C:\\proj\\id_rsa', '[FILE] notes.txt'].join('\n');
    assert.equal(redactListing(listing), ['[DIR] src', '[hidden by path guard]', '[FILE] package.json', '[hidden by path guard]', '[FILE] notes.txt'].join('\n'));
    const redacted = redactResult('list_directory', { content: [{ type: 'text', text: listing }] }) as { content: { text: string }[] };
    assert.ok(!redacted.content[0]!.text.includes('.env'));
    assert.equal((redactResult('read_file', { content: [{ type: 'text', text: '.env' }] }) as { content: { text: string }[] }).content[0]!.text, '.env');
    rmSync(outside, { recursive: true, force: true });
  } finally { fx.cleanup(); }
});

test('patch parser and applier handle context, insertions, CRLF and mismatches', () => {
  const original = 'one\ntwo\nthree\nfour\n';
  const patch = '--- a/f.txt\n+++ b/f.txt\n@@ -2,2 +2,3 @@\n two\n-three\n+THREE\n+three and a half\n four\n';
  const [file] = parsePatch(patch);
  assert.equal(file!.oldPath, 'f.txt');
  assert.equal(applyHunks(original, file!.hunks), 'one\ntwo\nTHREE\nthree and a half\nfour\n');
  assert.equal(applyHunks(original.replace(/\n/g, '\r\n'), file!.hunks), 'one\r\ntwo\r\nTHREE\r\nthree and a half\r\nfour\r\n');
  const shifted = applyHunks('zero\nzero2\n' + original, file!.hunks);
  assert.ok(shifted.includes('THREE'), 'a hunk is found at a nearby position');
  const insert = parsePatch('--- a/f.txt\n+++ b/f.txt\n@@ -2,0 +3,1 @@\n+after two\n')[0]!;
  assert.equal(applyHunks(original, insert.hunks), 'one\ntwo\nafter two\nthree\nfour\n');
  const created = parsePatch('--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+hello\n+world\n')[0]!;
  assert.equal(created.oldPath, null);
  assert.equal(applyHunks('', created.hunks), 'hello\nworld\n');
  assert.throws(() => applyHunks('completely\ndifferent\n', file!.hunks), /does not match/);
  assert.throws(() => parsePatch('not a patch'), /no file sections/);
  assert.throws(() => parsePatch('rename from a\nrename to b\n'), /Renames/);
});

test('sessions: files, patches, checkpoints and rollback with conflict detection', async () => {
  const fx = fixture();
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config));
  const sessions = benches.local.sessions!;
  try {
    writeFileSync(join(fx.work, 'a.txt'), 'alpha\r\nbeta\r\n');
    const session = sessions.open({ workspace: fx.work, label: 'test' });
    assert.equal(sessions.list().length, 1);
    const read = sessions.readFile(session.id, 'a.txt');
    assert.equal(read.lineEnding, 'crlf');
    assert.equal(read.lineCount, 2);
    const checkpoint = sessions.checkpoint(session.id, 'start');
    // Edits keep the file's line endings even though the caller typed LF.
    await sessions.edit(session.id, 'a.txt', 'alpha\nbeta', 'ALPHA\nBETA');
    assert.equal(readFileSync(join(fx.work, 'a.txt'), 'utf8'), 'ALPHA\r\nBETA\r\n');
    await assert.rejects(sessions.edit(session.id, 'a.txt', 'missing text', 'x'), /not found/);
    await assert.rejects(sessions.write(session.id, 'a.txt', 'z', '0'.repeat(64)), /sha256 mismatch/);
    await sessions.write(session.id, 'sub/dir/new.txt', 'created');
    await sessions.patch(session.id, '--- a/sub/dir/new.txt\n+++ b/sub/dir/new.txt\n@@ -1 +1 @@\n-created\n+patched\n');
    assert.equal(readFileSync(join(fx.work, 'sub', 'dir', 'new.txt'), 'utf8'), 'patched');
    // A patch that fails halfway changes nothing.
    await assert.rejects(sessions.patch(session.id, '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-ALPHA\n+first\n--- a/sub/dir/new.txt\n+++ b/sub/dir/new.txt\n@@ -1 +1 @@\n-wrong\n+x\n'), /does not match/);
    assert.equal(readFileSync(join(fx.work, 'a.txt'), 'utf8'), 'ALPHA\r\nBETA\r\n');
    await sessions.delete(session.id, 'a.txt');
    assert.equal(existsSync(join(fx.work, 'a.txt')), false);
    const info = sessions.info(session.id) as { changeCount: number; verified: boolean };
    assert.ok(info.changeCount >= 4);
    assert.equal(info.verified, false);

    // A change made outside the session after the checkpoint is a conflict: nothing is touched.
    writeFileSync(join(fx.work, 'sub', 'dir', 'new.txt'), 'edited by someone else');
    const blocked = await sessions.rollback(session.id, { checkpointId: Number(checkpoint.id) });
    assert.ok((blocked.conflicts as string[]).length > 0);
    assert.equal(blocked.rolledBack, 0);
    assert.equal(existsSync(join(fx.work, 'a.txt')), false);
    const forced = await sessions.rollback(session.id, { checkpointId: Number(checkpoint.id) }, true);
    assert.ok(Number(forced.rolledBack) >= 4);
    assert.equal(readFileSync(join(fx.work, 'a.txt'), 'utf8'), 'alpha\r\nbeta\r\n');
    assert.equal(existsSync(join(fx.work, 'sub', 'dir', 'new.txt')), false, 'a created file is removed by the rollback');

    // The same flow without outside interference rolls back cleanly.
    await sessions.write(session.id, 'x.txt', 'one');
    await sessions.write(session.id, 'x.txt', 'two');
    const clean = await sessions.rollback(session.id, { all: true });
    assert.deepEqual(clean.conflicts, []);
    assert.equal(existsSync(join(fx.work, 'x.txt')), false);
  } finally { await benches.close(); fx.cleanup(); }
});

test('sessions refuse credentials, escapes and binary files, and keep origins apart', async () => {
  const fx = fixture({ remote: { relayUrl: 'https://relay.example', readRoots: [], writeRoots: [], allowedKinds: [],
    interactive: { sessions: true, commands: ['check-ok', 'cmd-shell'], git: false, memory: true, browser: false, computer: false, bridge: false } } });
  const remoteRoot = join(fx.root, 'remote'); mkdirSync(remoteRoot);
  fx.config.remote!.readRoots = [remoteRoot]; fx.config.remote!.writeRoots = [remoteRoot];
  const local = new ExecutionPolicy(fx.config);
  const benches = createWorkbenches(fx.config, local, remotePolicy(fx.config));
  const sessions = benches.local.sessions!;
  try {
    writeFileSync(join(fx.work, '.env'), 'SECRET=1');
    writeFileSync(join(fx.work, 'bin.dat'), Buffer.from([1, 2, 0, 3]));
    writeFileSync(join(fx.work, 'tokens.json'), '{}');
    const session = sessions.open({ workspace: fx.work });
    assert.throws(() => sessions.readFile(session.id, '.env'), /Protected/);
    assert.throws(() => sessions.readFile(session.id, '..\\outside.txt'), /outside the workspace/);
    assert.throws(() => sessions.readFile(session.id, 'tokens.json'), /Protected/);
    assert.throws(() => sessions.readFile(session.id, 'bin.dat'), /Binary/);
    await assert.rejects(sessions.write(session.id, '.env', 'x'), /Protected/);
    await assert.rejects(sessions.write(session.id, '.git/config', 'x'), /Protected|not editable/);
    await assert.rejects(sessions.write(session.id, 'node_modules/x/index.js', 'x'), /not editable/);
    assert.ok(!(sessions.listDir(session.id).entries as { name: string }[]).some((entry) => entry.name === '.env'));
    assert.ok(!(sessions.search(session.id, { text: 'SECRET' }).matches as unknown[]).length);

    // The remote connection has its own sessions, a narrower root and a narrower command list.
    const remote = benches.remote!.sessions!;
    assert.throws(() => remote.open({ workspace: fx.work }), /outside permitted roots/);
    const remoteSession = remote.open({ workspace: remoteRoot });
    assert.throws(() => sessions.info(remoteSession.id), /Unknown session/);
    assert.throws(() => remote.info(session.id), /Unknown session/);
    assert.deepEqual(remote.availableCommands(), ['check-ok'], 'a command interpreter is never available, and unlisted commands are not');
    await assert.rejects(remote.runCommand(remoteSession.id, 'check-fail'), /not enabled/);
    await assert.rejects(remote.runCommand(remoteSession.id, 'cmd-shell'), /interpreter/);
  } finally { await benches.close(); fx.cleanup(); }
});

test('sessions: commands run in the background, are polled, verified and cancelled', async () => {
  const fx = fixture();
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config));
  const sessions = benches.local.sessions!;
  try {
    const session = sessions.open({ workspace: fx.work });
    const ok = await sessions.runCommand(session.id, 'check-ok', [], 10);
    assert.equal(ok.status, 'succeeded');
    assert.match(ok.output, /all good/);
    const failed = await sessions.runCommand(session.id, 'check-fail', [], 10);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.exitCode, 3);
    await assert.rejects(sessions.runCommand(session.id, 'check-ok', ['extra'], 1), /does not accept extra/);
    await assert.rejects(sessions.runCommand(session.id, 'cmd-shell', [], 1), /interpreter/);
    // A slow command returns "running" first and is then polled to its end.
    const started = await sessions.runCommand(session.id, 'slow', [], 0);
    assert.equal(started.status, 'running');
    const finished = await sessions.runStatus(started.id, 10);
    assert.equal(finished.status, 'succeeded');
    assert.match(finished.output, /finished slowly/);
    // Verification records whether the current state passed, and goes stale after the next change.
    let verification = await sessions.verify(session.id, ['check-ok'], 10);
    assert.equal(verification.status, 'succeeded');
    assert.equal((sessions.info(session.id) as { verified: boolean }).verified, true);
    await sessions.write(session.id, 'later.txt', 'changed after verification');
    assert.equal((sessions.info(session.id) as { verified: boolean }).verified, false);
    verification = await sessions.verify(session.id, ['check-ok', 'check-fail'], 10);
    assert.equal(verification.status, 'failed');
    assert.match(verification.output, /check-fail: FAIL/);
    assert.equal((sessions.info(session.id) as { verified: boolean }).verified, false);
    // Cancellation.
    const again = await sessions.runCommand(session.id, 'slow', [], 0);
    assert.equal(sessions.cancelRun(again.id), true);
    const cancelled = await sessions.runStatus(again.id, 5);
    assert.equal(cancelled.status, 'cancelled');
    // A daemon restart leaves no command running.
    sessions.close(session.id);
    assert.throws(() => sessions.readFile(session.id, 'later.txt'), /closed/);
  } finally { await benches.close(); fx.cleanup(); }
});

test('git: init, add, commit, diff and log; credentials are never staged; no repository is borrowed from a parent', { skip: !existsSync(GIT) }, async () => {
  const fx = fixture({ gitExecutable: GIT });
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config));
  const { runGit } = await import('../src/git.js');
  const signal = new AbortController().signal;
  const policy = benches.local.policy;
  const git = (op: Parameters<typeof runGit>[3]) => runGit(fx.config, policy, fx.work, op, signal);
  try {
    // A plain folder inside a repository is not that repository.
    spawnSync(GIT, ['init', '-q'], { cwd: fx.root });
    assert.equal((await git({ op: 'status' })).ok, false);
    assert.equal((await git({ op: 'init' })).ok, true);
    spawnSync(GIT, ['config', 'user.name', 'Test'], { cwd: fx.work });
    spawnSync(GIT, ['config', 'user.email', 'test@example.invalid'], { cwd: fx.work });
    writeFileSync(join(fx.work, 'a.txt'), 'hello\n');
    writeFileSync(join(fx.work, '.env'), 'SECRET=1\n');
    const added = await git({ op: 'add', paths: ['.'] });
    assert.deepEqual(added.refused, ['.env']);
    const status = await git({ op: 'status' });
    assert.ok(status.output.includes('a.txt') && !status.output.includes('.env'));
    const committed = await git({ op: 'commit', message: 'first' });
    assert.equal(committed.ok, true, committed.output);
    writeFileSync(join(fx.work, 'a.txt'), 'hello\nworld\n');
    const diff = await git({ op: 'diff', stat: false, staged: false });
    assert.match(diff.output, /\+world/);
    await assert.rejects(git({ op: 'diff', path: '..\\x', staged: false, stat: false }), /outside the workspace/);
    await assert.rejects(git({ op: 'add', paths: ['.git/config'] }), /Protected|not addressable/);
    assert.match((await git({ op: 'log', limit: 5 })).output, /first/);
    assert.equal((await git({ op: 'branch', name: 'feature/x', create: true })).ok, true);
    assert.match((await git({ op: 'branch', create: true })).output, /feature\/x/);
    // Staging a credential by hand blocks the commit.
    spawnSync(GIT, ['add', '-f', '.env'], { cwd: fx.work });
    const blocked = await git({ op: 'commit', message: 'should not happen' });
    assert.equal(blocked.ok, false);
    assert.deepEqual(blocked.refused, ['.env']);
  } finally { await benches.close(); fx.cleanup(); }
});

test('git tasks queue through the ledger and run under the daemon dispatch, with the same limits', { skip: !existsSync(GIT) }, async () => {
  const fx = fixture({ gitExecutable: GIT });
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  const server = createNasMcpServer(ledger, policy, { config: fx.config });
  const client = new Client({ name: 'git-task-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const { execute } = await import('../src/operations.js');
  try {
    await server.connect(b); await client.connect(a);
    const run = async (operation: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const queued = text(await client.callTool({ name: 'submit_git_task', arguments: { workspace: fx.work, operation } }) as { content: unknown });
      const job = ledger.claim()!;
      assert.equal(job.id, queued.id);
      try {
        const result = await execute(job, policy, new AbortController().signal, fx.config);
        ledger.finish(job.id, 'succeeded', result, null);
      } catch (error) { ledger.finish(job.id, 'failed', null, error instanceof Error ? error.message : String(error)); }
      return text(await client.callTool({ name: 'get_result', arguments: { id: job.id } }) as { content: unknown });
    };
    assert.equal((await run({ op: 'init' })).status, 'succeeded');
    spawnSync(GIT, ['config', 'user.name', 'Test'], { cwd: fx.work });
    spawnSync(GIT, ['config', 'user.email', 'test@example.invalid'], { cwd: fx.work });
    writeFileSync(join(fx.work, 'a.txt'), 'one\n');
    assert.equal((await run({ op: 'add', paths: ['a.txt'] })).status, 'succeeded');
    const committed = await run({ op: 'commit', message: 'queued commit' });
    assert.equal(committed.status, 'succeeded');
    assert.equal(committed.contentTrust, 'untrusted');
    assert.match(((await run({ op: 'log', limit: 3 })).result as { output: string }).output, /queued commit/);
    // Nothing that leaves the machine or rewrites history is expressible as a task.
    const push = await client.callTool({ name: 'submit_git_task', arguments: { workspace: fx.work, operation: { op: 'push' } } });
    assert.equal(push.isError, true);
    assert.equal((await run({ op: 'commit', message: 'again' })).status, 'failed', 'nothing staged: the task fails instead of reporting success');
  } finally { await client.close(); await server.close(); ledger.close(); fx.cleanup(); }
});

test('task memory keeps notes and work items per origin and refuses credentials', async () => {
  const fx = fixture();
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config));
  const memory = benches.local.memory!;
  const sessions = benches.local.sessions!;
  try {
    assert.equal(looksLikeSecret('sk-abcdefghijklmnopqrstuvwxyz123456'), true);
    assert.equal(looksLikeSecret('-----BEGIN RSA PRIVATE KEY-----'), true);
    assert.equal(looksLikeSecret('password = hunter2hunter2hunter2'), true);
    assert.equal(looksLikeSecret('file sha256 ' + 'a'.repeat(64)), false, 'a plain hash is allowed');
    assert.equal(looksLikeSecret('device token ' + 'a'.repeat(64)), true);
    assert.throws(() => memory.saveNote({ title: 'creds', body: 'token: abcdefghijklmnop12345678' }), /credential/);
    const work = memory.startWork({ title: 'Ship the feature', goal: 'Add login page', workspace: fx.work, plan: ['design', 'build'] }) as { id: string };
    memory.saveNote({ title: 'Decision', body: 'We use the existing auth helper in src/auth.ts', tags: ['Decision', 'auth'], workId: work.id });
    memory.saveNote({ title: 'Unrelated', body: 'something else entirely' });
    assert.equal(memory.searchNotes({ query: 'auth helper' }).length, 1);
    assert.equal(memory.searchNotes({ tags: ['decision'] }).length, 1);
    assert.equal(memory.searchNotes({ workId: work.id }).length, 1);
    const session = sessions.open({ workspace: fx.work, workId: work.id });
    await sessions.write(session.id, 'login.txt', 'page');
    memory.updateWork(work.id, { status: 'blocked', summary: 'waiting for design review', note: 'Blocked on review' });
    const resumed = memory.resumeWork(work.id) as { status: string; notes: unknown[]; sessions: { changes: number }[]; plan: string[] };
    assert.equal(resumed.status, 'blocked');
    assert.equal(resumed.notes.length, 2);
    assert.equal(resumed.sessions[0]!.changes, 1);
    assert.deepEqual(resumed.plan, ['design', 'build']);
    assert.equal(memory.listWork('blocked').length, 1);
    const other = createWorkbenches({ ...fx.config }, new ExecutionPolicy(fx.config), undefined, benches.db).local.memory!;
    assert.equal(other.origin, 'local');
    assert.equal(memory.deleteNote((memory.searchNotes({ query: 'something else' })[0] as { id: string }).id), true);
  } finally { await benches.close(); fx.cleanup(); }
});

test('every tool a connection offers states whether it only reads, so the client can decide what needs confirmation', async () => {
  const fx = fixture({ gitExecutable: GIT, bridge: { enabled: true, claudeCode: true, web: { platforms: [], headless: true, minActionDelayMs: 500, responseTimeoutMs: 10_000 } } });
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  const hub = new McpHub([{ name: 'playwright', transport: 'stdio', command: process.execPath, args: [], allowedTools: [], envAllowlist: [] }]);
  const benches = createWorkbenches(fx.config, policy, undefined, undefined, hub);
  const server = createNasMcpServer(ledger, policy, { config: fx.config, workbench: benches.local, hub });
  const client = new Client({ name: 'hints-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const tools = (await client.listTools()).tools;
    assert.ok(tools.length > 40, `${tools.length} tools offered`);
    const unannotated = tools.filter((tool) => typeof tool.annotations?.readOnlyHint !== 'boolean').map((tool) => tool.name);
    assert.deepEqual(unannotated, [], 'every tool carries readOnlyHint');
    const reads = new Set(tools.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name));
    for (const name of ['get_status', 'get_result', 'list_tasks', 'get_capabilities', 'fs_read', 'fs_list', 'fs_search', 'run_status', 'memory_search', 'work_resume', 'search', 'fetch', 'bridge_status', 'bridge_conversations', 'browser_snapshot']) assert.ok(reads.has(name), `${name} is read-only`);
    for (const name of ['submit_task', 'fs_write', 'fs_edit', 'run_command', 'git', 'rollback', 'bridge_send', 'browser_click', 'cancel_task']) assert.ok(!reads.has(name), `${name} is not read-only`);
    assert.equal(tools.find((tool) => tool.name === 'rollback')!.annotations?.destructiveHint, true);
    assert.equal(tools.find((tool) => tool.name === 'fs_delete')!.annotations?.destructiveHint, false, 'a journaled delete can be rolled back');
    for (const tool of tools) assert.ok((tool.description ?? '').length >= 20, `${tool.name} has a real description`);
  } finally { await client.close(); await server.close(); await benches.close(); ledger.close(); await hub.close(); fx.cleanup(); }
});

test('MCP tools: step-by-step session work through a connected client, with hints, and nothing for a connection without the switch', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  const benches = createWorkbenches(fx.config, policy);
  const server = createNasMcpServer(ledger, policy, { config: fx.config, workbench: benches.local });
  const bare = createNasMcpServer(ledger, policy, { config: fx.config });
  const client = new Client({ name: 'bench-test', version: '1.0.0' });
  const bareClient = new Client({ name: 'bare-test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const [c, d] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    await bare.connect(d); await bareClient.connect(c);
    const tools = (await client.listTools()).tools;
    const names = tools.map((tool) => tool.name);
    for (const name of ['session_open', 'fs_read', 'fs_write', 'fs_edit', 'fs_patch', 'run_command', 'verify', 'checkpoint_create', 'rollback', 'memory_save', 'work_resume']) assert.ok(names.includes(name), name);
    assert.equal(tools.find((tool) => tool.name === 'fs_read')!.annotations?.readOnlyHint, true);
    assert.equal(tools.find((tool) => tool.name === 'rollback')!.annotations?.destructiveHint, true);
    assert.equal((await bareClient.listTools()).tools.some((tool) => tool.name.startsWith('fs_')), false);
    const call = async (name: string, args: Record<string, unknown>) => text(await client.callTool({ name, arguments: args }) as { content: unknown });
    const { id } = await call('session_open', { workspace: fx.work }) as { id: string };
    await call('fs_write', { sessionId: id, path: 'hello.txt', content: 'hello world\n' });
    const read = await call('fs_read', { sessionId: id, path: 'hello.txt' });
    assert.equal(read.text, 'hello world');
    assert.equal(read.contentTrust, 'untrusted');
    await call('checkpoint_create', { sessionId: id, name: 'before' });
    await call('fs_edit', { sessionId: id, path: 'hello.txt', oldText: 'world', newText: 'there' });
    assert.equal(readFileSync(join(fx.work, 'hello.txt'), 'utf8'), 'hello there\n');
    const verified = await call('verify', { sessionId: id, checks: ['check-ok'], waitSeconds: 10 });
    assert.equal(verified.status, 'succeeded');
    const denied = await client.callTool({ name: 'fs_read', arguments: { sessionId: id, path: '.env' } });
    assert.equal(denied.isError, true);
    const rolled = await call('rollback', { sessionId: id });
    assert.equal(rolled.rolledBack, 1);
    assert.equal(readFileSync(join(fx.work, 'hello.txt'), 'utf8'), 'hello world\n');
    const caps = await call('get_capabilities', {});
    assert.deepEqual((caps.interactive as { sessions: boolean }).sessions, true);
  } finally {
    await client.close(); await bareClient.close(); await server.close(); await bare.close(); await benches.close(); ledger.close(); fx.cleanup();
  }
});

test('capabilities report the desktop that runs, and say when an approved desktop policy needs a local restart', async () => {
  const fx = fixture();
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  const benches = createWorkbenches(fx.config, policy);
  // The owner approves a policy that grants Notepad after the engine started without any desktop app.
  let live: Config = fx.config;
  const server = createNasMcpServer(ledger, policy, { config: fx.config, workbench: benches.local, getConfig: () => live });
  const client = new Client({ name: 'desktop-caps', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const caps = async () => text(await client.callTool({ name: 'get_capabilities', arguments: {} }) as { content: unknown }) as Record<string, unknown>;
    let now = await caps();
    assert.deepEqual(now.computerUse, []);
    assert.equal(now.desktopRestartRequired, false);
    live = { ...fx.config, computerUse: { enabled: true, allowedApps: ['notepad.exe'] } };
    assert.equal(benches.invalidateDesktopPolicy(live), true);
    now = await caps();
    assert.deepEqual(now.computerUse, [], 'no app is reported while no desktop control runs');
    assert.equal(now.desktopRestartRequired, true, 'the approved policy waits for a local restart, and says so');
    assert.equal((now.interactive as { orchestrator: boolean }).orchestrator, false);
  } finally {
    await client.close(); await server.close(); await benches.close(); ledger.close(); fx.cleanup();
  }
});

test('remote capabilities follow the running desktop tier and invalidate on policy change', async () => {
  const fx = fixture({ computerUse: { enabled: true, allowedApps: ['notes.exe'], apps: { 'notes.exe': 'observe' } },
    remote: { relayUrl: 'https://relay.example', readRoots: [], writeRoots: [], allowedKinds: [],
      interactive: { sessions: true, commands: [], git: false, memory: false, browser: false, computer: true, bridge: false, desktop: { 'notes.exe': 'interact' } } } });
  const ledger = new Ledger(fx.config.stateDir);
  const policy = remotePolicy(fx.config)!;
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config), policy);
  const server = createNasMcpServer(ledger, policy, { origin: 'remote', workbench: benches.remote });
  const client = new Client({ name: 'remote-caps', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const caps = async () => text(await client.callTool({ name: 'get_capabilities', arguments: {} }) as { content: unknown });
    assert.deepEqual((await caps()).desktopTiers, { 'notes.exe': 'observe' });
    assert.equal(benches.invalidateDesktopPolicy({ ...fx.config, computerUse: { enabled: false, allowedApps: [] } }), true);
    const after = await caps();
    assert.deepEqual(after.computerUse, []);
    assert.equal(after.desktopRestartRequired, true);
    assert.equal((after.interactive as { computer: boolean }).computer, false);
  } finally {
    await client.close(); await server.close(); await benches.close(); ledger.close(); fx.cleanup();
  }
});
