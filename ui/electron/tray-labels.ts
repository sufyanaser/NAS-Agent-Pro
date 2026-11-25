import type { LanguageChoice } from '../shared/contracts.js';

/** The tray menu is drawn by Windows, outside the page, so its few words live here in both languages. */
export function trayLabels(choice: LanguageChoice, systemLocale: string): { toggle: (visible: boolean) => string; open: string; quit: string } {
  const arabic = choice === 'ar' || (choice === 'system' && systemLocale.toLowerCase().startsWith('ar'));
  return arabic
    ? { toggle: (visible) => (visible ? 'إخفاء المرافق' : 'إظهار المرافق'), open: 'فتح NAS Agent Pro', quit: 'إنهاء' }
    : { toggle: (visible) => (visible ? 'Hide the companion' : 'Show the companion'), open: 'Open NAS Agent Pro', quit: 'Quit' };
}
