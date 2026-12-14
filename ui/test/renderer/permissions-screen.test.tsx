import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge, type UiSettings } from '../../shared/contracts';
import type { ControlRequest } from '../../shared/desktop-api';
import type { DaemonDiagnostics } from '../../shared/diagnostics';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';

const DIGEST = 'a'.repeat(64);
const RUNNING = 'b'.repeat(64);
const READ = 'G:\\PROJECTS\\NAS Agent Pro';
const WRITE = 'G:\\PROJECTS\\site';

const summary = (over: Record<string, unknown> = {}) => ({
  tools: { sessions: true, memory: false, git: false, browser: false, computer: false, bridge: false, shell: true },
  readRoots: [READ, WRITE], writeRoots: [WRITE], allowedKinds: ['run_command'], commands: ['npm'], desktopApps: [], desktopTiers: {}, ...over,
});
const status = (over: Record<string, unknown> = {}) => JSON.stringify({ source: 'config', effective: summary(), proposal: null, protectedFolders: ['G:\\PROJECTS\\NAS Agent Pro\\data'], ...over });
const proposal = (over: Record<string, unknown> = {}) => ({
  digest: DIGEST, createdAt: '2026-12-01T10:00:00.000Z', source: 'cli', summary: summary({ tools: { ...summary().tools, git: true } }), diff: ['tool git: off → on'], errors: [], broad: [], acknowledged: [], ...over,
});

const diagnostics = (permissions?: { source: 'config' | 'approved'; digest?: string; error?: string }): DaemonDiagnostics => ({
  app: { version: '0.3.3', commit: 'abc1234' }, source: 'instance', issues: [], configPath: 'C:\\install\\data\\config.json', stateDir: 'C:\\install\\data\\state',
  daemon: { instanceId: 'inst-0123456789', pid: 1, port: 4405, version: '0.3.3', commit: 'abc1234', startedAt: '2026-12-01T10:00:00.000Z', uptimeSec: 60, eventVersion: 1, protocolVersion: 1, ...(permissions ? { permissions } : {}) },
});
const state = (permissions?: { source: 'config' | 'approved'; digest?: string; error?: string }): DaemonState => ({
  link: 'online', halted: false, relay: 'connected', eventVersion: 1, port: 4405, configPath: 'C:\\install\\data\\config.json', lastEventAt: '2026-12-01T10:00:00.000Z',
  counts: { succeeded: 0, failed: 0, cancelled: 0 }, diagnostics: diagnostics(permissions),
});

function bridge(current: DaemonState, control: NasBridge['control'], settings: UiSettings = DEFAULT_SETTINGS): NasBridge {
  return {
    getSnapshot: async () => ({ state: current, feed: [], settings, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control, openApp: () => undefined,
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    setSettings: async (next) => next,
    request: async () => ({ ok: false as const, error: 'not used in this test' }),
  };
}

type Answer = (request: ControlRequest) => ReturnType<NasBridge['control']>;
const methodOf = (request: ControlRequest): string => (typeof request === 'string' ? request : request.method);
const out = (output: string) => Promise.resolve({ ok: true as const, value: { output } });

async function mount(answer: Answer, current: DaemonState = state(), settings?: UiSettings): Promise<ControlRequest[]> {
  const calls: ControlRequest[] = [];
  window.location.hash = '#/permissions';
  render(<AppStateProvider bridge={bridge(current, (request) => { calls.push(request); return answer(request); }, settings)}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation');
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
  return calls;
}
const flush = async (): Promise<void> => { await act(async () => { await Promise.resolve(); }); await act(async () => { await Promise.resolve(); }); };

beforeEach(() => { window.location.hash = ''; });

describe('Permissions & Access screen', () => {
  it('is in the navigation and reads the status when it opens', async () => {
    const calls = await mount(() => out(status()));
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: /Permissions & Access/ })).toHaveAttribute('href', '#/permissions');
    expect(calls[0]).toEqual({ method: 'permissions-status' });
    expect(await screen.findByText(/config\.json \(no approved policy\)/)).toBeInTheDocument();
  });

  it('reports active and expired automatic approval rules and refreshes without granting new access', async () => {
    const calls = await mount((request) => out(methodOf(request) === 'approval-rules' ? JSON.stringify([
      { origin: 'local', reason: 'routine task', grantedAt: '2026-12-01T09:00:00Z', expiresAt: null, expired: false },
      { origin: 'remote', reason: 'expired task', grantedAt: '2026-12-01T09:00:00Z', expiresAt: '2026-12-01T10:00:00Z', expired: true },
    ]) : status()));
    expect(await screen.findByText('Active rules: 1')).toBeInTheDocument();
    expect(screen.getByText('Expired rules: 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh rules' }));
    await flush();
    expect(calls.filter((call) => methodOf(call) === 'approval-rules')).toHaveLength(2);
    expect(calls).not.toContainEqual(expect.objectContaining({ method: 'permissions-approve' }));
  });

  it('reports invalid rule payloads instead of presenting an empty rule list', async () => {
    await mount((request) => out(methodOf(request) === 'approval-rules' ? '{}' : status()));
    expect(await screen.findByText(/Could not read approval rules: Invalid approval rules response/)).toBeInTheDocument();
    expect(screen.queryByText('No standing approval rule.')).toBeNull();
  });

  it('distinguishes unavailable rules from an empty rules list', async () => {
    await mount((request) => methodOf(request) === 'approval-rules'
      ? Promise.resolve({ ok: false as const, error: 'engine unavailable' }) : out(status()));
    expect(await screen.findByText(/Could not read approval rules: engine unavailable/)).toBeInTheDocument();
    expect(screen.queryByText('No standing approval rule.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh rules' })).toBeEnabled();
  });

  it('shows each tool and each authorized folder as the permissions in force', async () => {
    await mount(() => out(status()));
    const shell = await screen.findByRole('group', { name: 'Shell' });
    expect(within(shell).getByText('On')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Git' })).getByText('Off')).toBeInTheDocument();
    expect(screen.getAllByText(READ).length).toBeGreaterThan(0);
    expect(screen.getAllByText(WRITE).length).toBeGreaterThan(0);
    expect(screen.getByText('G:\\PROJECTS\\NAS Agent Pro\\data')).toBeInTheDocument();
  });

  it('explains the prerequisite when a remote desktop switch does not configure the local scope', async () => {
    await mount(() => out(status({ effective: summary({ desktopLocalConfigured: false, tools: { ...summary().tools, computer: true } }) })));
    expect(await screen.findByText(/desktop switch controls remote policy only/)).toBeInTheDocument();
  });

  it('is separate from Developer Mode and says so', async () => {
    await mount(() => out(status()));
    expect(await screen.findByText(/separate from Developer Mode/)).toBeInTheDocument();
  });

  it('a tool switch sends only the tool and the new state, and shows the proposal it produces', async () => {
    const calls = await mount((request) => out(methodOf(request) === 'permissions-tool' ? status({ proposal: proposal() }) : status()));
    fireEvent.click(within(await screen.findByRole('group', { name: 'Git' })).getByRole('button', { name: 'Propose: turn on' }));
    await flush();
    expect(calls).toContainEqual({ method: 'permissions-tool', name: 'git', on: true });
    expect(await screen.findByText('tool git: off → on')).toBeInTheDocument();
  });

  it('adding a folder sends only its kind: the folder is chosen in a native dialog, never typed here', async () => {
    const calls = await mount(() => out(status()));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a read folder…' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Add a write folder…' }));
    await flush();
    // Reads (the status and the approval rules) are left out: only what the page asked the owner's flow to do is compared.
    expect(calls.filter((call) => typeof call === 'object' && call.method !== 'permissions-status' && call.method !== 'approval-rules')).toEqual([{ method: 'permissions-root-add', kind: 'read', scope: 'both' }, { method: 'permissions-root-add', kind: 'write', scope: 'both' }]);
    expect(screen.getAllByRole('textbox')).toEqual([screen.getByRole('textbox', { name: 'Desktop applications' })]);
  });

  it('only proposes an executable tier and never sends an approval', async () => {
    const calls = await mount(() => out(status()));
    const field = await screen.findByRole('textbox', { name: 'Desktop applications' });
    fireEvent.change(field, { target: { value: '../bad.exe' } });
    expect(screen.getByRole('button', { name: 'Interact' })).toBeDisabled();
    fireEvent.change(field, { target: { value: 'notes.exe' } });
    fireEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await flush();
    expect(calls).toContainEqual({ method: 'permissions-app', name: 'notes.exe', tier: 'observe' });
    expect(calls).not.toContainEqual(expect.objectContaining({ method: 'permissions-approve' }));
  });

  it('removing a folder sends the folder the policy lists', async () => {
    const calls = await mount(() => out(status()));
    fireEvent.click((await screen.findAllByRole('button', { name: new RegExp('^Remove \\(.*\\): ' + READ.replace(/[\\\\.]/g, '\\\\$&') + '$') }))[0]!);
    await flush();
    expect(calls).toContainEqual(expect.objectContaining({ method: 'permissions-root-remove', folder: READ, scope: expect.stringMatching(/^(local|remote)$/) }));
  });

  it('a proposal can be approved only from here: the button sends its digest, the confirmation is native', async () => {
    const calls = await mount((request) => out(methodOf(request) === 'permissions-approve' ? status({ source: 'approved', digest: DIGEST, approvedAt: '2026-12-01T11:00:00.000Z' }) : status({ proposal: proposal() })));
    fireEvent.click(await screen.findByRole('button', { name: 'Review and approve…' }));
    await flush();
    expect(calls).toContainEqual({ method: 'permissions-approve', digest: DIGEST });
    expect(await screen.findByText('Approved policy')).toBeInTheDocument();
  });

  it('a proposal with problems can not be approved, and says what is wrong, including a broad folder nobody acknowledged', async () => {
    await mount(() => out(status({ proposal: proposal({ errors: ['readRoots: G:\\ is a broad folder'], broad: ['G:\\'], acknowledged: [] }) })));
    expect(await screen.findByRole('button', { name: 'Review and approve…' })).toBeDisabled();
    expect(screen.getByText(/readRoots: G:\\ is a broad folder/)).toBeInTheDocument();
    const warning = screen.getByText(/Broad folder, not acknowledged:/);
    expect(warning).toHaveTextContent(/Broad folder, not acknowledged: G:\\/);
    expect(warning.querySelector('bdi')).toHaveAttribute('dir', 'ltr');
  });

  it('a proposal can be discarded', async () => {
    const calls = await mount(() => out(status({ proposal: proposal() })));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard the proposal' }));
    await flush();
    expect(calls).toContainEqual({ method: 'permissions-discard' });
  });

  it('imports an earlier policy without naming a file; revoking is offered only while a policy is approved', async () => {
    const calls = await mount(() => out(status()));
    fireEvent.click(await screen.findByRole('button', { name: 'Import an earlier policy…' }));
    await flush();
    expect(calls).toContainEqual({ method: 'permissions-import' });
    expect(screen.queryByRole('button', { name: 'Revoke the approved policy…' })).toBeNull();
  });

  it('shows the approved policy’s id and offers to revoke it', async () => {
    const calls = await mount(() => out(status({ source: 'approved', digest: DIGEST, approvedAt: '2026-12-01T09:00:00.000Z' })), state({ source: 'approved', digest: DIGEST }));
    expect(await screen.findByText('Approved policy')).toBeInTheDocument();
    expect(screen.getByText(DIGEST.slice(0, 12))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke the approved policy…' }));
    await flush();
    expect(calls).toContainEqual({ method: 'permissions-revoke' });
  });

  it('says a restart is pending when the running daemon uses other permissions than the approved ones', async () => {
    await mount(() => out(status({ source: 'approved', digest: DIGEST, approvedAt: '2026-12-01T09:00:00.000Z' })), state({ source: 'approved', digest: RUNNING }));
    expect(await screen.findByText(/apply after the daemon restarts/)).toBeInTheDocument();
  });

  it('does not say a restart is pending when the daemon already runs the approved policy', async () => {
    await mount(() => out(status({ source: 'approved', digest: DIGEST, approvedAt: '2026-12-01T09:00:00.000Z' })), state({ source: 'approved', digest: DIGEST }));
    await screen.findByText('Approved policy');
    expect(screen.queryByText(/apply after the daemon restarts/)).toBeNull();
  });

  it('reports an untrusted approved file instead of hiding it', async () => {
    await mount(() => out(status({ error: 'the approved permissions file was changed after approval' })));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed after approval');
  });

  it('shows nothing new when the owner closes a native dialog, and shows the error when a command fails', async () => {
    await mount((request) => (methodOf(request) === 'permissions-status' ? out(status()) : Promise.resolve({ ok: true as const, value: { output: '', canceled: true } })));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a read folder…' }));
    await flush();
    expect(screen.getByText('Nothing was changed.')).toBeInTheDocument();
    cleanup();
    await mount((request) => (methodOf(request) === 'permissions-status' ? out(status()) : Promise.resolve({ ok: false as const, error: 'the configuration would not load: x' })));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a read folder…' }));
    await flush();
    expect(await screen.findByRole('alert')).toHaveTextContent('the configuration would not load: x');
  });

  it('is written in Arabic when the window is Arabic', async () => {
    await mount(() => out(status()), state(), { ...DEFAULT_SETTINGS, language: 'ar' });
    expect(await screen.findByRole('button', { name: 'إضافة مجلد قراءة…' })).toBeInTheDocument();
  });
});
