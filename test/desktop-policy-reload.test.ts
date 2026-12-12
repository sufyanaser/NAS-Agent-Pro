import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { createWorkbenches, featureNames } from '../src/workbench.js';
import type { Config } from '../src/types.js';

test('desktop scope changes invalidate old facades until a local restart without invoking the driver', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-desktop-policy-'));
  const config: Config = {
    stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
    computerUse: { enabled: true, allowedApps: ['notepad.exe'] },
    remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], allowedKinds: [],
      interactive: { sessions: true, commands: [], git: false, memory: false, browser: false, computer: true, bridge: false } },
  };
  const benches = createWorkbenches(config, new ExecutionPolicy(config), remotePolicy(config));
  try {
    assert.equal(benches.local.desktopPolicyCurrent?.(), true);
    assert.ok(featureNames(benches.local).includes('computer'));
    assert.equal(benches.invalidateDesktopPolicy({ ...config, pollMs: 100 }), false);
    const changed: Config = { ...config, computerUse: { enabled: false, allowedApps: [] } };
    assert.equal(benches.invalidateDesktopPolicy(changed), true);
    assert.equal(benches.local.desktopPolicyCurrent?.(), false);
    assert.equal(benches.remote?.desktopPolicyCurrent?.(), false);
    assert.ok(!featureNames(benches.local).includes('computer'));
    let invoked = false;
    await assert.rejects(benches.local.computer!.guarded('local', 'observe', 'synthetic', 'test', async () => {
      invoked = true;
      return {};
    }), /restart the daemon locally/);
    assert.equal(invoked, false);
    assert.equal(benches.invalidateDesktopPolicy(config), false);
    assert.equal(benches.local.desktopPolicyCurrent?.(), false, 'a later change cannot reactivate stale objects');
  } finally { await benches.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a disabled desktop policy does not become enabled by hot reloading a new scope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-desktop-disabled-'));
  const config: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [] };
  const benches = createWorkbenches(config, new ExecutionPolicy(config));
  try {
    assert.equal(benches.local.computer, undefined);
    assert.equal(benches.invalidateDesktopPolicy({ ...config, pollMs: 100 }), false);
    assert.equal(benches.invalidateDesktopPolicy({ ...config, computerUse: { enabled: true, allowedApps: ['notepad.exe'] } }), true);
    assert.equal(benches.local.computer, undefined);
    assert.equal(benches.local.desktopPolicyCurrent?.(), false);
  } finally { await benches.close(); rmSync(root, { recursive: true, force: true }); }
});
