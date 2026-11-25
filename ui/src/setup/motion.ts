import gsap from 'gsap';
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { reducedMotion } from '../motion/mascot';

/**
 * Moving to another wizard step: forward enters from the inline-end edge, back from the inline-start edge, so in Arabic (right to left)
 * the next step comes from the left. Returns the tween, or null with reduced motion (the step simply appears).
 */
export function playStepTransition(element: HTMLElement, forward: boolean, rtl: boolean): gsap.core.Tween | null {
  if (reducedMotion()) return null;
  const fromEnd = forward !== rtl; // LTR forward and RTL back come from the right
  return gsap.fromTo(element, { opacity: 0, x: fromEnd ? 28 : -28 }, { opacity: 1, x: 0, duration: 0.32, ease: 'power2.out', clearProps: 'opacity,transform' });
}

export function useStepTransition(target: RefObject<HTMLElement | null>, step: number, rtl: boolean): void {
  const previousRef = useRef(step);
  useLayoutEffect(() => {
    const element = target.current;
    const from = previousRef.current;
    previousRef.current = step;
    if (!element || from === step) return;
    const tween = playStepTransition(element, step > from, rtl);
    return () => { tween?.kill(); gsap.set(element, { clearProps: 'opacity,transform' }); };
  }, [target, step, rtl]);
}
