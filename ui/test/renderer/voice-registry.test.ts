import { describe, expect, it } from 'vitest';
import type { ProviderCapabilities, VoiceProvider } from '../../shared/voice';
import { browserProvider, browserVoices } from '../../src/voice/browser-provider';
import { VoiceRegistry } from '../../src/voice/registry';
import { windowsCapabilities } from '../../src/voice/windows-provider';

const local = { onDevice: true, sendsAudio: false, storesAudio: false };
const provider = (id: string, privacy = local, listen = true): VoiceProvider => ({
  id, privacy, capabilities: async () => ({ voices: [], recognizers: [] }), speak: async () => true, ...(listen ? { startListening: async () => undefined } : {}),
});
const voice = (providerId: string, name: string, culture: string) => ({ id: `${providerId}:${name}`, provider: providerId, name, culture, lang: culture.startsWith('ar') ? 'ar' as const : 'en' as const });

// What this PC has (2026-11-25): English voices in both providers, an English SAPI recognizer, nothing Arabic.
const THIS_PC: ProviderCapabilities[] = [
  { voices: [voice('browser', 'Microsoft David - English (United States)', 'en-US'), voice('browser', 'Microsoft Zira - English (United States)', 'en-US'), voice('browser', 'Microsoft Mark - English (United States)', 'en-US')], recognizers: [] },
  windowsCapabilities({ available: true, voices: [{ name: 'Microsoft David Desktop', culture: 'en-US' }, { name: 'Microsoft Zira Desktop', culture: 'en-US' }], recognizers: [{ name: 'Microsoft Speech Recognizer 8.0 for Windows (English - US)', culture: 'en-US' }] }),
];

describe('VoiceRegistry', () => {
  const registry = new VoiceRegistry([{ provider: provider('browser', local, false), caps: THIS_PC[0]! }, { provider: provider('windows'), caps: THIS_PC[1]! }]);

  it('on this PC: English speech both ways, Arabic neither way', () => {
    expect(registry.summary('en')).toEqual({ speak: true, listen: true });
    expect(registry.summary('ar')).toEqual({ speak: false, listen: false });
    expect(registry.voices('en')).toHaveLength(5);
    expect(registry.pickVoice('ar')).toBeUndefined();
    expect(registry.pickRecognizer('ar')).toBeUndefined();
    expect(registry.pickRecognizer('en')?.provider.id).toBe('windows');
  });

  it('uses the owner\'s chosen voice when installed, otherwise the first provider, and never a voice of another language', () => {
    expect(registry.pickVoice('en')?.voice.id).toBe('browser:Microsoft David - English (United States)');
    expect(registry.pickVoice('en', 'windows:Microsoft Zira Desktop')?.voice.id).toBe('windows:Microsoft Zira Desktop');
    expect(registry.pickVoice('en', 'windows:Microsoft Zira Desktop')?.provider.id).toBe('windows');
    expect(registry.pickVoice('en', 'windows:Uninstalled voice')?.voice.provider).toBe('browser');
    expect(registry.pickVoice('ar', 'browser:Microsoft Zira - English (United States)')).toBeUndefined();
  });

  it('prefers ar-SA and en-US within a language, and picks up an Arabic voice once Windows has one', () => {
    const withArabic = new VoiceRegistry([{ provider: provider('browser', local, false), caps: { voices: [voice('browser', 'Hoda', 'ar-EG'), voice('browser', 'Naayf', 'ar-SA'), voice('browser', 'Hazel', 'en-GB')], recognizers: [] } }]);
    expect(withArabic.pickVoice('ar')?.voice.name).toBe('Naayf');
    expect(withArabic.pickVoice('en')?.voice.name).toBe('Hazel');
    expect(withArabic.summary('ar')).toEqual({ speak: true, listen: false });
  });

  it('leaves out any provider that is not on-device', () => {
    const online = new VoiceRegistry([{ provider: provider('cloud', { onDevice: false, sendsAudio: true, storesAudio: false }), caps: { voices: [voice('cloud', 'Cloud Arabic', 'ar-SA')], recognizers: [{ provider: 'cloud', name: 'c', culture: 'ar-SA', lang: 'ar' }] } }]);
    expect(online.summary('ar')).toEqual({ speak: false, listen: false });
  });
});

describe('providers', () => {
  const sv = (name: string, lang: string, localService = true): SpeechSynthesisVoice => ({ name, lang, localService, default: false, voiceURI: name }) as SpeechSynthesisVoice;

  it('browser: offers only local voices of Arabic and English, and speaks with the chosen one at the chosen rate', async () => {
    const said: { text: string; voice: string; rate: number }[] = [];
    const synth = { getVoices: () => [sv('Zira', 'en-US'), sv('Google UK', 'en-GB', false), sv('Hortense', 'fr-FR'), sv('Naayf', 'ar-SA')], cancel: () => undefined,
      speak: (u: SpeechSynthesisUtterance) => { said.push({ text: (u as unknown as { text: string }).text, voice: u.voice?.name ?? '', rate: u.rate }); } };
    class Utterance { voice: SpeechSynthesisVoice | null = null; lang = ''; rate = 1; constructor(public text: string) {} }
    expect(browserVoices(synth).map((v) => v.id)).toEqual(['browser:Zira', 'browser:Naayf']);
    const p = browserProvider(() => synth, () => Utterance as never);
    expect((await p.capabilities()).voices).toHaveLength(2);
    expect(await p.speak!('Hi', { lang: 'en', voiceId: 'browser:Zira', rate: 1.5 })).toBe(true);
    expect(await p.speak!('Hi', { lang: 'en', voiceId: 'browser:Google UK', rate: 1 })).toBe(false);
    expect(await p.speak!('Hi', { lang: 'en', voiceId: 'windows:Zira', rate: 1 })).toBe(false);
    expect(said).toEqual([{ text: 'Hi', voice: 'Zira', rate: 1.5 }]);
    expect(p.startListening).toBeUndefined(); // Chromium recognition is online-only, so it is not offered
  });

  it('windows: maps the helper inventory and reports why it is unavailable', () => {
    expect(windowsCapabilities({ available: false, detail: 'No helper', voices: [], recognizers: [] })).toEqual({ voices: [], recognizers: [], unavailable: 'No helper' });
    const caps = windowsCapabilities({ available: true, voices: [{ name: 'X', culture: 'de-DE' }, { name: 'Zira', culture: 'en-US' }], recognizers: [{ name: 'R', culture: 'en-US' }] });
    expect(caps.voices).toEqual([{ id: 'windows:Zira', provider: 'windows', name: 'Zira', culture: 'en-US', lang: 'en' }]);
    expect(caps.recognizers).toEqual([{ provider: 'windows', name: 'R', culture: 'en-US', lang: 'en' }]);
  });
});
