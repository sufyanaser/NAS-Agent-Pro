import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type DaemonState, type FeedEntry, type NasBridge, type UiSettings } from '../../shared/contracts';
import type { VoiceEvent, VoiceRequest, WindowsVoiceStatus } from '../../shared/voice';
import { Companion } from '../../src/companion/Companion';
import { AppStateProvider } from '../../src/state/app-state';
import { VoiceSettings } from '../../src/voice/VoiceSettings';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };
const THIS_PC: WindowsVoiceStatus = { available: true, voices: [{ name: 'Microsoft Zira Desktop', culture: 'en-US' }], recognizers: [{ name: 'Microsoft Speech Recognizer 8.0 for Windows (English - US)', culture: 'en-US' }] };

function rig(settings: UiSettings = DEFAULT_SETTINGS, status: WindowsVoiceStatus = THIS_PC) {
  const voiceRequests: VoiceRequest[] = []; const apiRequests: unknown[] = []; const saved: UiSettings[] = []; const opened: (string | undefined)[] = [];
  const listeners = new Set<(event: VoiceEvent) => void>();
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: ONLINE, feed: [] as FeedEntry[], settings, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    setSettings: async (next) => { saved.push(next); return next; },
    request: (async (request: unknown) => { apiRequests.push(request); return { ok: false, error: 'unexpected' }; }) as NasBridge['request'],
    control: async () => ({ ok: true, value: { output: '' } }),
    openApp: (screenId) => { opened.push(screenId); },
    companion: { getLayout: async () => ({ mode: 'expanded', edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact', edge: null }), setMode: async (mode) => ({ mode, edge: null }), dock: async () => ({ mode: 'docked', edge: 'right' }) },
    voice: {
      request: async (request) => { voiceRequests.push(request); return request.op === 'status' ? { ok: true, value: status } : { ok: true, value: null }; },
      onEvent: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
  };
  const emit = (event: VoiceEvent): void => { act(() => { listeners.forEach((listener) => listener(event)); }); };
  return { bridge, voiceRequests, apiRequests, saved, opened, emit, listeners };
}

beforeEach(() => { HTMLElement.prototype.scrollIntoView = () => undefined; });

describe('push-to-talk in the companion panel', () => {
  it('listens only after a press, shows that it is listening, and puts the command in the box without running it', async () => {
    const r = rig();
    render(<AppStateProvider bridge={r.bridge}><Companion /></AppStateProvider>);
    const button = await screen.findByRole('button', { name: 'Speak a command' });
    expect(r.voiceRequests.some((request) => request.op === 'listen')).toBe(false); // nothing listens by itself
    fireEvent.click(button);
    await waitFor(() => expect(r.voiceRequests).toContainEqual({ op: 'listen', lang: 'en' }));
    expect(screen.getByRole('button', { name: 'Stop listening' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/^Listening\./)).toBeInTheDocument();
    r.emit({ type: 'partial', text: 'open' });
    expect(screen.getByText('Hearing: open')).toBeInTheDocument();
    r.emit({ type: 'final', text: 'open settings', command: '/open settings', confidence: 0.87 });
    r.emit({ type: 'end', reason: 'done' });
    expect(screen.getByRole('textbox', { name: 'Command' })).toHaveValue('/open settings');
    expect(screen.getByText('Put /open settings in the command box. Press Run to confirm.')).toBeInTheDocument();
    expect(r.opened).toEqual([]); // not run
    expect(r.apiRequests).toEqual([]);
    expect(screen.getByRole('button', { name: 'Speak a command' })).toHaveAttribute('aria-pressed', 'false');
    expect(r.listeners.size).toBe(0);
  });

  it('says why listening ended, and a second press while listening stops it', async () => {
    const r = rig();
    render(<AppStateProvider bridge={r.bridge}><Companion /></AppStateProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Speak a command' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop listening' }));
    await waitFor(() => expect(r.voiceRequests).toContainEqual({ op: 'stop-listening' }));
    r.emit({ type: 'end', reason: 'stopped' });
    expect(screen.getByText('Stopped listening. The microphone is off.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Speak a command' }));
    await waitFor(() => expect(r.voiceRequests.filter((request) => request.op === 'listen')).toHaveLength(2));
    r.emit({ type: 'end', reason: 'silence' });
    expect(screen.getByText('Nothing was heard. The microphone is off again.')).toBeInTheDocument();
  });

  it('stops listening when the panel closes', async () => {
    const r = rig();
    const view = render(<AppStateProvider bridge={r.bridge}><Companion /></AppStateProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Speak a command' }));
    await waitFor(() => expect(r.voiceRequests).toContainEqual({ op: 'listen', lang: 'en' }));
    view.unmount();
    expect(r.voiceRequests.at(-1)).toEqual({ op: 'stop-listening' });
  });

  it('in Arabic says plainly that Arabic voice input is not available here, and offers English', async () => {
    const r = rig({ ...DEFAULT_SETTINGS, language: 'ar' });
    render(<AppStateProvider bridge={r.bridge}><Companion /></AppStateProvider>);
    expect(await screen.findByText(/الإدخال الصوتي باللغة العربية غير متاح على هذا الحاسوب/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'انطق أمرًا باللغة الإنجليزية' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'إعدادات الصوت' }));
    expect(r.opened).toEqual(['settings']);
  });

  it('shows no voice control when the page has no voice bridge', async () => {
    const r = rig();
    delete (r.bridge as { voice?: unknown }).voice;
    render(<AppStateProvider bridge={r.bridge}><Companion /></AppStateProvider>);
    await screen.findByRole('textbox', { name: 'Command' });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole('button', { name: /Speak a command/ })).not.toBeInTheDocument();
  });
});

describe('Settings: Voice', () => {
  it('shows what this PC has, the Arabic install path, and provider privacy', async () => {
    const r = rig();
    render(<AppStateProvider bridge={r.bridge}><VoiceSettings /></AppStateProvider>);
    expect(await screen.findByLabelText('Voice for English')).toBeInTheDocument();
    expect(screen.getByText('No Arabic voice is installed, so nothing is spoken in Arabic.')).toBeInTheDocument();
    expect(screen.getByText(/Manage voices, Add voices, then Arabic \(Saudi Arabia\)/)).toBeInTheDocument();
    expect(screen.getByText('Arabic: no speech recognizer is installed.')).toBeInTheDocument();
    expect(screen.getByText(/English: Microsoft Speech Recognizer 8\.0/)).toBeInTheDocument();
    expect(screen.getAllByText('On this PC. Nothing is sent or stored.')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Open Windows speech settings' }));
    await waitFor(() => expect(r.voiceRequests).toContainEqual({ op: 'open-settings', page: 'speech' }));
  });

  it('saves the voice and rate in the UI settings, speaks a test with the chosen voice, and tests listening without running anything', async () => {
    const r = rig();
    render(<AppStateProvider bridge={r.bridge}><VoiceSettings /></AppStateProvider>);
    const select = await screen.findByLabelText('Voice for English');
    fireEvent.change(select, { target: { value: 'windows:Microsoft Zira Desktop' } });
    expect(r.saved.at(-1)?.voice).toEqual({ voice: { ar: null, en: 'windows:Microsoft Zira Desktop' }, rate: 1 });
    fireEvent.change(screen.getByLabelText('Speaking rate'), { target: { value: '1.5' } });
    expect(r.saved.at(-1)?.voice?.rate).toBe(1.5);
    fireEvent.click(screen.getByRole('button', { name: 'Test English voice' }));
    await waitFor(() => expect(r.voiceRequests).toContainEqual({ op: 'speak', text: 'This is NAS Agent Pro. Speech output is working.', voice: 'Microsoft Zira Desktop', rate: 1.5 }));
    expect(await screen.findByText('Spoken with Microsoft Zira Desktop.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Test listening in English' }));
    await waitFor(() => expect(r.voiceRequests).toContainEqual({ op: 'listen', lang: 'en' }));
    r.emit({ type: 'final', text: 'tasks all', command: '/tasks all', confidence: 0.81 });
    r.emit({ type: 'end', reason: 'done' });
    expect(screen.getByText('Heard "tasks all", which becomes /tasks all. Nothing was run.')).toBeInTheDocument();
    expect(r.apiRequests).toEqual([]);
  });

  it('reports a helper that cannot start', async () => {
    const r = rig(DEFAULT_SETTINGS, { available: false, detail: 'The Windows speech helper stopped: Add-Type failed', voices: [], recognizers: [] });
    render(<AppStateProvider bridge={r.bridge}><VoiceSettings /></AppStateProvider>);
    expect(await screen.findByText('Not available: The Windows speech helper stopped: Add-Type failed')).toBeInTheDocument();
    expect(screen.getByText('English: no speech recognizer is installed.')).toBeInTheDocument();
  });
});
