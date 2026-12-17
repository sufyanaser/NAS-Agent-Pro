import { homedir } from 'node:os';
import { win32 } from 'node:path';
import type { ApiReply } from '../shared/api.js';
import { absoluteFolder, parsePermissionsStatus, type PermissionsControl, type PermissionsView } from '../shared/permissions.js';

/**
 * Permissions & Access, the owner's flow in the main process. The page asks for a fixed set of things; everything that names a folder or a
 * file, acknowledges a broad folder or approves a proposal happens here, in native dialogs the owner answers at the PC:
 *  - editing (tools, folders, importing an earlier policy) only changes the daemon's PROPOSAL. Nothing is in force until it is approved;
 *  - a folder comes from the native folder dialog, an earlier config.json from the native file dialog; the page never supplies a path to add;
 *  - a broad folder (a drive, a top-level folder, the home folder, one that holds agent state) must be acknowledged by name, or it is taken out again;
 *  - approval shows the owner the difference and the digest, is bound to that digest, and is refused when the proposal has problems or changed;
 *  - the daemon's own checks (src/permissions.ts) still run on approval: protected paths and secrets can never enter a policy.
 * The daemon command line (cli.js permissions) is the only thing run, built by permissionsSpec from validated arguments.
 */
export interface PermissionsDeps {
  /** Runs the daemon command line with these arguments after --config, e.g. ['permissions', 'status']. */
  run(args: string[]): Promise<ApiReply<{ output: string }>>;
  /** A native file dialog for the earlier config.json. Undefined when the owner closes it. */
  pickFile(): Promise<string | undefined>;
  /** A native folder dialog. Undefined when the owner closes it. */
  pickFolder(kind: 'read' | 'write'): Promise<string | undefined>;
  /** A native confirmation: acknowledging a broad folder, approving the shown difference, or going back to config.json. */
  confirm(ask: { kind: 'broad'; folder: string } | { kind: 'approve'; digest: string; lines: string[] } | { kind: 'revoke' }): Promise<boolean>;
  /** Reads the daemon's identity again so the window shows the new state at once. */
  refresh(): Promise<void>;
  /** Current running policy digest reported by the daemon's /health (used to wait for live hot-reload sync). */
  runningDigest?(): string | null | undefined;
  /** Whether the daemon is currently reachable, so we do not poll when offline. */
  isOnline?(): boolean;
  /** Optional delay helper for tests. */
  sleep?(ms: number): Promise<void>;
}

type Reply = ApiReply<{ output: string; canceled?: boolean }>;
const CANCELED: Reply = { ok: true, value: { output: '', canceled: true } };
const SYNC_TIMEOUT_MS = 3_000;
const SYNC_POLL_MS = 150;

const key = (path: string): string => path.replace(/[\\/]+$/, '').toLowerCase();
const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForDigestSync(deps: PermissionsDeps, expectedDigest: string | null): Promise<void> {
  await deps.refresh();
  if (!deps.runningDigest || deps.isOnline?.() === false) return;
  const matches = (): boolean => (expectedDigest === null ? !deps.runningDigest?.() : deps.runningDigest?.() === expectedDigest);
  if (matches()) return;
  const sleep = deps.sleep ?? defaultSleep;
  const deadline = Date.now() + SYNC_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(SYNC_POLL_MS);
    await deps.refresh();
    if (matches() || deps.isOnline?.() === false) return;
  }
}

function viewOf(output: string): PermissionsView | undefined {
  try { return parsePermissionsStatus(output); } catch { return undefined; }
}

export async function managePermissions(request: PermissionsControl, deps: PermissionsDeps): Promise<Reply> {
  const run = async (...args: string[]): Promise<Reply> => {
    const result = await deps.run(['permissions', ...args]);
    return result.ok ? { ok: true, value: { output: result.value.output } } : { ok: false, error: result.error };
  };
  switch (request.method) {
    case 'permissions-status': return run('status');
    case 'permissions-discard': return run('discard');
    case 'permissions-app': return run('app', request.name, request.tier);
    case 'permissions-app-apply': {
      const applied = await run('app-apply', request.name, request.tier, '--via', 'ui');
      if (!applied.ok) return applied;
      const digest = viewOf(applied.value.output)?.digest ?? null;
      await waitForDigestSync(deps, digest);
      return run('status');
    }
    case 'permissions-tool': return run('tool', request.name, request.on ? 'on' : 'off');
    case 'permissions-root-remove': return run('root', 'remove', request.kind, request.folder, '--scope', request.scope ?? 'both');

    case 'permissions-import': {
      const file = await deps.pickFile();
      if (!file) return CANCELED;
      if (absoluteFolder(file) !== file || !/\.json$/i.test(file)) return { ok: false, error: 'Choose the earlier configuration file (a .json file).' };
      return run('import', file);
    }

    case 'permissions-root-add': {
      const scope = request.scope ?? 'both';
      const folder = await deps.pickFolder(request.kind);
      if (!folder) return CANCELED;
      if (absoluteFolder(folder) !== folder) return { ok: false, error: 'Choose a folder with a full path.' };
      const before = await run('status');
      if (!before.ok) return before;
      const view = viewOf(before.value.output);
      if (!view) return { ok: false, error: 'Could not read folder permissions.' };
      const depth = win32.relative(win32.parse(folder).root, folder).split('\\').filter(Boolean).length;
      const broad = depth < 2 || key(folder) === key(homedir()) ||
        view.protectedFolders.some(path => key(path) === key(folder) || key(path).startsWith(key(folder) + '\\'));
      const acknowledged = view.proposal?.acknowledged.some(entry => key(entry) === key(folder));
      if (broad && !acknowledged && !await deps.confirm({ kind: 'broad', folder })) return CANCELED;
      const added = await run('root', 'add', request.kind, folder, '--scope', scope);
      if (!added.ok || !broad || acknowledged) return added;
      const proposal = viewOf(added.value.output)?.proposal;
      if (!proposal?.broad.some(entry => key(entry) === key(folder)) || proposal.acknowledged.some(entry => key(entry) === key(folder))) return added;
      return run('ack-broad', folder);
    }

    case 'permissions-approve': {
      const before = await run('status');
      if (!before.ok) return before;
      const proposal = viewOf(before.value.output)?.proposal;
      if (!proposal) return { ok: false, error: 'There is no proposal to approve.' };
      if (proposal.digest !== request.digest) return { ok: false, error: 'The proposal changed since this page showed it. Review it again.' };
      if (proposal.errors.length > 0) return { ok: false, error: `The proposal cannot be approved: ${proposal.errors.join('; ')}`.slice(0, 600) };
      if (!await deps.confirm({ kind: 'approve', digest: proposal.digest, lines: proposal.diff })) return CANCELED;
      const approved = await run('approve', proposal.digest, '--via', 'ui');
      if (!approved.ok) return approved;
      await waitForDigestSync(deps, proposal.digest);
      return run('status');
    }

    case 'permissions-revoke': {
      if (!await deps.confirm({ kind: 'revoke' })) return CANCELED;
      const revoked = await run('revoke');
      if (!revoked.ok) return revoked;
      await waitForDigestSync(deps, null);
      return run('status');
    }
  }
}
