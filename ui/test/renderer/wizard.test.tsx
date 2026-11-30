import type { ControlRequest } from '../../shared/desktop-api';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import gsap from 'gsap';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import { parseLocalCapabilities, parseRemoteStatus, parseScheduledTask, type ConfigFlags, type SetupDesktop } from '../../shared/api-workbench';
import { parseDesktopStatus } from '../../shared/desktop-api';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge, type UiSettings } from '../../shared/contracts';
import { playStepTransition } from '../../src/setup/motion';
import { evaluateSteps, mascotFor, stepKey, taskResultText, watchdogOf, type WizardData } from '../../src/setup/steps';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';
import { REAL_CAPABILITIES, REAL_DESKTOP_STATUS, REAL_HUB_SERVERS, REAL_REMOTE_STATUS, REAL_TASK_OUTPUT } from './workbench-snapshots';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', eventVersion: 1, port: 4395, configPath: 'G:\\nas\\data\\config.json', counts: {} };
const FLAGS: ConfigFlags = {
  configPath: 'G:\\nas\\data\\config.json', projectRoot: 'G:\\nas', cliPath: 'G:\\nas\\dist\\src\\cli.js', cliBuilt: true,
  remote: { configured: true, enrolled: false, relayHost: 'relay.example', interactive: { sessions: true, git: true, memory: true, browser: true, computer: true, bridge: true }, commands: ['npm-test'], desktop: { 'notepad.exe': 'manage', 'figma.exe': 'interact' } },
  computerUse: { enabled: true, allowedApps: ['notepad.exe', 'figma.exe', 'photoshop.exe'], screenCapture: true, manage: true, apps: {} },
};
const ok = <T,>(value: T) => ({ status: 'ok' as const, value });
const desktopOf = (raw: unknown): SetupDesktop => ({ available: true, status: parseDesktopStatus(raw) });

/** The answers this PC really gave on 2026-11-25. */
const real = (over: Partial<WizardData> = {}): WizardData => ({
  state: ONLINE, local: ok(parseLocalCapabilities(REAL_CAPABILITIES, 9)), config: ok(FLAGS), remote: ok(parseRemoteStatus(REAL_REMOTE_STATUS)),
  hub: ok({ kind: 'list', servers: REAL_HUB_SERVERS, healthUnavailable: null }), desktop: ok(desktopOf(REAL_DESKTOP_STATUS)), task: ok(parseScheduledTask(REAL_TASK_OUTPUT)), ...over,
});

describe('wizard steps from real answers', () => {
  it('this PC as it was: every step ready except the hub, whose health has not been asked for', () => {
    const steps = evaluateSteps(real());
    expect(steps.daemon).toMatchObject({ tone: 'ok', verdict: 'wizard.daemon.ok' });
    expect(steps.daemon.facts).toContainEqual({ label: 'wizard.fact.version', value: { text: 'nas-agent 0.3.0', ltr: true } });
    expect(steps.access).toMatchObject({ tone: 'ok', verdict: 'wizard.access.ok' });
    expect(steps.relay).toMatchObject({ tone: 'ok', verdict: 'wizard.relay.ok' });
    expect(steps.relay.facts).toContainEqual({ label: 'wizard.fact.grants', value: { text: '1', ltr: true }, tone: 'ok' });
    expect(steps.hub).toMatchObject({ tone: 'idle', verdict: 'wizard.hub.listed' });
    expect(steps.computer).toMatchObject({ tone: 'ok', verdict: 'wizard.computer.ok' });
    expect(steps.computer.facts).toContainEqual({ label: 'wizard.fact.apps', value: { text: 'notepad.exe (manage), figma.exe (manage), photoshop.exe (manage)', ltr: true } });
    expect(steps.computer.facts).toContainEqual({ label: 'wizard.fact.chatgptDesktop', value: { key: 'common.yes' }, tone: 'warn' });
    expect(steps.service).toMatchObject({ tone: 'ok', verdict: 'wizard.service.ok' });
    const task = parseScheduledTask(REAL_TASK_OUTPUT);
    expect(task.found && watchdogOf(task)).toBe('PT5M');
    expect(taskResultText(2147946720)).toBe('0x800710E0'); // the watchdog trigger refused while the daemon runs (IgnoreNew)
    expect(taskResultText(0)).toBe('0x00000000');
  });

  it('daemon down: offline with the start command; checks that need the daemon report their own errors', () => {
    const steps = evaluateSteps(real({ state: { ...ONLINE, link: 'offline', detail: 'fetch failed' }, local: { status: 'error', error: 'fetch failed' } }));
    expect(steps.daemon).toMatchObject({ tone: 'bad', verdict: 'wizard.daemon.offline', detail: 'fetch failed' });
    expect(steps.daemon.fixes[0]).toEqual({ text: 'wizard.fix.startTask', command: 'Start-ScheduledTask -TaskName NASAgentPro-Daemon' });
    expect(steps.access).toMatchObject({ tone: 'bad', verdict: 'wizard.access.bad', detail: 'fetch failed' });
    expect(steps.service.tone).toBe('ok'); // the task check does not need the daemon
  });

  it('halted daemon: warns and gives the daemon\'s own resume command', () => {
    const steps = evaluateSteps(real({ local: ok(parseLocalCapabilities({ ...REAL_CAPABILITIES, halted: true }, 5)) }));
    expect(steps.daemon).toMatchObject({ tone: 'warn', verdict: 'wizard.daemon.halted' });
    expect(steps.daemon.fixes[0]!.command).toBe('node "G:\\nas\\dist\\src\\cli.js" resume --config "G:\\nas\\data\\config.json"');
  });

  it('relay: no approved ChatGPT connection gives the remote-approve command; a down tunnel is a problem; no remote config is not a problem', () => {
    const none = evaluateSteps(real({ remote: ok(parseRemoteStatus('{"deviceConnected":true,"grants":0}')) }));
    expect(none.relay.tone).toBe('warn');
    expect(none.relay.fixes).toContainEqual({ text: 'wizard.fix.approve', command: 'node "G:\\nas\\dist\\src\\cli.js" remote-approve <CODE> --config "G:\\nas\\data\\config.json"' });
    expect(evaluateSteps(real({ state: { ...ONLINE, relay: 'disconnected' } })).relay).toMatchObject({ tone: 'bad', verdict: 'wizard.relay.down' });
    expect(evaluateSteps(real({ config: ok({ ...FLAGS, remote: { ...FLAGS.remote, configured: false } }), remote: null })).relay).toMatchObject({ tone: 'idle', verdict: 'wizard.relay.off' });
  });

  it('hub health: a server that does not answer, and one missing permitted tools', () => {
    const steps = evaluateSteps(real({ hub: ok({ kind: 'health', checkedAt: null, cached: false, cacheSeconds: null, notes: [], servers: [
      { name: 'dc', transport: 'stdio', reachable: true, toolCount: 26, permittedAdvertised: 11, missingTools: ['read_file'], latencyMs: 800, coldStart: true, lastError: null, checkedAt: null, lastHealthyAt: null },
      { name: 'playwright', transport: 'stdio', reachable: false, toolCount: null, permittedAdvertised: null, missingTools: [], latencyMs: 15000, coldStart: true, lastError: 'No answer within 15 s', checkedAt: null, lastHealthyAt: null },
    ] }) }));
    expect(steps.hub).toMatchObject({ tone: 'bad', verdict: 'wizard.hub.down' });
    expect(steps.hub.facts.map((fact) => fact.tone)).toEqual(['warn', 'bad']);
  });

  it('computer: the emergency stop and waiting approvals come with the owner\'s commands; off when nothing is permitted', () => {
    const stopped = evaluateSteps(real({ desktop: ok(desktopOf({ ...REAL_DESKTOP_STATUS, stop: { stopped: true, at: '2026-11-25T02:00:00.000Z', by: 'owner (CLI)' }, pendingApprovals: [{ id: '7ba3711d-3fdc-48e4-955e-afd9d06e10a5', createdAt: '2026-11-25T02:00:00.000Z' }] })) }));
    expect(stopped.computer).toMatchObject({ tone: 'bad', verdict: 'wizard.computer.stopped' });
    expect(stopped.computer.fixes[0]!.command).toContain('desktop-resume');
    expect(stopped.computer.fixes[1]!.command).toContain('desktop-approvals');
    const off = evaluateSteps(real({ local: ok(parseLocalCapabilities({ ...REAL_CAPABILITIES, computerUse: [] }, 5)), desktop: ok({ available: false, reason: 'Tool desktop_status not found' }) }));
    expect(off.computer).toMatchObject({ tone: 'idle', verdict: 'wizard.computer.off' });
  });

  it('computer: a field the daemon did not report is said to be not reported, never shown as fine', () => {
    // A daemon without the desktop configuration reports no stop and no approvals (null), and no elevation.
    const bare = evaluateSteps(real({ desktop: ok(desktopOf({ host: { running: false, starts: 0, restarts: 0, actions: {} } })) }));
    const fact = (label: string) => bare.computer.facts.find((entry) => entry.label === label);
    expect(fact('wizard.fact.stop')).toEqual({ label: 'wizard.fact.stop', value: { key: 'wizard.notReported' }, tone: 'idle' });
    expect(fact('wizard.fact.approvals')).toEqual({ label: 'wizard.fact.approvals', value: { key: 'wizard.notReported' }, tone: 'idle' });
    expect(fact('wizard.fact.elevated')).toEqual({ label: 'wizard.fact.elevated', value: { key: 'wizard.notReported' }, tone: 'idle' });
    expect(bare.computer.verdict).toBe('wizard.computer.ok');
    // The real answer of this PC: the stop is reported off and no approval waits.
    const real0 = evaluateSteps(real()).computer.facts;
    expect(real0.find((entry) => entry.label === 'wizard.fact.stop')).toMatchObject({ value: { key: 'common.no' }, tone: 'ok' });
    expect(real0.find((entry) => entry.label === 'wizard.fact.elevated')).toMatchObject({ value: { key: 'common.no' } });
  });

  it('service: missing, disabled and without the watchdog, each with its command', () => {
    const missing = evaluateSteps(real({ task: ok(parseScheduledTask('{"found":false,"reason":"No MSFT_ScheduledTask objects found"}')) }));
    expect(missing.service).toMatchObject({ tone: 'bad', verdict: 'wizard.service.missing' });
    expect(missing.service.fixes[0]!.command).toBe('powershell -NoProfile -File "G:\\nas\\scripts\\install-windows-task.ps1" -ConfigPath "G:\\nas\\data\\config.json" -StartNow');
    const base = JSON.parse(REAL_TASK_OUTPUT) as Record<string, unknown>;
    expect(evaluateSteps(real({ task: ok(parseScheduledTask(JSON.stringify({ ...base, state: 'Disabled', enabled: false }))) })).service.fixes[0]!.command).toBe('Enable-ScheduledTask -TaskName NASAgentPro-Daemon');
    expect(evaluateSteps(real({ task: ok(parseScheduledTask(JSON.stringify({ ...base, triggers: { kind: 'MSFT_TaskLogonTrigger', enabled: true, interval: '' } }))) })).service.verdict).toBe('wizard.service.noWatchdog');
    expect(evaluateSteps(real({ task: { status: 'error', error: 'Access is denied.' } })).service).toMatchObject({ tone: 'warn', verdict: 'wizard.service.unreadable', detail: 'Access is denied.' });
  });

  it('chooses the original poses: thinking while checking, attention on a problem, float when fine, celebrate at the end', () => {
    expect(mascotFor('idle', true, false)).toEqual({ pose: 'thinking', enter: 'arrive', loop: 'breathe' });
    expect(mascotFor('bad', false, false)).toEqual({ pose: 'attention', enter: 'arrive', loop: 'none' });
    expect(mascotFor('ok', false, false)).toEqual({ pose: 'mascot', enter: 'arrive', loop: 'float' });
    expect(mascotFor('ok', false, true)).toEqual({ pose: 'success', enter: 'celebrate', loop: 'none' });
  });

  it('arrow keys follow the reading direction', () => {
    expect(stepKey(2, 'ArrowRight', false)).toBe(3);
    expect(stepKey(2, 'ArrowRight', true)).toBe(1);
    expect(stepKey(2, 'ArrowLeft', true)).toBe(3);
    expect(stepKey(0, 'ArrowLeft', false)).toBe(0);
    expect(stepKey(3, 'Home', false)).toBe(0);
    expect(stepKey(3, 'End', true)).toBe(6);
    expect(stepKey(3, 'a', false)).toBeNull();
  });
});

describe('step transition motion', () => {
  const original = window.matchMedia;
  afterEach(() => { window.matchMedia = original; vi.restoreAllMocks(); });

  it('with reduced motion nothing moves', () => {
    const spy = vi.spyOn(gsap, 'fromTo');
    expect(playStepTransition(document.createElement('div'), true, false)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('without it, the next step enters from the inline end: the right in English, the left in Arabic', () => {
    window.matchMedia = ((query: string) => ({ ...original(query), matches: false })) as typeof window.matchMedia;
    const spy = vi.spyOn(gsap, 'fromTo');
    playStepTransition(document.createElement('div'), true, false)?.kill();
    playStepTransition(document.createElement('div'), true, true)?.kill();
    playStepTransition(document.createElement('div'), false, true)?.kill();
    expect(spy.mock.calls.map((call) => (call[1] as unknown as { x: number }).x)).toEqual([28, -28, 28]);
  });
});

function bridgeFor(handler: (request: ApiRequest) => ApiReply<unknown>, options: { firstRun?: boolean; state?: DaemonState; lang?: 'en' | 'ar' } = {}) {
  const saved: UiSettings[] = [];
  const requests: ApiRequest[] = [];
  const controls: ControlRequest[] = [];
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: options.state ?? ONLINE, feed: [], settings: { ...DEFAULT_SETTINGS, language: options.lang ?? 'en' }, systemLanguage: 'en-US', firstRun: options.firstRun }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control: async (method) => { controls.push(method); return { ok: true as const, value: { output: '' } }; },
    openApp: () => undefined,
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    setSettings: async (next) => { saved.push(next); return next; },
    request: (async (request: ApiRequest) => { requests.push(request); return handler(request); }) as NasBridge['request'],
  };
  return { bridge, saved, requests, controls };
}

const realHandler = (over: Partial<Record<string, unknown>> = {}) => (request: ApiRequest): ApiReply<unknown> => {
  const answers: Record<string, unknown> = {
    'setup.local': parseLocalCapabilities(REAL_CAPABILITIES, 9), 'setup.config': FLAGS, 'setup.remote': parseRemoteStatus(REAL_REMOTE_STATUS),
    'setup.hub': { kind: 'list', servers: REAL_HUB_SERVERS, healthUnavailable: null }, 'setup.desktop': desktopOf(REAL_DESKTOP_STATUS), 'setup.task': parseScheduledTask(REAL_TASK_OUTPUT), ...over,
  };
  return request.method in answers ? { ok: true, value: answers[request.method] } : { ok: false, error: 'unexpected' };
};

async function mount(f: ReturnType<typeof bridgeFor>, hash = ''): Promise<void> {
  window.location.hash = hash;
  render(<AppStateProvider bridge={f.bridge}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation', { name: 'Main navigation' });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

describe('setup wizard screen', () => {
  beforeEach(() => { window.location.hash = ''; });

  it('opens by itself on the first run, and not otherwise', async () => {
    await mount(bridgeFor(realHandler(), { firstRun: true }));
    expect(window.location.hash).toBe('#/setup');
    expect(await screen.findByRole('navigation', { name: 'Setup steps' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Setup');
  });

  it('is not opened when setup was completed', async () => {
    await mount(bridgeFor(realHandler(), { firstRun: false }));
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Overview');
  });

  it('shows what the daemon answered, moves with the keyboard, and finishing stores the completion time', async () => {
    const f = bridgeFor(realHandler());
    await mount(f, '#/setup');
    expect(await screen.findByText('nas-agent 0.3.0')).toBeInTheDocument();
    expect(screen.getByText('The daemon is running and answering.')).toBeInTheDocument();
    // It only reads: every request it made is a setup check.
    expect(new Set(f.requests.map((request) => request.method))).toEqual(new Set(['setup.local', 'setup.config', 'setup.remote', 'setup.hub', 'setup.desktop', 'setup.task']));
    const steps = screen.getByRole('navigation', { name: 'Setup steps' });
    const first = within(steps).getByRole('button', { name: /Daemon/ });
    expect(first).toHaveAttribute('aria-current', 'step');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    const second = within(steps).getByRole('button', { name: /Local access/ });
    expect(second).toHaveAttribute('aria-current', 'step');
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: 'End' });
    expect(within(steps).getByRole('button', { name: /Finish/ })).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
    expect(f.saved.at(-1)?.setup.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(await screen.findByText('Setup completed')).toBeInTheDocument();
  });

  it('gives commands to copy, never runs them, and the hub health check is the owner\'s choice', async () => {
    const f = bridgeFor(realHandler({ 'setup.task': parseScheduledTask('{"found":false,"reason":"not registered"}') }));
    await mount(f, '#/setup');
    const steps = screen.getByRole('navigation', { name: 'Setup steps' });
    fireEvent.click(within(steps).getByRole('button', { name: /MCP servers/ }));
    const hubRequests = f.requests.filter((request) => request.method === 'setup.hub');
    expect(hubRequests.length).toBeGreaterThan(0);
    expect(hubRequests.every((request) => request.method === 'setup.hub' && !request.health)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check their health' }));
    await act(async () => { await Promise.resolve(); });
    expect(f.requests.filter((request) => request.method === 'setup.hub').at(-1)).toEqual({ method: 'setup.hub', health: true });
    fireEvent.click(within(steps).getByRole('button', { name: /Start at sign-in/ }));
    expect(await screen.findByText('The scheduled task is not registered.')).toBeInTheDocument();
    expect(screen.getByText(/install-windows-task\.ps1/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Copy:/ }).length).toBeGreaterThan(0);
    expect(f.controls).toEqual([]);
  });

  it('a halted daemon can be resumed with the daemon\'s own resume, after a confirmation', async () => {
    const f = bridgeFor(realHandler({ 'setup.local': parseLocalCapabilities({ ...REAL_CAPABILITIES, halted: true }, 5) }), { state: { ...ONLINE, halted: true } });
    await mount(f, '#/setup');
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off the halt switch' }));
    expect(f.controls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, resume' }));
    await act(async () => { await Promise.resolve(); });
    expect(f.controls).toEqual(['resume']);
  });

  it('in Arabic the page is right-to-left and paths stay left-to-right', async () => {
    await mount(bridgeFor(realHandler(), { lang: 'ar' }), '#/setup');
    expect(document.documentElement.dir).toBe('rtl');
    expect(await screen.findByRole('heading', { level: 2, name: 'الخدمة' })).toBeInTheDocument();
    // The value keeps the column's direction; the path inside it stays left-to-right.
    const path = screen.getByText('G:\\nas\\data\\config.json');
    expect(path).toHaveClass('ltr');
    expect(path.tagName).toBe('BDI');
    expect(path.closest('dd')).not.toHaveClass('ltr');
  });

  it('Settings re-opens it', async () => {
    await mount(bridgeFor(realHandler()), '#/settings');
    expect(screen.getByText('Setup has not been completed yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Run setup again' })).toHaveAttribute('href', '#/setup');
  });
});
