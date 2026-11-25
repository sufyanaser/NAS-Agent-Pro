import { describe, expect, it } from 'vitest';
import { ar } from '../../src/i18n/ar';
import { en } from '../../src/i18n/en';
import { directionOf, formatNumber, resolveLanguage, translate } from '../../src/i18n';

const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();

describe('dictionaries', () => {
  it('have exactly the same keys', () => {
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
  });

  it('keep the same placeholders in both languages', () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) expect(placeholders(ar[key]), key).toEqual(placeholders(en[key]));
  });

  it('are not empty, and Arabic text really is Arabic except for product names', () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(en[key].length, key).toBeGreaterThan(0);
      expect(ar[key].length, key).toBeGreaterThan(0);
    }
    const arabic = /[؀-ۿ]/;
    const exempt = new Set(['app.name', 'language.en', 'nav.mcp', 'overview.hubServers', 'event.task.finished', 'common.dash', 'cmd.tasksLine', 'companion.commandPlaceholder']); // the placeholder is the command itself, typed left-to-right
    for (const key of Object.keys(ar) as (keyof typeof ar)[]) if (!exempt.has(key)) expect(arabic.test(ar[key]), key).toBe(true);
  });
});

describe('language helpers', () => {
  it('resolves "system" from the Windows locale and maps direction', () => {
    expect(resolveLanguage('system', 'ar-IQ')).toBe('ar');
    expect(resolveLanguage('system', 'en-US')).toBe('en');
    expect(resolveLanguage('system', 'fr')).toBe('en');
    expect(resolveLanguage('en', 'ar')).toBe('en');
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('en')).toBe('ltr');
  });

  it('fills placeholders and uses Latin digits in Arabic', () => {
    expect(translate('en', 'event.task.started', { kind: 'git_task', origin: 'remote', attempt: 2 })).toBe('git_task started (remote, attempt 2)');
    expect(formatNumber('ar', 1234)).toMatch(/^1.234$/);
    expect(/[٠-٩]/.test(formatNumber('ar', 1234))).toBe(false);
  });
});
