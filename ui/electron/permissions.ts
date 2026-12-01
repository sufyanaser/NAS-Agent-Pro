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
}

type Reply = ApiReply<{ output: string; canceled?: boolean }>;
const CANCELED: Reply = { ok: true, value: { output: '', canceled: true } };

const key = (path: string): string => path.replace(/[\\/]+$/, '').toLowerCase();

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
    case 'permissions-tool': return run('tool', request.name, request.on ? 'on' : 'off');
    case 'permissions-root-remove': return run('root', request.kind, 'remove', request.folder);

    case 'permissions-import': {
      const file = await deps.pickFile();
      if (!file) return CANCELED;
      if (absoluteFolder(file) !== file || !/\.json$/i.test(file)) return { ok: false, error: 'Choose the earlier configuration file (a .json file).' };
      return run('import', file);
    }

    case 'permissions-root-add': {
      const folder = await deps.pickFolder(request.kind);
      if (!folder) return CANCELED;
      if (absoluteFolder(folder) !== folder) return { ok: false, error: 'Choose a folder on a drive (a full path).' };
      const added = await run('root', request.kind, 'add', folder);
      if (!added.ok) return added;
      const proposal = viewOf(added.value.output)?.proposal;
      const needsAck = proposal !== undefined && proposal !== null && proposal.broad.some((entry) => key(entry) === key(folder)) && !proposal.acknowledged.some((entry) => key(entry) === key(folder));
      if (!needsAck) return added;
      if (!await deps.confirm({ kind: 'broad', folder })) {
        // Not acknowledged: the folder does not stay in the proposal.
        await run('root', request.kind, 'remove', folder);
        return CANCELED;
      }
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
      const approved = await run('approve', proposal.digest);
      if (!approved.ok) return approved;
      await deps.refresh();
      return run('status');
    }

    case 'permissions-revoke': {
      if (!await deps.confirm({ kind: 'revoke' })) return CANCELED;
      const revoked = await run('revoke');
      if (!revoked.ok) return revoked;
      await deps.refresh();
      return run('status');
    }
  }
}
