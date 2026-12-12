import type { ControlRequest } from '../../shared/desktop-api';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import gsap from 'gsap';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import { parseLocalCapabilities, parseRemoteStatus, type ConfigFlags, type ConnectorIdentity, type SetupDesktop, type WorkspaceTestResult } from '../../shared/api-workbench';
import { parseDesktopStatus } from '../../shared/desktop-api';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge, type UiSettings } from '../../shared/contracts';
import { parsePermissionsStatus, type PermissionsView } from '../../shared/permissions';
import { playStepTransition } from '../../src/setup/motion';
import { REQUIRED_GATES, STEP_IDS, evaluateSteps, mascotFor, readiness, remoteMode, stepKey, type WizardData } from '../../src/setup/steps';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';
import { REAL_CAPABILITIES, REAL_DESKTOP_STATUS, REAL_REMOTE_STATUS } from './workbench-snapshots';

const DIGEST = 'a'.repeat(64);
const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', eventVersion: 1, port: 4395, configPath: 'G:\\nas\\data\\config.json', counts: {} };
const FLAGS: ConfigFlags = {
  configPath: 'G:\\nas\\data\\config.json', projectRoot: 'G:\\nas', cliPath: 'G:\\nas\\dist\\src\\cli.js', cliBuilt: true,
  remote: { configured: true, enrolled: false, relayHost: 'relay.example', interactive: { sessions: true, git: true, memory: true, browser: true, computer: true, bridge: true }, commands: [], desktop: {} },
  computerUse: { enabled: true, allowedApps: ['notepad.exe'], screenCapture: true, manage: true, apps: {} },
};
const IDENTITY: ConnectorIdentity = { mode: 'key', deviceId: 'd'.repeat(32), fingerprint: 'f'.repeat(16), protection: 'dpapi-current-user', createdAt: '2026-12-01T00:00:00.000Z', rotationPending: false, linked: true };
const PASS: WorkspaceTestResult = { passed: true, workspace: 'D:\\NAS', authorized: { passed: true, entriesCount: 3, detail: 'Listed 3 item(s).' }, protectedDenied: { passed: true, target: 'C:\\Windows', detail: 'outside permitted roots' } };
const ok = <T,>(value: T) => ({ status: 'ok' as const, value });
const desktopOf = (raw: unknown): SetupDesktop => ({ available: true, status: parseDesktopStatus(raw) });
const permissionsOf = (over: Record<string, unknown> = {}): PermissionsView => parsePermissionsStatus(JSON.stringify({
  source: 'config', digest: null, approvedAt: null, error: null, runningDigest: null, protectedFolders: [],
  effective: { tools: { sessions: true, memory: true, git: true, browser: false, computer: false, bridge: false, shell: false }, readRoots: ['D:\\NAS'], writeRoots: ['D:\\NAS'], allowedKinds: [], commands: [], desktopApps: [], desktopTiers: {} },
  ...over,
}));

/** A PC where every check passed and the owner linked it. */
const ready = (over: Partial<WizardData> = {}): WizardData => ({
  state: ONLINE, local: ok(parseLocalCapabilities(REAL_CAPABILITIES, 9)), config: ok(FLAGS), identity: ok(IDENTITY), permissions: ok(permissionsOf()),
  desktop: ok(desktopOf(REAL_DESKTOP_STATUS)), remote: ok(parseRemoteStatus(REAL_REMOTE_STATUS)), workspaceTest: { status: 'done', result: PASS }, remoteChoice: 'undecided', ...over,
});

describe('wizard: the twelve steps', () => {
  it('has exactly the required journey, in order', () => {
    expect([...STEP_IDS]).toEqual(['welcome', 'install', 'health', 'identity', 'workspaces', 'review', 'consent', 'workspace-test', 'remote-link', 'authorize', 'connection-test', 'ready']);
  });

  it('a fully verified PC passes every required gate and may be marked ready', () => {
    const views = evaluateSteps(ready());
    for (const gate of REQUIRED_GATES) expect(views[gate as keyof typeof views]).toMatchObject({ tone: 'ok', checking: false });
    expect(readiness(views)).toEqual({ allowed: true, failing: [] });
  });

  it('Ready is refused while the safe workspace test has not been run, and again if it failed', () => {
    expect(readiness(evaluateSteps(ready({ workspaceTest: { status: 'idle' } }))).failing).toEqual(['workspace-test']);
    const failed = ready({ workspaceTest: { status: 'done', result: { ...PASS, passed: false, authorized: { passed: false, entriesCount: null, detail: 'Workspace is outside permitted roots' } } } });
    const views = evaluateSteps(failed);
    expect(views['workspace-test']).toMatchObject({ tone: 'bad', verdict: 'wizard.test.failed' });
    expect(readiness(views)).toEqual({ allowed: false, failing: ['workspace-test'] });
    // a protected path that was NOT refused is also a failure, even though the authorized read worked
    const leaked = evaluateSteps(ready({ workspaceTest: { status: 'done', result: { ...PASS, passed: false, protectedDenied: { passed: false, target: 'C:\\x', detail: 'permitted' } } } }));
    expect(leaked['workspace-test'].tone).toBe('bad');
  });

  it('a daemon that is down, halted or has the desktop emergency stop on is never ready', () => {
    expect(evaluateSteps(ready({ state: { ...ONLINE, link: 'offline' }, local: { status: 'error', error: 'fetch failed' } })).health).toMatchObject({ tone: 'bad', verdict: 'wizard.health.offline' });
    expect(evaluateSteps(ready({ local: ok(parseLocalCapabilities({ ...REAL_CAPABILITIES, halted: true }, 5)) })).health).toMatchObject({ tone: 'warn', verdict: 'wizard.health.halted' });
    const stopped = evaluateSteps(ready({ desktop: ok(desktopOf({ ...REAL_DESKTOP_STATUS, stop: { stopped: true, at: '2026-12-11T02:00:00.000Z', by: 'owner' } })) }));
    expect(stopped.health).toMatchObject({ tone: 'bad', verdict: 'wizard.health.stopped' });
    expect(readiness(stopped).allowed).toBe(false);
  });

  it('an emergency stop the daemon did not report is said to be not reported and does not pass', () => {
    const unknown = evaluateSteps(ready({ desktop: ok(desktopOf({ host: { running: false, starts: 0, restarts: 0, actions: {} } })) }));
    expect(unknown.health.facts).toContainEqual({ label: 'wizard.fact.stop', value: { key: 'wizard.notReported' }, tone: 'warn' });
    expect(unknown.health.tone).toBe('warn');
  });

  it('lockdown (a damaged approved policy) blocks health, review and consent: nothing widens silently', () => {
    const locked = permissionsOf({ source: 'lockdown', lockdown: true, error: 'permissions.json is damaged' });
    const views = evaluateSteps(ready({ permissions: ok(locked) }));
    expect(views.review).toMatchObject({ tone: 'bad', verdict: 'wizard.review.lockdown' });
    expect(views.consent).toMatchObject({ tone: 'bad', verdict: 'wizard.consent.lockdown' });
    expect(views.consent.detail).toBe('permissions.json is damaged');
    expect(readiness(views).failing).toContain('consent');
  });

  it('consent: a staged proposal needs the owner; an approved policy counts only once the running daemon has it', () => {
    const proposal = { digest: 'b'.repeat(64), createdAt: '2026-12-11T00:00:00.000Z', source: 'ui', summary: permissionsOf().effective, diff: ['+ read D:\\NAS'], errors: [], broad: [], acknowledged: [] };
    expect(evaluateSteps(ready({ permissions: ok(permissionsOf({ proposal })) })).consent).toMatchObject({ tone: 'warn', verdict: 'wizard.consent.pending' });
    const approved = permissionsOf({ source: 'approved', digest: DIGEST, approvedAt: '2026-12-11T00:00:00.000Z' });
    expect(evaluateSteps(ready({ permissions: ok(approved) })).consent).toMatchObject({ tone: 'warn', verdict: 'wizard.consent.syncPending' });
    const synced = permissionsOf({ source: 'approved', digest: DIGEST, approvedAt: '2026-12-11T00:00:00.000Z', runningDigest: DIGEST });
    expect(evaluateSteps(ready({ permissions: ok(synced) })).consent).toMatchObject({ tone: 'ok', verdict: 'wizard.consent.ok' });
  });

  it('a proposal with a broad folder nobody acknowledged is a problem, not a pending change', () => {
    const proposal = { digest: 'b'.repeat(64), createdAt: '', source: 'ui', summary: permissionsOf().effective, diff: [], errors: [], broad: ['D:\\NAS'], acknowledged: [] };
    expect(evaluateSteps(ready({ permissions: ok(permissionsOf({ proposal })) })).review).toMatchObject({ tone: 'bad', verdict: 'wizard.review.problems' });
    expect(evaluateSteps(ready({ permissions: ok(permissionsOf({ proposal: { ...proposal, acknowledged: ['d:\\nas'] } })) })).review.tone).toBe('warn');
  });

  it('workspaces: with no authorized folder the step asks for one; local and remote folders are shown separately', () => {
    const empty = permissionsOf({ effective: { tools: {}, readRoots: [], writeRoots: [], allowedKinds: [], commands: [], desktopApps: [], desktopTiers: {} } });
    expect(evaluateSteps(ready({ permissions: ok(empty) })).workspaces).toMatchObject({ tone: 'warn', verdict: 'wizard.workspaces.empty' });
    const split = permissionsOf({ effective: { tools: {}, readRoots: ['D:\\NAS'], writeRoots: [], localReadRoots: ['D:\\NAS'], localWriteRoots: [], remoteReadRoots: [], remoteWriteRoots: [], allowedKinds: [], commands: [], desktopApps: [], desktopTiers: {} } });
    const facts = evaluateSteps(ready({ permissions: ok(split) })).workspaces.facts;
    expect(facts.find((fact) => fact.label === 'wizard.fact.localRoots')?.value).toEqual({ text: 'D:\\NAS', ltr: true });
    expect(facts.find((fact) => fact.label === 'wizard.fact.remoteRoots')?.value).toEqual({ key: 'overview.none' });
  });

  it('remote: linked, deliberately local-only, and undecided (which keeps Ready closed); an unlinked PC is never asked about the relay', () => {
    expect(remoteMode(ready())).toBe('linked');
    const unlinked = ready({ identity: ok({ ...IDENTITY, linked: false }), remote: null });
    expect(remoteMode(unlinked)).toBe('undecided');
    expect(evaluateSteps(unlinked)['remote-link']).toMatchObject({ tone: 'warn', verdict: 'wizard.remote.undecided' });
    expect(readiness(evaluateSteps(unlinked)).failing).toContain('remote-link');
    const localOnly = ready({ identity: ok({ ...IDENTITY, linked: false }), remote: null, remoteChoice: 'local-only' });
    const views = evaluateSteps(localOnly);
    expect(views['remote-link']).toMatchObject({ tone: 'ok', verdict: 'wizard.remote.localOnly' });
    expect(views.authorize).toMatchObject({ tone: 'ok', verdict: 'wizard.authorize.skipped' });
    expect(views['connection-test']).toMatchObject({ tone: 'ok', verdict: 'wizard.connection.localOk' });
    expect(readiness(views).allowed).toBe(true);
  });

  it('linked: the tunnel must be up and a client must be paired before the connection test passes', () => {
    expect(evaluateSteps(ready({ state: { ...ONLINE, relay: 'disconnected' } }))['connection-test']).toMatchObject({ tone: 'bad', verdict: 'wizard.connection.tunnelDown' });
    const none = evaluateSteps(ready({ remote: ok(parseRemoteStatus('{"deviceConnected":true,"grants":0}')) }));
    expect(none['connection-test']).toMatchObject({ tone: 'warn', verdict: 'wizard.connection.noGrants' });
    expect(none.authorize).toMatchObject({ tone: 'warn', verdict: 'wizard.authorize.needed' });
    expect(readiness(none).failing).toEqual(['connection-test']);
  });

  it('the policy digest the daemon runs must equal the approved one, or the connection test fails', () => {
    const approved = permissionsOf({ source: 'approved', digest: DIGEST, approvedAt: '2026-12-11T00:00:00.000Z', runningDigest: 'c'.repeat(64) });
    expect(evaluateSteps(ready({ permissions: ok(approved) }))['connection-test']).toMatchObject({ tone: 'bad', verdict: 'wizard.connection.bad' });
  });

  it('install: a missing command line, a damaged permissions file and a version mismatch are each a problem', () => {
    expect(evaluateSteps(ready({ config: ok({ ...FLAGS, cliBuilt: false }) })).install).toMatchObject({ tone: 'bad', verdict: 'wizard.install.cliMissing' });
    expect(evaluateSteps(ready({ config: ok({ ...FLAGS, permissionsError: 'damaged JSON' }) })).install).toMatchObject({ tone: 'bad', verdict: 'wizard.install.permissionsError' });
    const mismatch = ready({ state: { ...ONLINE, diagnostics: { app: { version: '0.4.2', commit: 'x' }, source: 'instance', issues: ['version-mismatch'] } } });
    expect(evaluateSteps(mismatch).install).toMatchObject({ tone: 'bad', verdict: 'wizard.install.mismatch' });
  });

  it('identity: this PC\'s own key is ready; a legacy token or a missing identity is not', () => {
    expect(evaluateSteps(ready()).identity).toMatchObject({ tone: 'ok', verdict: 'wizard.identity.ok' });
    expect(evaluateSteps(ready({ identity: ok({ ...IDENTITY, mode: 'legacy', linked: null }) })).identity.verdict).toBe('wizard.identity.legacy');
    expect(evaluateSteps(ready({ identity: ok({ ...IDENTITY, deviceId: null, protection: null }) })).identity.verdict).toBe('wizard.identity.pending');
  });

  it('a step still being checked blocks Ready', () => {
    const views = evaluateSteps(ready({ permissions: { status: 'loading' } }));
    expect(views.consent.checking).toBe(true);
    expect(readiness(views).allowed).toBe(false);
  });

  it('chooses the original poses: thinking while checking, attention on a problem, float when fine, celebrate at the end', () => {
    expect(mascotFor('idle', true, false)).toEqual({ pose: 'thinking', enter: 'arrive', loop: 'breathe' });
    expect(mascotFor('bad', false, false)).toEqual({ pose: 'attention', enter: 'arrive', loop: 'none' });
    expect(mascotFor('ok', false, false)).toEqual({ pose: 'mascot', enter: 'arrive', loop: 'float' });
    expect(mascotFor('ok', false, true)).toEqual({ pose: 'success', enter: 'celebrate', loop: 'none' });
  });

  it('arrow keys follow the reading direction across all twelve steps', () => {
    expect(stepKey(2, 'ArrowRight', false)).toBe(3);
    expect(stepKey(2, 'ArrowRight', true)).toBe(1);
    expect(stepKey(2, 'ArrowLeft', true)).toBe(3);
    expect(stepKey(0, 'ArrowLeft', false)).toBe(0);
    expect(stepKey(3, 'Home', false)).toBe(0);
    expect(stepKey(3, 'End', true)).toBe(11);
    expect(stepKey(11, 'ArrowRight', false)).toBe(11);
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

function bridgeFor(handler: (request: ApiRequest) => ApiReply<unknown>, options: { firstRun?: boolean; state?: DaemonState; lang?: 'en' | 'ar'; perms?: unknown; controlOutput?: (method: ControlRequest) => string } = {}) {
  const saved: UiSettings[] = [];
  const requests: ApiRequest[] = [];
  const controls: ControlRequest[] = [];
  const statusJson = JSON.stringify(options.perms ?? { source: 'config', digest: null, approvedAt: null, error: null, runningDigest: null, protectedFolders: [], effective: { tools: { sessions: true, memory: true, git: true, browser: false, computer: false, bridge: false, shell: false }, readRoots: ['D:\\NAS'], writeRoots: ['D:\\NAS'], allowedKinds: [], commands: [], desktopApps: [], desktopTiers: {} } });
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: options.state ?? ONLINE, feed: [], settings: { ...DEFAULT_SETTINGS, language: options.lang ?? 'en' }, systemLanguage: 'en-US', firstRun: options.firstRun }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control: async (method) => { controls.push(method); const output = typeof method === 'object' && method.method === 'permissions-status' ? statusJson : (options.controlOutput?.(method) ?? ''); return { ok: true as const, value: { output } }; },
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
    'setup.desktop': desktopOf(REAL_DESKTOP_STATUS), 'connector.identity': IDENTITY, 'setup.testWorkspace': PASS, ...over,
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

  it('opens by itself on the first run and stays on the wizard (an installed copy is not sent past it), and not otherwise', async () => {
    await mount(bridgeFor(realHandler({ 'setup.config': { ...FLAGS, remote: { ...FLAGS.remote, enrolled: true } } }), { firstRun: true }));
    expect(window.location.hash).toBe('#/setup');
    expect(await screen.findByRole('navigation', { name: 'Setup steps' })).toBeInTheDocument();
    await act(async () => { await Promise.resolve(); });
    expect(window.location.hash).toBe('#/setup');
  });

  it('is not opened when setup was completed', async () => {
    await mount(bridgeFor(realHandler(), { firstRun: false }));
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Overview');
  });

  it('lists all twelve steps and moves with the keyboard', async () => {
    const f = bridgeFor(realHandler());
    await mount(f, '#/setup');
    const steps = screen.getByRole('navigation', { name: 'Setup steps' });
    expect(within(steps).getAllByRole('button')).toHaveLength(12);
    const first = within(steps).getByRole('button', { name: /Welcome/ });
    expect(first).toHaveAttribute('aria-current', 'step');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    const second = within(steps).getByRole('button', { name: /Installation/ });
    expect(second).toHaveAttribute('aria-current', 'step');
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: 'End' });
    expect(within(steps).getByRole('button', { name: /Verified ready/ })).toHaveAttribute('aria-current', 'step');
  });

  it('Finish & Mark Ready is disabled and refuses to store completion while the workspace test has not passed', async () => {
    const f = bridgeFor(realHandler());
    await mount(f, '#/setup');
    const steps = screen.getByRole('navigation', { name: 'Setup steps' });
    fireEvent.click(within(steps).getByRole('button', { name: /Verified ready/ }));
    const finish = await screen.findByRole('button', { name: 'Finish & Mark Ready' });
    expect(finish).toBeDisabled();
    fireEvent.click(finish);
    expect(f.saved).toEqual([]);
    expect(screen.getByText(/Finish & Mark Ready stays disabled/)).toBeInTheDocument();
    // jump straight to the failing step
    fireEvent.click(screen.getByRole('button', { name: 'Go to step' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Workspace test' })).toBeInTheDocument();
  });

  it('after the safe access test passes and the owner stays local-only, setup can be marked ready', async () => {
    const f = bridgeFor(realHandler({ 'connector.identity': { ...IDENTITY, linked: false } }));
    await mount(f, '#/setup');
    const steps = screen.getByRole('navigation', { name: 'Setup steps' });
    fireEvent.click(within(steps).getByRole('button', { name: /Workspace test/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Run safe access test' }));
    await waitFor(() => expect(f.requests.some((request) => request.method === 'setup.testWorkspace')).toBe(true));
    fireEvent.click(within(steps).getByRole('button', { name: /Remote linking/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Local-only for now' }));
    // an unlinked PC is never asked about the relay
    expect(f.requests.some((request) => request.method === 'setup.remote')).toBe(false);
    fireEvent.click(within(steps).getByRole('button', { name: /Verified ready/ }));
    const finish = await screen.findByRole('button', { name: 'Finish & Mark Ready' });
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);
    expect(f.saved.at(-1)?.setup.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('adding a workspace folder asks the main process (native dialog) for a read and write folder, then re-reads the status', async () => {
    const f = bridgeFor(realHandler());
    await mount(f, '#/setup');
    const steps = screen.getByRole('navigation', { name: 'Setup steps' });
    fireEvent.click(within(steps).getByRole('button', { name: /Workspaces/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Add workspace folder/ }));
    await waitFor(() => expect(f.controls).toContainEqual({ method: 'permissions-root-add', kind: 'write', scope: 'both' }));
    await waitFor(() => expect(f.controls.filter((control) => typeof control === 'object' && control.method === 'permissions-status').length).toBeGreaterThan(1));
  });

  it('a halted daemon can be resumed with the daemon\'s own resume, after a confirmation', async () => {
    const f = bridgeFor(realHandler({ 'setup.local': parseLocalCapabilities({ ...REAL_CAPABILITIES, halted: true }, 5) }), { state: { ...ONLINE, halted: true } });
    await mount(f, '#/setup');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Setup steps' })).getByRole('button', { name: /Runtime health/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off the halt switch' }));
    expect(f.controls.filter((control) => control === 'resume')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, resume' }));
    await act(async () => { await Promise.resolve(); });
    expect(f.controls).toContain('resume');
  });

  it('in Arabic the page is right-to-left', async () => {
    await mount(bridgeFor(realHandler(), { lang: 'ar' }), '#/setup');
    expect(document.documentElement.dir).toBe('rtl');
    expect(await screen.findByRole('heading', { level: 2 })).toBeInTheDocument();
  });

  it('Settings re-opens it', async () => {
    await mount(bridgeFor(realHandler()), '#/settings');
    expect(screen.getByText('Setup has not been completed yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Run setup again' })).toHaveAttribute('href', '#/setup');
  });
});
