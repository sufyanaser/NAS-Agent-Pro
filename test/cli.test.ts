import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cliEntry = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [cliEntry, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { status: 0, stdout: stdout.trim(), stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout ?? '').trim(),
      stderr: String(err.stderr ?? '').trim(),
    };
  }
}

function fixture(): { root: string; configPath: string; stateDir: string; readDir: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-cli-test-'));
  const readDir = join(root, 'read');
  const writeDir = join(root, 'write');
  const stateDir = join(root, 'state');
  mkdirSync(readDir, { recursive: true });
  mkdirSync(writeDir, { recursive: true });
  const configPath = join(root, 'config.json');
  writeFileSync(configPath, JSON.stringify({ stateDir, readRoots: [readDir], writeRoots: [writeDir], pollMs: 50, mcpServers: [] }));
  return { root, configPath, stateDir, readDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('CLI prints usage or argument validation errors on missing config or invalid args', () => {
  const missingConfig = runCli(['status']);
  assert.equal(missingConfig.status, 1);
  assert.match(missingConfig.stderr, /Usage: nas-agent <command> \[arguments\] --config <absolute-config\.json>/);

  const missingFlagValue = runCli(['status', '--config']);
  assert.equal(missingFlagValue.status, 1);
  assert.match(missingFlagValue.stderr, /Usage: nas-agent/);

  const fx = fixture();
  try {
    const unknown = runCli(['not-a-command', '--config', fx.configPath]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Commands: daemon, submit, status/);

    const missingSubmit = runCli(['submit', '--config', fx.configPath]);
    assert.equal(missingSubmit.status, 1);
    assert.match(missingSubmit.stderr, /submit requires a JSON job/);

    const missingCancel = runCli(['cancel', '--config', fx.configPath]);
    assert.equal(missingCancel.status, 1);
    assert.match(missingCancel.stderr, /Job not found or terminal/);

    const missingApprove = runCli(['desktop-approve', '--config', fx.configPath]);
    assert.equal(missingApprove.status, 1);
    assert.match(missingApprove.stderr, /desktop-approve needs the approval id/);

    const unknownDesktop = runCli(['desktop-unknown', '--config', fx.configPath]);
    assert.equal(unknownDesktop.status, 1);
    assert.match(unknownDesktop.stderr, /Desktop commands: desktop-stop/);

    const badBridgeLogin = runCli(['bridge-login', 'unknown', '--config', fx.configPath]);
    assert.equal(badBridgeLogin.status, 1);
    assert.match(badBridgeLogin.stderr, /Usage: bridge-login chatgpt\|claude/);

    const noRemote = runCli(['remote-status', '--config', fx.configPath]);
    assert.equal(noRemote.status, 1);
    assert.match(noRemote.stderr, /Remote control is not configured/);
  } finally {
    fx.cleanup();
  }
});

test('CLI desktop-stop, desktop-status, desktop-approvals, and desktop-resume manage emergency stop state', () => {
  const fx = fixture();
  try {
    const initial = JSON.parse(runCli(['desktop-status', '--config', fx.configPath]).stdout) as {
      stop: { stopped: boolean };
      pending: unknown[];
    };
    assert.deepEqual(initial, { stop: { stopped: false }, pending: [] });

    const stopped = runCli(['desktop-stop', 'operator', 'halt', '--config', fx.configPath]);
    assert.equal(stopped.status, 0);
    const stopBody = JSON.parse(stopped.stdout) as { stopped: boolean; by: string; reason: string; at: string };
    assert.equal(stopBody.stopped, true);
    assert.equal(stopBody.by, 'owner (CLI)');
    assert.equal(stopBody.reason, 'operator halt');
    assert.ok(typeof stopBody.at === 'string' && stopBody.at.length > 0);

    const statusDuringStop = JSON.parse(runCli(['desktop-status', '--config', fx.configPath]).stdout) as {
      stop: { stopped: boolean; reason?: string };
      pending: unknown[];
    };
    assert.equal(statusDuringStop.stop.stopped, true);
    assert.equal(statusDuringStop.stop.reason, 'operator halt');
    assert.deepEqual(statusDuringStop.pending, []);

    const approvals = runCli(['desktop-approvals', '--config', fx.configPath]);
    assert.equal(approvals.status, 0);
    assert.deepEqual(JSON.parse(approvals.stdout), []);

    const resumed = runCli(['desktop-resume', '--config', fx.configPath]);
    assert.equal(resumed.status, 0);
    assert.deepEqual(JSON.parse(resumed.stdout), { stopped: false });

    const finalStatus = JSON.parse(runCli(['desktop-status', '--config', fx.configPath]).stdout) as {
      stop: { stopped: boolean };
      pending: unknown[];
    };
    assert.deepEqual(finalStatus, { stop: { stopped: false }, pending: [] });
  } finally {
    fx.cleanup();
  }
});

test('CLI ledger commands submit, list, status, halt, resume, and cancel against temp state', () => {
  const fx = fixture();
  try {
    const sample = join(fx.readDir, 'doc.txt');
    writeFileSync(sample, 'hello cli');

    assert.equal(runCli(['halt', '--config', fx.configPath]).status, 0);
    assert.deepEqual(JSON.parse(runCli(['status', '--config', fx.configPath]).stdout), { halted: true });

    const submitted = runCli(['submit', JSON.stringify({ kind: 'verify_file', source: sample }), '--config', fx.configPath]);
    assert.equal(submitted.status, 0);
    const { id } = JSON.parse(submitted.stdout) as { id: string };
    assert.ok(typeof id === 'string' && id.length > 0);

    const listed = JSON.parse(runCli(['list', '--config', fx.configPath]).stdout) as { id: string; status: string }[];
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, id);
    assert.equal(listed[0]?.status, 'queued');

    assert.equal(runCli(['cancel', id, '--config', fx.configPath]).status, 0);
    const afterCancel = JSON.parse(runCli(['status', id, '--config', fx.configPath]).stdout) as { status: string };
    assert.equal(afterCancel.status, 'cancelled');

    const events = JSON.parse(runCli(['events', id, '--config', fx.configPath]).stdout) as { event: string }[];
    assert.ok(events.some((entry) => entry.event === 'submitted'));
    assert.ok(events.some((entry) => entry.event === 'cancel_requested'));

    assert.equal(runCli(['resume', '--config', fx.configPath]).status, 0);
    assert.deepEqual(JSON.parse(runCli(['status', '--config', fx.configPath]).stdout), { halted: false });

    const initRemote = runCli(['remote-init', '--config', fx.configPath]);
    assert.equal(initRemote.status, 0);
    const { deviceTokenSha256 } = JSON.parse(initRemote.stdout) as { deviceTokenSha256: string };
    assert.match(deviceTokenSha256, /^[a-f0-9]{64}$/);
    assert.match(readFileSync(join(fx.stateDir, 'remote-device.token'), 'utf8'), /^[a-f0-9]{64}$/);
  } finally {
    fx.cleanup();
  }
});
