import gsap from 'gsap';
import { CustomEase } from 'gsap/CustomEase';
import type { Enter, Loop } from '../state/mascot-state';

gsap.registerPlugin(CustomEase);

// The sequences below reproduce the NASai CSS keyframes (H:\Projects\NASai\src\styles.css) value for value: same transforms, same durations,
// same easing curves. They only move the unmodified image; nothing is redrawn. "ease-in-out" is CSS cubic-bezier(.42,0,.58,1).
const EASE_IN_OUT = CustomEase.create('nasEaseInOut', '.42,0,.58,1');
const EASE_ARRIVE = CustomEase.create('nasArrive', '.2,.8,.2,1');
const EASE_CELEBRATE = CustomEase.create('nasCelebrate', '.2,.9,.2,1');

export const reducedMotion = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Looping drift: keyframes 0%/100% -> from, 50% -> to, so each half of the cycle is one eased leg (a yoyo). */
const LOOPS: Record<Exclude<Loop, 'none'>, { half: number; from: gsap.TweenVars; to: gsap.TweenVars }> = {
  float: { half: 2.5, from: { y: 2, rotation: -0.6, scale: 1 }, to: { y: -7, rotation: 0.6, scale: 1 } },
  breathe: { half: 0.85, from: { scale: 0.985, y: 2, rotation: 0 }, to: { scale: 1.02, y: -2, rotation: 0 } },
  working: { half: 0.6, from: { y: 1, rotation: -0.5, scale: 1 }, to: { y: -3, rotation: 0.5, scale: 1 } },
};

/**
 * Plays the entrance (if any) and then the loop on one element. Returns a function that stops everything.
 * With reduced motion the character is shown still, as in the original app.
 */
export function playMascot(element: HTMLElement, enter: Enter, loop: Loop): () => void {
  gsap.killTweensOf(element);
  gsap.set(element, { clearProps: 'all' });
  if (reducedMotion()) return () => undefined;

  const timeline = gsap.timeline();
  if (enter === 'arrive') {
    timeline.fromTo(element, { opacity: 0, scale: 0.88, y: 8, rotation: 0 }, { opacity: 1, scale: 1, y: 0, duration: 0.38, ease: EASE_ARRIVE });
  } else if (enter === 'celebrate') {
    timeline.fromTo(element, { opacity: 0, scale: 0.86, rotation: -3 }, { opacity: 1, scale: 1.07, rotation: 1, duration: 0.348, ease: EASE_CELEBRATE })
      .to(element, { scale: 1, rotation: 0, duration: 0.232, ease: EASE_CELEBRATE });
  }
  if (loop !== 'none') {
    const spec = LOOPS[loop];
    timeline.fromTo(element, { ...spec.from, opacity: 1 }, { ...spec.to, duration: spec.half, ease: EASE_IN_OUT, repeat: -1, yoyo: true });
  }
  return () => { timeline.kill(); };
}
