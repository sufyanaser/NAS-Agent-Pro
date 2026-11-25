// @vitest-environment node
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { VoiceEvent } from '../../shared/voice';
import { MIN_CONFIDENCE, SESSION_LIMIT_MS, VoiceService, type HelperLike, type VoiceOwner } from '../../electron/voice-service';

const INVENTORY = { voices: [{ name: 'Microsoft Zira Desktop', culture: 'en-US' }], recognizers: [{ name: 'Microsoft Speech Recognizer 8.0 for Windows (English - US)', culture: 'en-US' }] };

class FakeHelper extends EventEmitter implements HelperLike {
  calls: { op: string; payload: Record<string, unknown> }[] = [];
  next = 100;
  listenReply: { ok: true } | { ok: false; error: string } = { ok: true };
  stopped = false;
  async call(op: 'hello' | 'speak' | 'stop-speaking' | 'listen' | 'stop-listening', payload: Record<string, unknown> = {}, _timeout?: number, onId?: (id: number) => void) {
    const id = this.next++;
    onId?.(id);
    this.calls.push({ op, payload });
    if (op === 'hello') return { ok: true as const, value: INVENTORY, id };
    if (op === 'listen') return this.listenReply.ok ? { ok: true as const, value: null, id } : { ok: false as const, error: this.listenReply.error, id };
    return { ok: true as const, value: null, id };
  }
  stop(): void { this.stopped = true; }
}

function owner(id: number): VoiceOwner & { got: VoiceEvent[]; dead: boolean } {
  const o = { id, got: [] as VoiceEvent[], dead: false, send(event: VoiceEvent) { o.got.push(event); }, alive: () => !o.dead };
  return o;
}

function rig() {
  const helper = new FakeHelper();
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const opened: string[] = [];
  const service = new VoiceService({
    helper, openSettings: async (page) => { opened.push(page); },
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { (t as { cleared: boolean }).cleared = true; },
  });
  return { helper, service, timers, opened };
}

const sessionId = (helper: FakeHelper): number => 100 + helper.calls.findIndex((call) => call.op === 'listen');

describe('VoiceService', () => {
  it('reports the inventory once and caches it', async () => {
    const { helper, service } = rig();
    expect(await service.handle({ op: 'status' }, owner(1))).toEqual({ ok: true, value: { available: true, ...INVENTORY } });
    await service.handle({ op: 'status' }, owner(1));
    expect(helper.calls.filter((call) => call.op === 'hello')).toHaveLength(1);
  });

  it('says plainly when there is no helper at all', async () => {
    const service = new VoiceService({ helper: null, unavailable: 'Windows speech exists only on Windows.', openSettings: async () => undefined });
    expect(await service.handle({ op: 'status' }, owner(1))).toEqual({ ok: true, value: { available: false, detail: 'Windows speech exists only on Windows.', voices: [], recognizers: [] } });
    expect(await service.handle({ op: 'listen', lang: 'en' }, owner(1))).toEqual({ ok: false, error: 'unavailable' });
  });

  it('refuses Arabic listening when Windows has no Arabic recognizer, without opening the microphone', async () => {
    const { helper, service } = rig();
    expect(await service.handle({ op: 'listen', lang: 'ar' }, owner(1))).toEqual({ ok: false, error: 'unavailable' });
    expect(helper.calls.some((call) => call.op === 'listen')).toBe(false);
  });

  it('listens in English with the fixed command phrases and sends events only to the window that listens', async () => {
    const { helper, service, timers } = rig();
    const a = owner(1); const b = owner(2);
    expect(await service.handle({ op: 'listen', lang: 'en' }, a)).toEqual({ ok: true, value: { culture: 'en-US' } });
    const listen = helper.calls.find((call) => call.op === 'listen');
    expect(listen?.payload.culture).toBe('en-US');
    expect(listen?.payload.phrases).toContain('open settings');
    expect(timers[0]?.ms).toBe(SESSION_LIMIT_MS);
    expect(await service.handle({ op: 'listen', lang: 'en' }, b)).toEqual({ ok: false, error: 'busy' });
    const session = sessionId(helper);
    helper.emit('partial', { type: 'partial', session: 999, text: 'stale' }); // another session's leftovers are ignored
    helper.emit('partial', { type: 'partial', session, text: 'open' });
    helper.emit('final', { type: 'final', session, text: 'open settings', confidence: 0.87 });
    helper.emit('end', { type: 'end', session, reason: 'done' });
    expect(a.got).toEqual([{ type: 'partial', text: 'open' }, { type: 'final', text: 'open settings', command: '/open settings', confidence: 0.87 }, { type: 'end', reason: 'done' }]);
    expect(b.got).toEqual([]);
    expect(timers[0]?.cleared).toBe(true);
    expect(service.listeningOwner).toBeUndefined();
  });

  it('does not turn a low-confidence guess into a command', async () => {
    const { helper, service } = rig();
    const a = owner(1);
    await service.handle({ op: 'listen', lang: 'en' }, a);
    helper.emit('final', { type: 'final', session: sessionId(helper), text: 'halt', confidence: MIN_CONFIDENCE - 0.1 });
    expect(a.got).toEqual([{ type: 'final', text: 'halt', command: null, confidence: MIN_CONFIDENCE - 0.1 }]);
  });

  it('lets only the listening window stop it; a closed window and the time limit stop it too', async () => {
    const { helper, service, timers } = rig();
    const a = owner(1); const b = owner(2);
    await service.handle({ op: 'listen', lang: 'en' }, a);
    await service.handle({ op: 'stop-listening' }, b);
    expect(helper.calls.filter((call) => call.op === 'stop-listening')).toHaveLength(0);
    service.ownerGone(1);
    expect(helper.calls.filter((call) => call.op === 'stop-listening')).toHaveLength(1);
    expect(a.got.at(-1)).toEqual({ type: 'end', reason: 'stopped' });
    expect(service.listeningOwner).toBeUndefined();

    await service.handle({ op: 'listen', lang: 'en' }, b);
    timers.at(-1)?.fn();
    expect(b.got.at(-1)).toEqual({ type: 'end', reason: 'timeout' });
    expect(service.listeningOwner).toBeUndefined();
  });

  it('reports a missing microphone and frees the session', async () => {
    const { helper, service } = rig();
    helper.listenReply = { ok: false, error: 'no-microphone: The default audio device could not be opened.' };
    expect(await service.handle({ op: 'listen', lang: 'en' }, owner(1))).toEqual({ ok: false, error: 'no-microphone' });
    expect(service.listeningOwner).toBeUndefined();
  });

  it('ends a session when the helper process exits', async () => {
    const { helper, service } = rig();
    const a = owner(1);
    await service.handle({ op: 'listen', lang: 'en' }, a);
    helper.emit('exit', 'crash');
    expect(a.got.at(-1)).toEqual({ type: 'end', reason: 'error', detail: 'The Windows speech helper stopped.' });
  });

  it('speaks only with an installed voice and converts the rate to SAPI', async () => {
    const { helper, service } = rig();
    expect(await service.handle({ op: 'speak', text: 'Hi', voice: 'Microsoft Hoda', rate: 1 }, owner(1))).toEqual({ ok: false, error: 'That voice is not installed.' });
    expect(await service.handle({ op: 'speak', text: 'Hi', voice: 'Microsoft Zira Desktop', rate: 2 }, owner(1))).toEqual({ ok: true, value: null });
    expect(helper.calls.find((call) => call.op === 'speak')?.payload).toEqual({ text: 'Hi', voice: 'Microsoft Zira Desktop', rate: 6 });
  });

  it('opens only the fixed Windows settings pages', async () => {
    const { service, opened } = rig();
    await service.handle({ op: 'open-settings', page: 'speech' }, owner(1));
    await service.handle({ op: 'open-settings', page: 'language' }, owner(1));
    expect(opened).toEqual(['speech', 'language']);
  });

  it('never gives a renderer the microphone, because the Windows helper records in its own process', async () => {
    const { service } = rig();
    await service.handle({ op: 'listen', lang: 'en' }, owner(1));
    expect(service.permitMicrophone(1, 'media', ['audio'])).toBe(false);
    expect(service.permitMicrophone(null, 'media', ['audio'])).toBe(false);
    expect(service.permitMicrophone(1, 'geolocation', undefined)).toBe(false);
  });

  it('stops the helper on dispose', () => {
    const { helper, service } = rig();
    service.dispose();
    expect(helper.stopped).toBe(true);
  });
});
