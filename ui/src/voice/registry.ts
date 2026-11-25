import type { ProviderCapabilities, RecognizerInfo, VoiceInfo, VoiceLang, VoiceProvider } from '../../shared/voice';

// Chooses a provider per language. Rules: only providers that keep audio on this PC take part; the owner's chosen voice wins when it is
// still installed; otherwise the first provider (in registration order) with a voice of the language, preferring ar-SA and en-US. A
// voice of another language is never used, so a missing Arabic voice means silence, not English read aloud.

export interface ProviderSnapshot { provider: VoiceProvider; caps: ProviderCapabilities }

const PREFERRED: Record<VoiceLang, string> = { ar: 'ar-sa', en: 'en-us' };

export class VoiceRegistry {
  private readonly usable: ProviderSnapshot[];

  constructor(readonly snapshots: ProviderSnapshot[]) {
    this.usable = snapshots.filter((entry) => entry.provider.privacy.onDevice && !entry.provider.privacy.sendsAudio && !entry.provider.privacy.storesAudio);
  }

  /** Every voice of a language, provider by provider. */
  voices(lang: VoiceLang): VoiceInfo[] {
    return this.usable.flatMap((entry) => (entry.provider.speak ? entry.caps.voices.filter((voice) => voice.lang === lang) : []));
  }

  pickVoice(lang: VoiceLang, preferredId?: string | null): { provider: VoiceProvider; voice: VoiceInfo } | undefined {
    const candidates = this.voices(lang);
    const voice = candidates.find((entry) => entry.id === preferredId)
      ?? candidates.find((entry) => entry.culture.toLowerCase() === PREFERRED[lang])
      ?? candidates[0];
    const provider = voice && this.usable.find((entry) => entry.provider.id === voice.provider)?.provider;
    return voice && provider ? { provider, voice } : undefined;
  }

  pickRecognizer(lang: VoiceLang): { provider: VoiceProvider; recognizer: RecognizerInfo } | undefined {
    for (const entry of this.usable) {
      if (!entry.provider.startListening) continue;
      const matches = entry.caps.recognizers.filter((recognizer) => recognizer.lang === lang);
      const recognizer = matches.find((item) => item.culture.toLowerCase() === PREFERRED[lang]) ?? matches[0];
      if (recognizer) return { provider: entry.provider, recognizer };
    }
    return undefined;
  }

  /** What works for a language on this PC. */
  summary(lang: VoiceLang): { speak: boolean; listen: boolean } {
    return { speak: this.pickVoice(lang) !== undefined, listen: this.pickRecognizer(lang) !== undefined };
  }
}
