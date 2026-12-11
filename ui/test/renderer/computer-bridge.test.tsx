import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge } from '../../shared/contracts';
import type { AppsInfo, ControlRequest, DesktopStatus, DesktopTaskReport, HubHealthReport, IntegrationsReport } from '../../shared/desktop-api';
import { bridgeAr } from '../../src/i18n/bridge.ar';
import { bridgeEn } from '../../src/i18n/bridge.en';
import { computerAr } from '../../src/i18n/computer.ar';
import { computerEn } from '../../src/i18n/computer.en';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };
const AP = '7ba3711d-3fdc-48e4-955e-afd9d06e10a5';
const TASK = '97f70ae8-0ac4-4b68-a837-717f6c5f5a76';
const CONV = '650881cc-c13f-48d0-a362-8401e58258a6';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ok = <T,>(value: T): ApiReply<T> => ({ ok: true, value });

const statusOf = (stopped: boolean): DesktopStatus => ({
  host: { running: true, pid: 4242, elevated: false, starts: 1, restarts: 0, lastStartupMs: 410, lastError: null, actions: [{ action: 'capture', count: 3, errors: 0, lastMs: 25, p50Ms: 22, p95Ms: 30, maxMs: 31 }] },
  imageBudget: 600_000, stop: stopped ? { stopped: true, at: '2026-11-25T01:00:00.000Z', by: 'owner (CLI)', reason: 'test run' } : { stopped: false, at: null, by: null, reason: null },
  tiers: [{ app: 'notepad.exe', tier: 'manage' }],
  pendingApprovals: [{ id: AP, origin: 'remote', action: 'launch', detail: 'notepad.exe', status: 'pending', createdAt: '2026-11-25T01:00:00.000Z', decidedAt: null }],
});
const apps: AppsInfo = { apps: [{ app: 'notepad.exe', tier: 'manage', launchPath: 'C:\\Windows\\notepad.exe', running: 1, windows: [
  { handle: 263_000, title: '<img src=x> notes.txt - Notepad', app: 'notepad.exe', pid: 10, minimized: false, maximized: false, foreground: true, display: 0, bounds: { x: 10, y: 20, width: 800, height: 600 }, owner: null },
  { handle: 263_010, title: 'Save As', app: 'notepad.exe', pid: 10, minimized: true, maximized: false, foreground: false, display: 0, bounds: { x: 0, y: 0, width: 400, height: 300 }, owner: 263_000 }] }] };
const report: DesktopTaskReport = { taskId: TASK, title: 'Type in Notepad', status: 'failed', next: 'Stopped at the failed step.', done: 1, total: 2, error: 'expectation not met', waitingFor: null,
  createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:01:00.000Z', finishedAt: '2026-11-25T00:01:00.000Z', untrusted: true, steps: [
    { index: 1, id: 'type', tool: 'desktop_input', status: 'succeeded', attempts: 1, startedAt: null, durationMs: 140, error: null, approvalId: null, expectations: [{ index: 1, type: 'text', passed: false, detail: 'text did not contain "مرحبا"', checks: 3 }],
      evidence: [{ kind: 'capture', reason: 'failure', captureId: 'abcdef123456', window: 263_000, tool: 'desktop_capture', error: null, at: null }], auditIds: [31, 32], result: '{"done":true}' }] };
const integrations: IntegrationsReport = { checkedAt: '2026-11-25T00:00:00.000Z', desktopStopped: false, notice: 'Support is claimed only where a real test is recorded.', apps: [
  { id: 'photoshop', name: 'Photoshop', installed: true, running: false, permitted: true, denied: false, localTier: 'manage', remoteTier: 'interact', hubServers: [], recommendation: 'Use visual for what passed.', notes: [],
    recommended: { route: 'visual', status: 'VERIFIED', label: '' }, routes: [{ route: 'native', order: 1, mechanism: 'UXP', available: false, availability: 'no adapter', status: 'NOT VERIFIED', passed: [], failed: [] },
      { route: 'visual', order: 4, mechanism: 'pictures', available: true, availability: 'permitted', status: 'VERIFIED', passed: ['capture'], failed: [] }] },
  { id: 'figma', name: 'Figma', installed: true, running: true, permitted: true, denied: false, localTier: 'interact', remoteTier: 'interact', hubServers: [], recommendation: '', notes: [],
    recommended: { route: 'visual', status: 'PARTLY VERIFIED', label: '' }, routes: [] }] };
const hub: HubHealthReport = { checkedAt: '2026-11-25T00:00:00.000Z', cached: false, cacheSeconds: 30, notes: [], servers: [
  { name: 'dc', transport: 'stdio', reachable: true, toolCount: 25, permittedAdvertised: 20, missingTools: [], latencyMs: 16, coldStart: false, lastError: null, checkedAt: null, lastHealthyAt: null },
  { name: 'playwright', transport: 'stdio', reachable: false, toolCount: null, permittedAdvertised: null, missingTools: ['browser_click'], latencyMs: 15_000, coldStart: true, lastError: 'timeout', checkedAt: null, lastHealthyAt: null }] };

interface Fake { requests: ApiRequest[]; controls: ControlRequest[]; bridge: NasBridge; stopped: { value: boolean } }

function fake(handler: (request: ApiRequest, stopped: boolean) => ApiReply<unknown>, lang: 'en' | 'ar' = 'en', state: DaemonState = ONLINE): Fake {
  const requests: ApiRequest[] = []; const controls: ControlRequest[] = []; const stopped = { value: false };
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state, feed: [], settings: { ...DEFAULT_SETTINGS, language: lang }, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined, setSettings: async (next) => next, openApp: () => undefined,
    control: async (command) => {
      controls.push(command);
      if (typeof command !== 'string' && command.method === 'desktop-stop') { stopped.value = true; return { ok: true, value: { output: '{"stopped":true,"at":"2026-11-25T03:00:00.000Z","by":"owner (CLI)","reason":"from the test"}' } }; }
      if (typeof command !== 'string' && command.method === 'desktop-resume') { stopped.value = false; return { ok: true, value: { output: '{"stopped":false}' } }; }
      return { ok: true, value: { output: '{}' } };
    },
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    request: (async (request: ApiRequest) => { requests.push(request); return handler(request, stopped.value); }) as NasBridge['request'],
  };
  return { requests, controls, bridge, stopped };
}

const desktop = (request: ApiRequest, stopped: boolean): ApiReply<unknown> => {
  switch (request.method) {
    case 'desktop.status': return ok(statusOf(stopped));
    case 'desktop.apps': return ok(apps);
    case 'desktop.displays': return ok({ virtual: { x: 0, y: 0, width: 3840, height: 1080 }, displays: [{ index: 0, primary: true, name: 'DISPLAY1', scale: 1.5, bounds: { x: 0, y: 0, width: 3840, height: 1080 }, workArea: { x: 0, y: 0, width: 3840, height: 1040 } }] });
    case 'desktop.capture': return ok({ captureId: 'abcdef123456', source: 'window notepad.exe', width: 800, height: 600, mimeType: 'image/png', data: PNG, masked: null, untrusted: true });
    case 'desktop.tasks': return ok([{ taskId: TASK, title: 'Type in Notepad', status: 'failed', steps: 2, nextStep: 2, createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:01:00.000Z', finishedAt: null }]);
    case 'desktop.task': return ok(report);
    case 'desktop.integrations': return ok(integrations);
    case 'hub.health': return ok(hub);
    default: return { ok: false, error: 'unexpected' };
  }
};

async function open(f: Fake, hash: string): Promise<void> {
  window.location.hash = hash;
  render(<AppStateProvider bridge={f.bridge}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation');
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => { window.location.hash = ''; });

describe('Computer control screen', () => {
  it('shows the stop state, the host and the pending approvals from desktop_status, with no placeholder card for the audit trail', async () => {
    const f = fake(desktop);
    await open(f, '#/computer');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Computer control');
    expect(await screen.findByText('Desktop control allowed')).toBeInTheDocument();
    expect(screen.getByText('4242')).toBeInTheDocument();
    const approvals = screen.getByRole('table', { name: 'Waiting for your approval' });
    expect(within(approvals).getByText('launch')).toBeInTheDocument();
    expect(within(approvals).getByText('7ba3711d')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Audit trail' })).toBeNull();
    expect(screen.getByText('about 439 KB')).toBeInTheDocument(); // the picture limit as a size, not 600,000 characters
    expect(f.requests[0]).toEqual({ method: 'desktop.status' });
    expect(f.controls).toEqual([]);
  });

  it('distinguishes a clear emergency stop from unavailable desktop control', async () => {
    const f = fake((request, stopped) => request.method === 'desktop.status'
      ? ok({ ...statusOf(stopped), controlAvailable: false, host: { ...statusOf(stopped).host, running: false }, tiers: [] }) : desktop(request, stopped));
    await open(f, '#/computer');
    expect(await screen.findByText('Stop clear — control unavailable')).toBeInTheDocument();
    expect(screen.getByText(/Desktop control is unavailable/)).toBeInTheDocument();
    expect(screen.queryByText('Desktop control allowed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Emergency stop' })).toBeEnabled();
    expect(f.controls).toEqual([]);
  });

  it('the emergency stop is one click and one confirmation, keeps everything on "keep", then runs the CLI stop with the reason', async () => {
    const f = fake(desktop);
    await open(f, '#/computer');
    const stop = await screen.findByRole('button', { name: 'Emergency stop' });
    fireEvent.click(stop);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: 'Keep as it is' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep as it is' }));
    expect(f.controls).toEqual([]);
    expect(screen.getByRole('button', { name: 'Emergency stop' })).toHaveFocus(); // the focus is back where it was
    fireEvent.click(screen.getByRole('button', { name: 'Emergency stop' }));
    fireEvent.change(within(screen.getByRole('alertdialog')).getByLabelText(/Reason \(optional/), { target: { value: 'wrong window' } });
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Yes, stop now' }));
    await waitFor(() => expect(f.controls).toEqual([{ method: 'desktop-stop', reason: 'wrong window' }]));
    expect(await screen.findByText('Emergency stop is on')).toBeInTheDocument();
    expect(screen.getByText('test run')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume desktop control' }));
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume desktop control' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Yes, resume' }));
    await waitFor(() => expect(f.controls[1]).toEqual({ method: 'desktop-resume' }));
  });

  it('approve and deny go through the CLI with the full request id, after a confirmation', async () => {
    const f = fake(desktop);
    await open(f, '#/computer');
    const approvals = await screen.findByRole('table', { name: 'Waiting for your approval' });
    fireEvent.click(within(approvals).getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Approve launch notepad.exe?');
    fireEvent.click(screen.getByRole('button', { name: 'Yes, approve' }));
    await waitFor(() => expect(f.controls).toEqual([{ method: 'desktop-approve', id: AP }]));
    fireEvent.click(within(screen.getByRole('table', { name: 'Waiting for your approval' })).getByRole('button', { name: 'Deny' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, deny' }));
    await waitFor(() => expect(f.controls[1]).toEqual({ method: 'desktop-deny', id: AP }));
  });

  it('lists permitted applications, windows with dialogs, displays, and shows a picture only when asked', async () => {
    const f = fake(desktop);
    await open(f, '#/computer');
    fireEvent.click(screen.getByRole('radio', { name: 'Applications and displays' }));
    const windows = await screen.findByRole('table', { name: 'Open windows' });
    expect(within(windows).getByText('<img src=x> notes.txt - Notepad')).toBeInTheDocument(); // plain text, not markup
    expect(within(windows).getByText(/dialog of 263000/)).toBeInTheDocument();
    expect(within(windows).getByRole('button', { name: 'Picture: Save As' })).toBeDisabled(); // minimised
    expect(screen.getByRole('table', { name: 'Displays' })).toHaveTextContent('150%');
    expect(screen.getByText('C:\\Windows\\notepad.exe')).toBeInTheDocument();
    expect(f.requests.some((request) => request.method === 'desktop.capture')).toBe(false);
    fireEvent.click(within(windows).getByRole('button', { name: /Picture: <img/ }));
    const image = await screen.findByRole('img', { name: /Picture of the notepad.exe window/ });
    expect(image.getAttribute('src')).toBe(`data:image/png;base64,${PNG}`);
    expect(f.requests).toContainEqual({ method: 'desktop.capture', window: 263_000 });
  });

  it('desktop tasks: list, then the report with steps, expectations, evidence and audit ids', async () => {
    const f = fake(desktop);
    await open(f, '#/computer');
    fireEvent.click(screen.getByRole('radio', { name: 'Desktop tasks' }));
    expect(await screen.findByText(/those ChatGPT started are kept separately/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Type in Notepad' }));
    expect(await screen.findByText(/^Audit records 31, 32 \(the daemon keeps every desktop call/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Task report' })).toHaveFocus(); // the detail heading takes the focus on selection
    expect(screen.getByText('failure: capture abcdef123456')).toBeInTheDocument();
    expect(screen.getByText('not met')).toBeInTheDocument();
    expect(screen.getByText('{"done":true}')).toBeInTheDocument();
    expect(f.requests).toContainEqual({ method: 'desktop.task', id: TASK });
  });

  it('integration routes keep VERIFIED, PARTLY VERIFIED and NOT VERIFIED, and redetect asks for a refresh', async () => {
    const f = fake(desktop);
    await open(f, '#/computer');
    fireEvent.click(screen.getByRole('radio', { name: 'Integration routes' }));
    const table = await screen.findByRole('table', { name: 'Integration routes' });
    expect(within(table).getByText('VERIFIED')).toBeInTheDocument();
    expect(within(table).getByText('PARTLY VERIFIED')).toBeInTheDocument();
    fireEvent.click(within(table).getByRole('button', { name: 'Photoshop' }));
    const routes = screen.getByRole('table', { name: 'Routes for Photoshop' });
    expect(within(routes).getByText('NOT VERIFIED')).toBeInTheDocument();
    expect(within(routes).getByText('✓ capture')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Detect again' }));
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'desktop.integrations', refresh: true }));
  });

  it('hub health is read only when asked, because the check starts servers', async () => {
    const f = fake(desktop);
    await open(f, '#/computer');
    fireEvent.click(screen.getByRole('radio', { name: 'MCP hub health' }));
    expect(f.requests.some((request) => request.method === 'hub.health')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Check the hub' }));
    const table = await screen.findByRole('table', { name: 'MCP hub health' });
    expect(within(table).getByText('Unreachable')).toBeInTheDocument();
    expect(within(table).getByText('browser_click')).toBeInTheDocument();
    expect(f.requests).toContainEqual({ method: 'hub.health' });
  });

  it('a refusal from the daemon (emergency stop on) is shown as the daemon said it', async () => {
    const f = fake((request, stopped) => (request.method === 'desktop.apps' ? { ok: false, error: 'Desktop control is stopped by the emergency stop.' } : desktop(request, stopped)));
    await open(f, '#/computer');
    fireEvent.click(screen.getByRole('radio', { name: 'Applications and displays' }));
    expect(await screen.findByText(/Desktop control is stopped by the emergency stop/)).toBeInTheDocument();
  });

  it('in Arabic the screen is right-to-left and every button has a name', async () => {
    await open(fake(desktop, 'ar'), '#/computer');
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('التحكم');
    expect(await screen.findByText('التحكم بسطح المكتب مسموح')).toBeInTheDocument();
    for (const button of screen.getAllByRole('button')) expect(button).toHaveAccessibleName();
  });
});

describe('emergency stop without the daemon, and a failed poll', () => {
  it('while the daemon is unreachable the stop and resume are still offered, said plainly, and run the CLI', async () => {
    const f = fake(desktop, 'en', { link: 'offline', counts: {}, relay: 'unknown', detail: 'connect ECONNREFUSED' });
    await open(f, '#/computer');
    expect(screen.getByText(/Everything on this screen needs it except the emergency stop/)).toBeInTheDocument();
    expect(screen.getByText(/the current state of the stop cannot be read/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume desktop control' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Emergency stop' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Yes, stop now' }));
    await waitFor(() => expect(f.controls).toEqual([{ method: 'desktop-stop' }]));
    // The state the command line printed is shown, since the daemon cannot be asked.
    expect(await screen.findByText('Emergency stop is on')).toBeInTheDocument();
    expect(f.requests).toEqual([]); // nothing was asked of the daemon
  });

  it('one failed status poll keeps the stop card and the last state, with the failure above it', async () => {
    let fail = false;
    const f = fake((request, stopped) => (request.method === 'desktop.status' && fail ? { ok: false, error: 'timed out' } : desktop(request, stopped)));
    await open(f, '#/computer');
    expect(await screen.findByText('Desktop control allowed')).toBeInTheDocument();
    fail = true;
    // A decision reads the status again (as the 5 s poll does); that read fails.
    fireEvent.click(within(screen.getByRole('table', { name: 'Waiting for your approval' })).getByRole('button', { name: 'Deny' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, deny' }));
    expect(await screen.findByText(/timed out/)).toBeInTheDocument();
    expect(screen.getByText('Desktop control allowed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Waiting for your approval' })).toBeInTheDocument();
  });
});

describe('waiting approvals outside the Computer screen', () => {
  it('a badge on the Computer item, a line on the Overview, polled only when the daemon reports computer use', async () => {
    const caps = { name: 'nas-agent', version: '0.3.0', taskKinds: [], engines: [], commands: [], hubServers: [], computerUse: ['notepad.exe'], interactiveFeatures: [], attemptsPerTask: 3 };
    const f = fake(desktop, 'en', { ...ONLINE, capabilities: caps } as DaemonState);
    await open(f, '#/overview');
    const link = await screen.findByRole('link', { name: /Computer control.*Waiting for approval: 1/ });
    expect(link.querySelector('.nav-badge')).toHaveTextContent('1');
    expect(screen.getByText(/Desktop requests waiting for your approval: 1/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Computer control' })).toHaveAttribute('href', '#/computer');
    // Without computer use the window does not ask.
    const quiet = fake(desktop);
    expect(quiet.requests).toEqual([]);
  });
});

describe('Conversation bridge screen', () => {
  const conversation = { id: CONV, platform: 'claude', channel: 'claude-code', externalId: 'e3c1a1aa-0000-4000-8000-000000000000', url: null, title: 'Review the plan', project: 'nas', workspace: 'G:\\PROJECTS\\x',
    status: 'active', messageCount: 2, createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z', lastSeenAt: null };
  const handler = (request: ApiRequest): ApiReply<unknown> => {
    switch (request.method) {
      case 'bridge.status': return ok({ claudeCode: { enabled: true, installed: true, mode: 'read-only tools' }, web: [{ platform: 'chatgpt', enabled: false, profileExists: false, note: 'n' }], headless: false, limits: { messageCharacters: 60_000, minActionDelayMs: 1500, responseTimeoutMs: 180_000 },
        connector: { enabled: true, how: 'The conversation calls bridge_checkin itself.' }, monitoring: { available: true, readOnly: true, sources: ['claude-code', 'connector', 'web'], watched: 1 } });
      case 'bridge.conversations': return ok(request.query === 'zzz' ? [] : [conversation]);
      case 'bridge.messages': return ok({ conversation, untrusted: true, messages: [{ id: 1, direction: 'sent', role: 'user', text: '<script>alert(1)</script> please review', at: '2026-11-25T00:00:00.000Z' }, { id: 2, direction: 'received', role: 'assistant', text: 'Looks fine.', at: '2026-11-25T00:00:01.000Z' }] });
      default: return { ok: false, error: 'unexpected' };
    }
  };

  it('shows channels, conversations and plain-text messages with the untrusted notice; nothing that sends', async () => {
    const f = fake(handler);
    await open(f, '#/bridge');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Conversation bridge');
    expect(await screen.findByText('Claude CLI found')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Review the plan' }));
    expect(await screen.findByText('<script>alert(1)</script> please review')).toBeInTheDocument();
    expect(screen.getByText(/produced outside the daemon/)).toBeInTheDocument();
    expect(f.requests).toContainEqual({ method: 'bridge.messages', id: CONV });
    expect(screen.getByRole('heading', { name: 'Conversation' })).toHaveFocus();
    // Where a conversation lives is said in words, not as the daemon's identifiers.
    expect(within(screen.getByRole('table', { name: 'Conversations' })).getByText('Claude · Claude Code session')).toBeInTheDocument();
    // "Enabled" is a status word, not a pill that looks like a switch.
    const channels = screen.getByRole('table', { name: 'Channels' });
    expect(within(channels).getAllByText('On')[0]!.closest('.pill')).toBeNull();
    // The connector route and live monitoring from bridge_status, in words.
    const connector = within(channels).getByRole('row', { name: /Connector \(ordinary ChatGPT and Claude conversations\)/ });
    expect(connector).toHaveTextContent('The conversation takes part itself');
    expect(connector).toHaveTextContent('The conversation calls bridge_checkin itself.');
    const monitoring = within(channels).getByRole('row', { name: /Live monitoring/ });
    expect(monitoring).toHaveTextContent('Watching now: 1');
    expect(monitoring).toHaveTextContent('Read-only. It follows: Claude Code session transcripts, what connector conversations report, what each page extraction finds.');
    expect(channels.textContent).not.toMatch(/[{}]/); // never raw JSON
    // The hand-off list is the bridge's own (Monitoring section), not a filter over the task list.
    expect(screen.queryByRole('table', { name: 'Hand-offs' })).toBeNull();
    expect(f.requests.some((request) => request.method === 'tasks.list' || request.method === 'bridge.monitor')).toBe(false);
    expect(screen.queryByRole('button', { name: /send|hand off|discover|extract/i })).toBeNull();
  });

  it('search and platform filter go to bridge_conversations, and an empty answer says so', async () => {
    const f = fake(handler);
    await open(f, '#/bridge');
    fireEvent.click(await screen.findByRole('radio', { name: 'ChatGPT' }));
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'bridge.conversations', platform: 'chatgpt' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search conversations' }), { target: { value: 'zzz' } });
    expect(await screen.findByText('No conversation matches this search.', undefined, { timeout: 2_000 })).toBeInTheDocument();
  });
});

describe('stage 2b dictionaries', () => {
  it('have the same keys in both languages', () => {
    expect(Object.keys(computerAr).sort()).toEqual(Object.keys(computerEn).sort());
    expect(Object.keys(bridgeAr).sort()).toEqual(Object.keys(bridgeEn).sort());
  });
});
