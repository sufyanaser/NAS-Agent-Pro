// Git is optional: the engine must load the settings an installer writes on a PC without Git, and Git tools alone are off.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { runGit } from '../src/git.js';
import { ExecutionPolicy } from '../src/policy.js';

const dirs: string[] = [];
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

/** Writes a config shaped like the installer's and loads it. `git` undefined leaves the field out. */
function load(git?: unknown): ReturnType<typeof loadConfig> {
  const root = mkdtempSync(join(tmpdir(), 'nas-git-optional-')); dirs.push(root);
  for (const dir of ['state', 'Input', 'Output']) mkdirSync(join(root, dir));
  const file = join(root, 'config.json');
  writeFileSync(file, JSON.stringify({ stateDir: join(root, 'state'), readRoots: [join(root, 'Input'), join(root, 'Output')], writeRoots: [join(root, 'Output')],
    pollMs: 250, mcpServers: [], protectedPaths: [], ...(git === undefined ? {} : { gitExecutable: git }), shell: { enabled: false, timeoutMs: 120000 } }));
  return loadConfig(file);
}

test('without Git the settings load and Git is simply not configured', () => {
  assert.equal(load().gitExecutable, undefined);
});

test('the legacy installer value "git" loads as not configured and is never looked up on PATH', () => {
  assert.equal(load('git').gitExecutable, undefined);
});

test('an absolute git.exe is kept as an absolute path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nas-git-bin-')); dirs.push(dir);
  const exe = join(dir, 'git.exe'); writeFileSync(exe, '');
  assert.equal(load(exe).gitExecutable, resolve(exe));
});

test('every other unsafe or invalid value is still refused', () => {
  for (const value of ['git.exe', 'GIT', 'bin/git.exe', '.\\git.exe', 'C:\\Windows\\System32\\notepad.exe', 42, '']) {
    assert.throws(() => load(value), /gitExecutable must be the absolute path of git\.exe/, `refused: ${JSON.stringify(value)}`);
  }
});

test('a Git tool call without Git says so plainly and leaves the rest of the engine alone', async () => {
  const config = load('git');
  const policy = new ExecutionPolicy(config);
  await assert.rejects(runGit(config, policy, config.writeRoots[0]!, { op: 'status' } as never, new AbortController().signal),
    /Git is not available on this PC, so Git tools are off; everything else works/);
});
