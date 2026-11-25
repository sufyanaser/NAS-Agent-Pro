import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_COMPANION, DEFAULT_SETTINGS, type DaemonState, type FeedEntry, type NasBridge, type UiSettings } from '../../shared/contracts';
import { AppShell } from '../../src/shell/AppShell';
import { ROUTES } from '../../src/shell/routes';
import { AppStateProvider } from '../../src/state/app-state';

const ONLINE: DaemonState = {
  link: 'online', halted: false, relay: 'connected', eventVersion: 1, port: 4395, configPath: 'G:\\nas\\data\\config.json', lastEventAt: '2026-11-25T10:00:00.000Z',
  counts: { succeeded: 211, failed: 65, cancelled: 31 },
  capabilities: { name: 'nas-agent', version: '0.3.0', taskKinds: ['verify_file', 'git_task'], engines: ['codex'], commands: ['npm-test'], hubServers: ['dc', 'playwright'], computerUse: ['notepad.exe'], interactiveFeatures: ['browser'], attemptsPerTask: 5 },
};

interface Harness { bridge: NasBridge; push: (state: DaemonState) => void; emit: (entry: FeedEntry) => void; saved: UiSettings[] }

function harness(state: DaemonState, settings: UiSettings = DEFAULT_SETTINGS, feed: FeedEntry[] = [], systemLanguage = 'en-US', request?: NasBridge['request']): Harness {
  const stateListeners = new Set<(s: DaemonState) => void>();
  const eventListeners = new Set<(e: FeedEntry) => void>();
  const saved: UiSettings[] = [];
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state, feed, settings, systemLanguage }),
    onState: (listener) => { stateListeners.add(listener); return () => { stateListeners.delete(listener); }; },
    onEvent: (listener) => { eventListeners.add(listener); return () => { eventListeners.delete(listener); }; },
    onSettings: () => () => undefined,
    control: async () => ({ ok: false as const, error: 'not used in this test' }),
    openApp: () => undefined,
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    setSettings: async (next) => { saved.push(next); return next; },
    request: request ?? (async () => ({ ok: false as const, error: 'not used in this test' })),
  };
  return { bridge, saved, push: (next) => stateListeners.forEach((listener) => listener(next)), emit: (entry) => eventListeners.forEach((listener) => listener(entry)) };
}

async function mount(h: Harness, hash = ''): Promise<void> {
  window.location.hash = hash;
  render(<AppStateProvider bridge={h.bridge}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation');
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => { window.location.hash = ''; });

describe('application shell', () => {
  it('lists every planned screen in the navigation, marks the current one, and has landmarks and a skip link', async () => {
    await mount(harness(ONLINE));
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    const links = within(nav).getAllByRole('link');
    expect(links).toHaveLength(ROUTES.length);
    expect(links.map((link) => link.getAttribute('href'))).toEqual(ROUTES.map((route) => `#/${route.id}`));
    expect(within(nav).getByRole('link', { name: /Overview/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#content');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Overview');
  });

  it('every button has an accessible name', async () => {
    await mount(harness(ONLINE));
    for (const button of screen.getAllByRole('button')) expect(button).toHaveAccessibleName();
  });

  it('shows real daemon data on the overview and nothing invented', async () => {
    await mount(harness(ONLINE));
    expect(screen.getByRole('status')).toHaveTextContent('Daemon online');
    // Said once (the sidebar); the hero says the relay and the halt switch in one line instead of a row of small cards.
    expect(screen.getAllByText('Daemon online')).toHaveLength(1);
    expect(screen.getByText('Relay connected · Accepting tasks')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Relay' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Queue' })).toBeNull();
    const card = screen.getByRole('region', { name: 'Tasks' });
    expect(within(card).getByText('211')).toBeInTheDocument();
    // Each count opens the Tasks screen with that filter.
    expect(within(card).getByRole('link', { name: /^Failed: 65/ })).toHaveAttribute('href', '#/tasks?status=failed');
    expect(within(card).getByRole('link', { name: /^Running: 0/ })).toHaveAttribute('href', '#/tasks?status=active');
    expect(within(card).getByText('65')).toBeInTheDocument();
    expect(within(card).getByText('31')).toBeInTheDocument();
    expect(within(card).getAllByText('0')).toHaveLength(2); // queued and running are really 0
    expect(screen.getByText('nas-agent 0.3.0')).toBeInTheDocument();
    expect(screen.getByText('playwright')).toBeInTheDocument();
    expect(screen.getByText('127.0.0.1:4395')).toBeInTheDocument();
  });

  it('the halt switch is on the Overview, asks first, and runs the daemon\'s own halt command', async () => {
    const h = harness(ONLINE);
    const controls: unknown[] = [];
    h.bridge.control = async (method) => { controls.push(method); return { ok: true as const, value: { output: '' } }; };
    await mount(h);
    fireEvent.click(screen.getByRole('button', { name: 'Halt new tasks' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Turn the halt switch on?');
    expect(controls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, halt' }));
    await act(async () => { await Promise.resolve(); });
    expect(controls).toEqual(['halt']);
    await act(async () => { h.push({ ...ONLINE, halted: true }); });
    expect(screen.getByRole('button', { name: 'Resume tasks' })).toBeInTheDocument();
  });

  it('opening the Tasks screen from an Overview count applies that filter', async () => {
    await mount(harness(ONLINE, DEFAULT_SETTINGS, [], 'en-US', (async (request: { method: string }) => (request.method === 'tasks.list' ? { ok: true as const, value: [] } : { ok: false as const, error: 'x' })) as NasBridge['request']), '#/tasks?status=failed');
    expect(screen.getByRole('radio', { name: 'Failed' })).toBeChecked();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Tasks');
  });

  it('while the setup wizard is open, Settings is the current navigation item', async () => {
    await mount(harness(ONLINE));
    await act(async () => { window.location.hash = '#/setup'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', { name: /Settings/ })).toHaveAttribute('aria-current', 'page');
  });

  it('shows dashes, not zeros, when the daemon is not reachable, and explains why', async () => {
    await mount(harness({ link: 'offline', counts: {}, relay: 'unknown', detail: 'connect ECONNREFUSED 127.0.0.1:4395' }));
    const card = screen.getByRole('region', { name: 'Tasks' });
    expect(within(card).getAllByText('—')).toHaveLength(5);
    expect(screen.getByRole('note')).toHaveTextContent('ECONNREFUSED');
    expect(screen.getByRole('heading', { name: 'Daemon not reachable', level: 2 })).toBeInTheDocument();
  });

  it('follows live state pushes (halt switch)', async () => {
    const h = harness(ONLINE);
    await mount(h);
    expect(screen.getByRole('heading', { name: 'Ready', level: 2 })).toBeInTheDocument();
    await act(async () => { h.push({ ...ONLINE, halted: true }); });
    expect(screen.getByRole('heading', { name: 'Halted', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Halted');
  });

  it('has no placeholder screens: every route in the navigation is built and none renders a "not built" page', async () => {
    // The owner's rule: no placeholder pages. Skills, the workspace, bridge and computer control were the last planned screens.
    expect(ROUTES.filter((route) => !route.built).map((route) => route.id)).toEqual([]);
    await mount(harness(ONLINE), '#/skills');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Skills');
    expect(screen.queryByText('Not built yet')).not.toBeInTheDocument();
  });

  it('Activity shows only events that really arrived, newest first, and the filter and clear controls work', async () => {
    const h = harness(ONLINE);
    await mount(h, '#/activity');
    expect(screen.getByRole('heading', { name: 'No events yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear view' })).toBeDisabled();
    await act(async () => {
      h.emit({ seq: 1, event: { type: 'task.started', at: '2026-11-25T10:00:01.000Z', id: 'abcdef12-0000', kind: 'verify_file', origin: 'local', attempt: 1 } });
      h.emit({ seq: 2, event: { type: 'halt.changed', at: '2026-11-25T10:00:02.000Z', halted: true } });
    });
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Halt switch turned on');
    expect(items[1]).toHaveTextContent('File check started (this PC, attempt 1)');
    expect(items[1]).toHaveTextContent('abcdef12');
    fireEvent.click(screen.getByRole('radio', { name: 'Tasks' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear view' }));
    expect(screen.getByRole('heading', { name: 'No events yet' })).toBeInTheDocument();
  });
});

describe('language, direction and theme', () => {
  it('system language Arabic gives right-to-left, Arabic text and the Arabic toggle label', async () => {
    await mount(harness(ONLINE, DEFAULT_SETTINGS, [], 'ar-IQ'));
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('نظرة عامة');
    expect(screen.getByRole('navigation', { name: 'التنقل الرئيسي' })).toBeInTheDocument();
  });

  it('the language button switches the whole window and saves the choice through the bridge', async () => {
    const h = harness(ONLINE);
    await mount(h);
    expect(document.documentElement.dir).toBe('ltr');
    fireEvent.click(screen.getByRole('button', { name: /Switch language to العربية/ }));
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('نظرة عامة');
    expect(h.saved.at(-1)).toEqual({ ...DEFAULT_SETTINGS, theme: 'system', language: 'ar' });
  });

  it('the theme button cycles system, light, dark and the document follows', async () => {
    const h = harness(ONLINE, { ...DEFAULT_SETTINGS, theme: 'light', language: 'en' });
    await mount(h);
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: /Theme: Light/ }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(h.saved.at(-1)?.theme).toBe('dark');
  });

  it('settings radio groups reflect and change the saved preferences', async () => {
    const h = harness(ONLINE, { ...DEFAULT_SETTINGS, theme: 'dark', language: 'en' });
    await mount(h, '#/settings');
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.click(screen.getByRole('radio', { name: 'العربية' }));
    expect(document.documentElement.dir).toBe('rtl');
    expect(h.saved.at(-1)).toEqual({ ...DEFAULT_SETTINGS, theme: 'light', language: 'ar' });
    expect(screen.getByText('G:\\nas\\data\\config.json')).toBeInTheDocument();
  });
});

describe('companion settings', () => {
  it('the toggles save through the bridge, and Reset forgets the remembered position and dock', async () => {
    const h = harness(ONLINE, { ...DEFAULT_SETTINGS, companion: { ...DEFAULT_COMPANION, x: 100, y: 200, docked: 'left' } });
    await mount(h, '#/settings');
    expect(screen.getByRole('checkbox', { name: 'Show the companion' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Speak important status aloud' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Speak important status aloud' }));
    expect(h.saved.at(-1)?.companion).toMatchObject({ speak: true, x: 100, docked: 'left' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show the companion' }));
    expect(h.saved.at(-1)?.companion.enabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^Reset the companion.s position$/ }));
    expect(h.saved.at(-1)?.companion).toEqual({ enabled: false, speak: true, tray: true, docked: null });
  });

  it('has a Voice section, no longer says voice input is not built, and says what voice output has to work with', async () => {
    await mount(harness(ONLINE), '#/settings');
    expect(screen.queryByText(/Voice input is not built/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Voice' })).toBeInTheDocument();
    expect(screen.getByText(/No Windows voice is available|Windows voices installed/)).toBeInTheDocument();
  });
});

describe('outside the desktop shell', () => {
  it('without the bridge it says it has no connection instead of showing data', async () => {
    window.location.hash = '';
    render(<AppStateProvider><AppShell /></AppStateProvider>);
    expect(await screen.findByRole('note')).toHaveTextContent('not running inside the NAS Agent Pro desktop shell');
  });
});
