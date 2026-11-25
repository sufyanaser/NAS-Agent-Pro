import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import { DEFAULT_SETTINGS, type CompanionLayout, type DaemonState, type FeedEntry, type NasBridge, type UiSettings } from '../../shared/contracts';
import { Companion } from '../../src/companion/Companion';
import { AppStateProvider } from '../../src/state/app-state';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: { running: 1, queued: 2, succeeded: 5 } };

interface Rig { bridge: NasBridge; moves: [number, number][]; calls: string[]; layouts: Set<(layout: CompanionLayout) => void>; opened: (string | undefined)[]; controlled: string[]; requests: ApiRequest[] }

function rig(state: DaemonState = ONLINE, settings: UiSettings = DEFAULT_SETTINGS, start: CompanionLayout = { mode: 'compact', edge: null }, handler?: (request: ApiRequest) => ApiReply<unknown>): Rig {
  const moves: [number, number][] = []; const calls: string[] = []; const opened: (string | undefined)[] = []; const controlled: string[] = []; const requests: ApiRequest[] = [];
  const layouts = new Set<(layout: CompanionLayout) => void>();
  let layout = start;
  const emit = (next: CompanionLayout): CompanionLayout => { layout = next; layouts.forEach((listener) => listener(next)); return next; };
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state, feed: [] as FeedEntry[], settings, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    setSettings: async (next) => next,
    request: (async (request: ApiRequest) => { requests.push(request); return handler ? handler(request) : { ok: false, error: 'unexpected' }; }) as NasBridge['request'],
    control: async (method) => { controlled.push(typeof method === 'string' ? method : method.method); return { ok: true, value: { output: '' } }; },
    openApp: (screenId) => { opened.push(screenId); },
    companion: {
      getLayout: async () => layout,
      onLayout: (listener) => { layouts.add(listener); return () => { layouts.delete(listener); }; },
      moveBy: (dx, dy) => { moves.push([dx, dy]); },
      drop: async () => { calls.push('drop'); return emit({ mode: 'docked', edge: 'right' }); },
      setMode: async (mode) => { calls.push(`mode:${mode}`); return emit({ mode, edge: null }); },
      dock: async () => { calls.push('dock'); return emit({ mode: 'docked', edge: 'left' }); },
    },
  };
  return { bridge, moves, calls, layouts, opened, controlled, requests };
}

async function mount(r: Rig): Promise<HTMLElement> {
  render(<AppStateProvider bridge={r.bridge}><Companion /></AppStateProvider>);
  const button = await screen.findByRole('button', { name: /Companion\./ });
  await act(async () => { await Promise.resolve(); });
  return button;
}

// jsdom has no pointer capture and no PointerEvent: a mouse event with the pointer type name reaches React the same way.
function pointer(element: HTMLElement, type: 'pointerdown' | 'pointermove' | 'pointerup', screenX: number, screenY: number): void {
  fireEvent(element, new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, screenX, screenY }));
}

beforeEach(() => {
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLElement.prototype.releasePointerCapture = () => undefined;
  HTMLElement.prototype.hasPointerCapture = () => true;
  HTMLElement.prototype.scrollIntoView = () => undefined;
});

describe('Companion: live status', () => {
  it('shows the real status and the real number of active tasks, in the button name too', async () => {
    const button = await mount(rig());
    expect(button).toHaveAccessibleName(/Working\. 1 running · 2 waiting/);
    expect(within(button).getByText('3')).toBeInTheDocument(); // running + queued
    expect(screen.getByRole('status')).toHaveTextContent('Working');
  });

  it('shows attention states honestly: halted, daemon not reachable', async () => {
    await mount(rig({ ...ONLINE, halted: true }));
    expect(screen.getByRole('status')).toHaveTextContent('Halted');
  });

  it('shows no badge and the idle text when nothing is active', async () => {
    const button = await mount(rig({ ...ONLINE, counts: { succeeded: 4 } }));
    expect(button).toHaveAccessibleName(/Ready\. Nothing running/);
    expect(button.querySelector('.companion-badge')).toBeNull();
  });

  it('is Arabic and right-to-left in Arabic', async () => {
    const button = await mount(rig(ONLINE, { ...DEFAULT_SETTINGS, language: 'ar' }));
    expect(document.documentElement.dir).toBe('rtl');
    expect(button).toHaveAccessibleName(/المرافق\./);
  });
});

describe('Companion: click, drag and dock', () => {
  it('a click (no movement) opens the panel through the main process, and the panel closes again', async () => {
    const r = rig();
    const button = await mount(r);
    pointer(button, 'pointerdown', 500, 500);
    pointer(button, 'pointerup', 500, 500);
    await screen.findByRole('region', { name: 'NAS Agent Pro' });
    expect(r.calls).toEqual(['mode:expanded']);
    expect(r.moves).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Close the panel' }));
    await waitFor(() => expect(r.calls).toEqual(['mode:expanded', 'mode:compact']));
  });

  it('dragging sends the pointer movement, then drops (which may dock), and does not open the panel', async () => {
    const r = rig();
    const button = await mount(r);
    pointer(button, 'pointerdown', 500, 500);
    pointer(button, 'pointermove', 502, 501); // under the threshold: still a click candidate
    pointer(button, 'pointermove', 520, 510);
    pointer(button, 'pointermove', 540, 530);
    pointer(button, 'pointerup', 540, 530);
    await waitFor(() => expect(r.calls).toEqual(['drop']));
    expect(r.moves).toEqual([[18, 9], [20, 20]]); // the first 3 px of wobble are not counted as a drag
    expect(r.calls).not.toContain('mode:expanded');
    expect(document.querySelector('.companion')).toHaveAttribute('data-mode', 'docked');
    expect(document.querySelector('.companion')).toHaveAttribute('data-edge', 'right');
  });

  it('keyboard: Enter on the focused character opens the panel (a click with no pointer)', async () => {
    const r = rig();
    const button = await mount(r);
    fireEvent.click(button, { detail: 0 });
    await screen.findByRole('region', { name: 'NAS Agent Pro' });
    expect(r.calls).toEqual(['mode:expanded']);
  });

  it('a mouse click event after the pointer handling does not open or close it twice', async () => {
    const r = rig();
    const button = await mount(r);
    fireEvent.click(button, { detail: 1 });
    expect(r.calls).toEqual([]);
  });

  it('Escape closes an open panel', async () => {
    const r = rig(ONLINE, DEFAULT_SETTINGS, { mode: 'expanded', edge: null });
    await mount(r);
    await screen.findByRole('region', { name: 'NAS Agent Pro' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(r.calls).toEqual(['mode:compact']));
  });

  it('the Dock button docks to the nearest edge, and a docked companion shows the small tucked-in form without the status pill', async () => {
    const r = rig(ONLINE, DEFAULT_SETTINGS, { mode: 'expanded', edge: null });
    await mount(r);
    fireEvent.click(await screen.findByRole('button', { name: 'Dock to the nearest edge' }));
    await waitFor(() => expect(r.calls).toEqual(['dock']));
    expect(document.querySelector('.companion')).toHaveAttribute('data-mode', 'docked');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('Companion: compact commands', () => {
  const tasks = [{ id: '7ba3711d-3fdc-48e4-955e-afd9d06e10a5', kind: 'git_task', origin: 'local', status: 'running', source: '', destination: null, engine: null, expectedSha256: null,
    createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z', error: null, cancelRequested: false, attempts: 1 }];
  const handler = (request: ApiRequest): ApiReply<unknown> => (request.method === 'tasks.list' ? { ok: true, value: tasks } : request.method === 'tasks.cancel' ? { ok: true, value: { cancelled: true } } : { ok: false, error: 'unexpected' });

  async function openPanel(r: Rig): Promise<HTMLInputElement> {
    await mount(r);
    return (await screen.findByRole('textbox', { name: 'Command' })) as HTMLInputElement;
  }
  const run = async (input: HTMLInputElement, text: string): Promise<void> => { fireEvent.change(input, { target: { value: text } }); fireEvent.submit(input.closest('form')!); };

  it('runs /status, /tasks and /cancel against the daemon and shows the answers in the log', async () => {
    const r = rig(ONLINE, DEFAULT_SETTINGS, { mode: 'expanded', edge: null }, handler);
    const input = await openPanel(r);
    await run(input, '/status');
    expect(await screen.findByText(/Running 1 · Queued 2 · Succeeded 5/)).toBeInTheDocument();
    await run(input, '/tasks');
    expect(await screen.findByText('git_task 7ba3711d Running')).toBeInTheDocument();
    await run(input, '/cancel 7ba3');
    expect(await screen.findByText('Cancel git_task 7ba3711d? Type /cancel 7ba3 yes to do it.')).toBeInTheDocument();
    expect(r.requests.some((request) => request.method === 'tasks.cancel')).toBe(false);
    await run(input, '/cancel 7ba3 yes');
    expect(await screen.findByText('Cancellation requested for git_task 7ba3711d.')).toBeInTheDocument();
    expect(r.requests).toContainEqual({ method: 'tasks.cancel', id: tasks[0]!.id });
  });

  it('/halt and /resume go to the control channel, /open asks for a screen, and plain text is not understood', async () => {
    const r = rig(ONLINE, DEFAULT_SETTINGS, { mode: 'expanded', edge: null }, handler);
    const input = await openPanel(r);
    await run(input, '/halt');
    expect(await screen.findByText('This stops new tasks from starting. Type /halt yes to do it.')).toBeInTheDocument();
    expect(r.controlled).toEqual([]);
    await run(input, '/halt yes');
    expect(await screen.findByText(/Halt switch turned on/)).toBeInTheDocument();
    await run(input, '/resume yes');
    expect(await screen.findByText('Halt switch turned off.')).toBeInTheDocument();
    await run(input, '/open memory');
    expect(await screen.findByText('Opening memory.')).toBeInTheDocument();
    await run(input, 'what is the weather');
    expect(await screen.findByText(/runs commands only/)).toBeInTheDocument();
    expect(r.controlled).toEqual(['halt', 'resume']);
    expect(r.opened).toEqual(['memory']);
  });

  it('the Open app button brings the main window forward, the input is labelled, and an empty command cannot be run', async () => {
    const r = rig(ONLINE, DEFAULT_SETTINGS, { mode: 'expanded', edge: null }, handler);
    await openPanel(r);
    expect(screen.getByRole('button', { name: 'Run' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Open NAS Agent Pro' }));
    expect(r.opened).toEqual([undefined]);
  });
});
