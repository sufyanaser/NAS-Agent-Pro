import { basename, isAbsolute } from 'node:path';
import type { ExecutionPolicy } from './policy.js';
import { isSecretName, sensitiveReason } from './path-guard.js';

/**
 * The path guard for tools of downstream MCP servers (Desktop Commander and any other). Those servers apply their own
 * file rules, so this runs first: every path-like argument goes through `ExecutionPolicy` before the call is forwarded,
 * and listings that come back are stripped of credential-looking entries.
 */

const PATH_KEYS = /^(?:path|paths|file|files|filename|filepath|file_path|dir|dirs|directory|folder|cwd|root|source|sources|destination|dest|dest_path|destpath|src|src_path|srcpath|old_path|oldpath|new_path|newpath|working_dir|workingdir|working_directory|workingdirectory|save_path|savepath|local_path|localpath|move_to|moveto|target_path|targetpath|from|to|workspace|output|output_path|outputpath|input_path|inputpath)$/i;
const WRITE_TOOL = /(?:write|edit|create|move|rename|delete|remove|copy|save|upload|mkdir|patch|append|replace|download|put|set|extract|unzip|touch|link|symlink|truncate)/i;
const LISTING_TOOL = /(?:list|search|find|tree|glob|dir|read_multiple|get_more_search)/i;
const ABSOLUTE_LOOKING = /^(?:[A-Za-z]:|\\\\|\/\/)/;
const SPACE_SECRET = /(?:^|[\s"'\\/])(?:login data(?: for account)?|local state|web data)(?:$|[\s"'\\/])/i;

export interface PathUse { tool: string; key: string; value: string; mode: 'read' | 'write' }

/** Every path-like value in the arguments, with whether the tool may change it. Exported for tests. */
export function pathsInArguments(tool: string, args: unknown): PathUse[] {
  const found: PathUse[] = [];
  const write = WRITE_TOOL.test(tool);
  const browserSelectorTool = /^browser_(?:click|type|take_screenshot)$/i.test(tool);
  const walk = (value: unknown, key: string, depth: number): void => {
    if (depth > 6) throw new Error('Arguments are nested too deeply for the path guard');
    if (typeof value === 'string') {
      if (/^file:/i.test(value.trim())) throw new Error('file: URLs are not accepted by hosted tools');
      const isTargetPath = key.toLowerCase() === 'target' && !browserSelectorTool;
      if (PATH_KEYS.test(key) || isTargetPath || ABSOLUTE_LOOKING.test(value.trim())) {
        // Any path given to a tool that changes things needs write access, including the source of a move.
        found.push({ tool, key, value, mode: write ? 'write' : 'read' });
      }
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item, key, depth + 1);
    } else if (value && typeof value === 'object') {
      for (const [name, item] of Object.entries(value as Record<string, unknown>)) walk(item, name, depth + 1);
    }
  };
  walk(args, '', 0);
  return found;
}

/** Throws when any path in the arguments is outside the permitted roots or protected. */
export function guardArguments(policy: ExecutionPolicy, tool: string, args: Record<string, unknown>): void {
  for (const use of pathsInArguments(tool, args)) {
    const value = use.value.trim();
    if (!isAbsolute(value)) {
      const bare = /^[A-Za-z0-9._-]{1,120}$/.test(value) && value !== '.' && value !== '..' && !isSecretName(value);
      // A relative value would be resolved by the hosted server against its own working directory, which can be the private
      // state folder (`data`), so every location-style argument must be absolute. The one exception is a bare `filename`
      // (a screenshot name), which the hosted server places in its own output folder.
      if (bare && use.key.toLowerCase() === 'filename') continue;
      throw new Error(`Path guard: "${use.key}" must be an absolute path inside a permitted folder`);
    }
    if (use.mode === 'write') policy.writePath(value); else policy.readPath(value);
  }
}

function decodeFileUri(raw: string): string {
  const trimmed = raw.trim();
  if (!/^file:/i.test(trimmed)) return raw;
  try { return decodeURIComponent(trimmed); } catch { return raw; }
}

function isSensitiveLine(line: string): boolean {
  const stripped = line.replace(/^\s*(?:\[[A-Z]+\]\s*|[-*]\s*)?/i, '').trim();
  if (stripped && (isSecretName(basename(stripped)) || sensitiveReason(stripped) !== undefined)) return true;
  if (sensitiveReason(line) !== undefined || SPACE_SECRET.test(line)) return true;
  for (const token of line.match(/[^\s"'<>|[\]]+/g) ?? []) {
    const clean = token.replace(/[,;:]+$/, '');
    if (clean.length < 2) continue;
    const decoded = decodeFileUri(clean);
    if (isSecretName(basename(clean)) || sensitiveReason(clean) !== undefined
      || (decoded !== clean && (isSecretName(basename(decoded)) || sensitiveReason(decoded) !== undefined || SPACE_SECRET.test(decoded)))) return true;
  }
  return false;
}

function isSensitiveUriOrPath(raw: string): boolean {
  const decoded = decodeFileUri(raw);
  return isSensitiveLine(raw) || (decoded !== raw && isSensitiveLine(decoded));
}

/** Removes credential-looking entries from text a listing or search tool returned. */
export function redactListing(text: string): string {
  return text.split('\n').map((line) => (isSensitiveLine(line) ? '[hidden by path guard]' : line)).join('\n');
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[hidden by path guard]';
  if (typeof value === 'string') return redactListing(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name : undefined;
    const path = typeof record.path === 'string' ? record.path : typeof record.uri === 'string' ? record.uri : undefined;
    if ((name && (isSecretName(name) || isSensitiveUriOrPath(name))) || (path && isSensitiveUriOrPath(path))) return '[hidden by path guard]';
    return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, redactValue(v, depth + 1)]));
  }
  return value;
}

/** Applies `redactListing` to text, resource, and structuredContent blocks of a tool result when the tool lists or searches. */
export function redactResult(tool: string, result: unknown): unknown {
  if (!LISTING_TOOL.test(tool) || !result || typeof result !== 'object') return result;
  const value = result as { content?: unknown; structuredContent?: unknown };
  const next: Record<string, unknown> = { ...value };
  if (Array.isArray(value.content)) {
    next.content = value.content.map((block) => {
      const entry = block as { type?: string; text?: unknown; uri?: unknown; name?: unknown; title?: unknown; description?: unknown; resource?: Record<string, unknown> };
      if (entry.type === 'text' && typeof entry.text === 'string') return { ...entry, text: redactListing(entry.text) };
      if (entry.type === 'resource' && entry.resource && typeof entry.resource === 'object') {
        const res = entry.resource;
        const uriSensitive = typeof res.uri === 'string' && isSensitiveUriOrPath(res.uri);
        if (uriSensitive) {
          const { blob: _omitBlob, ...rest } = res;
          void _omitBlob;
          return { ...entry, resource: { ...rest, uri: '[hidden by path guard]', text: '[hidden by path guard]' } };
        }
        return { ...entry, resource: { ...res, ...(typeof res.text === 'string' ? { text: redactListing(res.text) } : {}) } };
      }
      if (entry.type === 'resource_link' && ((typeof entry.uri === 'string' && isSensitiveUriOrPath(entry.uri))
        || (typeof entry.name === 'string' && isSecretName(entry.name)))) {
        return {
          ...entry,
          uri: '[hidden by path guard]',
          name: '[hidden by path guard]',
          ...(typeof entry.title === 'string' ? { title: '[hidden by path guard]' } : {}),
          ...(typeof entry.description === 'string' ? { description: '[hidden by path guard]' } : {}),
        };
      }
      return block;
    });
  }
  if (value.structuredContent !== undefined) next.structuredContent = redactValue(value.structuredContent);
  return next;
}
