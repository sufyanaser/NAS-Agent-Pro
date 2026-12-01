import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge, type UiSettings } from '../../shared/contracts';
import type { DaemonDiagnostics } from '../../shared/diagnostics';
import { AppShell } from '../../src/shell/AppShell';
import { footerView, formatUptime } from '../../src/shell/version-view';
import { AppStateProvider } from '../../src/state/app-state';

const diagnostics = (patch: Partial<DaemonDiagnostics> = {}, daemon: Partial<NonNullable<DaemonDiagnostics['daemon']>> = {}): DaemonDiagnostics => ({
  app: { version: '0.3.1', commit: 'abc1234def' }, source: 'instance', issues: [],
  configPath: 'C:\\install\\data\\config.json', stateDir: 'C:\\install\\data\\state',
  daemon: { instanceId: 'inst-0123456789', pid: 20264, port: 4405, version: '0.3.1', commit: 'abc1234', startedAt: '2026-12-01T10:00:00.000Z', uptimeSec: 60, eventVersion: 1, protocolVersion: 1, ...daemon },
  ...patch,
});

const state = (patch: Partial<DaemonState> = {}): DaemonState => ({
  link: 'online', halted: false, relay: 'connected', eventVersion: 1, port: 4405, configPath: 'C:\\install\\data\\config.json', lastEventAt: '2026-12-01T10:00:00.000Z',
  counts: { succeeded: 1, failed: 0, cancelled: 0 }, diagnostics: diagnostics(), ...patch,
});

function bridge(current: DaemonState, settings: UiSettings = DEFAULT_SETTINGS, systemLanguage = 'en-US', control?: NasBridge['control']): NasBridge {
  return {
    getSnapshot: async () => ({ state: current, feed: [], settings, systemLanguage }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control: control ?? (async () => ({ ok: false as const, error: 'not used in this test' })),
    openApp: () => undefined,
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    setSettings: async (next) => next,
    request: async () => ({ ok: false as const, error: 'not used in this test' }),
  };
}

async function mount(current: DaemonState, settings?: UiSettings, systemLanguage?: string, control?: NasBridge['control']): Promise<void> {
  window.location.hash = '';
  render(<AppStateProvider bridge={bridge(current, settings, systemLanguage, control)}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation');
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => { window.location.hash = ''; });

describe('footerView', () => {
  it('builds the line only from what the main process reported', () => {
    expect(footerView(state()).line).toBe('NAS Agent Pro v0.3.1 | Daemon v0.3.1 | Port 4405');
    expect(footerView(state({ diagnostics: diagnostics({}, { version: '0.9.9', port: 5000 }) })).line).toBe('NAS Agent Pro v0.3.1 | Daemon v0.9.9 | Port 5000');
  });
  it('shows a dash for anything unknown and never invents a value', () => {
    const view = footerView(state({ diagnostics: undefined, port: undefined }));
    expect(view.line).toBe('NAS Agent Pro — | Daemon — | Port —');
    expect(view.warn).toBe(false);
  });
  it('is a warning when the link is down, and then does not show the old daemon\u2019s version', () => {
    const view = footerView(state({ link: 'offline' }));
    expect(view.offline).toBe(true);
    expect(view.warn).toBe(true);
    expect(view.line).toContain('Daemon —');
  });
  it('formats uptime', () => {
    const start = '2026-12-01T10:00:00.000Z'; const at = (s: number): number => Date.parse(start) + s * 1000;
    expect(formatUptime(start, at(5))).toBe('5s');
    expect(formatUptime(start, at(125))).toBe('2m');
    expect(formatUptime(start, at(3 * 3600 + 120))).toBe('3h 2m');
    expect(formatUptime(start, at(2 * 86_400 + 3 * 3600))).toBe('2d 3h');
    expect(formatUptime('garbage', 0)).toBe('—');
  });
});

describe('VersionFooter', () => {
  it('shows the version line at the bottom of the window, without a warning when everything matches', async () => {
    await mount(state());
    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveTextContent('NAS Agent Pro v0.3.1 | Daemon v0.3.1 | Port 4405');
    expect(footer).not.toHaveAttribute('data-warn');
    expect(within(footer).queryByRole('status')).toBeNull();
  });

  it('warns about a version mismatch and says which one', async () => {
    await mount(state({ diagnostics: diagnostics({ issues: ['version-mismatch'] }, { version: '0.3.0' }) }));
    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveAttribute('data-warn', 'true');
    expect(footer).toHaveTextContent('Daemon v0.3.0');
    expect(within(footer).getByRole('status')).toHaveTextContent(/version/i);
  });

  it('warns when the connection is lost', async () => {
    await mount(state({ link: 'offline' }));
    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveAttribute('data-warn', 'true');
    expect(within(footer).getByRole('status')).toHaveTextContent(/not connected/i);
  });

  it('opens the build details on click: commits, PID and Instance ID, and closes with Escape', async () => {
    await mount(state());
    expect(screen.queryByRole('dialog', { name: 'Build details' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /NAS Agent Pro v0\.3\.1/ }));
    const dialog = screen.getByRole('dialog', { name: 'Build details' });
    expect(dialog).toHaveTextContent('abc1234def');
    expect(dialog).toHaveTextContent('abc1234');
    expect(dialog).toHaveTextContent('20264');
    expect(dialog).toHaveTextContent('inst-0123456789');
    expect(dialog).toHaveTextContent('C:\\install\\data\\config.json');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Build details' })).toBeNull();
  });

  it('shows the difference when the configuration names another daemon', async () => {
    await mount(state({ diagnostics: diagnostics({ issues: ['config-differs'], configured: { port: 4395, stateDir: 'G:\\dev\\state' } }) }));
    expect(within(screen.getByRole('contentinfo')).getByRole('status')).toHaveTextContent(/configuration/i);
    fireEvent.click(screen.getByRole('button', { name: /NAS Agent Pro v0\.3\.1/ }));
    expect(screen.getByRole('dialog', { name: 'Build details' })).toHaveTextContent('4395');
  });

  it('is written in Arabic when the window is Arabic, with the version line left-to-right', async () => {
    await mount(state(), { ...DEFAULT_SETTINGS, language: 'ar' });
    const footer = screen.getByRole('contentinfo');
    expect(footer.querySelector('bdi.ltr')).toHaveTextContent('NAS Agent Pro v0.3.1 | Daemon v0.3.1 | Port 4405');
    fireEvent.click(screen.getByRole('button', { name: /NAS Agent Pro v0\.3\.1/ }));
    expect(screen.getByRole('dialog', { name: 'تفاصيل البناء' })).toHaveTextContent('inst-0123456789');
  });
});

describe('VersionFooter: Developer Mode', () => {
  const dev = (developerMode?: { available: boolean; active: boolean; expiresAt?: string }): DaemonState => state({ diagnostics: diagnostics({}, developerMode ? { developerMode } : {}) });

  it('shows nothing about Developer Mode while it is off, unavailable, or not reported (an older daemon)', async () => {
    for (const mode of [{ available: true, active: false }, { available: false, active: false }, undefined]) {
      const { unmount } = render(<AppStateProvider bridge={bridge(dev(mode))}><AppShell /></AppStateProvider>);
      await screen.findByRole('navigation');
      await act(async () => { await Promise.resolve(); });
      const footer = screen.getByRole('contentinfo');
      expect(footer).not.toHaveAttribute('data-dev');
      expect(within(footer).queryByRole('button', { name: /disable now/i })).toBeNull();
      unmount();
    }
  });

  it('shows an active chip beside the version line, which stays exactly as it was', async () => {
    await mount(dev({ available: true, active: true, expiresAt: '2026-12-02T04:00:00.000Z' }));
    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveAttribute('data-dev', 'true');
    expect(within(footer).getByText('Developer Mode')).toBeInTheDocument();
    expect(footer.querySelector('bdi.ltr')).toHaveTextContent('NAS Agent Pro v0.3.1 | Daemon v0.3.1 | Port 4405');
    expect(footer).not.toHaveAttribute('data-warn');
  });

  it('switches it off at once with the owner command, and only that command', async () => {
    const calls: unknown[] = [];
    await mount(dev({ available: true, active: true }), undefined, undefined, async (method) => { calls.push(method); return { ok: true as const, value: { output: 'Developer Mode is off.' } }; });
    fireEvent.click(within(screen.getByRole('contentinfo')).getByRole('button', { name: /disable now/i }));
    await act(async () => { await Promise.resolve(); });
    expect(calls).toEqual([{ method: 'dev-mode-off' }]);
    expect(within(screen.getByRole('contentinfo')).queryByRole('alert')).toBeNull();
  });

  it('says so when it could not be switched off, and keeps the button for another try', async () => {
    await mount(dev({ available: true, active: true }), undefined, undefined, async () => ({ ok: false as const, error: 'cli exited with 1' }));
    fireEvent.click(within(screen.getByRole('contentinfo')).getByRole('button', { name: /disable now/i }));
    expect(await within(screen.getByRole('contentinfo')).findByRole('alert')).toHaveTextContent('cli exited with 1');
    expect(within(screen.getByRole('contentinfo')).getByRole('button', { name: /disable now/i })).toBeEnabled();
  });

  it('shows when it expires in the build details', async () => {
    await mount(dev({ available: true, active: true, expiresAt: '2026-12-02T04:00:00.000Z' }));
    fireEvent.click(screen.getByRole('button', { name: /NAS Agent Pro v0\.3\.1/ }));
    const dialog = screen.getByRole('dialog', { name: 'Build details' });
    expect(dialog).toHaveTextContent('Developer Mode');
    expect(dialog).toHaveTextContent('2026');
  });

  it('is written in Arabic when the window is Arabic', async () => {
    await mount(dev({ available: true, active: true }), { ...DEFAULT_SETTINGS, language: 'ar' });
    const footer = screen.getByRole('contentinfo');
    expect(within(footer).getByText('وضع المطوّر')).toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: 'تعطيل فوراً' })).toBeInTheDocument();
  });
});

describe('VersionFooter: enabling Developer Mode from the window', () => {
  const dev = (developerMode?: { available: boolean; active: boolean; expiresAt?: string }): DaemonState => state({ diagnostics: diagnostics({}, developerMode ? { developerMode } : {}) });
  const enable = (): HTMLElement => within(screen.getByRole('contentinfo')).getByRole('button', { name: /enable developer mode/i });

  it('offers it only while it is off and the daemon says it can be switched on', async () => {
    for (const mode of [{ available: false, active: false }, { available: true, active: true }, undefined]) {
      const { unmount } = render(<AppStateProvider bridge={bridge(dev(mode))}><AppShell /></AppStateProvider>);
      await screen.findByRole('navigation');
      await act(async () => { await Promise.resolve(); });
      expect(within(screen.getByRole('contentinfo')).queryByRole('button', { name: /enable developer mode/i })).toBeNull();
      unmount();
    }
    await mount(dev({ available: true, active: false }));
    expect(enable()).toBeEnabled();
  });

  it('sends only the length: the folder is chosen in the main process, never by this page', async () => {
    const calls: unknown[] = [];
    await mount(dev({ available: true, active: false }), undefined, undefined, async (method) => { calls.push(method); return { ok: true as const, value: { output: '{"active":true}' } }; });
    fireEvent.click(enable());
    await act(async () => { await Promise.resolve(); });
    expect(calls).toEqual([{ method: 'dev-mode-on', hours: 8 }]);
    expect(within(screen.getByRole('contentinfo')).queryByRole('alert')).toBeNull();
  });

  it('shows nothing when the owner cancels the folder or the confirmation', async () => {
    await mount(dev({ available: true, active: false }), undefined, undefined, async () => ({ ok: true as const, value: { output: '', canceled: true } }));
    fireEvent.click(enable());
    await act(async () => { await Promise.resolve(); });
    expect(within(screen.getByRole('contentinfo')).queryByRole('alert')).toBeNull();
    expect(enable()).toBeEnabled();
  });

  it('says why it could not be switched on, and keeps the button for another try', async () => {
    await mount(dev({ available: true, active: false }), undefined, undefined, async () => ({ ok: false as const, error: 'Developer Mode cannot be switched on for D:\\x: outside' }));
    fireEvent.click(enable());
    expect(await within(screen.getByRole('contentinfo')).findByRole('alert')).toHaveTextContent('cannot be switched on for D:\\x');
    expect(enable()).toBeEnabled();
  });

  it('is written in Arabic when the window is Arabic', async () => {
    await mount(dev({ available: true, active: false }), { ...DEFAULT_SETTINGS, language: 'ar' });
    expect(within(screen.getByRole('contentinfo')).getByRole('button', { name: /تفعيل وضع المطوّر/ })).toBeInTheDocument();
  });
});
