import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import { DEFAULT_NOTIFICATIONS, DEFAULT_SETTINGS, type DaemonState, type FeedEntry, type NasBridge, type NotificationSettings, type UiSettings } from '../../shared/contracts';
import { ApprovalPopup } from '../../src/approval/ApprovalPopup';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';

const played = vi.hoisted(() => vi.fn());
vi.mock('../../src/approval/sound', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../src/approval/sound')>()), playTone: played }));

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };
const at = '2026-11-27T09:00:00.000Z';
const A1 = '11111111-1111-4111-8111-111111111111';
const A2 = '22222222-2222-4222-8222-222222222222';
const detail = '[deletes recursively] in G:\\PROJECTS\\NNS-Reels: Remove-Item .\\out -Recurse';
const approval = (id: string, text = detail) => ({ id, origin: 'remote', action: 'shell', detail: text, status: 'pending', createdAt: at, decidedAt: null });

interface Fake { bridge: NasBridge; sync: ReturnType<typeof vi.fn>; show: ReturnType<typeof vi.fn>; control: ReturnType<typeof vi.fn>; saved: UiSettings[]; pending: { current: ReturnType<typeof approval>[] | null } }

function fake(initial: { pending?: ReturnType<typeof approval>[] | null; feed?: FeedEntry[]; notifications?: Partial<NotificationSettings>; offline?: boolean; noDesktopStatus?: boolean; readFails?: string } = {}): Fake {
  const pending = { current: initial.pending === undefined ? [] : initial.pending };
  const sync = vi.fn(); const show = vi.fn(); const saved: UiSettings[] = [];
  const control = vi.fn(async () => ({ ok: true as const, output: 'ok' }));
  const settings: UiSettings = { ...DEFAULT_SETTINGS, language: 'en', notifications: { ...DEFAULT_NOTIFICATIONS, repeatSeconds: 0, ...initial.notifications } };
  const bridge = {
    getSnapshot: async () => ({ state: initial.offline ? { ...ONLINE, link: 'offline' as const } : ONLINE, feed: initial.feed ?? [], settings, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control, openApp: () => undefined,
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    setSettings: async (next: UiSettings) => { saved.push(next); return next; },
    approval: { sync, show },
    request: (async (request: ApiRequest): Promise<ApiReply<unknown>> => {
      // The waiting requests come from the daemon's own approvals_pending, which exists whether or not computer use is on.
      if (request.method === 'approvals.pending') {
        return initial.readFails ? { ok: false, error: initial.readFails } : { ok: true, value: { pendingApprovals: pending.current ?? [] } };
      }
      if (request.method === 'desktop.status') {
        // A daemon without a desktop host has no desktop_status tool at all (computer use off, no permitted applications).
        if (initial.noDesktopStatus) return { ok: false, error: 'Tool desktop_status not found' };
        return { ok: true, value: { host: { running: false, pid: null, elevated: null, starts: 0, restarts: 0, lastStartupMs: null, lastError: null, actions: [] }, imageBudget: null, stop: null, pendingApprovals: pending.current } };
      }
      return { ok: false, error: 'unexpected' };
    }) as NasBridge['request'],
  } as unknown as NasBridge;
  return { bridge, sync, show, control, saved, pending };
}

const announce = (id: string, extra: Record<string, unknown> = {}): FeedEntry => ({ seq: 1, event: { type: 'approval.requested', at, id, origin: 'remote', action: 'shell', detail, ...extra } as FeedEntry['event'] });

async function open(f: Fake): Promise<void> {
  render(<AppStateProvider bridge={f.bridge}><ApprovalPopup /></AppStateProvider>);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

beforeEach(() => { played.mockReset(); });

describe('the approval window', () => {
  it('says which project and conversation the request comes from, why it was held, and what it asks to do', async () => {
    const f = fake({ pending: [approval(A1)], feed: [announce(A1, { sessionId: 's1', project: 'NNS-Reels', label: 'Reels عاجل', work: 'Export 9:16', reasons: ['deletes recursively'], standing: false })] });
    await open(f);
    expect(await screen.findByText('NNS-Reels')).toBeInTheDocument();
    expect(screen.getByText('Reels عاجل')).toBeInTheDocument();
    expect(screen.getByText('Export 9:16')).toBeInTheDocument();
    expect(screen.getByText(/Held because it deletes recursively/)).toBeInTheDocument();
    expect(screen.getByText('Approving covers this request only.')).toBeInTheDocument();
    expect(screen.getByLabelText('What it asks to do')).toHaveTextContent('Remove-Item .\\out -Recurse');
  });

  it('still names the project from the stored text when the announcing event is no longer in the feed', async () => {
    await open(fake({ pending: [approval(A1)] }));
    expect(await screen.findByText('NNS-Reels')).toBeInTheDocument();
    expect(screen.getByText('The conversation did not name itself')).toBeInTheDocument();
  });

  it('plays the chosen tone once for each new request and not again for one it already played for', async () => {
    const f = fake({ pending: [approval(A1)], notifications: { tone: 'tin', volume: 0.4 } });
    await open(f);
    await waitFor(() => expect(played).toHaveBeenCalledTimes(1));
    expect(played).toHaveBeenCalledWith('tin', 0.4);
    f.pending.current = [approval(A1), approval(A2)];
    await waitFor(() => expect(played).toHaveBeenCalledTimes(2), { timeout: 6_000 });
  }, 10_000);

  it('plays nothing when the owner switched the sound off', async () => {
    await open(fake({ pending: [approval(A1)], notifications: { sound: false } }));
    await screen.findByText('NNS-Reels');
    expect(played).not.toHaveBeenCalled();
  });

  it('tells the main process nothing waits only after the daemon has answered, and never before', async () => {
    const waiting = fake({ pending: null });
    // desktop_status without a list: the daemon answered but does not report requests, which is "none waiting"
    await open(waiting);
    await waitFor(() => expect(waiting.sync).toHaveBeenCalledWith(0));
    const unanswered = fake({ offline: true });
    await open(unanswered);
    expect(unanswered.sync).not.toHaveBeenCalled();
  });

  it('reports how many wait so the main process keeps the window open', async () => {
    const f = fake({ pending: [approval(A1), approval(A2)] });
    await open(f);
    await waitFor(() => expect(f.sync).toHaveBeenLastCalledWith(2));
    expect(screen.getByText('2 waiting')).toBeInTheDocument();
  });

  it('approves and denies through the daemon\'s own command line, by request id', async () => {
    const f = fake({ pending: [approval(A1)] });
    await open(f);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(f.control).toHaveBeenCalledWith({ method: 'desktop-approve', id: A1 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(f.control).toHaveBeenLastCalledWith({ method: 'desktop-deny', id: A1 }));
  });

  it('when the countdown ends the request is denied, and time running out never approves', async () => {
    // `at` is long past, so the 30 seconds are over the moment the window opens. The settings object is handed over as an older version
    // could have stored it, with "approve" as the choice: the window must still deny.
    const stored = { enabled: true, action: 'approve' } as unknown as NotificationSettings['countdown'];
    const f = fake({ pending: [approval(A1)], notifications: { countdown: stored } });
    await open(f);
    await waitFor(() => expect(f.control).toHaveBeenCalledWith({ method: 'desktop-deny', id: A1 }));
    expect(f.control).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'desktop-approve' }));
    expect(f.control).toHaveBeenCalledTimes(1);
  });

  it('with the countdown off a request waits for the owner and nothing is decided', async () => {
    const f = fake({ pending: [approval(A1)] });
    await open(f);
    await screen.findByText('NNS-Reels');
    await act(async () => { await new Promise((done) => setTimeout(done, 150)); });
    expect(f.control).not.toHaveBeenCalled();
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
  });

  it('shows the daemon\'s refusal and keeps the request when the decision was not recorded', async () => {
    const f = fake({ pending: [approval(A1)] });
    f.control.mockResolvedValueOnce({ ok: false as const, error: 'approval expired' } as never);
    await open(f);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The decision was not recorded: approval expired');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('shows the request and both buttons when the daemon has no desktop_status tool (computer use off), and decides it by id', async () => {
    const f = fake({ pending: [approval(A1)], noDesktopStatus: true });
    await open(f);
    expect(await screen.findByText('NNS-Reels')).toBeInTheDocument();
    expect(screen.getByLabelText('What it asks to do')).toHaveTextContent('Remove-Item .\\out -Recurse');
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
    await waitFor(() => expect(f.sync).toHaveBeenLastCalledWith(1));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(f.control).toHaveBeenCalledWith({ method: 'desktop-approve', id: A1 }));
  });

  it('says why when the waiting requests cannot be read, instead of staying blank, and never tells the main process nothing waits', async () => {
    const f = fake({ pending: [approval(A1)], readFails: 'Tool approvals_pending not found' });
    await open(f);
    expect(await screen.findByRole('alert')).toHaveTextContent('Waiting requests could not be read: Tool approvals_pending not found');
    expect(f.sync).not.toHaveBeenCalled();
    expect(screen.queryByText('Nothing is running')).not.toBeInTheDocument();
  });

  it('says so when the daemon is not connected', async () => {
    await open(fake({ offline: true }));
    expect(await screen.findByText('The daemon is not connected, so waiting requests cannot be read.')).toBeInTheDocument();
  });
});

describe('notification settings screen', () => {
  async function settingsScreen(f: Fake): Promise<void> {
    window.location.hash = '#/settings';
    render(<AppStateProvider bridge={f.bridge}><AppShell /></AppStateProvider>);
    await screen.findByRole('navigation');
    await screen.findByRole('heading', { name: 'Approval notifications' });
  }

  it('saves each choice into settings.notifications and keeps the others', async () => {
    const f = fake();
    await settingsScreen(f);
    fireEvent.click(screen.getByLabelText('Play a sound with each new request'));
    await waitFor(() => expect(f.saved.at(-1)?.notifications).toMatchObject({ sound: false, popup: true, tone: 'tik' }));
    fireEvent.click(screen.getByRole('radio', { name: /^Tin/ }));
    await waitFor(() => expect(f.saved.at(-1)?.notifications).toMatchObject({ tone: 'tin' }));
    fireEvent.click(screen.getByRole('radio', { name: '5 min' }));
    await waitFor(() => expect(f.saved.at(-1)?.notifications).toMatchObject({ repeatSeconds: 300, tone: 'tin' }));
    fireEvent.click(screen.getByLabelText('Open the approval window when a request waits'));
    await waitFor(() => expect(f.saved.at(-1)?.notifications).toMatchObject({ popup: false }));
  });

  it('plays the selected tone at the selected volume as a test', async () => {
    await settingsScreen(fake({ notifications: { tone: 'tin', volume: 0.7 } }));
    fireEvent.click(screen.getByRole('button', { name: 'Play the sound' }));
    expect(played).toHaveBeenCalledWith('tin', 0.7);
  });

  it('forgets the remembered window position and nothing else', async () => {
    const f = fake({ notifications: { x: 1500, y: 300, tone: 'tin' } });
    await settingsScreen(f);
    fireEvent.click(screen.getByRole('button', { name: 'Reset the window position' }));
    await waitFor(() => expect(f.saved.length).toBeGreaterThan(0));
    const notifications = f.saved.at(-1)?.notifications;
    expect(notifications).toMatchObject({ tone: 'tin', popup: true });
    expect(notifications).not.toHaveProperty('x');
    expect(notifications).not.toHaveProperty('y');
  });
});
