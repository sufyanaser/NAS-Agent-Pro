import type { LanguageChoice } from '../../shared/contracts';
import { ar } from './ar';
import { en, type MessageKey } from './en';

export type Lang = 'ar' | 'en';
export type { MessageKey };
export const DICTIONARIES: Record<Lang, Record<MessageKey, string>> = { en, ar };

/** "system" follows the Windows display language: Arabic locales get Arabic, everything else English. */
export function resolveLanguage(choice: LanguageChoice, systemLocale: string): Lang {
  if (choice === 'ar' || choice === 'en') return choice;
  return systemLocale.toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

export const directionOf = (lang: Lang): 'rtl' | 'ltr' => (lang === 'ar' ? 'rtl' : 'ltr');

export function translate(lang: Lang, key: MessageKey, params?: Record<string, string | number>): string {
  const template = DICTIONARIES[lang][key] ?? en[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

/** Latin digits in both languages so counts, ids and times read the same next to Latin identifiers. */
export function formatNumber(lang: Lang, value: number): string {
  return new Intl.NumberFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en').format(value);
}

export function formatTime(lang: Lang, iso: string): string {
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));
}

export function formatDateTime(lang: Lang, iso: string): string {
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}
