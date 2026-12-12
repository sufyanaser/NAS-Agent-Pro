// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonLink, loadConnection } from '../../electron/daemon-link';
import { ownerControlSpec } from '../../electron/desktop-api';
import { handleApi, validateRequest } from '../../electron/local-api';
import {
  list, parseApps, parseBridgeStatus, parseConversationMessages, parseConversations, parseDesktopStatus, parseDesktopTask, parseDesktopTasks, parseDisplays, parseHubHealth,
  parseIntegrations, parseRect, parseStop, parseWindowPicture, readableError, validateControl,
} from '../../shared/desktop-api';

const ID = '7ba3711d-3fdc-48e4-955e-afd9d06e10a5';
const ID2 = '97f70ae8-0ac4-4b68-a837-717f6c5f5a76';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('validateRequest: the computer-control and bridge requests', () => {
  it('accepts each allowed shape and drops extra fields', () => {
    for (const method of ['desktop.status', 'desktop.displays', 'desktop.apps', 'desktop.tasks', 'bridge.status']) expect(validateRequest({ method, tool: 'desktop_launch' })).toEqual({ method });
    expect(validateRequest({ method: 'desktop.capture', window: 263_000 })).toEqual({ method: 'desktop.capture', window: 263_000 });
    expect(validateRequest({ method: 'desktop.task', id: ID })).toEqual({ method: 'desktop.task', id: ID });
    expect(validateRequest({ method: 'desktop.integrations', refresh: true })).toEqual({ method: 'desktop.integrations', refresh: true });
    expect(validateRequest({ method: 'hub.health' })).toEqual({ method: 'hub.health' });
    expect(validateRequest({ method: 'bridge.conversations', query: ' plan ', platform: 'claude' })).toEqual({ method: 'bridge.conversations', query: 'plan', platform: 'claude' });
    expect(validateRequest({ method: 'bridge.conversations', query: '  ' })).toEqual({ method: 'bridge.conversations' });
    expect(validateRequest({ method: 'bridge.messages', id: ID })).toEqual({ method: 'bridge.messages', id: ID });
  });

  it('refuses wrong shapes and every tool that acts', () => {
    for (const bad of [{ method: 'desktop.capture' }, { method: 'desktop.capture', window: -1 }, { method: 'desktop.capture', window: 1.5 }, { method: 'desktop.capture', window: '12' },
      { method: 'desktop.task' }, { method: 'desktop.task', id: 'abc' }, { method: 'bridge.messages', id: '../x' }, { method: 'desktop.integrations', refresh: 'yes' },
      { method: 'bridge.conversations', query: 'x'.repeat(201) }, { method: 'bridge.conversations', platform: 'gemini' }, { method: 'desktop.launch' }, { method: 'desktop.stop' },
      { method: 'desktop_input' }, { method: 'bridge.send' }, { method: 'bridge.handoff' }, { method: 'desktop.approve', id: ID }]) {
      expect(validateRequest(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('owner commands: validation and the exact command line', () => {
  it('accepts halt, resume and the four desktop commands; approval ids must be UUIDs', () => {
    expect(validateControl('halt')).toBe('halt');
    expect(validateControl({ method: 'desktop-stop' })).toEqual({ method: 'desktop-stop' });
    expect(validateControl({ method: 'desktop-stop', reason: '  wrong window ' })).toEqual({ method: 'desktop-stop', reason: 'wrong window' });
    expect(validateControl({ method: 'desktop-stop', reason: '   ' })).toEqual({ method: 'desktop-stop' });
    expect(validateControl({ method: 'desktop-resume', extra: 1 })).toEqual({ method: 'desktop-resume' });
    expect(validateControl({ method: 'desktop-approve', id: ID.toUpperCase() })).toEqual({ method: 'desktop-approve', id: ID });
    expect(validateControl({ method: 'desktop-deny', id: ID2 })).toEqual({ method: 'desktop-deny', id: ID2 });
    for (const bad of ['desktop-stop', 'stop', 'cancel', null, [], {}, { method: 'desktop-approve' }, { method: 'desktop-approve', id: 'not-a-uuid' }, { method: 'desktop-deny', id: `${ID} --config x` },
      { method: 'desktop-approve', id: `${ID}\n` }, { method: 'desktop-stop', reason: 'x'.repeat(201) }, { method: 'desktop-stop', reason: 'a\nb' }, { method: 'desktop-stop', reason: 7 },
      { method: 'desktop-status' }, { method: 'desktop-approvals' }, { method: 'remote-approve', id: ID }]) {
      expect(validateControl(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('builds the daemon CLI call with --config before the command, so a reason is never read as an option', () => {
    const cli = join('G:\\proj', 'dist', 'src', 'cli.js');
    const spec = (value: unknown) => ownerControlSpec(value, 'G:\\proj', 'G:\\proj\\data\\config.json', 'node');
    expect(spec('halt')).toMatchObject({ command: 'node', args: [cli, 'halt', '--config', 'G:\\proj\\data\\config.json'] });
    expect(spec({ method: 'desktop-stop', reason: '--config evil.json' })).toEqual({ command: 'node', args: [cli, '--config', 'G:\\proj\\data\\config.json', 'desktop-stop', '--config evil.json'], timeoutMs: 15_000 });
    expect(spec({ method: 'desktop-stop' })?.args).toEqual([cli, '--config', 'G:\\proj\\data\\config.json', 'desktop-stop']);
    expect(spec({ method: 'desktop-resume' })?.args).toEqual([cli, '--config', 'G:\\proj\\data\\config.json', 'desktop-resume']);
    expect(spec({ method: 'desktop-approve', id: ID })?.args).toEqual([cli, '--config', 'G:\\proj\\data\\config.json', 'desktop-approve', ID]);
    expect(spec({ method: 'desktop-deny', id: ID2 })?.args).toEqual([cli, '--config', 'G:\\proj\\data\\config.json', 'desktop-deny', ID2]);
    expect(spec({ method: 'desktop-approve', id: 'x' })).toBeNull();
    expect(spec('desktop-resume')).toBeNull();
  });

  it('Developer Mode can be switched off from the window (daemon CLI dev-mode off); switching it on is validated here but built in the main process, never as a plain command', () => {
    const cli = join('G:\\\\proj', 'dist', 'src', 'cli.js');
    const spec = (value: unknown) => ownerControlSpec(value, 'G:\\\\proj', 'G:\\\\proj\\\\data\\\\config.json', 'node');
    expect(spec({ method: 'dev-mode-off' })).toEqual({ command: 'node', args: [cli, '--config', 'G:\\\\proj\\\\data\\\\config.json', 'dev-mode', 'off'], timeoutMs: 15_000 });
    expect(spec({ method: 'dev-mode-on', hours: 8 })).toBeNull();
    expect(validateControl({ method: 'dev-mode-on', hours: 8 })).toEqual({ method: 'dev-mode-on', hours: 8 });
    expect(validateControl({ method: 'dev-mode-on', hours: 24, workspace: 'C:\\Windows', folder: 'C:\\' })).toEqual({ method: 'dev-mode-on', hours: 24 });
    for (const hours of [undefined, 0, 25, 1.5, '8', null, Number.NaN, -1]) expect(validateControl({ method: 'dev-mode-on', hours })).toBeNull();
    expect(spec({ method: 'dev-mode-off', hours: 8 })?.args).toEqual([cli, '--config', 'G:\\\\proj\\\\data\\\\config.json', 'dev-mode', 'off']);
    expect(spec('dev-mode-off')).toBeNull();
  });
});

describe('handleApi: each request calls exactly its read-only tool', () => {
  const route = async (request: unknown, answer: unknown): Promise<{ name: string; args: Record<string, unknown>; timeout?: number; reply: unknown }> => {
    let seen: { name: string; args: Record<string, unknown>; timeout?: number } = { name: '', args: {} };
    const reply = await handleApi(request, async (name, args, timeout) => { seen = { name, args, timeout }; return answer; });
    return { ...seen, reply };
  };

  it('maps the requests to the tools and arguments', async () => {
    expect(await route({ method: 'desktop.status' }, { host: { running: false, starts: 0, restarts: 0, actions: {} } })).toMatchObject({ name: 'desktop_status', args: {}, reply: { ok: true } });
    expect(await route({ method: 'approvals.pending' }, { pendingApprovals: [{ id: ID, origin: 'remote', action: 'shell', detail: '[x] in G:\\w: y', status: 'pending', createdAt: '2026-11-25T01:00:00.000Z' }] }))
      .toMatchObject({ name: 'approvals_pending', args: {}, reply: { ok: true, value: { pendingApprovals: [{ id: ID, action: 'shell', decidedAt: null }] } } });
    expect((await route({ method: 'approvals.pending' }, { pendingApprovals: {} })).reply).toEqual({ ok: true, value: { pendingApprovals: [] } });
    expect((await route({ method: 'approvals.pending' }, {})).reply).toMatchObject({ ok: false });
    expect(await route({ method: 'desktop.displays' }, { displays: [], virtual: { x: 0, y: 0, width: 1, height: 1 } })).toMatchObject({ name: 'desktop_displays' });
    expect(await route({ method: 'desktop.apps' }, { apps: [], windows: [], tiers: {} })).toMatchObject({ name: 'desktop_apps' });
    expect(await route({ method: 'desktop.tasks' }, { tasks: [] })).toMatchObject({ name: 'desktop_task_status', args: {} });
    expect(await route({ method: 'desktop.integrations', refresh: true }, { apps: [] })).toMatchObject({ name: 'desktop_integrations', args: { refresh: true }, timeout: 60_000 });
    expect(await route({ method: 'hub.health' }, { servers: [] })).toMatchObject({ name: 'mcp_hub_status', args: {}, timeout: 60_000 });
    expect(await route({ method: 'bridge.status' }, {})).toMatchObject({ name: 'bridge_status' });
    expect(await route({ method: 'bridge.conversations', query: 'x', platform: 'chatgpt' }, { conversations: [] })).toMatchObject({ name: 'bridge_conversations', args: { query: 'x', platform: 'chatgpt', limit: 100 } });
    const conversation = { id: ID, platform: 'claude', channel: 'claude-code', externalId: ID2, createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z', messageCount: 1 };
    expect(await route({ method: 'bridge.messages', id: ID }, { conversation, messages: [] })).toMatchObject({ name: 'bridge_messages', args: { conversationId: ID, limit: 200 } });
  });

  it('asks for a task report with its id', async () => {
    const report = { taskId: ID, title: 'Notepad', status: 'succeeded', createdAt: '2026-11-25T00:00:00.000Z', steps: [], progress: { done: 0, total: 0 } };
    expect(await route({ method: 'desktop.task', id: ID }, report)).toMatchObject({ name: 'desktop_task_status', args: { taskId: ID }, reply: { ok: true, value: { taskId: ID } } });
  });

  it('a picture is taken of a window only, through the block call, and validated', async () => {
    let seen: unknown;
    const reply = await handleApi({ method: 'desktop.capture', window: 42 }, async () => { throw new Error('not used'); }, async (name, args) => {
      seen = { name, args };
      return [{ type: 'text', text: JSON.stringify({ contentTrust: 'untrusted', captureId: 'abcdef123456', source: 'window notepad.exe', picture: { width: 640, height: 480, format: 'image/png' } }) }, { type: 'image', mimeType: 'image/png', data: PNG }];
    });
    expect(seen).toEqual({ name: 'desktop_capture', args: { target: { type: 'window', window: 42 } } });
    expect(reply).toMatchObject({ ok: true, value: { captureId: 'abcdef123456', width: 640, height: 480, mimeType: 'image/png', data: PNG, untrusted: true } });
  });

  it('shows the daemon\'s own sentence for a refusal, not its JSON', async () => {
    const reply = await handleApi({ method: 'desktop.apps' }, async () => { throw new Error(JSON.stringify({ error: 'Desktop control is stopped by the emergency stop. Only the owner can resume it on the PC.' })); });
    expect(reply).toEqual({ ok: false, error: 'Desktop control is stopped by the emergency stop. Only the owner can resume it on the PC.' });
    expect(readableError('plain words')).toBe('plain words');
  });
});

describe('parsers', () => {
  it('reads PowerShell lists: {} is empty, one object is a list of one', () => {
    expect(list({})).toEqual([]);
    expect(list(null)).toEqual([]);
    expect(list({ a: 1 })).toEqual([{ a: 1 }]);
    expect(list([1, 2])).toEqual([1, 2]);
    const one = { handle: 7, title: 'Untitled - Notepad', app: 'Notepad.exe', pid: 10, bounds: [1, 2, 300, 200], display: 0, foreground: true };
    const apps = parseApps({ apps: { app: 'notepad.exe', launchPath: null, running: 1, windows: 1 }, windows: one, tiers: { 'notepad.exe': 'manage' } });
    expect(apps.apps).toEqual([{ app: 'notepad.exe', tier: 'manage', launchPath: null, running: 1, windows: [expect.objectContaining({ handle: 7, app: 'notepad.exe', bounds: { x: 1, y: 2, width: 300, height: 200 }, foreground: true, owner: null })] }]);
    expect(parseApps({ apps: {}, windows: {}, tiers: {} })).toEqual({ apps: [] });
    expect(parseDisplays({ displays: { index: 0, primary: true, name: '\\\\.\\DISPLAY1', scale: 1, bounds: { x: 0, y: 0, width: 3840, height: 1080 }, workArea: [0, 0, 3840, 1040] }, virtual: [0, 0, 3840, 1080] }))
      .toEqual({ virtual: { x: 0, y: 0, width: 3840, height: 1080 }, displays: [{ index: 0, primary: true, name: '\\\\.\\DISPLAY1', scale: 1, bounds: { x: 0, y: 0, width: 3840, height: 1080 }, workArea: { x: 0, y: 0, width: 3840, height: 1040 } }] });
    expect(parseDesktopTasks({ tasks: {} })).toEqual([]);
    expect(parseConversations({ conversations: {} })).toEqual([]);
    expect(parseRect('x')).toBeNull();
  });

  it('desktop_status: stop, tiers, pending approvals and host latency; approvals missing means not reported', () => {
    const status = parseDesktopStatus({
      host: { running: true, pid: 4242, elevated: false, starts: 2, restarts: 1, lastStartupMs: 410, actions: { capture: { count: 3, errors: 0, lastMs: 25, p50Ms: 22, p95Ms: 30, maxMs: 31 }, apps: { count: 1, errors: 1, lastMs: 9, p50Ms: 9, p95Ms: 9, maxMs: 9 } } },
      imageBudget: 600_000, stop: { stopped: true, at: '2026-11-25T01:00:00.000Z', by: 'owner (CLI)', reason: 'test' },
      tiers: { 'notepad.exe': 'manage', 'figma.exe': 'interact', 'odd.exe': 'everything' },
      pendingApprovals: { id: ID, origin: 'remote', action: 'launch', detail: 'notepad.exe', status: 'pending', createdAt: '2026-11-25T01:00:00.000Z' },
    });
    expect(status.stop).toEqual({ stopped: true, at: '2026-11-25T01:00:00.000Z', by: 'owner (CLI)', reason: 'test' });
    expect(status.tiers).toEqual([{ app: 'notepad.exe', tier: 'manage' }, { app: 'figma.exe', tier: 'interact' }, { app: 'odd.exe', tier: null }]);
    expect(status.pendingApprovals).toEqual([{ id: ID, origin: 'remote', action: 'launch', detail: 'notepad.exe', status: 'pending', createdAt: '2026-11-25T01:00:00.000Z', decidedAt: null }]);
    expect(status.host.actions.map((row) => row.action)).toEqual(['apps', 'capture']);
    const remote = parseDesktopStatus({ host: { running: false, starts: 0, restarts: 0, actions: {} }, stop: { stopped: false }, tiers: {} });
    expect(remote.pendingApprovals).toBeNull();
    expect(parseDesktopStatus({ host: {}, pendingApprovals: {} }).pendingApprovals).toEqual([]);
    expect(parseDesktopStatus({ host: {} }).stop).toBeNull();
    expect(parseDesktopStatus({ controlAvailable: false, restartRequired: true, host: {}, stop: { stopped: true }, pendingApprovals: [] })).toMatchObject({ controlAvailable: false, restartRequired: true, stop: { stopped: true }, pendingApprovals: [] });
    expect(() => parseDesktopStatus([])).toThrow(/desktop_status/);
    expect(parseStop({ stopped: false })).toEqual({ stopped: false, at: null, by: null, reason: null });
  });

  it('desktop task report: steps, expectations, evidence and audit ids; an unknown report is an error', () => {
    const report = parseDesktopTask({
      taskId: ID, title: 'Type in Notepad', status: 'waiting_approval', next: 'Paused', progress: { done: 1, total: 3 }, createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:01:00.000Z',
      waitingFor: { approvalId: ID2, step: 2, tool: 'desktop_launch', approvalStatus: 'pending' }, contentTrust: 'untrusted',
      steps: [
        { index: 1, id: 'apps', tool: 'desktop_apps', status: 'succeeded', attempts: 1, durationMs: 120, expectations: { index: 1, type: 'window', passed: true, detail: 'found', checks: 1 },
          evidence: [{ kind: 'capture', reason: 'requested', captureId: 'abcdef123456', window: 7, at: '2026-11-25T00:00:01.000Z' }], auditIds: [11, 12], result: '{"apps":[]}' },
        { index: 2, tool: 'desktop_launch', status: 'waiting_approval', approvalId: ID2 }, { index: 3, tool: 'desktop_close_app', status: 'pending' }, { tool: 'broken' },
      ],
    });
    expect(report).toMatchObject({ status: 'waiting_approval', done: 1, total: 3, waitingFor: { approvalId: ID2, step: 2 }, untrusted: true });
    expect(report.steps).toHaveLength(3);
    expect(report.steps[0]).toMatchObject({ expectations: [{ passed: true, detail: 'found' }], evidence: [{ captureId: 'abcdef123456' }], auditIds: [11, 12], result: '{"apps":[]}' });
    expect(() => parseDesktopTask({ error: 'Unknown task' })).toThrow(/does not understand/);
    expect(parseDesktopTasks({ tasks: [{ taskId: ID, title: 'T', status: 'running', steps: 3, nextStep: 2, createdAt: '2026-11-25T00:00:00.000Z' }, { taskId: 'bad' }] }))
      .toEqual([{ taskId: ID, title: 'T', status: 'running', steps: 3, nextStep: 2, createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z', finishedAt: null }]);
    expect(() => parseDesktopTasks({})).toThrow(/without a task list/);
  });

  it('integration routes keep the evidence labels and never claim more than the daemon', () => {
    const report = parseIntegrations({
      checkedAt: '2026-11-25T00:00:00.000Z', desktopStopped: false, notice: 'Support is claimed only where a real test is recorded.',
      apps: [{ id: 'photoshop', name: 'Photoshop', installed: true, running: 'unknown', computerUse: { permitted: true, denied: false, localTier: 'manage', remoteTier: 'interact' }, hubServers: [{ name: 'dc' }],
        routes: [{ route: 'visual', order: 4, mechanism: 'pictures and input', available: true, availability: 'permitted', status: 'VERIFIED', passed: ['capture', 'click'], failed: [] },
          { route: 'native', order: 1, mechanism: 'UXP', available: false, availability: 'no adapter', status: 'SUPER VERIFIED', passed: [], failed: [] }],
        recommended: { route: 'visual', status: 'VERIFIED', label: 'VERIFIED: capture, click' }, recommendation: 'Use visual', notes: ['n'] }],
    });
    const [app] = report.apps;
    expect(app).toMatchObject({ installed: true, running: 'unknown', localTier: 'manage', remoteTier: 'interact', hubServers: ['dc'], recommended: { route: 'visual', status: 'VERIFIED' } });
    expect(app!.routes.map((route) => [route.route, route.status])).toEqual([['native', 'NOT VERIFIED'], ['visual', 'VERIFIED']]);
  });

  it('hub health, bridge status, conversations and messages', () => {
    expect(parseHubHealth({ checkedAt: 'now', cached: true, cacheSeconds: 30, notes: ['a'], servers: { name: 'dc', transport: 'stdio', reachable: true, toolCount: 25, permittedAdvertised: 20, latencyMs: 16 } }))
      .toMatchObject({ cached: true, servers: [{ name: 'dc', reachable: true, toolCount: 25, missingTools: [], latencyMs: 16, coldStart: false, lastError: null }] });
    expect(parseBridgeStatus({ claudeCode: { enabled: true, installed: false, mode: 'read-only' }, web: { chatgpt: { enabled: true, profileExists: false, note: 'x' } }, headless: false, limits: { messageCharacters: 60_000 } }))
      .toEqual({ claudeCode: { enabled: true, installed: false, mode: 'read-only' }, web: [{ platform: 'chatgpt', enabled: true, profileExists: false, note: 'x' }], headless: false, limits: { messageCharacters: 60_000, minActionDelayMs: null, responseTimeoutMs: null },
        connector: null, monitoring: null }); // an older daemon reports neither: not reported, never assumed
    const conversation = { id: ID, platform: 'chatgpt', channel: 'web', externalId: 'abc12345', url: 'https://chatgpt.com/c/abc12345', title: '<b>x</b>', createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z', messageCount: 2 };
    expect(parseConversations({ conversations: [conversation, { id: 'nope' }] })).toHaveLength(1);
    const messages = parseConversationMessages({ conversation, contentTrust: 'untrusted', messages: [{ id: 1, direction: 'sent', role: 'user', text: 'hello', at: 'x' }, { id: 2, text: 5 }] });
    expect(messages).toMatchObject({ untrusted: true, messages: [{ id: 1, text: 'hello' }] });
    expect(() => parseConversationMessages({ messages: [] })).toThrow(/does not understand/);
  });

  it('a picture must be PNG or JPEG in plain base64', () => {
    expect(parseWindowPicture([{ type: 'image', mimeType: 'image/jpeg', data: PNG }])).toMatchObject({ mimeType: 'image/jpeg', captureId: null, untrusted: false });
    for (const blocks of [[], [{ type: 'image', mimeType: 'image/svg+xml', data: PNG }], [{ type: 'image', mimeType: 'image/png', data: 'abc"onerror="x' }],
      [{ type: 'image', mimeType: 'image/png', data: '' }], [{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(700_001) }], [{ type: 'text', text: '{}' }]]) {
      expect(() => parseWindowPicture(blocks), JSON.stringify(blocks).slice(0, 80)).toThrow(/picture/);
    }
  });
});

describe('DaemonLink.callToolBlocks', () => {
  let server: Server | undefined; let dir: string | undefined;
  afterEach(async () => {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server!.close(resolve)); server = undefined; }
    if (dir) { rmSync(dir, { recursive: true, force: true }); dir = undefined; }
  });

  it('returns the text and image blocks of an answer, and the daemon\'s message for an error', async () => {
    let isError = false;
    server = createServer((_request, reply) => {
      reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError, content: isError ? [{ type: 'text', text: '{"error":"No permitted application"}' }]
        : [{ type: 'text', text: '{"captureId":"abcdef123456"}' }, { type: 'image', mimeType: 'image/png', data: PNG }] } }));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    dir = mkdtempSync(join(tmpdir(), 'nas-ui-blocks-'));
    writeFileSync(join(dir, 'mcp-local.token'), 'a'.repeat(64));
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ stateDir: dir, mcpHttpPort: (server.address() as AddressInfo).port }));
    const link = new DaemonLink(loadConnection(join(dir, 'config.json')));
    expect(await link.callToolBlocks('desktop_capture', {})).toEqual([{ type: 'text', text: '{"captureId":"abcdef123456"}' }, { type: 'image', mimeType: 'image/png', data: PNG }]);
    expect(await link.callTool('desktop_capture', {})).toEqual({ captureId: 'abcdef123456' });
    isError = true;
    await expect(link.callToolBlocks('desktop_capture', {})).rejects.toThrow('No permitted application');
  });
});
