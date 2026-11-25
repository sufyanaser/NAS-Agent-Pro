import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SPOKEN, pickVoice, shouldAnnounceApprovals, speak, useAnnouncements, useApprovalAnnouncement } from '../../src/companion/speech';
import type { MessageKey } from '../../src/i18n';
import { translate } from '../../src/i18n';
import type { MascotView } from '../../src/state/mascot-state';

const voice = (lang: string, name = lang): SpeechSynthesisVoice => ({ lang, name, default: false, localService: true, voiceURI: name }) as SpeechSynthesisVoice;

function fakeSynth(voices: SpeechSynthesisVoice[]) {
  const spoken: { text: string; voice: string; lang: string }[] = []; let cancelled = 0;
  return {
    spoken, get cancelled() { return cancelled; },
    getVoices: () => voices, cancel: () => { cancelled += 1; }, speak: (u: SpeechSynthesisUtterance) => { spoken.push({ text: (u as unknown as { text: string }).text, voice: u.voice?.name ?? '', lang: u.lang }); },
  };
}
class FakeUtterance { voice: SpeechSynthesisVoice | null = null; lang = ''; constructor(public text: string) {} }

describe('voices', () => {
  const voices = [voice('en-GB', 'Hazel'), voice('en-US', 'Zira'), voice('ar-SA', 'Naayf'), voice('fr-FR', 'Hortense')];

  it('picks the exact language first, then the family, and never a voice of another language', () => {
    expect(pickVoice(voices, 'en')?.name).toBe('Zira');
    expect(pickVoice(voices, 'ar')?.name).toBe('Naayf');
    expect(pickVoice([voice('en-GB', 'Hazel')], 'en')?.name).toBe('Hazel');
    expect(pickVoice([voice('fr-FR'), voice('en-US')], 'ar')).toBeUndefined();
  });

  it('speaks in the matching voice, replaces what was being said, and stays silent without a voice', () => {
    const synth = fakeSynth(voices);
    expect(speak('Task finished', 'en', synth, FakeUtterance as never)).toBe(true);
    expect(speak('انتهت المهمة', 'ar', synth, FakeUtterance as never)).toBe(true);
    expect(synth.spoken).toEqual([{ text: 'Task finished', voice: 'Zira', lang: 'en-US' }, { text: 'انتهت المهمة', voice: 'Naayf', lang: 'ar-SA' }]);
    expect(synth.cancelled).toBe(2);
    expect(speak('x', 'ar', fakeSynth([voice('en-US')]), FakeUtterance as never)).toBe(false);
    expect(speak('   ', 'en', synth, FakeUtterance as never)).toBe(false);
    expect(speak('x', 'en', undefined, FakeUtterance as never)).toBe(false);
  });
});

describe('useAnnouncements', () => {
  const view = (heading: MessageKey, text: MessageKey = 'hero.idleText'): MascotView => ({ pose: 'mascot', enter: 'none', loop: 'float', heading, text, tone: 'ok' });
  const t = (key: MessageKey): string => translate('en', key);

  function run(enabled: boolean) {
    const synth = fakeSynth([voice('en-US', 'Zira')]);
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth });
    (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = FakeUtterance;
    const hook = renderHook((props: { view: MascotView }) => useAnnouncements(props.view, enabled, 'en', t), { initialProps: { view: view('hero.idle') } });
    return { synth, hook };
  }

  it('speaks only important changes, only after the first display, and only when switched on', () => {
    const { synth, hook } = run(true);
    hook.rerender({ view: view('hero.working') });
    hook.rerender({ view: view('hero.queued') });
    expect(synth.spoken).toHaveLength(0); // routine work is silent
    hook.rerender({ view: view('hero.success', 'hero.successText') });
    expect(synth.spoken.map((entry) => entry.text)).toEqual(['Task finished. The last task succeeded.']);
    hook.rerender({ view: view('hero.success', 'hero.successText') });
    expect(synth.spoken).toHaveLength(1); // no repeat for the same state
    hook.rerender({ view: view('hero.failed', 'hero.failedText') });
    expect(synth.spoken).toHaveLength(2);
  });

  it('is silent when switched off, and the spoken set is the six important states', () => {
    const { synth, hook } = run(false);
    hook.rerender({ view: view('hero.failed', 'hero.failedText') });
    expect(synth.spoken).toHaveLength(0);
    expect([...SPOKEN].sort()).toEqual(['hero.failed', 'hero.halted', 'hero.offline', 'hero.recovered', 'hero.relayDown', 'hero.success']);
  });

  it('does not speak what is already showing when the window first appears', () => {
    const synth = fakeSynth([voice('en-US', 'Zira')]);
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth });
    (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = FakeUtterance;
    renderHook(() => useAnnouncements(view('hero.failed', 'hero.failedText'), true, 'en', t));
    expect(synth.spoken).toHaveLength(0);
  });
});

describe('approval waiting announcement', () => {
  it('speaks only on a real increase of the waiting count', () => {
    expect(shouldAnnounceApprovals(undefined, 1)).toBe(false); // first display
    expect(shouldAnnounceApprovals(0, 1)).toBe(true);
    expect(shouldAnnounceApprovals(1, 2)).toBe(true);
    expect(shouldAnnounceApprovals(2, 2)).toBe(false);
    expect(shouldAnnounceApprovals(2, 1)).toBe(false);
    expect(shouldAnnounceApprovals(null, 1)).toBe(false); // not known before
    expect(shouldAnnounceApprovals(1, null)).toBe(false);
  });

  it('a missed poll in between is not an increase, and nothing is said with spoken status off', () => {
    const said: string[] = [];
    const say = (text: string): void => { said.push(text); };
    const text = (n: number): string => `waiting ${n}`;
    const hook = renderHook(({ count, on }: { count: number | null; on: boolean }) => useApprovalAnnouncement(count, on, 'en', text, say), { initialProps: { count: 0 as number | null, on: true } });
    hook.rerender({ count: 1, on: true });
    expect(said).toEqual(['waiting 1']);
    hook.rerender({ count: null, on: true });
    hook.rerender({ count: 1, on: true });
    expect(said).toEqual(['waiting 1']);
    hook.rerender({ count: 3, on: false });
    expect(said).toEqual(['waiting 1']);
  });
});
