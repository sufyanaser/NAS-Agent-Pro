import type { LanguageChoice } from '../shared/contracts.js';

/** The tray menu is drawn by Windows, outside the page, so its few words live here in both languages. */
export function trayLabels(choice: LanguageChoice, systemLocale: string): { toggle: (visible: boolean) => string; monitor: (visible: boolean) => string; open: string; quit: string } {
  const arabic = choice === 'ar' || (choice === 'system' && systemLocale.toLowerCase().startsWith('ar'));
  return arabic
    ? { toggle: (visible) => (visible ? 'إخفاء المرافق' : 'إظهار المرافق'), monitor: (visible) => (visible ? 'إخفاء المراقبة الحية' : 'إظهار المراقبة الحية'), open: 'فتح NAS Agent Pro', quit: 'إنهاء' }
    : { toggle: (visible) => (visible ? 'Hide the companion' : 'Show the companion'), monitor: (visible) => (visible ? 'Hide the live monitor' : 'Show the live monitor'), open: 'Open NAS Agent Pro', quit: 'Quit' };
}
