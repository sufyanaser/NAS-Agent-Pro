import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => { if (typeof document === 'undefined') return; cleanup(); document.documentElement.removeAttribute('data-theme'); });

// jsdom has no matchMedia. Reduced motion is reported as on so GSAP does nothing and tests are deterministic; the dark/light query reports light.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: query.includes('prefers-reduced-motion'), media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  });
}
