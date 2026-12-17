// Permissions & Access (desktop UI): the requests the window may make and the reader of the daemon's answer. The window never names a folder
// or a file: adding a folder and importing a policy open native dialogs in the main process (electron/permissions.ts), and the approval is a
// native confirmation built from the daemon's own proposal. What the renderer can send is therefore only a fixed word, a tool name with
// on/off, a folder the policy already lists (to remove it), and the digest of the proposal it was shown.

import type { PermissionsSource } from './contracts.js';

export const PERMISSION_TOOLS = ['sessions', 'memory', 'git', 'browser', 'computer', 'bridge', 'shell'] as const;
export type PermissionTool = (typeof PERMISSION_TOOLS)[number];
export type RootKind = 'read' | 'write';
export const ROOT_KINDS: readonly RootKind[] = ['read', 'write'];
export const ROOT_SCOPES = ['both', 'local', 'remote'] as const;
export type RootScope = (typeof ROOT_SCOPES)[number];

export type PermissionsControl =
  | { method: 'permissions-status' }
  | { method: 'permissions-import' }                                                      // native file dialog for the earlier config.json
  | { method: 'permissions-app'; name: string; tier: 'observe' | 'interact' | 'remove' }
  | { method: 'permissions-app-apply'; name: string; tier: 'observe' | 'interact' | 'remove' }
  | { method: 'permissions-tool'; name: PermissionTool; on: boolean }
  | { method: 'permissions-root-add'; kind: RootKind; scope?: RootScope }                 // native folder dialog; a broad folder needs a native acknowledgement
  | { method: 'permissions-root-remove'; kind: RootKind; folder: string; scope?: RootScope }
  | { method: 'permissions-discard' }
  | { method: 'permissions-approve'; digest: string }                                     // native confirmation showing the difference
  | { method: 'permissions-revoke' };                                                     // native confirmation

export const PERMISSIONS_METHODS = ['permissions-status', 'permissions-import', 'permissions-app', 'permissions-app-apply', 'permissions-tool', 'permissions-root-add', 'permissions-root-remove', 'permissions-discard', 'permissions-approve', 'permissions-revoke'] as const;

export const MAX_FOLDER_PATH = 500;
// eslint-disable-next-line no-control-regex -- the point is to refuse control characters in a path
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const DIGEST = /^[a-f0-9]{64}$/;

/** A full Windows or POSIX folder path, no control characters, no parent steps. Returns the trimmed path, or null. */
export function absoluteFolder(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_FOLDER_PATH || CONTROL_CHARS.test(value)) return null;
  const path = value.trim();
  const isWin = path.length >= 3 && /^[a-zA-Z]:[\\/]/.test(path);
  const isPosix = path.length >= 1 && /^\/(?!\/)/.test(path);
  if ((!isWin && !isPosix) || path.split(/[\\/]/).some((part) => part === '..')) return null;
  return path;
}

export const isDigest = (value: unknown): value is string => typeof value === 'string' && DIGEST.test(value);

/** Checks one permissions request from the renderer. null: it is one of these methods but the shape is wrong; undefined: it is not one of these methods. */
export function validatePermissionsControl(value: unknown): PermissionsControl | null | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const kind = (): RootKind | null => ((ROOT_KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as RootKind) : null);
  const scope = (): RootScope | null | undefined => {
    if (raw.scope === undefined) return undefined;
    return (ROOT_SCOPES as readonly unknown[]).includes(raw.scope) ? (raw.scope as RootScope) : null;
  };
  switch (raw.method) {
    case 'permissions-status': return { method: 'permissions-status' };
    case 'permissions-import': return { method: 'permissions-import' };
    case 'permissions-discard': return { method: 'permissions-discard' };
    case 'permissions-revoke': return { method: 'permissions-revoke' };
    case 'permissions-app':
    case 'permissions-app-apply':
      return typeof raw.name === 'string' && /^[a-z0-9][a-z0-9 ._-]{0,59}\.exe$/i.test(raw.name) &&
        (raw.tier === 'observe' || raw.tier === 'interact' || raw.tier === 'remove')
        ? { method: raw.method, name: raw.name, tier: raw.tier } : null;
    case 'permissions-tool':
      return (PERMISSION_TOOLS as readonly unknown[]).includes(raw.name) && typeof raw.on === 'boolean' ? { method: 'permissions-tool', name: raw.name as PermissionTool, on: raw.on } : null;
    case 'permissions-root-add': {
      const ok = kind();
      const s = scope();
      return ok && s !== null ? { method: 'permissions-root-add', kind: ok, ...(s ? { scope: s } : {}) } : null;
    }
    case 'permissions-root-remove': {
      const ok = kind();
      const s = scope();
      const folder = absoluteFolder(raw.folder);
      return ok && folder && s !== null ? { method: 'permissions-root-remove', kind: ok, folder, ...(s ? { scope: s } : {}) } : null;
    }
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
  readRoots: string[]; writeRoots: string[];
  localReadRoots?: string[]; localWriteRoots?: string[];
  remoteReadRoots?: string[]; remoteWriteRoots?: string[];
  remoteEnabled?: boolean;
  allowedKinds: string[]; commands: string[]; desktopApps: string[]; desktopLocalConfigured?: boolean; desktopTiers: Record<string, string>;
}
export type PolicySummary = PermissionsSummary;
export interface PermissionsProposal {
  digest: string; createdAt: string; source: string; summary: PermissionsSummary; diff: string[]; errors: string[]; broad: string[]; acknowledged: string[];
}
export interface PermissionsView {
  source: PermissionsSource; digest: string | null; approvedAt: string | null; error: string | null; lockdown?: boolean; runningDigest: string | null;
  effective: PermissionsSummary; proposal: PermissionsProposal | null; protectedFolders: string[];
}

type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value : []).filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.slice(0, 600));
const optStrings = (value: unknown): string[] | undefined => (Array.isArray(value) ? strings(value) : undefined);
const strOrNull = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

function parseSummary(value: unknown): PermissionsSummary | null {
  if (!isObject(value) || !isObject(value.tools)) return null;
  const tools = {} as Record<PermissionTool, boolean>;
  for (const name of PERMISSION_TOOLS) tools[name] = value.tools[name] === true;
  const tiers = isObject(value.desktopTiers) ? Object.fromEntries(Object.entries(value.desktopTiers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
  const localReadRoots = optStrings(value.localReadRoots);
  const localWriteRoots = optStrings(value.localWriteRoots);
  const remoteReadRoots = optStrings(value.remoteReadRoots);
  const remoteWriteRoots = optStrings(value.remoteWriteRoots);
  return {
    tools, readRoots: strings(value.readRoots), writeRoots: strings(value.writeRoots),
    ...(localReadRoots !== undefined ? { localReadRoots } : {}),
    ...(localWriteRoots !== undefined ? { localWriteRoots } : {}),
    ...(remoteReadRoots !== undefined ? { remoteReadRoots } : {}),
    ...(remoteWriteRoots !== undefined ? { remoteWriteRoots } : {}),
    ...(typeof value.remoteEnabled === 'boolean' ? { remoteEnabled: value.remoteEnabled } : {}),
    allowedKinds: strings(value.allowedKinds), commands: strings(value.commands), desktopApps: strings(value.desktopApps), desktopTiers: tiers,
    ...(typeof value.desktopLocalConfigured === 'boolean' ? { desktopLocalConfigured: value.desktopLocalConfigured } : {}),
  };
}

/** Reads what `cli.js permissions status` printed. Throws when it is not a status; a proposal that cannot be trusted is left out. */
export function parsePermissionsStatus(text: string): PermissionsView {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('The daemon did not answer with a permissions status this window understands.'); }
  if (!isObject(raw)) throw new Error('The daemon did not answer with a permissions status this window understands.');
  const source = raw.source === 'policy' ? 'approved' : raw.source;
  if (source !== 'config' && source !== 'approved' && source !== 'lockdown') throw new Error('The daemon did not answer with a permissions status this window understands.');
  const effective = parseSummary(raw.effective);
  if (!effective) throw new Error('The daemon did not answer with a permissions status this window understands.');
  let proposal: PermissionsProposal | null = null;
  if (isObject(raw.proposal) && isDigest(raw.proposal.digest)) {
    const summary = parseSummary(raw.proposal.summary);
    if (summary) proposal = { digest: raw.proposal.digest, createdAt: strOrNull(raw.proposal.createdAt) ?? '', source: strOrNull(raw.proposal.source) ?? '', summary,
      diff: strings(raw.proposal.diff), errors: strings(raw.proposal.errors), broad: strings(raw.proposal.broad), acknowledged: strings(raw.proposal.acknowledged) };
  }
  const lockdown = typeof raw.lockdown === 'boolean' ? raw.lockdown : source === 'lockdown' ? true : undefined;
  return {
    source, digest: isDigest(raw.digest) ? raw.digest : null, approvedAt: strOrNull(raw.approvedAt), error: strOrNull(raw.error),
    ...(lockdown !== undefined ? { lockdown } : {}),
    runningDigest: isDigest(raw.runningDigest) ? raw.runningDigest : null, effective, proposal, protectedFolders: strings(raw.protectedFolders),
  };
}
