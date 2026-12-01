import type { ApiReply } from '../shared/api.js';
import { MAX_DEV_HOURS } from '../shared/desktop-api.js';

/**
 * Switching Developer Mode on from the window, without anyone editing the configuration. The page asks only for a length. Everything that
 * widens what the daemon may do is decided here, in the main process, by the owner at the PC: the daemon lists the folders it may cover
 * (its own configured ceiling), the owner picks one in a native folder dialog and confirms in a native message box, and only then the
 * daemon's own command line is run with exactly that folder. A page, a connection or a compromised renderer can never name a folder.
 */
export interface EnableDeps {
  /** Runs the daemon command line with these arguments after --config, e.g. ['dev-mode', 'status']. */
  run(args: string[]): Promise<ApiReply<{ output: string }>>;
  /** A native folder dialog opened in the first folder the daemon allows. Undefined when the owner closes it. */
  pickFolder(defaultPath: string | undefined): Promise<string | undefined>;
  /** A native confirmation naming the folder and the length. */
  confirm(choice: { folder: string; hours: number }): Promise<boolean>;
  /** Reads the daemon's identity again so the footer shows the new state at once. */
  refresh(): Promise<void>;
}

type Reply = ApiReply<{ output: string; canceled?: boolean }>;
const CANCELED: Reply = { ok: true, value: { output: '', canceled: true } };

function rootsOf(output: string): string[] | null {
  try {
    const raw = JSON.parse(output) as { available?: unknown; roots?: unknown };
    if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.roots)) return null;
    return raw.roots.filter((root): root is string => typeof root === 'string' && root.length > 0);
  } catch { return null; }
}

export async function enableDeveloperMode(hours: number, deps: EnableDeps): Promise<Reply> {
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_DEV_HOURS) return { ok: false, error: `Developer Mode can be switched on for a whole number of hours from 1 to ${MAX_DEV_HOURS}.` };
  const status = await deps.run(['dev-mode', 'status']);
  if (!status.ok) return { ok: false, error: status.error };
  const roots = rootsOf(status.value.output);
  if (roots === null) return { ok: false, error: 'The daemon did not report which folders Developer Mode may cover (an older build?).' };
  if (roots.length === 0) return { ok: false, error: 'Developer Mode is not available: the configuration lists no folder it may cover (write roots or developerMode.workspaces).' };
  const folder = await deps.pickFolder(roots[0]);
  if (!folder) return CANCELED;
  if (!await deps.confirm({ folder, hours })) return CANCELED;
  const on = await deps.run(['dev-mode', 'on', String(hours), '--workspace', folder]);
  if (!on.ok) return { ok: false, error: on.error };
  await deps.refresh();
  return { ok: true, value: { output: on.value.output } };
}
