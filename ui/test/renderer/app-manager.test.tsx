import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge } from '../../shared/contracts';
import type { ControlRequest } from '../../shared/desktop-api';
import type { DaemonDiagnostics } from '../../shared/diagnostics';
import { AppManager } from '../../src/screens/AppManager';
import { AppStateProvider } from '../../src/state/app-state';

const DIGEST = 'c'.repeat(64);

const summary = (over: Record<string, unknown> = {}) => ({
  tools: { sessions: true, memory: false, git: false, browser: false, computer: true, bridge: false, shell: true },
  readRoots: ['G:\\PROJECTS\\app'], writeRoots: ['G:\\PROJECTS\\app'], allowedKinds: ['run_command'], commands: ['npm'],
  desktopApps: [], desktopLocalConfigured: true, desktopTiers: {}, ...over,
});

const statusJson = (over: Record<string, unknown> = {}) => JSON.stringify({
  source: 'config', effective: summary(), proposal: null, protectedFolders: ['C:\\state'], ...over,
});

const diagnostics = (restartRequired = false): DaemonDiagnostics => ({
  app: { version: '0.4.3', commit: 'abc1234' }, source: 'instance', issues: [], configPath: 'C:\\install\\data\\config.json', stateDir: 'C:\\install\\data\\state',
  daemon: {
    instanceId: 'inst-0123456789', pid: 1, port: 4405, version: '0.4.3', commit: 'abc1234',
    startedAt: '2026-12-12T09:00:00.000Z', uptimeSec: 60, eventVersion: 1, protocolVersion: 1,
    permissions: { source: 'approved', digest: DIGEST, desktop: { apps: 1, running: true, restartRequired } },
  },
});

const state = (restartRequired = false): DaemonState => ({
  link: 'online', halted: false, relay: 'connected', eventVersion: 1, port: 4405, configPath: 'C:\\install\\data\\config.json', lastEventAt: '2026-12-12T09:00:00.000Z',
  counts: { succeeded: 0, failed: 0, cancelled: 0 }, diagnostics: diagnostics(restartRequired),
});

describe('AppManager in Settings', () => {
  beforeEach(() => cleanup());

  it('lists installed apps, searches them, stages Observe, approves, and shows restart requirement', async () => {
    const controls: ControlRequest[] = [];
    const proposed = statusJson({
      proposal: {
        digest: DIGEST, createdAt: '2026-12-12T09:05:00.000Z', source: 'cli',
        summary: summary({ desktopApps: ['code.exe'], desktopTiers: { 'code.exe': 'observe' } }),
        diff: ['+ desktop app code.exe', 'desktop tier code.exe: none → observe'], errors: [], broad: [], acknowledged: [],
      },
    });
    const approved = statusJson({
      source: 'approved', digest: DIGEST, runningDigest: DIGEST,
      effective: summary({ desktopApps: ['code.exe'], desktopTiers: { 'code.exe': 'observe' } }),
      proposal: null,
    });

    const mockBridge: NasBridge = {
      getSnapshot: async () => ({ state: state(true), feed: [], settings: DEFAULT_SETTINGS, systemLanguage: 'en-US' }),
      onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
      openApp: () => undefined,
      setSettings: async (next) => next,
      companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
      request: (async (req: unknown) => {
        if (typeof req === 'object' && req !== null && (req as { method?: string }).method === 'settings.installedApps') {
          return {
            ok: true as const,
            value: {
              apps: [
                { exe: 'code.exe', displayName: 'Visual Studio Code', version: '1.96', exePath: 'C:\\VSCode\\Code.exe', iconPath: 'C:\\VSCode\\Code.exe', iconDataUrl: 'data:image/png;base64,AA==', running: true, denied: false, notRequestable: false },
                { exe: '1password.exe', displayName: '1Password', version: '8.10', exePath: null, iconPath: null, iconDataUrl: null, running: false, denied: true, notRequestable: false },
              ],
              error: null,
            },
          };
        }
        return { ok: false as const, error: 'unexpected' };
      }) as NasBridge['request'],
      control: async (req) => {
        controls.push(req);
        const method = typeof req === 'string' ? req : req.method;
        if (method === 'permissions-app') return { ok: true as const, value: { output: proposed } };
        if (method === 'permissions-approve') return { ok: true as const, value: { output: approved } };
        return { ok: true as const, value: { output: statusJson() } };
      },
    };

    render(<AppStateProvider bridge={mockBridge}><AppManager /></AppStateProvider>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(screen.getByText('Visual Studio Code')).toBeTruthy();
    expect(screen.getByText('1Password')).toBeTruthy();
    expect(screen.getByText('Restart required')).toBeTruthy();

    // Search filters the list
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'code' } });
    expect(screen.getByText('Visual Studio Code')).toBeTruthy();
    expect(screen.queryByText('1Password')).toBeNull();

    // Select app -> Observe -> Approve
    fireEvent.click(screen.getByRole('option', { name: /Visual Studio Code/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Observe' }));
    await act(async () => { await Promise.resolve(); });
    expect(controls).toContainEqual({ method: 'permissions-app', name: 'code.exe', tier: 'observe' });

    fireEvent.click(screen.getByRole('button', { name: /Review and approve/i }));
    await act(async () => { await Promise.resolve(); });
    expect(controls).toContainEqual({ method: 'permissions-approve', digest: DIGEST });
  });
});
