import { homedir } from 'node:os';
import { isAbsolute, parse, relative, resolve, sep } from 'node:path';
import type { ApiReply } from '../shared/api.js';
import { MAX_DEV_HOURS } from '../shared/desktop-api.js';

/**
 * Switching Developer Mode on from the window, without anyone editing the configuration. The page asks only for a length. Everything that
 * widens what the daemon may do is decided here, in the main process, by the owner at the PC: the daemon lists the folders it may cover
 * (its own configured ceiling and eligible projects), the owner picks an eligible project and confirms in a native message box, and only
 * then the daemon's own command line is run with exactly that folder. A page, a connection or a compromised renderer can never name a folder.
 */
export interface EnableDeps {
  /** Runs the daemon command line with these arguments after --config, e.g. ['dev-mode', 'status']. */
  run(args: string[]): Promise<ApiReply<{ output: string }>>;
  /** A native picker showing only eligible project folders. Optional: falls back to pickFolder when absent. */
  pickProject?(projects: string[]): Promise<string | undefined>;
  /** A native folder dialog opened in the first folder the daemon allows. Undefined when the owner closes it. */
  pickFolder(defaultPath: string | undefined): Promise<string | undefined>;
  /** A native confirmation naming the folder and the length. */
  confirm(choice: { folder: string; hours: number }): Promise<boolean>;
  /** Reads the daemon's identity again so the footer shows the new state at once. */
  refresh(): Promise<void>;
}

type Reply = ApiReply<{ output: string; canceled?: boolean }>;
const CANCELED: Reply = { ok: true, value: { output: '', canceled: true } };

const lower = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value);

function within(candidate: string, root: string): boolean {
  const rel = relative(lower(resolve(root)), lower(resolve(candidate)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function parseStatus(output: string): { roots: string[]; eligible?: string[] } | null {
  try {
    const raw = JSON.parse(output) as { available?: unknown; roots?: unknown; eligible?: unknown };
    if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.roots)) return null;
    const roots = raw.roots.filter((root): root is string => typeof root === 'string' && root.length > 0);
    const eligible = Array.isArray(raw.eligible)
      ? raw.eligible.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
      : undefined;
    return { roots, ...(eligible !== undefined ? { eligible } : {}) };
  } catch { return null; }
}

/** Pre-validates a chosen folder before asking for confirmation or calling the daemon CLI. */
export function validateDeveloperFolder(folder: string, roots: readonly string[], eligible?: readonly string[]): string | null {
  if (!isAbsolute(folder)) return 'Choose a project folder with a full path.';
  const full = resolve(folder);
  const depth = relative(parse(full).root, full).split(/[\\/]/).filter(Boolean).length;
  if (depth < 2) return 'A drive or top-level folder cannot be authorized. Choose a project folder inside your allowed roots.';
  if (lower(full) === lower(resolve(homedir()))) return 'The user home folder cannot be authorized. Choose a project folder instead.';
  if (!roots.some((root) => within(full, root))) return 'The chosen folder is outside the folders allowed by the configuration.';
  if (eligible !== undefined && eligible.length > 0 && !eligible.some((project) => within(full, project))) {
    return 'The chosen folder is not an eligible project folder inside the allowed roots.';
  }
  return null;
}

export async function enableDeveloperMode(hours: number, deps: EnableDeps): Promise<Reply> {
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_DEV_HOURS) return { ok: false, error: `Developer Mode can be switched on for a whole number of hours from 1 to ${MAX_DEV_HOURS}.` };
  const status = await deps.run(['dev-mode', 'status']);
  if (!status.ok) return { ok: false, error: status.error };
  const parsed = parseStatus(status.value.output);
  if (parsed === null) return { ok: false, error: 'The daemon did not report which folders Developer Mode may cover (an older build?).' };
  const { roots, eligible } = parsed;
  if (roots.length === 0) return { ok: false, error: 'Developer Mode is not available: the configuration lists no folder it may cover (write roots or developerMode.workspaces).' };
  if (eligible !== undefined && eligible.length === 0) {
    return { ok: false, error: 'No eligible project folders were found inside the allowed write roots. Add or create a project subfolder first.' };
  }
  const folder = eligible && eligible.length > 0 && deps.pickProject
    ? await deps.pickProject(eligible)
    : await deps.pickFolder(eligible?.[0] ?? roots[0]);
  if (!folder) return CANCELED;
  const problem = validateDeveloperFolder(folder, roots, eligible);
  if (problem) return { ok: false, error: problem };
  if (!await deps.confirm({ folder, hours })) return CANCELED;
  const on = await deps.run(['dev-mode', 'on', String(hours), '--workspace', folder]);
  if (!on.ok) return { ok: false, error: on.error };
  await deps.refresh();
  return { ok: true, value: { output: on.value.output } };
}
