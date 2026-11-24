import { basename, isAbsolute } from 'node:path';
import type { ExecutionPolicy } from './policy.js';
import { isSecretName, sensitiveReason } from './path-guard.js';

/**
 * The path guard for tools of downstream MCP servers (Desktop Commander and any other). Those servers apply their own
 * file rules, so this runs first: every path-like argument goes through `ExecutionPolicy` before the call is forwarded,
 * and listings that come back are stripped of credential-looking entries.
 */

const PATH_KEYS = /^(?:path|paths|file|files|filename|filepath|file_path|dir|dirs|directory|folder|cwd|root|source|sources|destination|from|to|workspace|output|output_path|outputpath|input_path|inputpath)$/i;
const WRITE_TOOL = /(?:write|edit|create|move|rename|delete|remove|copy|save|upload|mkdir|patch|append|replace|download)/i;
const LISTING_TOOL = /(?:list|search|find|tree|glob|dir|read_multiple|get_more_search)/i;
const ABSOLUTE_LOOKING = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/;

export interface PathUse { tool: string; key: string; value: string; mode: 'read' | 'write' }

/** Every path-like value in the arguments, with whether the tool may change it. Exported for tests. */
export function pathsInArguments(tool: string, args: unknown): PathUse[] {
  const found: PathUse[] = [];
  const write = WRITE_TOOL.test(tool);
  const walk = (value: unknown, key: string, depth: number): void => {
    if (depth > 6) throw new Error('Arguments are nested too deeply for the path guard');
    if (typeof value === 'string') {
      if (/^file:/i.test(value.trim())) throw new Error('file: URLs are not accepted by hosted tools');
      if (PATH_KEYS.test(key) || ABSOLUTE_LOOKING.test(value)) {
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

/** Removes credential-looking entries from text a listing or search tool returned. */
export function redactListing(text: string): string {
  return text.split('\n').map((line) => {
    for (const token of line.match(/[^\s"'<>|[\]]+/g) ?? []) {
      const clean = token.replace(/[,;:]+$/, '');
      if (clean.length < 2) continue;
      if (isSecretName(basename(clean)) || sensitiveReason(clean) !== undefined) return '[hidden by path guard]';
    }
    return line;
  }).join('\n');
}

/** Applies `redactListing` to the text blocks of a tool result when the tool lists or searches. */
export function redactResult(tool: string, result: unknown): unknown {
  if (!LISTING_TOOL.test(tool) || !result || typeof result !== 'object') return result;
  const value = result as { content?: unknown };
  if (!Array.isArray(value.content)) return result;
  return { ...value, content: value.content.map((block) => {
    const entry = block as { type?: string; text?: unknown };
    return entry.type === 'text' && typeof entry.text === 'string' ? { ...entry, text: redactListing(entry.text) } : block;
  }) };
}
