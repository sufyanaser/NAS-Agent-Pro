import type { NotifyTone } from '../../shared/contracts';

/**
 * The approval tones, made with the Web Audio API so no audio file ships and nothing is downloaded. Both are short and quiet on purpose:
 * a tone that startles gets switched off, and then a request waits unseen.
 *
 *   tik  a dry click: a 2.4 kHz sine burst with a faint octave above it, about 45 ms.
 *   tin  a soft bell: E6 with two fading partials, about 380 ms.
 *
 * Each partial rises in 3 ms (no click from a hard start), decays exponentially, and goes through a low-pass filter that takes the edge off.
 */

export interface ToneStep { frequency: number; gain: number; decay: number }
export const TONES: Record<NotifyTone, readonly ToneStep[]> = {
  tik: [{ frequency: 2_400, gain: 1, decay: 0.045 }, { frequency: 4_800, gain: 0.22, decay: 0.025 }],
  tin: [{ frequency: 1_319, gain: 1, decay: 0.38 }, { frequency: 2_637, gain: 0.34, decay: 0.22 }, { frequency: 3_951, gain: 0.11, decay: 0.12 }],
  // chime: two rising notes (G6, C7), a little longer than tin, for owners who want a clearer call than the click.
  chime: [{ frequency: 1_568, gain: 1, decay: 0.3 }, { frequency: 2_093, gain: 0.6, decay: 0.42 }, { frequency: 3_136, gain: 0.12, decay: 0.2 }],
};

/** The loudest the tone gets (volume 1). Kept low: the owner set the volume of his speakers for music and calls. */
export const MAX_GAIN = 0.3;

/** The volume slider is linear to the eye and not to the ear; this curve keeps the low half of the slider usable. */
export const gainFor = (volume: number): number => (Number.isFinite(volume) ? Math.pow(Math.min(1, Math.max(0, volume)), 1.5) * MAX_GAIN : 0);

type AudioContextLike = Pick<AudioContext, 'currentTime' | 'destination' | 'createGain' | 'createOscillator' | 'createBiquadFilter' | 'state' | 'resume'>;
let shared: AudioContextLike | undefined;

function context(): AudioContextLike | null {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    shared ??= new Ctor();
    if (shared.state === 'suspended') void shared.resume();
    return shared;
  } catch { return null; }
}

/** Plays a tone. False when there is no audio output or the volume is 0; it never throws, because a failed sound must not hide the request. */
export function playTone(tone: NotifyTone, volume: number, ctx: AudioContextLike | null = context()): boolean {
  const peak = gainFor(volume);
  if (!ctx || peak <= 0) return false;
  try {
    const start = ctx.currentTime + 0.01;
    const master = ctx.createGain();
    master.gain.value = peak;
    const soften = ctx.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = 6_500;
    master.connect(soften);
    soften.connect(ctx.destination);
    for (const step of TONES[tone]) {
      const oscillator = ctx.createOscillator();
      const envelope = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = step.frequency;
      envelope.gain.setValueAtTime(0.0001, start);
      envelope.gain.linearRampToValueAtTime(step.gain, start + 0.003);
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + step.decay);
      oscillator.connect(envelope);
      envelope.connect(master);
      oscillator.start(start);
      oscillator.stop(start + step.decay + 0.05);
    }
    return true;
  } catch { return false; }
}
