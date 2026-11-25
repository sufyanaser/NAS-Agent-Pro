import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import type { SystemProbe, SystemSnapshot } from '../src/app-probe.js';
import { parseSnapshot } from '../src/app-probe.js';
import { HubHealth, type HubProbeTarget } from '../src/hub-health.js';
import { APPS, BUILT_IN_EVIDENCE, Integrations, assessApp, recordEvidence, resolveFolderPattern, routeStatus, type AppReport } from '../src/integrations.js';
import { Ledger } from '../src/ledger.js';
import { McpHub } from '../src/mcp-hub.js';
import { createNasMcpServer } from '../src/mcp-server.js';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import type { Config, McpServerConfig } from '../src/types.js';
import { createWorkbenches } from '../src/workbench.js';

const text = (reply: { content: unknown }): unknown => JSON.parse(((reply.content as { text: string }[])[0]!).text);

function workspace(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-integrations-test-'));
  return { root, cleanup: () => {
    const target = resolve(root);
    if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('nas-integrations-test-')) throw new Error('Refusing to remove a path outside the test workspace');
    rmSync(target, { recursive: true, force: true });
  } };
}

/** A fake file system and registry: files is a set of full paths, dirs maps a folder to its entries. */
function fakeProbe(snapshot: Partial<SystemSnapshot>, files: string[] = [], env: Record<string, string> = {}): SystemProbe & { snapshots: number } {
  const set = new Set(files.map((file) => file.toLowerCase()));
  const probe = {
    snapshots: 0,
    snapshot: async () => { probe.snapshots += 1; return { uninstall: [], appx: [], processes: [], appPaths: {}, ...snapshot }; },
    isFile: (path: string) => set.has(path.toLowerCase()),
    list: (dir: string) => {
      const prefix = `${dir.replace(/\\$/, '')}\\`.toLowerCase();
      const names = new Set<string>();
      for (const file of files) if (file.toLowerCase().startsWith(prefix)) names.add(file.slice(prefix.length).split('\\')[0]!);
      return [...names];
    },
    env: (name: string) => ({ ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', SystemRoot: 'C:\\Windows', ...env })[name],
  };
  return probe;
}

const baseConfig = (root: string, extra: Partial<Config> = {}): Config => ({ stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [], ...extra });
const app = (id: string) => APPS.find((entry) => entry.id === id)!;
const route = (report: AppReport, name: string) => report.routes.find((entry) => entry.route === name)!;

test('hub health: reachable, missing tools, unreachable, timeout, cache and last healthy time', async () => {
  let up = true;
  const hub: HubProbeTarget = {
    names: () => ['good', 'broken', 'slow'],
    describe: () => [
      { name: 'good', transport: 'stdio', allowedTools: ['read', 'gone'], connected: true },
      { name: 'broken', transport: 'http', allowedTools: [], connected: false },
      { name: 'slow', transport: 'stdio', allowedTools: [], connected: false },
    ],
    advertisedTools: async (name) => {
      if (name === 'good') { if (!up) throw new Error('Connection closed'); return ['read', 'write']; }
      if (name === 'broken') throw new Error('fetch failed: ECONNREFUSED');
      return new Promise<string[]>(() => undefined);
    },
  };
  const health = new HubHealth(hub, { timeoutMs: 150, cacheMs: 60_000 });
  const first = await health.check();
  const good = first.servers.find((server) => server.name === 'good')!;
  assert.equal(good.reachable, true);
  assert.equal(good.toolCount, 2);
  assert.equal(good.permittedAdvertised, 1);
  assert.deepEqual(good.missingTools, ['gone'], 'a permitted tool the server no longer advertises is reported');
  assert.equal(good.coldStart, false);
  assert.ok(typeof good.latencyMs === 'number' && good.lastHealthyAt === good.checkedAt);
  const broken = first.servers.find((server) => server.name === 'broken')!;
  assert.equal(broken.reachable, false);
  assert.match(broken.lastError ?? '', /ECONNREFUSED/);
  assert.equal(broken.coldStart, true);
  const slow = first.servers.find((server) => server.name === 'slow')!;
  assert.equal(slow.reachable, false);
  assert.match(slow.lastError ?? '', /No answer within/);
  assert.equal(first.cached, false);
  assert.equal((await health.check()).cached, true, 'a second check within the cache time reuses the report');

  up = false;
  const after = await health.check(true);
  const down = after.servers.find((server) => server.name === 'good')!;
  assert.equal(after.cached, false);
  assert.equal(down.reachable, false, 'a server that stopped is reported unreachable on refresh');
  assert.equal(down.lastHealthyAt, good.checkedAt, 'the last healthy time is kept');
  assert.match(down.lastError ?? '', /Connection closed/);
});

test('hub health through the real hub: a hosted server that is stopped and cannot restart is reported unreachable', async () => {
  const { root, cleanup } = workspace();
  const input = join(root, 'input');
  mkdirSync(input);
  const configPath = join(root, 'served.json');
  writeFileSync(configPath, JSON.stringify({ stateDir: join(root, 'served-state'), readRoots: [input], writeRoots: [input], pollMs: 50 }));
  const servers: McpServerConfig[] = [
    { name: 'local-nas', transport: 'stdio', command: process.execPath, args: [resolve('dist/src/cli.js'), 'mcp-server', '--config', configPath], allowedTools: ['get_status'], envAllowlist: [] },
    { name: 'missing', transport: 'stdio', command: join(root, 'no-such-program.exe'), args: [], allowedTools: [], envAllowlist: [] },
  ];
  const hub = new McpHub(servers);
  const health = new HubHealth(hub, { timeoutMs: 20_000 });
  try {
    const first = await health.check();
    const nas = first.servers.find((server) => server.name === 'local-nas')!;
    assert.equal(nas.reachable, true, nas.lastError);
    assert.ok((nas.toolCount ?? 0) > 3 && nas.permittedAdvertised === 1);
    assert.equal(first.servers.find((server) => server.name === 'missing')!.reachable, false);
    // Stop it: close the connection (its process ends) and take its configuration away so the hub's reconnect cannot start it again.
    await hub.close();
    renameSync(configPath, `${configPath}.stopped`);
    const second = await health.check(true);
    const stopped = second.servers.find((server) => server.name === 'local-nas')!;
    assert.equal(stopped.reachable, false);
    assert.ok(stopped.lastError);
    assert.equal(stopped.lastHealthyAt, nas.checkedAt);
  } finally { await hub.close(); cleanup(); }
});

test('detection: folder patterns, snapshot parsing and the PowerShell single-object quirk', () => {
  const probe = fakeProbe({}, ['C:\\Program Files\\Adobe\\Adobe Photoshop 2025\\Photoshop.exe', 'C:\\Program Files\\Adobe\\Adobe Illustrator 2025\\Support Files\\Contents\\Windows\\Illustrator.exe']);
  assert.deepEqual(resolveFolderPattern('%ProgramFiles%\\Adobe\\Adobe Photoshop*\\Photoshop.exe', probe), ['C:\\Program Files\\Adobe\\Adobe Photoshop 2025\\Photoshop.exe']);
  assert.deepEqual(resolveFolderPattern('%ProgramFiles%\\Adobe\\Adobe Premiere Pro*\\Adobe Premiere Pro.exe', probe), []);
  assert.deepEqual(resolveFolderPattern('%NOT_SET%\\x.exe', probe), [], 'an unset variable never resolves to a relative path');
  const parsed = parseSnapshot(JSON.stringify({ uninstall: { name: 'Figma', version: '125.1', location: '' }, appx: [], processes: { name: 'Figma.exe', path: 'C:\\F\\Figma.exe' },
    appPaths: { 'Code.exe': '"C:\\VS\\Code.exe"' } }));
  assert.deepEqual(parsed.uninstall, [{ name: 'Figma', version: '125.1', location: undefined, icon: undefined }]);
  assert.equal(parsed.processes.length, 1);
  assert.equal(parsed.appPaths['code.exe'], 'C:\\VS\\Code.exe');
});

test('registry: Notepad routes from the phase 1-3 evidence, recommended route is the first verified available one', () => {
  const { root, cleanup } = workspace();
  try {
    const config = baseConfig(root, { computerUse: { enabled: true, allowedApps: ['notepad.exe'] } });
    const probe = fakeProbe({ processes: [{ name: 'Notepad.exe', path: 'C:\\Windows\\System32\\notepad.exe' }] }, ['C:\\Windows\\System32\\notepad.exe']);
    const report = assessApp(app('notepad'), { config, snapshot: { uninstall: [], appx: [], processes: [{ name: 'Notepad.exe' }], appPaths: {} }, probe, evidence: BUILT_IN_EVIDENCE });
    assert.equal(report.installed, true);
    assert.equal(report.running, true);
    assert.deepEqual(report.routes.map((entry) => entry.route), ['native', 'mcp', 'uia', 'visual'], 'routes keep the required order');
    assert.equal(route(report, 'native').available, false);
    assert.equal(route(report, 'uia').status, 'VERIFIED');
    assert.equal(route(report, 'visual').status, 'PARTLY VERIFIED');
    assert.deepEqual(route(report, 'visual').failed, ['keys']);
    assert.equal(report.recommended?.route, 'uia');
    assert.equal(report.recommended?.status, 'VERIFIED');
    assert.equal(report.computerUse.localTier, 'interact');
    assert.equal(report.computerUse.remoteTier, null, 'no remote tier while remote desktop control is off');

    // The same application without the computer-use permission has no available route and no recommendation.
    const off = assessApp(app('notepad'), { config: baseConfig(root), snapshot: { uninstall: [], appx: [], processes: [], appPaths: {} }, probe, evidence: BUILT_IN_EVIDENCE });
    assert.equal(off.recommended, null);
    assert.equal(off.running, false);
  } finally { cleanup(); }
});

test('registry: target applications are NOT VERIFIED; an MCP route is recommended only as unverified until evidence is recorded', () => {
  const { root, cleanup } = workspace();
  const db = openStore(join(root, 'state'));
  try {
    for (const target of APPS.filter((entry) => entry.id !== 'notepad')) {
      assert.equal(BUILT_IN_EVIDENCE.some((item) => item.app === target.id), false, `${target.id} has no built-in evidence`);
    }
    const servers: McpServerConfig[] = [{ name: 'figwright', transport: 'stdio', command: 'node', args: ['figwright.js'], allowedTools: [], envAllowlist: [] },
      { name: 'dc', transport: 'stdio', command: 'node', args: ['dc.js'], allowedTools: [], envAllowlist: [] }];
    const config = baseConfig(root, { mcpServers: servers });
    const snapshot: SystemSnapshot = { uninstall: [{ name: 'Figma', version: '125.1.0', location: 'C:\\Users\\u\\AppData\\Local\\Figma' }], appx: [], processes: [], appPaths: {} };
    const probe = fakeProbe(snapshot);
    const figma = assessApp(app('figma'), { config, snapshot, probe, evidence: BUILT_IN_EVIDENCE });
    assert.equal(figma.installed, true);
    assert.equal(figma.installEvidence[0]?.source, 'uninstall');
    assert.deepEqual(figma.hubServers.map((server) => server.name), ['figwright'], 'only the related server is named');
    assert.ok(figma.routes.every((entry) => entry.status === 'NOT VERIFIED'));
    assert.equal(figma.recommended?.route, 'mcp');
    assert.equal(figma.recommended?.status, 'NOT VERIFIED');
    assert.match(figma.recommended!.label, /never tested/);

    // A failed health check makes the MCP route unavailable.
    const health = { servers: [{ name: 'figwright', transport: 'stdio' as const, reachable: false, lastError: 'Connection closed', checkedAt: 'x' }], checkedAt: 'x', cached: false, cacheSeconds: 30, notes: [] };
    assert.equal(route(assessApp(app('figma'), { config, snapshot, probe, evidence: [], health }), 'mcp').available, false);

    // Owner evidence: a passing test marks the route verified; a later failure of the same capability marks it failed.
    recordEvidence(db, { app: 'figma', route: 'mcp', capability: 'read', result: 'passed', checked: 'get_document returned the open file', at: '2026-12-01', source: 'test', recordedBy: 'owner' });
    const integrations = new Integrations({ config, db, probe });
    let verified = assessApp(app('figma'), { config, snapshot, probe, evidence: integrations.evidence() });
    assert.equal(route(verified, 'mcp').status, 'VERIFIED');
    assert.equal(verified.recommended?.status, 'VERIFIED');
    recordEvidence(db, { app: 'figma', route: 'mcp', capability: 'read', result: 'failed', checked: 'no answer', at: '2026-12-02', source: 'test', recordedBy: 'owner' });
    verified = assessApp(app('figma'), { config, snapshot, probe, evidence: integrations.evidence() });
    assert.equal(route(verified, 'mcp').status, 'FAILED');
    assert.equal(verified.recommended?.status, 'FAILED');
    assert.throws(() => recordEvidence(db, { app: 'figma', route: 'mcp', capability: 'read', result: 'maybe' as never, checked: 'x', at: '2026-12-02', source: 's', recordedBy: 'o' }), /passed or failed/);
    assert.throws(() => recordEvidence(db, { app: 'paint', route: 'mcp', capability: 'read', result: 'passed', checked: 'x', at: '2026-12-02', source: 's', recordedBy: 'o' }), /Unknown application/);
    assert.equal(routeStatus([]).status, 'NOT VERIFIED');

    // Not installed, and detection that failed, are told apart.
    assert.equal(assessApp(app('cubase'), { config, snapshot, probe, evidence: [] }).installed, false);
    assert.equal(assessApp(app('cubase'), { config, snapshot: { ...snapshot, uninstall: [], error: 'Detection needs Windows' }, probe, evidence: [] }).installed, 'unknown');
  } finally { db.close(); cleanup(); }
});

test('registry: process matching keeps Claude Code out of Claude Desktop and matches versioned Cubase executables', () => {
  const { root, cleanup } = workspace();
  try {
    const config = baseConfig(root);
    const snapshot: SystemSnapshot = { uninstall: [], appx: [], appPaths: {}, processes: [
      { name: 'claude.exe', path: 'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe' },
      { name: 'Cubase14.exe', path: 'C:\\Program Files\\Steinberg\\Cubase 14\\Cubase14.exe' },
    ] };
    const probe = fakeProbe(snapshot);
    assert.equal(assessApp(app('claude-desktop'), { config, snapshot, probe, evidence: [] }).running, false);
    assert.equal(assessApp(app('cubase'), { config, snapshot, probe, evidence: [] }).running, true);
    const path = 'C:\\Users\\u\\AppData\\Local\\AnthropicClaude\\app-1.0.0\\claude.exe';
    const desktop = { ...snapshot, processes: [{ name: 'claude.exe', path }, { name: 'claude.exe', path }, { name: 'claude.exe', path }] };
    const report = assessApp(app('claude-desktop'), { config, snapshot: desktop, probe, evidence: [] });
    assert.equal(report.running, true);
    assert.deepEqual(report.processes, [{ name: 'claude.exe', path, count: 3 }], 'processes of one executable are grouped');
    assert.match(report.routes[0]!.availability, /no such API/);
  } finally { cleanup(); }
});

test('tools: the PC gets desktop_integrations and mcp_hub_status (read-only); a remote connection gets neither', async () => {
  const { root, cleanup } = workspace();
  const config = baseConfig(root, { remote: { relayUrl: 'https://relay.example', readRoots: [root], writeRoots: [root], allowedKinds: ['verify_file'],
    interactive: { sessions: true, commands: [], git: false, memory: true, browser: true, computer: true, bridge: false } }, computerUse: { enabled: true, allowedApps: ['notepad.exe'] } });
  mkdirSync(config.stateDir, { recursive: true });
  const ledger = new Ledger(config.stateDir);
  const policy = new ExecutionPolicy(config);
  const hub = new McpHub([]);
  const benches = createWorkbenches(config, policy, remotePolicy(config), undefined, hub);
  const local = createNasMcpServer(ledger, policy, { config, workbench: benches.local, hub });
  const remote = createNasMcpServer(ledger, remotePolicy(config), { config, workbench: benches.remote, origin: 'remote' });
  const client = new Client({ name: 'integrations-test', version: '1.0.0' });
  const remoteClient = new Client({ name: 'integrations-remote', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const [c, d] = InMemoryTransport.createLinkedPair();
  try {
    await local.connect(b); await client.connect(a);
    await remote.connect(d); await remoteClient.connect(c);
    const tools = (await client.listTools()).tools;
    for (const name of ['desktop_integrations', 'mcp_hub_status']) assert.equal(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint, true, name);
    const remoteNames = (await remoteClient.listTools()).tools.map((tool) => tool.name);
    assert.equal(remoteNames.includes('desktop_integrations') || remoteNames.includes('mcp_hub_status'), false, 'remote exposure is not widened, even with remote computer on');
    const status = text(await client.callTool({ name: 'mcp_hub_status', arguments: {} })) as { servers: unknown[]; cached: boolean };
    assert.deepEqual(status.servers, []);
    assert.equal(status.cached, false);
  } finally { await client.close(); await remoteClient.close(); await local.close(); await remote.close(); await benches.close(); ledger.close(); await hub.close(); cleanup(); }
});

test('tools: desktop_integrations answers from a fake probe, filters one application and reuses detection for a minute', async () => {
  const { root, cleanup } = workspace();
  const db = openStore(join(root, 'state'));
  const probe = fakeProbe({ uninstall: [{ name: 'Microsoft Visual Studio Code (User)', version: '1.99.0' }] });
  const integrations = new Integrations({ config: baseConfig(root), db, probe });
  const server = new McpServer({ name: 'integrations', version: '1.0.0' });
  integrations.register(server);
  const client = new Client({ name: 'integrations-tools', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    assert.deepEqual(names, ['desktop_integrations'], 'without a hub there is no hub status tool');
    const all = text(await client.callTool({ name: 'desktop_integrations', arguments: {} })) as { apps: AppReport[]; order: string[] };
    assert.deepEqual(all.order, ['native', 'mcp', 'uia', 'visual']);
    assert.equal(all.apps.length, APPS.length);
    const one = text(await client.callTool({ name: 'desktop_integrations', arguments: { app: 'code.exe' } })) as { apps: AppReport[] };
    assert.deepEqual(one.apps.map((entry) => entry.id), ['vscode']);
    assert.equal(one.apps[0]!.installed, true);
    assert.equal(one.apps[0]!.recommended, null, 'nothing is available for VS Code on this configuration');
    assert.equal(probe.snapshots, 1, 'detection is reused within the cache time');
    await client.callTool({ name: 'desktop_integrations', arguments: { refresh: true } });
    assert.equal(probe.snapshots, 2);
    const unknown = await client.callTool({ name: 'desktop_integrations', arguments: { app: 'paint' } });
    assert.equal(unknown.isError, true);
  } finally { await client.close(); await server.close(); db.close(); cleanup(); }
});
