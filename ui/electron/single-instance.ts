import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * One window per user data folder (Electron's single-instance lock is keyed by it). Two problems made the second window leave without a word:
 * the development run and the installed window shared one data folder, so they shared one lock; and a refused second window just quit.
 * Now a development (unpackaged) run has its own data folder, the running window leaves a small record, and a window that is refused says
 * who is already running, writes it to a log and exits with code 3 (the same code a duplicate daemon uses).
 */
export interface UiInstance { pid: number; version: string; commit: string; exe: string; packaged: boolean; startedAt: string }

export const DUPLICATE_EXIT_CODE = 3;

/** The data folder: the environment's choice when it names one, otherwise the normal one for an installed window and "(dev)" beside it for a development run. */
export function userDataPath(base: string, packaged: boolean, override?: string): string {
  const named = override?.trim();
  if (named) return resolve(named);
  return packaged ? base : `${base} (dev)`;
}

export function writeInstance(file: string, info: UiInstance): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(info), 'utf8');
  } catch { /* a record that cannot be written only makes the refusal message less detailed */ }
}

export function readInstance(file: string): UiInstance | null {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> | null;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { pid, version, commit, exe, packaged, startedAt } = raw;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || typeof version !== 'string' || typeof commit !== 'string' || typeof exe !== 'string' || typeof packaged !== 'boolean' || typeof startedAt !== 'string') return null;
    return { pid, version, commit, exe, packaged, startedAt };
  } catch { return null; }
}

const kind = (info: UiInstance, arabic: boolean): string => (info.packaged ? (arabic ? 'مثبّتة' : 'installed') : (arabic ? 'تطوير' : 'development'));

function describe(info: UiInstance | null, arabic: boolean): string {
  if (!info) return arabic ? 'غير معروفة (لا يوجد سجل)' : 'unknown (it left no record)';
  return `v${info.version} (${info.commit}), ${kind(info, arabic)}, PID ${info.pid}\n${info.exe}`;
}

/**
 * The running window is this very copy (same program, version and commit): opening it again (the shortcut while it sits in the tray) only
 * brings that window forward through Electron's second-instance event, so no message is needed. A different copy still gets the notice.
 */
export function sameCopy(self: UiInstance, running: UiInstance | null): boolean {
  return running !== null && running.exe.toLowerCase() === self.exe.toLowerCase() && running.version === self.version && running.commit === self.commit;
}

/** What a refused second window shows: both windows by version, kind, PID and path, and what to do. */
export function duplicateNotice(self: UiInstance, running: UiInstance | null, arabic: boolean): { title: string; message: string } {
  if (arabic) {
    return {
      title: 'NAS Agent Pro يعمل بالفعل',
      message: [
        'نسخة من NAS Agent Pro تعمل بالفعل (already running)، لذلك ستُغلق هذه النسخة.',
        '', `النسخة العاملة: ${describe(running, true)}`, '', `هذه النسخة: ${describe(self, true)}`, '',
        'إن كنت تريد هذه النسخة، أغلق العاملة أولاً (من أيقونة الـ tray ← Quit).',
      ].join('\n'),
    };
  }
  return {
    title: 'NAS Agent Pro is already running',
    message: [
      'A copy of NAS Agent Pro is already running, so this copy will close.',
      '', `Running: ${describe(running, false)}`, '', `This copy: ${describe(self, false)}`, '',
      'To use this copy, close the running one first (tray icon, Quit).',
    ].join('\n'),
  };
}

export function logDuplicate(file: string, line: string, now: Date = new Date()): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${now.toISOString()} ${line}\n`, 'utf8');
  } catch { /* the message box is the diagnostic; the log is a bonus */ }
}
