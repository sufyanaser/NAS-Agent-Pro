import { useEffect, useRef, useState, type RefObject } from 'react';

/** False while the window is hidden (minimised, behind the tray): polls pause then and pick up again when it is shown. */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const update = (): void => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}

/**
 * A refetch key that changes every `ms` while enabled and the window is visible. The daemon has no event for desktop state, so the
 * views that show it poll; a hidden window does not, and it asks once more as soon as it is shown again.
 */
export function useTicker(ms: number, enabled: boolean): number {
  const visible = usePageVisible();
  const [tick, setTick] = useState(0);
  const wasHidden = useRef(false);
  useEffect(() => {
    if (!enabled || !visible) { wasHidden.current = true; return; }
    if (wasHidden.current) { wasHidden.current = false; setTick((value) => value + 1); }
    const timer = setInterval(() => setTick((value) => value + 1), ms);
    return () => clearInterval(timer);
  }, [ms, enabled, visible]);
  return tick;
}

/**
 * When the selection changes, the detail heading takes the focus (a screen reader says which detail is now shown) and, when the detail
 * is out of sight (the list and the detail are stacked in a narrow window), it is scrolled into view. Nothing happens on first display.
 */
export function useDetailFocus(heading: RefObject<HTMLElement | null>, selected: string | null): void {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const element = heading.current;
    if (selected === null || !element) return;
    element.focus({ preventScroll: true });
    const box = element.getBoundingClientRect();
    const area = element.closest('.content')?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const outOfSight = box.top < area.top || box.bottom > area.bottom;
    // An instant jump: a smooth scroll over a long list is cut short when the detail below it finishes loading and grows.
    if (outOfSight && typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'start', behavior: 'auto' });
  }, [heading, selected]);
}
