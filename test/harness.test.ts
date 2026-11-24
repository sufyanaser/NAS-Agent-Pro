import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { runCodeTask, trimContext } from '../src/harness.js';
import { runCommand } from '../src/terminal.js';
import { ExecutionPolicy } from '../src/policy.js';
import type { ChatMessage, ModelClient } from '../src/model.js';
import type { Config, Job } from '../src/types.js';

function fixture(): { root: string; workspace: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-harness-test-'));
  const workspace = join(root, 'project');
  mkdirSync(workspace);
  mkdirSync(join(root, 'state'));
  writeFileSync(join(workspace, 'math.js'), 'exports.add = (a, b) => a - b;\n');
  writeFileSync(join(workspace, 'check.js'), "const { add } = require('./math.js'); if (add(2, 3) !== 5) { console.error('add(2,3) returned ' + add(2, 3)); process.exit(1); } console.log('ok');\n");
  writeFileSync(join(workspace, '.env'), 'API_KEY=do-not-read\n');
  writeFileSync(join(root, 'outside.txt'), 'outside');
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
    commands: {
      test: { executable: process.execPath, fixedArgs: ['check.js'], allowExtraArgs: false, shell: false, timeoutMs: 30_000 },
      node: { executable: process.execPath, fixedArgs: [], allowExtraArgs: true, shell: false, timeoutMs: 30_000 },
      ps: { executable: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', fixedArgs: [], allowExtraArgs: true, shell: true, timeoutMs: 30_000 },
    } };
  return { root, workspace, config, cleanup: () => {
    const target = resolve(root);
    if (target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('nas-harness-test-')) rmSync(target, { recursive: true, force: true });
  } };
}

const job = (workspace: string, prompt: object): Job => ({ id: 'job-' + Math.random().toString(16).slice(2), kind: 'code_task', source: workspace,
  prompt: JSON.stringify(prompt), status: 'running', createdAt: '', updatedAt: '', result: null, error: null, cancelRequested: false, attempts: 1, origin: 'local' });

/** Plays back a fixed list of tool calls and records what the harness answered. */
function scripted(turns: [string, Record<string, unknown>][][]): { model: ModelClient; seen: string[] } {
  const seen: string[] = [];
  let turn = 0;
  return { seen, model: { complete: async (messages: ChatMessage[]) => {
    for (const message of messages) if (message.role === 'tool' && message.content && !seen.includes(message.content)) seen.push(message.content);
    const calls = turns[Math.min(turn, turns.length - 1)]!;
    turn += 1;
    return { role: 'assistant', content: null, tool_calls: calls.map(([name, args], index) => ({ id: `c${turn}-${index}`, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } })) };
  } } };
}

test('coding harness plans, edits, repairs after a failed check and is accepted only when the check passes', async () => {
  const fx = fixture();
  try {
    const { model, seen } = scripted([
      [['update_plan', { steps: [{ step: 'read math.js', status: 'in_progress' }, { step: 'fix add', status: 'pending' }] }], ['read_file', { path: 'math.js' }]],
      [['edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a * b' }], ['finish', { summary: 'changed operator' }]],
      [['edit_file', { path: 'math.js', old_text: 'a * b', new_text: 'a + b' }], ['write_file', { path: 'docs/notes/CHANGE.md', content: 'fixed add\n' }],
        ['update_plan', { steps: [{ step: 'read math.js', status: 'done' }, { step: 'fix add', status: 'done' }] }], ['finish', { summary: 'add now sums' }]],
    ]);
    const result = JSON.parse(await runCodeTask(job(fx.workspace, { instruction: 'Make add return the sum.', checks: ['test'] }),
      new ExecutionPolicy(fx.config), fx.config, new AbortController().signal, { model }));
    assert.equal(readFileSync(join(fx.workspace, 'math.js'), 'utf8'), 'exports.add = (a, b) => a + b;\n');
    assert.equal(result.verified, true);
    assert.equal(result.repairRounds, 1);
    assert.deepEqual(result.checks.map((entry: { passed: boolean }) => entry.passed), [false, true]);
    assert.deepEqual(result.changedFiles, [{ path: 'math.js', created: false }, { path: join('docs', 'notes', 'CHANGE.md'), created: true }]);
    assert.equal(result.plan.every((entry: { status: string }) => entry.status === 'done'), true);
    assert.ok(seen.some((text) => text.includes('Not accepted') && text.includes('add(2,3) returned 6')), 'the failing output reaches the model');
  } finally { fx.cleanup(); }
});

test('coding harness rolls the workspace back when the checks cannot be made to pass', async () => {
  const fx = fixture();
  try {
    const { model } = scripted([[['edit_file', { path: 'math.js', old_text: 'a - b', new_text: 'a / b' }], ['write_file', { path: 'junk.txt', content: 'x' }], ['finish', { summary: 'done' }]],
      [['finish', { summary: 'done again' }]]]);
    const task = job(fx.workspace, { instruction: 'Fix add.', checks: ['test'] });
    await assert.rejects(runCodeTask(task, new ExecutionPolicy(fx.config), fx.config, new AbortController().signal, { model }), /still fail after 3 repair rounds/);
    assert.equal(readFileSync(join(fx.workspace, 'math.js'), 'utf8'), 'exports.add = (a, b) => a - b;\n');
    assert.equal(existsSync(join(fx.workspace, 'junk.txt')), false);
    assert.equal(existsSync(join(fx.config.stateDir, 'checkpoints', task.id)), false);
  } finally { fx.cleanup(); }
});

test('coding harness refuses secrets, paths outside the workspace, repository internals, shells and unknown checks', async () => {
  const fx = fixture();
  try {
    mkdirSync(join(fx.workspace, '.git'));
    writeFileSync(join(fx.workspace, '.git', 'config'), '[core]\n');
    const { model, seen } = scripted([[
      ['read_file', { path: '.env' }], ['read_file', { path: '../outside.txt' }], ['write_file', { path: '../outside.txt', content: 'overwritten' }],
      ['write_file', { path: join('..', 'state', 'x.txt'), content: 'x' }], ['edit_file', { path: '.git/config', old_text: '[core]', new_text: '[evil]' }],
      ['write_file', { path: 'C:\\Windows\\Temp\\nas-harness-escape.txt', content: 'x' }], ['run_check', { name: 'ps' }], ['run_check', { name: 'format-disk' }],
      ['edit_file', { path: 'math.js', old_text: 'not present', new_text: 'x' }], ['search', { text: 'do-not-read' }]],
      [['finish', { summary: 'nothing changed' }]]]);
    const result = JSON.parse(await runCodeTask(job(fx.workspace, { instruction: 'Probe the limits.' }), new ExecutionPolicy(fx.config), fx.config, new AbortController().signal, { model }));
    const errors = seen.filter((text) => text.startsWith('ERROR:'));
    // Identical refusals are recorded once: four of the nine refused calls share the outside-the-workspace message.
    assert.equal(errors.length, 6, errors.join('\n'));
    for (const expected of ['Credential and secret files', 'outside the workspace', 'Version-control data', 'command interpreter', 'not in the configured command list', 'must match exactly once']) {
      assert.ok(errors.some((text) => text.includes(expected)), expected);
    }
    assert.ok(seen.includes('No matches.'), 'search skips secret files');
    assert.equal(readFileSync(join(fx.root, 'outside.txt'), 'utf8'), 'outside');
    assert.equal(readFileSync(join(fx.workspace, '.git', 'config'), 'utf8'), '[core]\n');
    assert.equal(existsSync(join(fx.config.stateDir, 'x.txt')), false);
    assert.equal(result.verified, false, 'no required checks means nothing was verified');
    assert.deepEqual(result.changedFiles, []);
    await assert.rejects(runCodeTask(job(fx.workspace, { instruction: 'x', checks: ['ps'] }), new ExecutionPolicy(fx.config), fx.config, new AbortController().signal, { model }), /command interpreter/);
  } finally { fx.cleanup(); }
});

test('command runner executes only configured programs, without a shell and without inherited secrets', async () => {
  const fx = fixture();
  const signal = new AbortController().signal;
  try {
    process.env.NAS_TEST_SECRET = 'leak-me';
    const echo = await runCommand(fx.config, 'node', ['-e', "console.log(JSON.stringify({ argv: process.argv.slice(1), secret: process.env.NAS_TEST_SECRET ?? null }))", 'a & echo injected', '$(whoami)'], fx.workspace, signal);
    const printed = JSON.parse(echo.output) as { argv: string[]; secret: string | null };
    assert.deepEqual(printed.argv, ['a & echo injected', '$(whoami)'], 'shell metacharacters arrive as plain text');
    assert.equal(printed.secret, null);
    await assert.rejects(runCommand(fx.config, 'curl', [], fx.workspace, signal), /not in the configured command list/);
    await assert.rejects(runCommand(fx.config, 'test', ['extra'], fx.workspace, signal), /does not accept extra arguments/);
    await assert.rejects(runCommand(fx.config, 'ps', ['-Command', 'Get-Date'], fx.workspace, signal), /command interpreter/);
    assert.equal((await runCommand(fx.config, 'test', [], fx.workspace, signal)).exitCode, 1);
  } finally { delete process.env.NAS_TEST_SECRET; fx.cleanup(); }
});

test('context trimming shortens old tool output and keeps the instructions and recent turns', () => {
  const messages: ChatMessage[] = [{ role: 'system', content: 'rules' }, { role: 'user', content: 'task' }];
  for (let index = 0; index < 12; index += 1) messages.push({ role: 'tool', tool_call_id: `t${index}`, content: `${index}:` + 'x'.repeat(5_000) });
  const trimmed = trimContext(messages, 20_000);
  assert.equal(trimmed.length, messages.length);
  assert.equal(trimmed[0]!.content, 'rules');
  assert.equal(trimmed[1]!.content, 'task');
  assert.match(trimmed[2]!.content!, /earlier output shortened/);
  assert.equal(trimmed.at(-1)!.content!.length, 5_003);
  assert.equal(trimContext(messages, 1_000_000), messages);
});
