import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/design/tokens.css'), 'utf8');

function theme(name: 'dark' | 'light'): Record<string, string> {
  const block = new RegExp(`:root\\[data-theme="${name}"\\]\\s*\\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? '';
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((match) => [match[1]!, match[2]!]));
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}
const contrast = (a: string, b: string): number => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };

// WCAG 2.1 AA: 4.5:1 for text, 3:1 for non-text. Every text/background pair the components actually use.
const TEXT_PAIRS: [string, string][] = [
  ['color-text', 'color-canvas'], ['color-text', 'color-surface'], ['color-text', 'color-surface-raised'], ['color-text', 'color-accent-soft'],
  ['color-text-muted', 'color-canvas'], ['color-text-muted', 'color-surface'], ['color-text-muted', 'color-surface-raised'], ['color-text-muted', 'color-warning-soft'],
  ['color-accent', 'color-surface'], ['color-accent', 'color-surface-raised'], ['color-on-accent', 'color-accent'],
  ['color-danger', 'color-surface'], ['color-danger', 'color-danger-soft'], ['color-warning', 'color-warning-soft'], ['color-warning', 'color-surface'], ['color-text', 'color-warning-soft'],
];

describe.each(['dark', 'light'] as const)('%s palette', (name) => {
  const tokens = theme(name);
  it('defines every token the other theme defines', () => {
    expect(Object.keys(tokens).length).toBeGreaterThan(15);
    expect(Object.keys(tokens).sort()).toEqual(Object.keys(theme(name === 'dark' ? 'light' : 'dark')).sort());
  });
  it.each(TEXT_PAIRS)('%s on %s meets 4.5:1', (foreground, background) => {
    expect(contrast(tokens[foreground]!, tokens[background]!), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
  });
  it('keeps decorative and border colours visible (3:1 for the subtle tone against the surface)', () => {
    expect(contrast(tokens['color-text-subtle']!, tokens['color-surface']!)).toBeGreaterThanOrEqual(3);
  });
});

describe('dark palette provenance', () => {
  it('uses the NASai values unchanged for the original tokens', () => {
    const dark = theme('dark');
    expect(dark).toMatchObject({
      'color-canvas': '#080b10', 'color-surface': '#0d1218', 'color-surface-raised': '#121820', 'color-surface-soft': '#172019', 'color-border': '#242d36',
      'color-border-strong': '#34404b', 'color-text': '#f5f7fb', 'color-text-muted': '#8f99a6', 'color-text-subtle': '#626d79', 'color-accent': '#62e5b6',
      'color-accent-strong': '#39cca0', 'color-accent-soft': '#153129', 'color-danger': '#ff7885', 'color-danger-soft': '#35191f',
    });
  });
});
