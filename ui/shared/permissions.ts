// Permissions & Access (desktop UI): the requests the window may make and the reader of the daemon's answer. The window never names a folder
// or a file: adding a folder and importing a policy open native dialogs in the main process (electron/permissions.ts), and the approval is a
// native confirmation built from the daemon's own proposal. What the renderer can send is therefore only a fixed word, a tool name with
// on/off, a folder the policy already lists (to remove it), and the digest of the proposal it was shown.

export const PERMISSION_TOOLS = ['sessions', 'memory', 'git', 'browser', 'computer', 'bridge', 'shell'] as const;
export type PermissionTool = (typeof PERMISSION_TOOLS)[number];
export type RootKind = 'read' | 'write';
export const ROOT_KINDS: readonly RootKind[] = ['read', 'write'];

export type PermissionsControl =
  | { method: 'permissions-status' }
  | { method: 'permissions-import' }                                         // native file dialog for the earlier config.json
  | { method: 'permissions-tool'; name: PermissionTool; on: boolean }
  | { method: 'permissions-root-add'; kind: RootKind }                       // native folder dialog; a broad folder needs a native acknowledgement
  | { method: 'permissions-root-remove'; kind: RootKind; folder: string }
  | { method: 'permissions-discard' }
  | { method: 'permissions-approve'; digest: string }                        // native confirmation showing the difference
  | { method: 'permissions-revoke' };                                        // native confirmation

export const PERMISSIONS_METHODS = ['permissions-status', 'permissions-import', 'permissions-tool', 'permissions-root-add', 'permissions-root-remove', 'permissions-discard', 'permissions-approve', 'permissions-revoke'] as const;

export const MAX_FOLDER_PATH = 500;
// eslint-disable-next-line no-control-regex -- the point is to refuse control characters in a path
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const DIGEST = /^[a-f0-9]{64}$/;

/** A full Windows folder path (drive letter first), no control characters, no parent steps. Returns the trimmed path, or null. */
export function absoluteFolder(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_FOLDER_PATH || CONTROL_CHARS.test(value)) return null;
  const path = value.trim();
  if (path.length < 3 || !/^[a-zA-Z]:[\\/]/.test(path) || path.split(/[\\/]/).some((part) => part === '..')) return null;
  return path;
}

export const isDigest = (value: unknown): value is string => typeof value === 'string' && DIGEST.test(value);

/** Checks one permissions request from the renderer. null: it is one of these methods but the shape is wrong; undefined: it is not one of these methods. */
export function validatePermissionsControl(value: unknown): PermissionsControl | null | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const kind = (): RootKind | null => ((ROOT_KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as RootKind) : null);
  switch (raw.method) {
    case 'permissions-status': return { method: 'permissions-status' };
    case 'permissions-import': return { method: 'permissions-import' };
    case 'permissions-discard': return { method: 'permissions-discard' };
    case 'permissions-revoke': return { method: 'permissions-revoke' };
    case 'permissions-tool':
      return (PERMISSION_TOOLS as readonly unknown[]).includes(raw.name) && typeof raw.on === 'boolean' ? { method: 'permissions-tool', name: raw.name as PermissionTool, on: raw.on } : null;
    case 'permissions-root-add': { const ok = kind(); return ok ? { method: 'permissions-root-add', kind: ok } : null; }
    case 'permissions-root-remove': { const ok = kind(); const folder = absoluteFolder(raw.folder); return ok && folder ? { method: 'permissions-root-remove', kind: ok, folder } : null; }
    case 'permissions-approve': {
      const digest = typeof raw.digest === 'string' ? raw.digest.toLowerCase() : undefined;
      return isDigest(digest) ? { method: 'permissions-approve', digest } : null;
    }
    default: return typeof raw.method === 'string' && raw.method.startsWith('permissions-') ? null : undefined;
  }
}

// ---- the daemon's answer ---------------------------------------------------------------------------------------------------------------

export interface PermissionsSummary {
  tools: Record<PermissionTool, boolean>;
  readRoots: string[]; writeRoots: string[]; allowedKinds: string[]; commands: string[]; desktopApps: string[]; desktopTiers: Record<string, string>;
}
export interface PermissionsProposal {
  digest: string; createdAt: string; source: string; summary: PermissionsSummary; diff: string[]; errors: string[]; broad: string[]; acknowledged: string[];
}
export interface PermissionsView {
  source: 'config' | 'policy'; digest: string | null; approvedAt: string | null; error: string | null; runningDigest: string | null;
  effective: PermissionsSummary; proposal: PermissionsProposal | null; protectedFolders: string[];
}

type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value : []).filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.slice(0, 600));
const strOrNull = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

function parseSummary(value: unknown): PermissionsSummary | null {
  if (!isObject(value) || !isObject(value.tools)) return null;
  const tools = {} as Record<PermissionTool, boolean>;
  for (const name of PERMISSION_TOOLS) tools[name] = value.tools[name] === true;
  const tiers = isObject(value.desktopTiers) ? Object.fromEntries(Object.entries(value.desktopTiers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
  return { tools, readRoots: strings(value.readRoots), writeRoots: strings(value.writeRoots), allowedKinds: strings(value.allowedKinds), commands: strings(value.commands), desktopApps: strings(value.desktopApps), desktopTiers: tiers };
}

/** Reads what `cli.js permissions status` printed. Throws when it is not a status; a proposal that cannot be trusted is left out. */
export function parsePermissionsStatus(text: string): PermissionsView {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('The daemon did not answer with a permissions status this window understands.'); }
  if (!isObject(raw) || (raw.source !== 'config' && raw.source !== 'policy')) throw new Error('The daemon did not answer with a permissions status this window understands.');
  const effective = parseSummary(raw.effective);
  if (!effective) throw new Error('The daemon did not answer with a permissions status this window understands.');
  let proposal: PermissionsProposal | null = null;
  if (isObject(raw.proposal) && isDigest(raw.proposal.digest)) {
    const summary = parseSummary(raw.proposal.summary);
    if (summary) proposal = { digest: raw.proposal.digest, createdAt: strOrNull(raw.proposal.createdAt) ?? '', source: strOrNull(raw.proposal.source) ?? '', summary,
      diff: strings(raw.proposal.diff), errors: strings(raw.proposal.errors), broad: strings(raw.proposal.broad), acknowledged: strings(raw.proposal.acknowledged) };
  }
  return { source: raw.source, digest: isDigest(raw.digest) ? raw.digest : null, approvedAt: strOrNull(raw.approvedAt), error: strOrNull(raw.error),
    runningDigest: isDigest(raw.runningDigest) ? raw.runningDigest : null, effective, proposal, protectedFolders: strings(raw.protectedFolders) };
}
