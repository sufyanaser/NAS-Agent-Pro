import { finishedShell } from './shell-run.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { DEVELOPER_COVERED_REASONS, DEVELOPER_MODE_FILE, developerModeCovers, developerModeStatus, eligibleDeveloperWorkspaces, setDeveloperMode } from '../src/developer-mode.js';
import { classifyScript } from '../src/shell.js';
import { loadConfig } from '../src/config.js';
import { diffPolicy } from '../src/permissions.js';
import { SessionService } from '../src/sessions.js';
import { ExecutionPolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import { ApprovalRequired } from '../src/desktop-guard.js';
import { sessionFeed, type AgentEvent } from '../src/events.js';
import type { Config } from '../src/types.js';

function fixture(withMode = true): { root: string; work: string; other: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-devmode-test-'));
  const work = join(root, 'work'); const other = join(root, 'other');
  mkdirSync(work); mkdirSync(other); mkdirSync(join(root, 'state'));
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], shell: { enabled: true, timeoutMs: 120_000 },
    ...(withMode ? { developerMode: { workspaces: [work] } } : {}) };
  return { root, work, other, config, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const reasons = (config: Config, script: string): string[] => classifyScript(config, script).reasons;

test('developer mode without a config section: the write roots are the ceiling and the owner chooses the folder when switching on', () => {
  const fx = fixture(false);
  try {
    assert.deepEqual(developerModeStatus(fx.config), { available: true, active: false, workspaces: [], roots: [resolve(fx.root)] });
    assert.throws(() => setDeveloperMode(fx.config, true), /needs a project folder/, 'no folder named: nothing is guessed');
    assert.equal(existsSync(join(fx.config.stateDir, DEVELOPER_MODE_FILE)), false);
    const t0 = Date.now();
    for (const bad of [resolve(fx.root, '..'), fx.root.slice(0, 3), join(fx.root, 'missing'), 'relative', fx.config.stateDir, join(fx.root, 'state', 'inner')]) {
      assert.throws(() => setDeveloperMode(fx.config, true, 1, t0, [bad]), /cannot be switched on|absolute/, bad);
    }
    const on = setDeveloperMode(fx.config, true, 1, t0, [fx.other]);
    assert.equal(on.active, true);
    assert.deepEqual(on.workspaces, [resolve(fx.other)]);
    assert.equal(developerModeCovers(fx.config, ['deletes recursively, by force or by wildcard'], fx.other, 'Remove-Item dist -Recurse', t0), true, 'only the chosen folder');
    assert.equal(developerModeCovers(fx.config, ['deletes recursively, by force or by wildcard'], fx.work, 'Remove-Item dist -Recurse', t0), false, 'not its sibling');
    assert.equal(setDeveloperMode(fx.config, false, undefined, t0).active, false);
  } finally { fx.cleanup(); }
});

test('developer mode with a config list: the list is the ceiling and the default; a folder outside it is refused', () => {
  const fx = fixture();
  try {
    const t0 = Date.now();
    assert.throws(() => setDeveloperMode(fx.config, true, 1, t0, [fx.other]), /outside the folders the configuration allows/);
    assert.equal(setDeveloperMode(fx.config, true, 1, t0).active, true, 'no folder named: the configured one');
    assert.deepEqual(developerModeStatus(fx.config, t0).workspaces, [resolve(fx.work)]);
    // A config narrowed after the switch went on narrows the switch too.
    fx.config.developerMode = { workspaces: [fx.other] };
    assert.equal(developerModeStatus(fx.config, t0).active, false);
  } finally { fx.cleanup(); }
});

test('developer mode: on for a limited time, off at once, expired or damaged means off', () => {
  const fx = fixture();
  try {
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    assert.equal(developerModeStatus(fx.config, t0).active, false);
    const on = setDeveloperMode(fx.config, true, 2, t0);
    assert.equal(on.active, true);
    assert.equal(on.expiresAt, '2026-12-01T12:00:00.000Z');
    assert.equal(developerModeStatus(fx.config, t0 + 3_600_000).active, true);
    assert.equal(developerModeStatus(fx.config, t0 + 2 * 3_600_000 + 1).active, false, 'it expires by itself');
    assert.throws(() => setDeveloperMode(fx.config, true, 0, t0), /1 to 24/);
    assert.throws(() => setDeveloperMode(fx.config, true, 25, t0), /1 to 24/);
    setDeveloperMode(fx.config, true, 1, t0);
    assert.equal(setDeveloperMode(fx.config, false, undefined, t0).active, false, 'off takes effect on the next decision');
    assert.equal(existsSync(join(fx.config.stateDir, DEVELOPER_MODE_FILE)), false);
    writeFileSync(join(fx.config.stateDir, DEVELOPER_MODE_FILE), '{not json');
    assert.equal(developerModeStatus(fx.config, t0).active, false, 'an unreadable switch is off');
    writeFileSync(join(fx.config.stateDir, DEVELOPER_MODE_FILE), JSON.stringify({ enabled: true, enabledAt: 'x', expiresAt: 'never' }));
    assert.equal(developerModeStatus(fx.config, t0).active, false);
  } finally { fx.cleanup(); }
});

test('developer mode covers only development reasons, only inside the authorized folder, only while on', async () => {
  const fx = fixture();
  try {
    mkdirSync(join(fx.work, 'sub'));
    for (const dir of [fx.work, join(fx.work, 'sub'), fx.other]) writeFileSync(join(dir, 'hello.ps1'), 'Write-Output devmode');
    await new Promise((done) => setTimeout(done, 20));
    const now = Date.now();
    const cmd = 'powershell -NoProfile -File hello.ps1';
    assert.deepEqual(reasons(fx.config, cmd), ['starts another interpreter']);
    assert.equal(developerModeCovers(fx.config, reasons(fx.config, cmd), fx.work, cmd, now), false, 'off: nothing is covered');
    setDeveloperMode(fx.config, true, 1, now);
    assert.equal(developerModeCovers(fx.config, reasons(fx.config, cmd), fx.work, cmd, now), true);
    assert.equal(developerModeCovers(fx.config, reasons(fx.config, cmd), join(fx.work, 'sub'), cmd, now), true, 'a sub folder of an authorized folder');
    assert.equal(developerModeCovers(fx.config, reasons(fx.config, cmd), fx.other, cmd, now), false, 'a folder that was not authorized');
    assert.equal(developerModeCovers(fx.config, reasons(fx.config, cmd), fx.work, cmd, now + 2 * 3_600_000), false, 'expired');

    // Everything sensitive keeps asking, alone or mixed with a covered reason.
    for (const script of ['Invoke-WebRequest https://example.com -OutFile x.exe', 'powershell -enc AAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'Get-Content .\\.env', 'reg add HKCU\\Software\\X /v a /d 1',
      'Stop-Service Spooler', 'Restart-Computer', 'winget install foo', 'Register-ScheduledTask -TaskName x', 'net user bob /add', 'Start-Process notepad -Verb RunAs', 'Format-Volume -DriveLetter D',
      'Get-Credential', 'cmd /c echo a; Invoke-WebRequest https://example.com', 'cmd /c echo a; reg add HKCU\\Software\\X /v a /d 1', '-join ("a","b")', 'node -e "1"; iex $x']) {
      const found = reasons(fx.config, script);
      assert.ok(found.length > 0, script);
      assert.equal(developerModeCovers(fx.config, found, fx.work, script, now), false, script);
    }
    assert.ok(DEVELOPER_COVERED_REASONS.every((reason) => !/credential|network|registry|service|disk|account|elevation|hides|software|scheduled/i.test(reason)), 'the covered list names no sensitive kind');
    // The agent's own state and the switch itself stay out of reach of scripts.
    assert.equal(classifyScript(fx.config, 'Remove-Item .\\developer-mode.json').decision, 'refuse');
    assert.equal(classifyScript(fx.config, 'node cli.js dev-mode on 24').decision, 'refuse');
    assert.equal(classifyScript(fx.config, `Get-Content "${join(fx.config.stateDir, DEVELOPER_MODE_FILE)}"`).decision, 'refuse');
  } finally { fx.cleanup(); }
});

test('config accepts a developerMode section and rejects bad values', () => {
  const fx = fixture(false);
  try {
    const file = join(fx.root, 'config.json');
    const base = { stateDir: fx.config.stateDir, readRoots: [fx.root], writeRoots: [fx.root], remote: { relayUrl: 'https://relay.example.workers.dev', readRoots: [fx.root], writeRoots: [fx.root] } };
    writeFileSync(file, JSON.stringify(base));
    assert.equal(loadConfig(file).developerMode, undefined);
    writeFileSync(file, JSON.stringify({ ...base, developerMode: {} }));
    assert.deepEqual(loadConfig(file).developerMode, {});
    writeFileSync(file, JSON.stringify({ ...base, developerMode: { workspaces: [fx.work], maxHours: 4 } }));
    assert.equal(loadConfig(file).developerMode?.maxHours, 4);
    for (const bad of [{ workspaces: [] }, { workspaces: ['relative'] }, { maxHours: 0 }, { maxHours: 48 }, 'yes']) {
      writeFileSync(file, JSON.stringify({ ...base, developerMode: bad }));
      assert.throws(() => loadConfig(file), /developerMode/);
    }
  } finally { fx.cleanup(); }
});

test('session shell under developer mode: runs without asking, says so, and asks again the moment it is switched off', { skip: process.platform !== 'win32' }, async () => {
  const fx = fixture();
  const db = openStore(fx.config.stateDir);
  try {
    const policy = new ExecutionPolicy(fx.config);
    const sessions = new SessionService({ db, stateDir: fx.config.stateDir, policy, config: fx.config, origin: 'remote', commands: [], shell: true });
    const session = await sessions.open({ workspace: fx.work });
    const outside = await sessions.open({ workspace: fx.other });
    writeFileSync(join(fx.work, 'hello.ps1'), 'Write-Output devmode');
    await new Promise((done) => setTimeout(done, 20));
    await assert.rejects(sessions.shell(session.id, 'powershell -NoProfile -File hello.ps1'), (error: unknown) => error instanceof ApprovalRequired, 'off: held as before');

    setDeveloperMode(fx.config, true, 1);
    const seen: AgentEvent[] = [];
    const unsubscribe = sessionFeed.subscribe((event) => seen.push(event));
    const ran = await finishedShell(sessions, await sessions.shell(session.id, 'powershell -NoProfile -File hello.ps1', 15));
    assert.equal(ran.status, 'succeeded');
    assert.match(ran.output, /devmode/);
    await sessions.idle();
    unsubscribe();
    const started = seen.find((event) => event.type === 'run.started');
    assert.ok(started && started.type === 'run.started' && started.via === 'developer', 'the monitor is told it ran under Developer Mode');
    assert.equal(seen.some((event) => event.type === 'approval.requested'), false, 'and nobody was asked');

    const victim = join(fx.work, 'dist'); mkdirSync(victim); writeFileSync(join(victim, 'a.txt'), 'x');
    assert.equal((await finishedShell(sessions, await sessions.shell(session.id, 'Remove-Item .\\dist -Recurse -Force', 15))).status, 'succeeded');
    assert.equal(existsSync(victim), false);

    // Still protected while it is on: another folder, a sensitive kind, the agent's own state.
    await assert.rejects(sessions.shell(outside.id, 'cmd /c echo no'), (error: unknown) => error instanceof ApprovalRequired);
    await assert.rejects(sessions.shell(session.id, 'Stop-Service Spooler'), (error: unknown) => error instanceof ApprovalRequired);
    await assert.rejects(sessions.shell(session.id, 'cmd /c echo a; Invoke-WebRequest https://example.com'), (error: unknown) => error instanceof ApprovalRequired);
    await assert.rejects(sessions.shell(session.id, 'Remove-Item C:\\Temp\\x -Recurse -Force'), (error: unknown) => error instanceof ApprovalRequired);
    await assert.rejects(sessions.shell(session.id, 'node cli.js dev-mode off'), /Protected/);

    setDeveloperMode(fx.config, false);
    await assert.rejects(sessions.shell(session.id, 'powershell -NoProfile -File hello.ps1'), (error: unknown) => error instanceof ApprovalRequired, 'off again, at once');
    await sessions.idle();
  } finally { db.close(); fx.cleanup(); }
});

test('owner shell approval modes enforce existing boundaries', { skip: process.platform !== 'win32' }, async () => {
  const fx = fixture();
  const db = openStore(fx.config.stateDir);
  try {
    const sessions = new SessionService({ db, stateDir: fx.config.stateDir, policy: new ExecutionPolicy(fx.config), config: fx.config, origin: 'remote', commands: [], shell: true });
    const session = await sessions.open({ workspace: fx.work });
    writeFileSync(join(fx.work, 'hello.ps1'), 'Write-Output mode');
    await new Promise((done) => setTimeout(done, 20));
    setDeveloperMode(fx.config, true, 1);
    fx.config.shell!.approvalMode = 'ask';
    await assert.rejects(sessions.shell(session.id, 'Write-Output ordinary'), (error: unknown) => error instanceof ApprovalRequired);
    await assert.rejects(sessions.shell(session.id, 'powershell -NoProfile -File hello.ps1'), (error: unknown) => error instanceof ApprovalRequired);
    fx.config.shell!.approvalMode = 'smart';
    await assert.rejects(sessions.shell(session.id, 'powershell -NoProfile -File hello.ps1'), (error: unknown) => error instanceof ApprovalRequired);
    fx.config.shell!.approvalMode = 'project';
    await assert.rejects(sessions.shell(session.id, 'powershell -NoProfile -File hello.ps1', 0, '00000000-0000-4000-8000-000000000000'), /No such approval request/);
    for (const mode of ['ask', 'smart', 'project'] as const) {
      fx.config.shell!.approvalMode = mode;
      await assert.rejects(sessions.shell(session.id, 'Get-Credential'), (error: unknown) => error instanceof ApprovalRequired);
      await assert.rejects(sessions.shell(session.id, `Get-Content "${fx.config.stateDir}"`), /Protected/);
    }
    await sessions.idle();
  } finally { db.close(); fx.cleanup(); }
});

test('a shell mode change is visible in the owner policy approval diff', () => {
  assert.ok(diffPolicy({ version: 1 }, { version: 1, shell: { enabled: true, approvalMode: 'ask' } }).includes('shell approval mode: project → ask'));
});

test('config validates owner shell approval mode', () => {
  const fx = fixture(false);
  try {
    const file = join(fx.root, 'config.json');
    const base = { stateDir: fx.config.stateDir, readRoots: [fx.root], writeRoots: [fx.root] };
    for (const mode of ['ask', 'smart', 'project'] as const) {
      writeFileSync(file, JSON.stringify({ ...base, shell: { enabled: true, approvalMode: mode } }));
      assert.equal(loadConfig(file).shell?.approvalMode, mode);
    }
    writeFileSync(file, JSON.stringify({ ...base, shell: { enabled: true, approvalMode: 'invalid' } }));
    assert.throws(() => loadConfig(file), /shell.approvalMode/);
  } finally { fx.cleanup(); }
});

test('eligibleDeveloperWorkspaces lists only valid project folders inside roots and excludes protected/hidden folders', () => {
  const fx = fixture(false);
  try {
    mkdirSync(join(fx.root, '.git'));
    mkdirSync(join(fx.root, 'node_modules'));
    const eligible = eligibleDeveloperWorkspaces(fx.config);
    assert.ok(eligible.includes(resolve(fx.work)), 'includes eligible work project');
    assert.ok(eligible.includes(resolve(fx.other)), 'includes eligible other project');
    assert.equal(eligible.some((dir) => dir.toLowerCase() === resolve(fx.config.stateDir).toLowerCase()), false, 'excludes agent stateDir');
    assert.equal(eligible.some((dir) => dir.endsWith('.git') || dir.endsWith('node_modules')), false, 'excludes hidden and node_modules');
  } finally { fx.cleanup(); }
});
