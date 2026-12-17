import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { loadConfig } from '../src/config.js';
import { Ledger } from '../src/ledger.js';
import { createNasMcpServer } from '../src/mcp-server.js';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { applyAppPermissionDirect, approveProposal, editPolicy, extractPolicy, stageProposal } from '../src/permissions.js';
import { createWorkbenches, featureNames } from '../src/workbench.js';
import { McpHub } from '../src/mcp-hub.js';
import { builtinPlaywrightConfig } from '../src/builtin-browser.js';

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'nas-browser-desktop-sync-'));
  const state = join(root, 'state');
  const work = join(root, 'work', 'project');
  mkdirSync(state, { recursive: true });
  mkdirSync(work, { recursive: true });
  const baseRaw = {
    stateDir: state,
    readRoots: [work],
    writeRoots: [work],
    pollMs: 50,
    mcpServers: [],
    shell: { enabled: false, timeoutMs: 120000 },
    remote: {
      relayUrl: 'https://agent.nascw.net',
      readRoots: [work],
      writeRoots: [work],
      allowedKinds: ['verify_file', 'copy_file'],
      interactive: { sessions: true, memory: true, git: false, browser: false, computer: false, bridge: false },
    },
  };
  const configPath = join(root, 'config.json');
  writeFileSync(configPath, JSON.stringify(baseRaw));
  return {
    root, state, work, configPath, baseRaw,
    cleanup: () => { try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* transient Windows AV lock on temp SQLite dir */ } },
  };
}

test('enabling browser tool adds browser_task to remote.allowedKinds and disabling removes it', () => {
  const fx = makeFixture();
  try {
    const base = extractPolicy(fx.baseRaw);
    const enabled = editPolicy(base, { op: 'tool', name: 'browser', on: true });
    assert.equal(enabled.remote?.interactive?.browser, true);
    assert.ok(enabled.remote?.allowedKinds?.includes('browser_task'));
    const disabled = editPolicy(enabled, { op: 'tool', name: 'browser', on: false });
    assert.equal(disabled.remote?.interactive?.browser, false);
    assert.ok(!disabled.remote?.allowedKinds?.includes('browser_task'));
  } finally {
    fx.cleanup();
  }
});

test('remote MCP honors browser_task when approved permissions enable interactive.browser even on legacy allowedKinds', async () => {
  const fx = makeFixture();
  try {
    // Simulate an existing v0.4.5 approved policy where interactive.browser is true but allowedKinds lacked browser_task.
    const legacyPolicy = extractPolicy(fx.baseRaw);
    legacyPolicy.remote!.interactive!.browser = true;
    const proposal = stageProposal(fx.state, legacyPolicy, 'test');
    approveProposal({ stateDir: fx.state, configPath: fx.configPath, protectedPaths: [] }, fx.baseRaw, proposal.digest, 'cli');

    const config = loadConfig(fx.configPath);
    const ledger = new Ledger(config.stateDir);
    const localPol = new ExecutionPolicy(config, 'local');
    const remPol = remotePolicy(config);
    const benches = createWorkbenches(config, localPol, remPol);
    const pw = builtinPlaywrightConfig(49999, config);
    assert.ok(pw, 'bundled @playwright/mcp should resolve');
    const browserHub = new McpHub([pw], { policy: localPol });
    benches.attachBrowser(browserHub);

    const server = createNasMcpServer(ledger, remPol, { origin: 'remote', config, getConfig: () => config, workbench: benches.remote });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const capsRes = await client.callTool({ name: 'get_capabilities', arguments: {} });
      const caps = JSON.parse((capsRes.content as { text: string }[])[0]!.text) as {
        taskKinds: string[];
        interactive: { features: string[] };
      };
      assert.ok(caps.taskKinds.includes('browser_task'), 'browser_task must be present in remote taskKinds');
      assert.ok(caps.interactive.features.includes('browser'), 'browser feature must be present when built-in Playwright is attached');

      const tools = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(tools.includes('browser_open'), 'interactive browser_open must be registered');
      assert.ok(tools.includes('browser_snapshot'), 'interactive browser_snapshot must be registered');

      const submit = await client.callTool({ name: 'submit_browser_task', arguments: { url: 'https://example.com/', steps: [] } });
      assert.notEqual(submit.isError, true, 'submit_browser_task must succeed when browser is enabled');
    } finally {
      await client.close();
      await server.close();
      await browserHub.close();
      await benches.close();
      ledger.close();
    }
  } finally {
    fx.cleanup();
  }
});

test('approved desktop apps + interactive.computer expose interactive.computer=true, computerUse, desktopTiers, and orchestrator', async () => {
  const fx = makeFixture();
  try {
    let policy = extractPolicy(fx.baseRaw);
    policy = editPolicy(policy, { op: 'tool', name: 'computer', on: true });
    policy = editPolicy(policy, { op: 'app', name: 'notepad.exe', tier: 'interact' });
    policy = editPolicy(policy, { op: 'app', name: 'chrome.exe', tier: 'observe' });
    const proposal = stageProposal(fx.state, policy, 'test');
    approveProposal({ stateDir: fx.state, configPath: fx.configPath, protectedPaths: [] }, fx.baseRaw, proposal.digest, 'cli');

    const config = loadConfig(fx.configPath);
    const ledger = new Ledger(config.stateDir);
    const localPol = new ExecutionPolicy(config, 'local');
    const remPol = remotePolicy(config);
    const benches = createWorkbenches(config, localPol, remPol);
    const server = createNasMcpServer(ledger, remPol, { origin: 'remote', config, getConfig: () => config, workbench: benches.remote });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const capsRes = await client.callTool({ name: 'get_capabilities', arguments: {} });
      const caps = JSON.parse((capsRes.content as { text: string }[])[0]!.text) as {
        computerUse: string[];
        desktopTiers: Record<string, string>;
        desktopRestartRequired: boolean;
        interactive: { computer: boolean; computerRequested: boolean; orchestrator: boolean; features: string[] };
      };
      assert.equal(caps.interactive.computerRequested, true);
      assert.equal(caps.interactive.computer, true);
      assert.equal(caps.desktopRestartRequired, false);
      assert.equal(caps.interactive.orchestrator, true);
      assert.deepEqual(caps.computerUse, ['notepad.exe', 'chrome.exe']);
      assert.deepEqual(caps.desktopTiers, { 'notepad.exe': 'interact', 'chrome.exe': 'observe' });
      assert.ok(featureNames(benches.remote).includes('computer'));
    } finally {
      await client.close();
      await server.close();
      await benches.close();
      ledger.close();
    }
  } finally {
    fx.cleanup();
  }
});

test('one-click applyAppPermissionDirect + syncDesktopPolicy transitions None -> View -> Interact -> View -> None live without restart', async () => {
  const fx = makeFixture();
  try {
    const ctx = { stateDir: fx.state, configPath: fx.configPath, protectedPaths: [] };
    let live = loadConfig(fx.configPath);
    const ledger = new Ledger(live.stateDir);
    const localPol = new ExecutionPolicy(live, 'local');
    const remPol = remotePolicy(live);
    const benches = createWorkbenches(live, localPol, remPol);
    const server = createNasMcpServer(ledger, remPol, { origin: 'remote', config: live, getConfig: () => live, workbench: benches.remote });
    const client = new Client({ name: 'test-live-sync', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const readCaps = async () => JSON.parse(((await client.callTool({ name: 'get_capabilities', arguments: {} })).content as { text: string }[])[0]!.text) as {
      computerUse: string[];
      desktopTiers: Record<string, string>;
      desktopRestartRequired: boolean;
      interactive: { computer: boolean; orchestrator: boolean };
    };
    try {
      // Initially None
      let caps = await readCaps();
      assert.equal(caps.interactive.computer, false);
      assert.deepEqual(caps.computerUse, []);

      // None -> Observe
      applyAppPermissionDirect(ctx, fx.baseRaw, 'photoshop.exe', 'observe', 'ui');
      live = loadConfig(fx.configPath);
      assert.equal(benches.syncDesktopPolicy(live), true);
      caps = await readCaps();
      assert.equal(caps.interactive.computer, true);
      assert.equal(caps.desktopRestartRequired, false);
      assert.deepEqual(caps.computerUse, ['photoshop.exe']);
      assert.deepEqual(caps.desktopTiers, { 'photoshop.exe': 'observe' });

      // Observe -> Interact (direct upgrade, no remove-first!)
      applyAppPermissionDirect(ctx, fx.baseRaw, 'photoshop.exe', 'interact', 'ui');
      live = loadConfig(fx.configPath);
      assert.equal(benches.syncDesktopPolicy(live), true);
      caps = await readCaps();
      assert.equal(caps.interactive.computer, true);
      assert.equal(caps.desktopRestartRequired, false);
      assert.deepEqual(caps.desktopTiers, { 'photoshop.exe': 'interact' });

      // Interact -> Observe
      applyAppPermissionDirect(ctx, fx.baseRaw, 'photoshop.exe', 'observe', 'ui');
      live = loadConfig(fx.configPath);
      assert.equal(benches.syncDesktopPolicy(live), true);
      caps = await readCaps();
      assert.deepEqual(caps.desktopTiers, { 'photoshop.exe': 'observe' });

      // Observe -> None (immediate revocation)
      applyAppPermissionDirect(ctx, fx.baseRaw, 'photoshop.exe', 'remove', 'ui');
      live = loadConfig(fx.configPath);
      assert.equal(benches.syncDesktopPolicy(live), true);
      caps = await readCaps();
      assert.equal(caps.interactive.computer, false);
      assert.equal(caps.desktopRestartRequired, false);
      assert.deepEqual(caps.computerUse, []);
    } finally {
      await client.close();
      await server.close();
      await benches.close();
      ledger.close();
    }
  } finally {
    fx.cleanup();
  }
});
