import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { requestApp } from '../src/app-grants.js';
import { loadConfig } from '../src/config.js';
import { ApprovalRequired, decideApproval, setStop, tierFor } from '../src/desktop-guard.js';
import { openStore } from '../src/store.js';
import { approveProposal, editPolicy, extractPolicy, stageProposal } from '../src/permissions.js';

function fixture(): { root: string; file: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-grant-test-'));
  const file = join(root, 'config.json');
  writeFileSync(file, JSON.stringify({
    stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], keepMe: { untouched: true },
    computerUse: { enabled: true, allowedApps: ['notepad.exe'], manage: true, deniedApps: ['secretvault.exe'] },
    remote: { relayUrl: 'https://relay.example.workers.dev', readRoots: [root], writeRoots: [root], interactive: { computer: true, desktop: { 'notepad.exe': 'interact' } } },
  }, null, 2));
  return { root, file, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const pending = (work: () => unknown): string => {
  try { work(); } catch (error) { if (error instanceof ApprovalRequired) return error.approval.id; throw error; }
  throw new Error('Expected the request to wait for the owner');
};

test('a connection can ask for an application; it is permitted only after the owner approves, at once and in the configuration file', () => {
  const fx = fixture();
  const config = loadConfig(fx.file);
  const db = openStore(config.stateDir);
  try {
    assert.equal(tierFor(config, 'remote', 'illustrator.exe'), undefined);
    const id = pending(() => requestApp(config, db, 'remote', 'Illustrator.exe', 'interact'));
    assert.equal(tierFor(config, 'remote', 'illustrator.exe'), undefined, 'asking grants nothing');
    assert.equal(pending(() => requestApp(config, db, 'remote', 'Illustrator.exe', 'interact', id)), id, 'still waiting');
    decideApproval(db, id, true);
    assert.throws(() => requestApp(config, db, 'remote', 'photoshop.exe', 'interact', id), /different operation/);
    assert.throws(() => requestApp(config, db, 'remote', 'illustrator.exe', 'observe', id), /different operation/);

    const granted = requestApp(config, db, 'remote', 'Illustrator.exe', 'interact', id);
    assert.deepEqual({ app: granted.app, tier: granted.tier, changed: granted.changed, persisted: granted.persisted }, { app: 'illustrator.exe', tier: 'interact', changed: true, persisted: true });
    assert.equal(tierFor(config, 'remote', 'illustrator.exe'), 'interact', 'the running daemon has it at once');
    assert.equal(tierFor(config, 'remote', 'notepad.exe'), 'interact', 'other applications are unchanged');

    const reloaded = loadConfig(fx.file);
    assert.equal(tierFor(reloaded, 'local', 'illustrator.exe'), 'interact', 'a new grant never inherits manage');
    assert.equal(tierFor(reloaded, 'remote', 'illustrator.exe'), 'interact', 'and it survives a restart');
    assert.deepEqual((JSON.parse(readFileSync(fx.file, 'utf8')) as { keepMe: unknown }).keepMe, { untouched: true }, 'the rest of the file is kept');
    assert.ok(readFileSync(`${fx.file}.before-app-grant`, 'utf8').includes('notepad.exe') && !readFileSync(`${fx.file}.before-app-grant`, 'utf8').includes('illustrator.exe'));

    assert.equal(requestApp(config, db, 'remote', 'illustrator.exe', 'observe').changed, false, 'already permitted: no new request');
    assert.equal(requestApp(config, db, 'remote', 'illustrator.exe', 'interact', id).changed, false, 'repeating the call changes nothing');
  } finally { db.close(); fx.cleanup(); }
});

test('an approved policy cannot be silently widened through the base-config app-grant path', () => {
  const fx = fixture();
  const initial = loadConfig(fx.file);
  const db = openStore(initial.stateDir);
  try {
    const before = readFileSync(fx.file, 'utf8');
    const raw: unknown = JSON.parse(before);
    const policy = editPolicy(extractPolicy(raw), { op: 'ack-broad', folder: fx.root });
    const proposal = stageProposal(initial.stateDir, policy, 'test');
    approveProposal({ stateDir: initial.stateDir, configPath: fx.file }, raw, proposal.digest, 'ui');
    const config = loadConfig(fx.file);
    assert.equal(config.permissions?.source, 'approved');
    assert.equal(tierFor(config, 'remote', 'notepad.exe'), 'interact');
    assert.throws(() => requestApp(config, db, 'remote', 'illustrator.exe', 'interact'), /approve application-scope changes locally/);
    assert.equal(tierFor(config, 'remote', 'illustrator.exe'), undefined);
    assert.equal(tierFor(loadConfig(fx.file), 'remote', 'illustrator.exe'), undefined);
    assert.equal(readFileSync(fx.file, 'utf8'), before);
  } finally { db.close(); fx.cleanup(); }
});

test('what can never be requested, and a denied request', () => {
  const fx = fixture();
  const config = loadConfig(fx.file);
  const db = openStore(config.stateDir);
  try {
    assert.throws(() => requestApp(config, db, 'remote', 'powershell.exe', 'interact'), /Terminals/);
    assert.throws(() => requestApp(config, db, 'remote', 'WindowsTerminal.exe', 'observe'), /Terminals/);
    assert.throws(() => requestApp(config, db, 'remote', '1Password.exe', 'observe'), /denied list/);
    assert.throws(() => requestApp(config, db, 'remote', 'secretvault.exe', 'observe'), /denied list/);
    assert.throws(() => requestApp(config, db, 'remote', '..\\evil.exe', 'observe'), /process name/);
    assert.throws(() => requestApp(config, db, 'remote', 'notes.txt', 'observe'), /process name/);

    const id = pending(() => requestApp(config, db, 'remote', 'figma.exe', 'interact'));
    decideApproval(db, id, false);
    assert.throws(() => requestApp(config, db, 'remote', 'figma.exe', 'interact', id), /denied/);
    assert.equal(tierFor(config, 'remote', 'figma.exe'), undefined);

    // A process name may contain spaces, in a request and in the configuration file.
    const spaced = pending(() => requestApp(config, db, 'remote', 'DeepSeek Harness.exe', 'interact'));
    decideApproval(db, spaced, true);
    assert.equal(requestApp(config, db, 'remote', 'DeepSeek Harness.exe', 'interact', spaced).app, 'deepseek harness.exe');
    assert.equal(tierFor(loadConfig(fx.file), 'remote', 'DeepSeek Harness.exe'), 'interact');
    assert.throws(() => requestApp(config, db, 'remote', ' leading.exe', 'observe'), /process name/);

    setStop(config.stateDir, 'test');
    assert.throws(() => requestApp(config, db, 'remote', 'figma.exe', 'interact'), /emergency stop/);
  } finally { db.close(); fx.cleanup(); }
});
