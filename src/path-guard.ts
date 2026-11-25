import { sep } from 'node:path';

/**
 * One definition of "never readable, never writable" for every component that touches the file system:
 * jobs, the coding harness, interactive sessions, and the tools of every downstream MCP server.
 * The state directory and the config file are protected by `ExecutionPolicy`; this module adds the credentials
 * and private configuration that can live anywhere under a permitted root.
 */

const SECRET_NAME = new RegExp('^(?:'
  + '\\.env(?:\\..*)?|\\.dev\\.vars|\\.npmrc|\\.yarnrc(?:\\.yml)?|\\.netrc|_netrc|\\.pgpass|\\.git-credentials|\\.htpasswd|'
  + 'id_(?:rsa|dsa|ecdsa|ed25519)(?:\\.pub)?|'
  + 'auth(?:-profiles)?\\.json|\\.credentials\\.json|openclaw\\.json(?:\\..*)?|config-journal-fingerprint\\.key|'
  + '.*\\.(?:pem|key|pfx|p12|ppk|kdbx|jks|keystore|token)|'
  + '.*(?:secret|credential|token|password|passwd|apikey|api-key|api_key)s?(?:\\.[a-z0-9]+)?|'
  + 'login data(?: for account)?|cookies|local state|web data|key[34]\\.db|logins\\.json'
  + ')$', 'i');

/** Folders whose whole content is private, matched anywhere in a path. Compared in lower case with backslashes. */
const SECRET_DIRS = ['\\.ssh\\', '\\.aws\\', '\\.gnupg\\', '\\.azure\\', '\\.kube\\', '\\.docker\\', '\\.openclaw\\', '\\.config\\gh\\',
  '\\.config\\gcloud\\', '\\microsoft\\credentials\\', '\\microsoft\\protect\\', '\\microsoft\\vault\\', '\\google\\chrome\\user data\\',
  '\\microsoft\\edge\\user data\\', '\\mozilla\\firefox\\profiles\\', '\\browser-profiles\\', '\\windows\\system32\\config\\'];

const SECRET_PATHS = ['\\.git\\config', '\\.codex\\auth.json', '\\.claude\\.credentials.json'];

const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;

/** True when a single file or folder name looks like a credential file. */
export function isSecretName(name: string): boolean { return SECRET_NAME.test(name); }

/** Hides credential-looking names from a listing. */
export function withoutSecrets<T extends { name: string }>(entries: T[]): T[] { return entries.filter((entry) => !isSecretName(entry.name)); }

/**
 * Refuses Windows path shapes that let a name slip past a pattern: alternate data streams, device paths and names,
 * and segments ending in a dot or a space (Windows drops those, so `.env.` is `.env`).
 */
export function assertSafePathShape(path: string): void {
  if (path.includes('\0')) throw new Error('Protected: invalid path');
  if (/^[\\/]{2}[?.][\\/]/.test(path)) throw new Error('Protected: device and extended-length paths are not accepted');
  const rest = path.replace(/^[A-Za-z]:/, '');
  if (rest.includes(':')) throw new Error('Protected: alternate data streams are not accepted');
  for (const segment of path.split(/[\\/]+/)) {
    if (segment === '' || segment === '.' || segment === '..') continue;
    if (/[. ]$/.test(segment) && !/^[A-Za-z]:$/.test(segment)) throw new Error('Protected: names ending in a dot or space are not accepted');
    if (DEVICE_NAME.test(segment)) throw new Error('Protected: reserved device names are not accepted');
  }
}

/** Why a path may not be used, or undefined when nothing about it is protected. Expects an absolute or workspace-relative path. */
export function sensitiveReason(path: string): string | undefined {
  const normalized = path.split(sep).join('\\').replace(/\//g, '\\');
  const lower = `\\${normalized.toLowerCase().replace(/^\\+/, '')}`;
  for (const segment of normalized.split('\\')) {
    if (!segment || segment === '.' || segment === '..' || /^[A-Za-z]:$/.test(segment)) continue;
    if (isSecretName(segment)) return 'credential and secret files are protected';
  }
  const padded = `${lower}\\`;
  for (const dir of SECRET_DIRS) if (padded.includes(dir)) return 'private configuration and credential folders are protected';
  for (const entry of SECRET_PATHS) if (lower.endsWith(entry) || lower.includes(`${entry}\\`)) return 'private configuration is protected';
  return undefined;
}

/** Throws when the path is protected. */
export function assertNotSensitive(path: string): void {
  assertSafePathShape(path);
  const reason = sensitiveReason(path);
  if (reason) throw new Error(`Protected: ${reason}`);
}
