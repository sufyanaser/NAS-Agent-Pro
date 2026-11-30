import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import type { ActivityLog, ActivityRun } from '../../shared/api-workbench';
import { parseActivity, parseActivityRun } from '../../shared/api-workbench';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge } from '../../shared/contracts';

type ControlRequest = Parameters<NasBridge['control']>[0];
import { validateWorkbenchRequest } from '../../electron/workbench-api';
import { folderName } from '../../src/screens/ExecutionLog';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };
const RUN = '7ba3711d-3fdc-48e4-955e-afd9d06e10a5';
const SESSION = '97f70ae8-0ac4-4b68-a837-717f6c5f5a76';
const APPROVAL = '650881cc-c13f-48d0-a362-8401e58258a6';
const ok = <T,>(value: T): ApiReply<T> => ({ ok: true, value });

const LOG: ActivityLog = {
  items: [
    { kind: 'run', id: RUN, sessionId: SESSION, origin: 'remote', workspace: 'G:\\NasNews\\Projects', title: 'shell', detail: 'Set-Content report.md done', status: 'succeeded', exitCode: 0, at: '2026-11-26T15:02:59.000Z', finishedAt: '2026-11-26T15:03:00.000Z' },
    { kind: 'change', id: 'change-4', sessionId: SESSION, origin: 'remote', workspace: 'G:\\NasNews\\Projects', title: 'write', detail: 'notes.md', status: 'done', exitCode: null, at: '2026-11-26T15:01:00.000Z', finishedAt: '2026-11-26T15:01:00.000Z' },
  ],
  sessions: [{ id: SESSION, origin: 'remote', workspace: 'G:\\NasNews\\Projects', label: null, workId: null, status: 'open', createdAt: '2026-11-26T15:00:00.000Z', updatedAt: '2026-11-26T15:03:00.000Z', runCount: 1, changeCount: 1 }],
};
const DETAIL: ActivityRun = { id: RUN, sessionId: SESSION, command: 'shell', args: ['Set-Content report.md done'], status: 'succeeded', exitCode: 0, startedAt: '2026-11-26T15:02:59.000Z', finishedAt: '2026-11-26T15:03:00.500Z',
  output: 'WRITTEN 7 files', changeSeq: 4, origin: 'remote', workspace: 'G:\\NasNews\\Projects', changes: [] };

function fake(pending: unknown[] = []): { requests: ApiRequest[]; controls: ControlRequest[]; bridge: NasBridge } {
  const requests: ApiRequest[] = []; const controls: ControlRequest[] = [];
  const handler = (request: ApiRequest): ApiReply<unknown> => {
    if (request.method === 'activity.list') return ok(LOG);
    if (request.method === 'activity.run') return ok(DETAIL);
    if (request.method === 'activity.close') return ok({ ...LOG.sessions[0], status: 'closed' });
    if (request.method === 'desktop.status') return ok({ pendingApprovals: pending });
    return { ok: false, error: 'unexpected' };
  };
  const layout = { mode: 'compact' as const, edge: null };
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: ONLINE, feed: [], settings: { ...DEFAULT_SETTINGS, language: 'en' }, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control: async (method) => { controls.push(method); return { ok: true as const, value: { output: '{}' } }; },
    openApp: () => undefined,
    companion: { getLayout: async () => layout, onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => layout, setMode: async () => layout, dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    setSettings: async (next) => next,
    request: (async (request: ApiRequest) => { requests.push(request); return handler(request); }) as NasBridge['request'],
  };
  return { requests, controls, bridge };
}

async function open(bridge: NasBridge): Promise<void> {
  window.location.hash = '#/tasks';
  render(<AppStateProvider bridge={bridge}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation');
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => { window.location.hash = ''; });

describe('Execution log', () => {
  it('opens first on the Tasks screen and lists what conversations ran and changed', async () => {
    const f = fake();
    await open(f.bridge);
    const table = await screen.findByRole('table', { name: 'Operations' });
    expect(within(table).getAllByRole('row')).toHaveLength(3); // header + run + change
    expect(within(table).getByText('Succeeded')).toBeInTheDocument();
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
    expect(f.requests.some((request) => request.method === 'activity.list')).toBe(true);
    expect(f.requests.some((request) => request.method === 'tasks.list')).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: 'File changes' }));
    expect(screen.getByText('Showing 1 of 2')).toBeInTheDocument();
  });

  it('shows the script, output and exit code of a run, and says why a script has no journaled changes', async () => {
    const f = fake();
    await open(f.bridge);
    fireEvent.click(await screen.findByRole('button', { name: /Script/ }));
    expect(await screen.findByText('WRITTEN 7 files')).toBeInTheDocument();
    expect(screen.getByText('Script that ran')).toBeInTheDocument();
    expect(screen.getByText('1.5 s')).toBeInTheDocument();
    expect(screen.getByText(/A script writes files directly/)).toBeInTheDocument();
    expect(f.requests).toContainEqual({ method: 'activity.run', runId: RUN });
  });

  it('puts a waiting request above the log, with its script and what approving it also allows, and sends the decision as an owner command', async () => {
    const f = fake([{ id: APPROVAL, origin: 'remote', action: 'shell', detail: '[recursive delete; approving also allows later scripts of this kind] in G:\\x: Remove-Item -Recurse old', status: 'pending', createdAt: '2026-11-26T15:05:00.000Z', decidedAt: null }]);
    await open(f.bridge);
    expect(await screen.findByText('Waiting for your decision: 1')).toBeInTheDocument();
    expect(screen.getByText(/Remove-Item -Recurse old/)).toBeInTheDocument();
    expect(screen.getByText(/also allows later scripts of the same kind/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(f.controls).toEqual([{ method: 'desktop-approve', id: APPROVAL }]));
  });

  it('lists the open sessions and closes one after a confirmation', async () => {
    const f = fake();
    await open(f.bridge);
    const sessions = await screen.findByRole('table', { name: 'Open sessions: 1' });
    expect(within(sessions).getByText('1 runs, 1 changes')).toBeInTheDocument();
    fireEvent.click(within(sessions).getByRole('button', { name: 'Close' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, close it' }));
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'activity.close', sessionId: SESSION }));
  });

  it('keeps the task queue one click away', async () => {
    const f = fake();
    await open(f.bridge);
    fireEvent.click(await screen.findByRole('radio', { name: 'Task queue' }));
    await waitFor(() => expect(f.requests.some((request) => request.method === 'tasks.list')).toBe(true));
  });
});

describe('Execution log contracts', () => {
  it('accepts only well-formed requests', () => {
    expect(validateWorkbenchRequest({ method: 'activity.list', extra: 1 })).toEqual({ method: 'activity.list' });
    expect(validateWorkbenchRequest({ method: 'activity.run', runId: RUN })).toEqual({ method: 'activity.run', runId: RUN });
    expect(validateWorkbenchRequest({ method: 'activity.run', runId: '../x' })).toBeNull();
    expect(validateWorkbenchRequest({ method: 'activity.close', sessionId: 'nope' })).toBeNull();
  });

  it('parses what the daemon answers and drops rows it does not understand', () => {
    const parsed = parseActivity({ items: [...LOG.items, { kind: 'other', id: 'x', at: 'y' }, null], sessions: [...LOG.sessions, { id: 'bad' }] });
    expect(parsed.items).toHaveLength(2);
    expect(parsed.sessions).toEqual(LOG.sessions);
    expect(() => parseActivity({ items: 'no' })).toThrow();
    expect(parseActivityRun({ ...DETAIL, changes: [{ seq: 5, path: 'a.md', op: 'write', at: 't', undone: false }, { bad: true }] }).changes).toEqual([{ seq: 5, path: 'a.md', op: 'write', at: 't', undone: false }]);
    expect(folderName('G:\\NasNews\\Projects\\')).toBe('Projects');
  });
});
