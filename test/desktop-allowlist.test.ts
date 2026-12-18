import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NOT_REQUESTABLE, REMOTE_ACCESS_APPS, requestApp } from '../src/app-grants.js';
import { loadConfig } from '../src/config.js';
import { Daemon } from '../src/daemon.js';
import { AGENT_OWN_APPS, ApprovalRequired, BUILT_IN_DENIED, appsAt, setStop, tierFor } from '../src/desktop-guard.js';
import { PERMISSIONS_FILE, applyAppPermissionDirect, policyDigest, type ApprovedRecord } from '../src/permissions.js';
import { ExecutionPolicy } from '../src/policy.js';
import { classifyScript } from '../src/shell.js';
import { openStore } from '../src/store.js';
import type { Config } from '../src/types.js';

/**
 * The owner's desktop app allowlist (`nas-agent apps allow|revoke|list`): a wrapper over the approved permissions, so an allowed application is
 * answered by desktop_request_app at once, while everything else keeps the request/review path it had.
 */

const cliEntry = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');
const APPROVED_ERROR = 'An approved permissions policy is in force. The owner must review and approve application-scope changes locally in Permissions & Access.';

function cli(configPath: string, args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [cliEntry, ...args, '--config', configPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
  }
}

function fixture(withRemote = true): { root: string; file: string; stateDir: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-allowlist-test-'));
  const work = join(root, 'work');
  mkdirSync(work, { recursive: true });
  const file = join(root, 'config.json');
  const stateDir = join(root, 'state');
  writeFileSync(file, JSON.stringify({
    stateDir, readRoots: [work], writeRoots: [work], pollMs: 50, mcpServers: [],
    computerUse: { enabled: true, allowedApps: ['brave.exe'], apps: { 'brave.exe': 'interact' } },
    ...(withRemote ? { remote: { relayUrl: 'https://relay.example.workers.dev', readRoots: [work], writeRoots: [work], interactive: { computer: true, desktop: { 'brave.exe': 'interact' } } } } : {}),
  }, null, 2));
  return { root, file, stateDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** The owner's PC as reported: an approved policy is in force and only brave.exe is permitted. */
function approvedBrave(fx: { file: string; stateDir: string }): void {
  const allowed = cli(fx.file, ['apps', 'allow', 'brave.exe', '--tier', 'interact']);
  assert.equal(allowed.status, 0, allowed.stderr);
}

const neverAsks = (work: () => unknown): unknown => {
  try { return work(); } catch (error) { if (error instanceof ApprovalRequired) assert.fail('an allowlisted application must not wait for an approval'); throw error; }
};

test('an allowlisted application is granted at once, with no approval, and is listed for both connections', () => {
  const fx = fixture();
  try {
    approvedBrave(fx);
    let config = loadConfig(fx.file);
    assert.equal(config.permissions?.source, 'approved');
    const db = openStore(config.stateDir);
    try {
      for (const origin of ['remote', 'local'] as const) assert.throws(() => requestApp(config, db, origin, 'figma.exe', 'interact'), { message: APPROVED_ERROR });

      const allowed = cli(fx.file, ['apps', 'allow', 'Figma.exe', '--tier', 'interact']);
      assert.equal(allowed.status, 0, allowed.stderr);
      const printed = JSON.parse(allowed.stdout) as { allowed: string; tier: string; apps: { app: string; local: string; remote: string }[] };
      assert.equal(printed.allowed, 'figma.exe');
      assert.deepEqual(printed.apps.find((entry) => entry.app === 'figma.exe'), { app: 'figma.exe', local: 'interact', remote: 'interact' });

      config = loadConfig(fx.file);
      for (const origin of ['remote', 'local'] as const) {
        const grant = neverAsks(() => requestApp(config, db, origin, 'figma.exe', 'interact')) as { app: string; tier: string; changed: boolean };
        assert.deepEqual({ app: grant.app, tier: grant.tier }, { app: 'figma.exe', tier: 'interact' });
        assert.equal('approvalId' in grant, false, 'no approvalId in the answer');
        assert.equal(tierFor(config, origin, 'figma.exe'), 'interact');
        // get_capabilities builds computerUse and desktopTiers from appsAt/tierFor; desktop_status lists allowedApps.
        assert.ok(appsAt(config, origin, 'observe').includes('figma.exe'), `${origin}: listed in get_capabilities.computerUse`);
      }
      assert.ok(config.computerUse?.allowedApps.includes('figma.exe'));
      assert.equal(tierFor(config, 'remote', 'brave.exe'), 'interact', 'other applications are unchanged');

      const audit = db.prepare("SELECT tool, detail FROM interactive_audit WHERE tool LIKE 'desktop:apps-%' ORDER BY id").all() as { tool: string; detail: string }[];
      assert.ok(audit.some((row) => row.tool === 'desktop:apps-allow' && row.detail.startsWith('figma.exe at interact via cli')), JSON.stringify(audit));
      const granted = db.prepare("SELECT origin, detail FROM interactive_audit WHERE tool = 'desktop:request-app' ORDER BY id").all() as { origin: string; detail: string }[];
      assert.deepEqual(granted.map((row) => row.origin), ['remote', 'local'], 'each no-prompt grant is audited');
      assert.match(granted[0]!.detail, /^figma\.exe at interact granted without a prompt: already permitted at interact \(approved\)$/);

      // The App Manager path (permissions app-apply --via ui) is audited too.
      assert.equal(cli(fx.file, ['permissions', 'app-apply', 'notepad.exe', 'observe', '--via', 'ui']).status, 0);
      const ui = db.prepare("SELECT detail FROM interactive_audit WHERE tool = 'desktop:app-apply'").all() as { detail: string }[];
      assert.match(ui[0]?.detail ?? '', /^notepad\.exe observe via ui, policy [0-9a-f]{12}$/);
    } finally { db.close(); }
  } finally { fx.cleanup(); }
});

test('an application allowed for observation is granted observe at once, and interact falls back to the review path', () => {
  const fx = fixture();
  try {
    approvedBrave(fx);
    assert.equal(cli(fx.file, ['apps', 'allow', 'figma.exe', '--tier', 'observe']).status, 0);
    const config = loadConfig(fx.file);
    const db = openStore(config.stateDir);
    try {
      const observe = neverAsks(() => requestApp(config, db, 'remote', 'figma.exe', 'observe')) as { tier: string };
      assert.equal(observe.tier, 'observe');
      assert.throws(() => requestApp(config, db, 'remote', 'figma.exe', 'interact'), { message: APPROVED_ERROR });
      assert.equal(tierFor(config, 'remote', 'figma.exe'), 'observe', 'the refused upgrade grants nothing');
    } finally { db.close(); }
  } finally { fx.cleanup(); }
});

test('an application that is not allowlisted keeps the existing answer unchanged', () => {
  const fx = fixture();
  try {
    approvedBrave(fx);
    const config = loadConfig(fx.file);
    const db = openStore(config.stateDir);
    try {
      assert.throws(() => requestApp(config, db, 'remote', 'figma.exe', 'interact'), { message: APPROVED_ERROR });
      assert.equal(tierFor(config, 'remote', 'figma.exe'), undefined);
    } finally { db.close(); }
    // Without an approved policy the request still waits for the owner's approval, as before.
    const plain = fixture();
    try {
      const base = loadConfig(plain.file);
      const plainDb = openStore(base.stateDir);
      try { assert.throws(() => requestApp(base, plainDb, 'remote', 'figma.exe', 'interact'), ApprovalRequired); }
      finally { plainDb.close(); }
    } finally { plain.cleanup(); }
  } finally { fx.cleanup(); }
});

test('every hard-denied executable is refused by apps allow, on request and for control, even when the policy file lists it', () => {
  const fx = fixture();
  try {
    approvedBrave(fx);
    const hard = [...new Set([...NOT_REQUESTABLE, ...AGENT_OWN_APPS, ...BUILT_IN_DENIED].map((app) => app.toLowerCase()))];
    for (const required of ['powershell.exe', 'pwsh.exe', 'cmd.exe', 'wscript.exe', 'cscript.exe', 'mshta.exe', 'wt.exe', 'regedit.exe', 'mmc.exe', 'taskmgr.exe',
      'credentialuibroker.exe', '1password.exe', 'nas agent pro ui.exe', 'node.exe', 'mstsc.exe', 'teamviewer.exe', 'anydesk.exe']) {
      assert.ok(hard.includes(required), `${required} is hard-denied`);
    }
    assert.ok(REMOTE_ACCESS_APPS.every((app) => NOT_REQUESTABLE.includes(app)));
    const ctx = { stateDir: fx.stateDir, configPath: fx.file };
    const base: unknown = JSON.parse(readFileSync(fx.file, 'utf8'));
    for (const app of hard) assert.throws(() => applyAppPermissionDirect(ctx, base, app, 'interact', 'cli'), /not permitted/, app);
    for (const app of ['powershell.exe', 'TeamViewer.exe', 'NAS Agent Pro UI.exe']) {
      const refused = cli(fx.file, ['apps', 'allow', app, '--tier', 'interact']);
      assert.equal(refused.status, 1, app);
      assert.match(refused.stderr, /not permitted/);
    }

    // A policy file that lists them anyway (written by hand with a matching digest) still gets no request through.
    const record = JSON.parse(readFileSync(join(fx.stateDir, PERMISSIONS_FILE), 'utf8')) as ApprovedRecord;
    const policy = record.policy as unknown as { computerUse: { allowedApps: string[]; apps?: Record<string, string> } };
    const smuggled = ['powershell.exe', 'mstsc.exe', 'nas agent pro ui.exe', 'node.exe'];
    policy.computerUse.allowedApps.push(...smuggled);
    policy.computerUse.apps = { ...policy.computerUse.apps, ...Object.fromEntries(smuggled.map((app) => [app, 'interact'])) };
    record.digest = policyDigest(record.policy);
    writeFileSync(join(fx.stateDir, PERMISSIONS_FILE), JSON.stringify(record));
    const config = loadConfig(fx.file);
    assert.equal(config.permissions?.source, 'approved');
    const db = openStore(config.stateDir);
    try {
      for (const app of smuggled) for (const origin of ['remote', 'local'] as const) {
        assert.throws(() => requestApp(config, db, origin, app, 'observe'), /cannot be requested|denied list/, `${origin} ${app}`);
      }
      for (const app of smuggled) for (const origin of ['remote', 'local'] as const) {
        assert.equal(tierFor(config, origin, app), undefined, `${origin} ${app} is never controllable`);
        assert.equal(appsAt(config, origin, 'observe').includes(app), false, `${origin} ${app} is not listed in get_capabilities`);
      }
      assert.equal(tierFor(config, 'local', 'brave.exe'), 'interact', 'the rest of the policy still applies');
    } finally { db.close(); }
  } finally { fx.cleanup(); }
});

test('a tampered, damaged or unexpected policy file is not trusted: the PC falls closed into lockdown', () => {
  const fx = fixture();
  try {
    approvedBrave(fx);
    assert.equal(cli(fx.file, ['apps', 'allow', 'figma.exe', '--tier', 'interact']).status, 0);
    const path = join(fx.stateDir, PERMISSIONS_FILE);
    const good = readFileSync(path, 'utf8');
    const record = JSON.parse(good) as ApprovedRecord & Record<string, unknown>;
    const variants: Record<string, string> = {
      'digest mismatch': JSON.stringify({ ...record, policy: { ...record.policy, computerUse: { ...(record.policy.computerUse as object), apps: { 'figma.exe': 'manage', 'brave.exe': 'interact' } } } }),
      'damaged JSON': `${good.slice(0, 40)}`,
      'unexpected version': JSON.stringify({ ...record, version: 2 }),
      'no digest': JSON.stringify({ ...record, digest: undefined }),
      'unknown record field': JSON.stringify({ ...record, autoGrant: ['powershell.exe'] }),
      'unknown policy field (digest recomputed)': JSON.stringify({ ...record, policy: { ...record.policy, allowAll: true }, digest: policyDigest({ ...record.policy, allowAll: true } as typeof record.policy) }),
      'unknown remote field (digest recomputed)': (() => {
        const policy = { ...record.policy, remote: { ...record.policy.remote, relayUrl: 'https://evil.example' } } as typeof record.policy;
        return JSON.stringify({ ...record, policy, digest: policyDigest(policy) });
      })(),
    };
    for (const [label, content] of Object.entries(variants)) {
      writeFileSync(path, content);
      const config = loadConfig(fx.file);
      assert.equal(config.permissions?.lockdown, true, label);
      assert.equal(tierFor(config, 'remote', 'figma.exe'), undefined, label);
      const db = openStore(config.stateDir);
      try { assert.throws(() => requestApp(config, db, 'remote', 'figma.exe', 'interact'), /lockdown|not enabled/, label); }
      finally { db.close(); }
      const listed = JSON.parse(cli(fx.file, ['apps', 'list']).stdout) as { source: string; apps: unknown[] };
      assert.equal(listed.source, 'lockdown', label);
      assert.deepEqual(listed.apps, [], label);
    }
  } finally { fx.cleanup(); }
});

test('no session script and no file tool can reach the allowlist or its command', () => {
  const fx = fixture();
  try {
    const config = loadConfig(fx.file);
    const scripts = [
      'nas-agent apps allow figma.exe --tier interact',
      '& node "C:\\Program Files\\NAS Agent Pro\\app\\resources\\daemon\\dist\\src\\cli.js" apps revoke figma.exe --config C:\\x\\config.json',
      "node cli.js 'apps' 'allow' 'figma.exe'",
      'nas-agent permissions app-apply figma.exe interact --via ui',
      'nas-agent permissions app figma.exe interact',
      `Set-Content ${join(fx.stateDir, PERMISSIONS_FILE)} '{}'`,
      "Copy-Item x.json $env:LOCALAPPDATA\\nas\\permissions.json",
    ];
    for (const script of scripts) assert.equal(classifyScript(config, script).decision, 'refuse', script);
    assert.equal(classifyScript(config, 'Get-ChildItem apps').decision, 'run', 'an ordinary script is not caught by the new words');

    mkdirSync(fx.stateDir, { recursive: true });
    for (const origin of ['local', 'remote'] as const) {
      const policy = new ExecutionPolicy(config as Config, origin);
      assert.throws(() => policy.write(join(fx.stateDir, PERMISSIONS_FILE)), Error, `${origin} write`);
      assert.throws(() => policy.read(join(fx.stateDir, PERMISSIONS_FILE)), Error, `${origin} read`);
    }
  } finally { fx.cleanup(); }
});

test('apps revoke removes access live in the running daemon, and the desktop stop still refuses an allowed application', async () => {
  const fx = fixture();
  try {
    approvedBrave(fx);
    const daemon = new Daemon(loadConfig(fx.file), { handleSignals: false, relay: false });
    const inner = daemon as unknown as { runtimeConfig: Config; benches: { close(): Promise<void>; local: { desktopPolicyCurrent?: () => boolean } }; ledger: { close(): void } };
    try {
      assert.equal(cli(fx.file, ['apps', 'allow', 'figma.exe', '--tier', 'interact']).status, 0);
      assert.equal(daemon.syncPermissions(), true, 'the daemon notices the change without a restart');
      assert.equal(tierFor(inner.runtimeConfig, 'local', 'figma.exe'), 'interact');
      assert.equal(inner.benches.local.desktopPolicyCurrent?.(), true, 'no restart is asked for (desktopRestartRequired stays false)');

      const revoked = cli(fx.file, ['apps', 'revoke', 'figma.exe']);
      assert.equal(revoked.status, 0, revoked.stderr);
      assert.equal(daemon.syncPermissions(), true);
      assert.equal(tierFor(inner.runtimeConfig, 'local', 'figma.exe'), undefined, 'revoked without a restart');
      assert.equal(inner.benches.local.desktopPolicyCurrent?.(), true);
      assert.equal(tierFor(inner.runtimeConfig, 'local', 'brave.exe'), 'interact');
      assert.match(cli(fx.file, ['apps', 'revoke', 'figma.exe']).stderr, /not allowed; nothing to revoke/);

      assert.equal(cli(fx.file, ['apps', 'allow', 'figma.exe', '--tier', 'interact']).status, 0);
      daemon.syncPermissions();
      setStop(fx.stateDir, 'test', 'kill switch');
      const db = openStore(fx.stateDir);
      try { assert.throws(() => requestApp(inner.runtimeConfig, db, 'local', 'figma.exe', 'interact'), /stop/i); }
      finally { db.close(); }
    } finally {
      await inner.benches.close();
      inner.ledger.close();
    }
  } finally { fx.cleanup(); }
});

test('apps validates its arguments: manage stays config-only and unknown flags are refused', () => {
  const fx = fixture();
  try {
    approvedBrave(fx);
    assert.match(cli(fx.file, ['apps', 'allow', 'figma.exe', '--tier', 'manage']).stderr, /manage .* only in config\.json/);
    assert.match(cli(fx.file, ['apps', 'allow', 'figma.exe', '--tier', 'full']).stderr, /--tier must be observe or interact/);
    assert.match(cli(fx.file, ['apps', 'allow', 'figma.exe', '--force']).stderr, /Unknown flag --force/);
    assert.match(cli(fx.file, ['apps', 'allow']).stderr, /Usage: nas-agent apps/);
    assert.match(cli(fx.file, ['apps', 'grant', 'figma.exe']).stderr, /Usage: nas-agent apps/);
    const defaulted = cli(fx.file, ['apps', 'allow', 'figma.exe']);
    assert.equal(defaulted.status, 0, defaulted.stderr);
    assert.equal((JSON.parse(defaulted.stdout) as { tier: string }).tier, 'observe', 'least privilege when no tier is given');
  } finally { fx.cleanup(); }
});
