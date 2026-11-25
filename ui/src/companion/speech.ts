import { useEffect, useRef } from 'react';
import type { Lang, MessageKey } from '../i18n';
import type { MascotView } from '../state/mascot-state';

// Spoken status uses the voices Windows already has. There is one speech path: the voice registry in src/voice chooses the provider,
// the voice and the rate (the companion passes its say function in); speak() below is only the fallback of the browser engine's
// speechSynthesis. Nothing is sent anywhere and no engine is added. What is installed is reported by the voice registry (Settings, Voice).

type Synth = Pick<SpeechSynthesis, 'getVoices' | 'speak' | 'cancel'>;
type UtteranceCtor = new (text: string) => SpeechSynthesisUtterance;

const synthOf = (): Synth | undefined => (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : undefined);

/** The voice for a language: an exact language match first, then the same language family. Never a voice of another language. */
export function pickVoice(voices: SpeechSynthesisVoice[], lang: Lang): SpeechSynthesisVoice | undefined {
  const wanted = lang === 'ar' ? 'ar' : 'en';
  return voices.find((voice) => voice.lang.toLowerCase() === (lang === 'ar' ? 'ar-sa' : 'en-us')) ?? voices.find((voice) => voice.lang.toLowerCase().startsWith(wanted));
}

/** Says the text in the language's voice. Returns false (and says nothing) when no voice of that language is installed. */
export function speak(text: string, lang: Lang, synth: Synth | undefined = synthOf(), Utterance: UtteranceCtor | undefined = typeof SpeechSynthesisUtterance === 'undefined' ? undefined : SpeechSynthesisUtterance): boolean {
  if (!synth || !Utterance || !text.trim()) return false;
  const voice = pickVoice(synth.getVoices(), lang);
  if (!voice) return false;
  const utterance = new Utterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  synth.cancel();
  synth.speak(utterance);
  return true;
}

/** Only these changes are worth interrupting someone for; routine work (idle, queued, running) stays silent. */
export const SPOKEN: ReadonlySet<MessageKey> = new Set<MessageKey>(['hero.success', 'hero.failed', 'hero.halted', 'hero.relayDown', 'hero.offline', 'hero.recovered']);

/** Speaks the character's status when it changes to one of the important ones. Never on first display, never when switched off. */
export function useAnnouncements(view: MascotView, enabled: boolean, lang: Lang, t: (key: MessageKey) => string, say: (text: string, lang: Lang) => unknown = speak): void {
  const previous = useRef<MessageKey | undefined>(undefined);
  useEffect(() => {
    const before = previous.current;
    previous.current = view.heading;
    if (!enabled || before === undefined || before === view.heading || !SPOKEN.has(view.heading)) return;
    say(`${t(view.heading)}. ${t(view.text)}`, lang);
  }, [view.heading, view.text, enabled, lang, t, say]);
}

/**
 * Says "an approval is waiting" when the number of desktop requests waiting for the owner really goes up: never on first display,
 * never when it goes down or stays, never when it is not known, never when spoken status is off.
 */
export function shouldAnnounceApprovals(before: number | null | undefined, now: number | null): boolean {
  return before !== undefined && before !== null && now !== null && now > before;
}

export function useApprovalAnnouncement(count: number | null, enabled: boolean, lang: Lang, text: (n: number) => string, say: (text: string, lang: Lang) => unknown = speak): void {
  const previous = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    const before = previous.current;
    // Unknown (null) does not reset what was known: a missed poll followed by the same count is not an increase.
    if (count !== null || before === undefined) previous.current = count;
    if (enabled && shouldAnnounceApprovals(before, count) && count !== null) say(text(count), lang);
  }, [count, enabled, lang, text, say]);
}
