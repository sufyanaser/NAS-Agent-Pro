import gsap from 'gsap';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { reducedMotion } from './mascot';

/** Page change: content enters from the inline-end edge (right in English, left in Arabic) so the direction matches reading order. */
export function useRouteTransition(target: RefObject<HTMLElement | null>, routeId: string, rtl: boolean): void {
  useLayoutEffect(() => {
    const element = target.current;
    if (!element || reducedMotion()) return;
    const tween = gsap.fromTo(element, { opacity: 0, x: rtl ? -16 : 16 }, { opacity: 1, x: 0, duration: 0.28, ease: 'power2.out', clearProps: 'opacity,transform' });
    return () => { tween.kill(); gsap.set(element, { clearProps: 'opacity,transform' }); };
  }, [target, routeId, rtl]);
}

/** The accent bar slides between navigation items instead of jumping, so the eye follows where the app went. */
export function useNavIndicator(container: RefObject<HTMLElement | null>, indicator: RefObject<HTMLElement | null>, routeId: string, lang: string): void {
  const placed = useRef(false);
  useLayoutEffect(() => {
    const root = container.current;
    const bar = indicator.current;
    const active = root?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!root || !bar || !active) return;
    const first = !placed.current;
    const vars = { y: active.offsetTop + 8, height: active.offsetHeight - 16 };
    if (first || reducedMotion()) { gsap.set(bar, vars); placed.current = true; return; }
    const tween = gsap.to(bar, { ...vars, duration: 0.3, ease: 'power3.out' });
    return () => { tween.kill(); };
  }, [container, indicator, routeId, lang]);
}

/** A ring that expands from the status dot each time the daemon says something. */
export function usePulse(ring: RefObject<HTMLElement | null>, trigger: string | undefined): void {
  useEffect(() => {
    const element = ring.current;
    if (!element || !trigger || reducedMotion()) return;
    const tween = gsap.fromTo(element, { scale: 1, opacity: 0.7 }, { scale: 2.6, opacity: 0, duration: 0.9, ease: 'power2.out' });
    return () => { tween.kill(); };
  }, [ring, trigger]);
}

/** Cards rise in one after another the first time a page appears. */
export function useStagger(container: RefObject<HTMLElement | null>, selector: string, routeId: string): void {
  useLayoutEffect(() => {
    const root = container.current;
    if (!root || reducedMotion()) return;
    const items = root.querySelectorAll(selector);
    if (items.length === 0) return;
    const tween = gsap.fromTo(items, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.34, ease: 'power2.out', stagger: 0.05, clearProps: 'opacity,transform' });
    return () => { tween.kill(); gsap.set(items, { clearProps: 'opacity,transform' }); };
  }, [container, selector, routeId]);
}
