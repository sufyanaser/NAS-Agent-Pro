import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { classifyScript } from '../src/shell.js';
import {
  PERMISSIONS_FILE, PROPOSAL_FILE, applyApproved, applyPolicy, discardProposal, editPolicy, extractPolicy, policyDigest, policyProblems, readApproved,
  readProposal, revokeApproved, stageProposal, approveProposal, permissionsStatus,
} from '../src/permissions.js';

function fixture(): { root: string; state: string; work: string; configPath: string; baseRaw: Record<string, unknown>; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-perm-test-'));
  const state = join(root, 'state'); const work = join(root, 'work', 'project'); const input = join(root, 'Input');
  mkdirSync(state, { recursive: true }); mkdirSync(work, { recursive: true }); mkdirSync(input, { recursive: true });
  const baseRaw = {
    stateDir: state, readRoots: [input], writeRoots: [input], mcpHttpPort: 4405, shell: { enabled: false, timeoutMs: 120000 },
    remote: { relayUrl: 'https://relay.example.workers.dev', enrollKey: 'SECRETSECRET123', readRoots: [input], writeRoots: [input], allowedKinds: ['verify_file', 'copy_file'],
      interactive: { sessions: true, memory: true, git: false, browser: false, computer: false, bridge: false } },
  };
  const configPath = join(root, 'config.json');
  writeFileSync(configPath, JSON.stringify(baseRaw));
  return { root, state, work, configPath, baseRaw, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const ctx = (fx: { state: string; configPath: string }) => ({ stateDir: fx.state, configPath: fx.configPath, protectedPaths: [] as string[] });

test('extractPolicy keeps the permission surface only and never the secrets, the relay address or the state folder', () => {
  const fx = fixture();
  try {
    const policy = extractPolicy({ ...fx.baseRaw, mcpServers: [{ name: 'x' }], protectedPaths: ['C:\\secret'], model: { baseUrl: 'http://x' } });
    const text = JSON.stringify(policy);
    assert.ok(!text.includes('SECRETSECRET123') && !text.includes('enrollKey') && !text.includes('relay.example') && !text.includes('stateDir') && !text.includes('mcpServers') && !text.includes('protectedPaths'));
    assert.equal(policy.version, 1);
    assert.deepEqual(policy.remote?.readRoots, [resolve(fx.root, 'Input')]);
    assert.equal(policy.remote?.interactive?.sessions, true);
  } finally { fx.cleanup(); }
});

test('applyPolicy replaces the permission surface of the raw config and keeps everything else, including the enrollment key', () => {
  const fx = fixture();
  try {
    const policy = editPolicy(extractPolicy(fx.baseRaw), { op: 'tool', name: 'shell', on: true });
    const merged = applyPolicy(fx.baseRaw, policy) as {
      shell: { enabled: boolean };
      remote: { interactive: { shell: boolean }; enrollKey: string; relayUrl: string };
      stateDir: string;
    };
    assert.equal(merged.shell.enabled, true);
    assert.equal(merged.remote.interactive.shell, true);
    assert.equal(merged.remote.enrollKey, 'SECRETSECRET123', 'the key stays where it was');
    assert.equal(merged.remote.relayUrl, 'https://relay.example.workers.dev');
    assert.equal(merged.stateDir, fx.state);
  } finally { fx.cleanup(); }
});

test('policyProblems: drive roots, top-level folders and folders holding the agent state are broad and need an explicit acknowledgement; agent state itself is refused', () => {
  const fx = fixture();
  try {
    const drive = parse(resolve(fx.root)).root;
    let policy = editPolicy(extractPolicy(fx.baseRaw), { op: 'root', kind: 'read', add: true, folder: drive });
    let result = policyProblems(policy, ctx(fx));
    assert.deepEqual(result.broad.map((p) => p.toLowerCase()), [drive.toLowerCase()]);
    assert.ok(result.errors.some((e) => /broad/i.test(e)), 'not acknowledged: an error');
    policy = editPolicy(policy, { op: 'ack-broad', folder: drive });
    result = policyProblems(policy, ctx(fx));
    assert.deepEqual(result.errors, [], 'acknowledged: allowed');
    const inState = editPolicy(extractPolicy(fx.baseRaw), { op: 'root', kind: 'read', add: true, folder: join(fx.state, 'inner') });
    assert.ok(policyProblems(inState, ctx(fx)).errors.some((e) => /agent|state|protected/i.test(e)));
    const writeOutsideRead = editPolicy(extractPolicy(fx.baseRaw), { op: 'root', kind: 'write', add: true, folder: fx.work });
    assert.ok(policyProblems(writeOutsideRead, ctx(fx)).errors.some((e) => /write/i.test(e) && /read/i.test(e)), 'a write root must lie inside a read root');
  } finally { fx.cleanup(); }
});

test('policyProblems refuses keys outside the permission surface and a policy the config parser would reject', () => {
  const fx = fixture();
  try {
    const bad = { ...extractPolicy(fx.baseRaw), stateDir: 'C:\\elsewhere' } as unknown;
    assert.ok(policyProblems(bad as never, ctx(fx)).errors.some((e) => /stateDir/.test(e)));
    const badShell = { ...extractPolicy(fx.baseRaw), shell: { enabled: 'yes' } } as unknown;
    assert.ok(policyProblems(badShell as never, { ...ctx(fx), base: fx.baseRaw }).errors.length > 0);
  } finally { fx.cleanup(); }
});

test('policyDigest is stable under key order and changes with any permission', () => {
  const fx = fixture();
  try {
    const a = extractPolicy(fx.baseRaw);
    const reverseKeys = (value: unknown): unknown => Array.isArray(value) ? value.map(reverseKeys)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseKeys(item)])) : value;
    const reordered = reverseKeys(a) as typeof a;
    assert.notEqual(JSON.stringify(reordered), JSON.stringify(a), 'the copy must really have a different key order');
    assert.equal(policyDigest(a), policyDigest(reordered));
    assert.notEqual(policyDigest(a), policyDigest(editPolicy(a, { op: 'tool', name: 'git', on: true })));
    assert.match(policyDigest(a), /^[0-9a-f]{64}$/);
  } finally { fx.cleanup(); }
});

test('propose, then approve with the matching digest: the approved file is written, history is kept, and loadConfig applies it without touching config.json', () => {
  const fx = fixture();
  try {
    const before = readFileSync(fx.configPath, 'utf8');
    const policy = editPolicy(editPolicy(extractPolicy(fx.baseRaw), { op: 'tool', name: 'shell', on: true }), { op: 'root', kind: 'read', add: true, folder: fx.work });
    const proposal = stageProposal(fx.state, policy, 'draft');
    assert.ok(existsSync(join(fx.state, PROPOSAL_FILE)));
    assert.throws(() => approveProposal(ctx(fx), fx.baseRaw, 'f'.repeat(64), 'ui'), /digest/i, 'a digest that is not the staged one is refused');
    const result = approveProposal(ctx(fx), fx.baseRaw, proposal.digest, 'ui');
    assert.equal(result.digest, proposal.digest);
    assert.equal(existsSync(join(fx.state, PROPOSAL_FILE)), false, 'the proposal is consumed');
    assert.ok(existsSync(join(fx.state, PERMISSIONS_FILE)));
    assert.ok(readdirSync(join(fx.state, 'permissions.history')).length >= 1);
    assert.equal(readFileSync(fx.configPath, 'utf8'), before, 'config.json is never edited');
    const config = loadConfig(fx.configPath);
    assert.equal(config.shell?.enabled, true);
    assert.ok(config.readRoots.map((r) => r.toLowerCase()).includes(resolve(fx.work).toLowerCase()) || config.remote?.readRoots.map((r) => r.toLowerCase()).includes(resolve(fx.work).toLowerCase()));
    assert.equal(config.permissions?.source, 'policy');
    assert.equal(config.permissions?.digest, proposal.digest);
    assert.equal(config.remote?.enrollKey, 'SECRETSECRET123');
  } finally { fx.cleanup(); }
});

test('approveProposal refuses a policy with problems and leaves the running permissions as they were', () => {
  const fx = fixture();
  try {
    const drive = parse(resolve(fx.root)).root;
    const proposal = stageProposal(fx.state, editPolicy(extractPolicy(fx.baseRaw), { op: 'root', kind: 'read', add: true, folder: drive }), 'draft');
    assert.throws(() => approveProposal(ctx(fx), fx.baseRaw, proposal.digest, 'ui'), /broad/i);
    assert.equal(existsSync(join(fx.state, PERMISSIONS_FILE)), false);
    assert.equal(loadConfig(fx.configPath).permissions?.source, 'config');
  } finally { fx.cleanup(); }
});

test('a damaged or edited approved file fails closed: the base config is used and the reason is reported', () => {
  const fx = fixture();
  try {
    const policy = editPolicy(extractPolicy(fx.baseRaw), { op: 'tool', name: 'shell', on: true });
    const proposal = stageProposal(fx.state, policy, 'draft');
    approveProposal(ctx(fx), fx.baseRaw, proposal.digest, 'cli');
    const path = join(fx.state, PERMISSIONS_FILE);
    const file = JSON.parse(readFileSync(path, 'utf8')) as { policy: { shell: { enabled: boolean } } };
    file.policy.shell.enabled = false; file.policy.shell = { enabled: true, timeoutMs: 1 } as never; // edited after approval
    writeFileSync(path, JSON.stringify(file));
    const config = loadConfig(fx.configPath);
    assert.equal(config.permissions?.source, 'config');
    assert.match(config.permissions?.error ?? '', /digest|damaged|changed/i);
    assert.equal(config.shell?.enabled, false, 'the narrow base config applies');
    writeFileSync(path, '{not json');
    assert.match(loadConfig(fx.configPath).permissions?.error ?? '', /unreadable|damaged|json/i);
  } finally { fx.cleanup(); }
});

test('revokeApproved removes the approved file and returns to config.json; the history stays', () => {
  const fx = fixture();
  try {
    const proposal = stageProposal(fx.state, editPolicy(extractPolicy(fx.baseRaw), { op: 'tool', name: 'git', on: true }), 'draft');
    approveProposal(ctx(fx), fx.baseRaw, proposal.digest, 'ui');
    assert.equal(loadConfig(fx.configPath).remote?.interactive.git, true);
    revokeApproved(fx.state);
    assert.equal(readApproved(fx.state), undefined);
    assert.equal(loadConfig(fx.configPath).remote?.interactive.git, false);
    assert.ok(readdirSync(join(fx.state, 'permissions.history')).length >= 1);
    discardProposal(fx.state);
  } finally { fx.cleanup(); }
});

test('permissionsStatus reports the source, the digest, the proposal with its diff and problems, and no secret', () => {
  const fx = fixture();
  try {
    const empty = permissionsStatus(ctx(fx), fx.baseRaw, undefined);
    assert.equal(empty.source, 'config');
    assert.equal(empty.proposal, null);
    stageProposal(fx.state, editPolicy(extractPolicy(fx.baseRaw), { op: 'tool', name: 'browser', on: true }), 'draft');
    const status = permissionsStatus(ctx(fx), fx.baseRaw, undefined);
    assert.ok(status.proposal && status.proposal.diff.some((line) => /browser/.test(line)));
    assert.ok(!JSON.stringify(status).includes('SECRETSECRET123'));
    assert.ok(readProposal(fx.state));
    assert.equal(typeof applyApproved, 'function');
  } finally { fx.cleanup(); }
});

test('a session script can never approve, import, revoke or edit permissions, nor name the permission files; ordinary words stay allowed', () => {
  const fx = fixture();
  try {
    const config = loadConfig(fx.configPath);
    for (const script of ['node dist/cli.js permissions approve abc123', 'node cli.js permissions revoke', 'node cli.js permissions import C:\\old\\config.json', 'permissions tool shell on',
      'Get-Content .\\permissions.json', 'Set-Content permissions.proposed.json "{}"', 'Remove-Item permissions.history']) {
      assert.equal(classifyScript(config, script).decision, 'refuse', script);
    }
    assert.equal(classifyScript(config, 'Write-Output "check the permissions of this folder"').decision, 'run');
  } finally { fx.cleanup(); }
});
