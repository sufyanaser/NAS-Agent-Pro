import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertSafePathShape, sensitiveReason } from './path-guard.js';

/**
 * The enforcement behind Developer Mode (src/developer-mode.ts). The shell classifier (src/shell.ts) reads text and can be fooled by a
 * script that builds its commands at run time; this gate does not try to understand PowerShell. It accepts a script only when it is
 * made of nothing but literal words (no variable, sub-expression, pipeline, redirection, call operator, comment or list) forming a
 * short list of known project commands, and then checks every path it names against the real file system:
 *
 *  - every path is resolved with realpath, so a junction, a symlink or an 8.3 name cannot lead out of the authorized folder;
 *  - nothing may name, contain or sit inside the agent's own folders (state, configuration, data), even when they live inside the project;
 *  - a deletion never touches the folder root, `.git`, a link, or a tree that contains a link;
 *  - a script, `package.json` or other code the command would run must not have been created or changed after Developer Mode was switched
 *    on, so code a connection writes still waits for the owner;
 *  - inline code (`node -e`, `python -c`, `powershell -Command`), another interpreter, package installs and the network are not covered.
 *
 * Whatever the gate accepts still runs project code with the owner's rights: it is the owner's own repository, he switches the mode on
 * for a limited time, and it can be switched off at any moment. It is a narrow door, not a sandbox.
 */

export interface GateContext { workspace: string; protectedPaths: string[]; enabledAtMs: number }
export type GateResult = { ok: true } | { ok: false; why: string };

const MAX_SCRIPT_CHARS = 8_000;
const WALK_LIMIT = 20_000;
const fail = (why: string): GateResult => ({ ok: false, why });

const lower = (value: string): string => process.platform === 'win32' ? value.toLowerCase() : value;

function within(path: string, root: string): boolean {
  const rel = relative(lower(root), lower(path));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** realpath of the deepest part that exists, with the rest appended: a path that is not there yet still resolves through its links. */
export function realOf(path: string): string {
  let current = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return rest.length > 0 ? join(real, ...rest.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      rest.push(basename(current));
      current = parent;
    }
  }
}

/** Splits a script into statements of literal words, or explains why it is not that. */
function tokenize(script: string): string[][] | string {
  if (script.length === 0) return 'empty script';
  if (script.length > MAX_SCRIPT_CHARS) return 'script too long';
  const statements: string[][] = [];
  let line: string[] = [];
  let token = '';
  let open = false;
  const endToken = (): void => { if (open) { line.push(token); token = ''; open = false; } };
  const endLine = (): void => { endToken(); if (line.length > 0) { statements.push(line); line = []; } };
  for (let i = 0; i < script.length; i += 1) {
    const char = script[i]!;
    if (char === '\'' || char === '"') {
      if (open) return 'a quote inside a word';
      const close = script.indexOf(char, i + 1);
      if (close < 0) return 'unterminated quote';
      const content = script.slice(i + 1, close);
      if (content.length === 0 || /[$`%\0\r\n]/.test(content)) return 'a quoted word that is empty or built at run time';
      const next = script[close + 1];
      if (next !== undefined && !/[\s;]/.test(next)) return 'a quote followed by more text';
      token = content; open = true; i = close;
      continue;
    }
    if (char === ';' || char === '\n') { endLine(); continue; }
    if (char === ' ' || char === '\t' || char === '\r') { endToken(); continue; }
    if (!/[A-Za-z0-9_\-.:\\/*=]/.test(char)) return `the character "${char}" is not a literal word`;
    token += char; open = true;
  }
  endLine();
  return statements.length > 0 ? statements : 'empty script';
}

interface Shared { ctx: GateContext; wsReal: string; protectedReal: string[] }

/** A path argument: inside the folder (really), clear of the agent's own folders and of credential names. Returns the real path or the reason. */
function inside(raw: string, shared: Shared, options: { wildcard?: boolean } = {}): { real: string } | { why: string } {
  if (/[?[\]]/.test(raw) || (!options.wildcard && raw.includes('*'))) return { why: `wildcard in ${raw}` };
  if (/(^|[\\/])\.\.([\\/]|$)/.test(raw)) return { why: `parent folder in ${raw}` };
  if (/^[\\/]{2}/.test(raw) || /^[A-Za-z]:(?![\\/])/.test(raw)) return { why: `network or drive-relative path ${raw}` };
  try { assertSafePathShape(raw); } catch (error) { return { why: error instanceof Error ? error.message : 'unsafe path' }; }
  const real = realOf(isAbsolute(raw) ? raw : resolve(shared.wsReal, raw));
  if (!within(real, shared.wsReal)) return { why: `${raw} is outside the authorized folder` };
  const rel = relative(shared.wsReal, real);
  if (rel !== '' && sensitiveReason(rel)) return { why: `${raw} is a credential or private path` };
  for (const guarded of shared.protectedReal) if (within(real, guarded) || within(guarded, real)) return { why: `${raw} is, contains or sits inside the agent's own folders` };
  return { real };
}

/** Code the command would run must be older than the moment Developer Mode was switched on. */
function untouched(real: string, shared: Shared): string | undefined {
  try {
    const stats = statSync(real);
    if (!stats.isFile()) return `${basename(real)} is not a file`;
    if (Math.max(stats.mtimeMs, stats.ctimeMs) > shared.ctx.enabledAtMs) return `${basename(real)} was written after Developer Mode was switched on`;
    return undefined;
  } catch { return `${basename(real)} does not exist`; }
}

/** A word that is not a flag, or a flag value after "=", that looks like a path must stay inside the folder. */
function argProblem(token: string, shared: Shared): string | undefined {
  let value = token;
  if (token.startsWith('-')) {
    if (token.includes(':')) return `unsupported flag form ${token}`;
    const eq = token.indexOf('=');
    if (eq < 0) return undefined;
    value = token.slice(eq + 1);
  }
  if (value === '' || /^\d+$/.test(value)) return undefined;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(value)) return `parent folder in ${token}`;
  if (/[\\/]|^[A-Za-z]:|^\./.test(value)) { const found = inside(value, shared); if ('why' in found) return found.why; }
  return undefined;
}

function reparseFree(real: string): string | undefined {
  let seen = 0;
  const stack = [real];
  while (stack.length > 0) {
    const path = stack.pop()!;
    let stats;
    try { stats = lstatSync(path); } catch { continue; }
    if (stats.isSymbolicLink()) return `${basename(path)} is a link`;
    if (!stats.isDirectory()) continue;
    let entries;
    try { entries = readdirSync(path, { withFileTypes: true }); } catch { return `${basename(path)} cannot be read`; }
    for (const entry of entries) {
      seen += 1;
      if (seen > WALK_LIMIT) return 'the tree is too large to check';
      if (entry.isSymbolicLink()) return `${entry.name} is a link`;
      if (entry.isDirectory()) stack.push(join(path, entry.name));
    }
  }
  return undefined;
}

const DELETE_FLAGS = new Set(['-recurse', '-r', '-force', '-fo', '/s', '/q', '/f']);
const GLOB_NAME = /^\*(?:\.[A-Za-z0-9_-]+)*$/;

function deleteStatement(args: string[], shared: Shared): string | undefined {
  const targets: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    const flag = arg.toLowerCase();
    if (flag === '-path' || flag === '-literalpath') { const value = args[i + 1]; if (value === undefined || value.startsWith('-')) return 'a path flag without a path'; targets.push(value); i += 1; continue; }
    if (DELETE_FLAGS.has(flag)) continue;
    if (arg.startsWith('-') || /^\/[A-Za-z]$/.test(arg)) return `the switch ${arg} is not covered`;
    targets.push(arg);
  }
  if (targets.length === 0) return 'a deletion without a target';
  for (const target of targets) {
    const parts = target.split(/[\\/]/);
    const last = parts[parts.length - 1] ?? '';
    const glob = last.includes('*');
    if (glob && !GLOB_NAME.test(last)) return `wildcard pattern ${last} is not covered`;
    const base = glob ? (parts.slice(0, -1).join('\\') || '.') : target;
    const found = inside(base, shared);
    if ('why' in found) return found.why;
    if (found.real === shared.wsReal || lower(relative(shared.wsReal, found.real)) === '') return 'the folder itself cannot be deleted';
    if (lower(relative(shared.wsReal, found.real).split(/[\\/]/)[0] ?? '') === '.git') return '.git cannot be deleted';
    const links = reparseFree(found.real);
    if (links) return links;
  }
  return undefined;
}

const NODE_FLAG = /^--(?:test|no-warnings|enable-source-maps)$|^--test-reporter=(?:spec|tap|dot)$|^--test-concurrency=\d{1,2}$|^--max-old-space-size=\d{3,5}$/;

function nodeStatement(args: string[], shared: Shared): string | undefined {
  let testMode = false;
  let index = 0;
  for (; index < args.length && args[index]!.startsWith('-'); index += 1) {
    if (!NODE_FLAG.test(args[index]!)) return `the node option ${args[index]} is not covered`;
    if (args[index] === '--test') testMode = true;
  }
  if (index >= args.length) return 'node without a script';
  if (testMode) {
    for (const target of args.slice(index)) {
      if (target.startsWith('-')) return `the node option ${target} is not covered`;
      const glob = target.includes('*');
      const parts = target.split(/[\\/]/);
      if (glob && !GLOB_NAME.test(parts[parts.length - 1] ?? '')) return `wildcard pattern in ${target} is not covered`;
      const found = inside(glob ? (parts.slice(0, -1).join('\\') || '.') : target, shared);
      if ('why' in found) return found.why;
      try { statSync(found.real); } catch { return `${target} does not exist`; }
    }
    return undefined;
  }
  const script = inside(args[index]!, shared);
  if ('why' in script) return script.why;
  const stale = untouched(script.real, shared);
  if (stale) return stale;
  for (const rest of args.slice(index + 1)) { const problem = argProblem(rest, shared); if (problem) return problem; }
  return undefined;
}

function pythonStatement(name: string, args: string[], shared: Shared): string | undefined {
  let index = 0;
  for (; index < args.length && args[index]!.startsWith('-'); index += 1) {
    const flag = args[index]!;
    if (flag === '-u' || flag === '-B' || (name === 'py' && /^-3(?:\.\d+)?$/.test(flag))) continue;
    if (flag === '-m') {
      const module = args[index + 1];
      if (module !== 'pytest' && module !== 'unittest') return 'only python -m pytest and unittest are covered';
      for (const rest of args.slice(index + 2)) { const problem = argProblem(rest, shared); if (problem) return problem; }
      return undefined;
    }
    return `the python option ${flag} is not covered`;
  }
  if (index >= args.length) return 'python without a script';
  const script = inside(args[index]!, shared);
  if ('why' in script) return script.why;
  const stale = untouched(script.real, shared);
  if (stale) return stale;
  for (const rest of args.slice(index + 1)) { const problem = argProblem(rest, shared); if (problem) return problem; }
  return undefined;
}

const POLICIES = new Set(['bypass', 'remotesigned', 'allsigned', 'default', 'restricted']);

function powershellStatement(args: string[], shared: Shared): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i]!.toLowerCase();
    if (flag === '-noprofile' || flag === '-noninteractive' || flag === '-nologo') continue;
    if (flag === '-executionpolicy') { if (!POLICIES.has((args[i + 1] ?? '').toLowerCase())) return 'unsupported execution policy'; i += 1; continue; }
    if (flag !== '-file') return `the powershell option ${args[i]} is not covered`;
    const file = args[i + 1];
    if (file === undefined || !/\.ps1$/i.test(file)) return 'powershell -File needs a .ps1 file';
    const script = inside(file, shared);
    if ('why' in script) return script.why;
    const stale = untouched(script.real, shared);
    if (stale) return stale;
    for (const rest of args.slice(i + 2)) { const problem = argProblem(rest, shared); if (problem) return problem; }
    return undefined;
  }
  return 'powershell without -File';
}

const NPM_BLOCKED = /^(?:--prefix|--userconfig|--globalconfig|--cache|--script-shell|--shell|--workspaces?|--registry|-w)(?:=|$)/i;

function npmStatement(args: string[], shared: Shared): string | undefined {
  const verb = args[0]?.toLowerCase();
  if (verb !== 'run' && verb !== 'run-script' && verb !== 'test' && verb !== 't') return 'only npm run and npm test are covered';
  let rest = args.slice(1);
  if (verb === 'run' || verb === 'run-script') {
    if (rest[0] === undefined || !/^[A-Za-z0-9:_.-]+$/.test(rest[0]) || rest[0].startsWith('-')) return 'npm run needs a script name';
    rest = rest.slice(1);
  }
  for (const token of rest) {
    if (NPM_BLOCKED.test(token) || token === '-C') return `the npm option ${token} is not covered`;
    const problem = argProblem(token, shared);
    if (problem) return problem;
  }
  const stale = untouched(join(shared.wsReal, 'package.json'), shared);
  return stale;
}

function toolStatement(args: string[], shared: Shared): string | undefined {
  for (const token of args) { const problem = argProblem(token, shared); if (problem) return problem; }
  return undefined;
}

/** Decides whether a held script is one Developer Mode may let run. Pure apart from reading the file system. */
export function gateScript(script: string, ctx: GateContext): GateResult {
  const statements = tokenize(script);
  if (typeof statements === 'string') return fail(statements);
  const shared: Shared = { ctx, wsReal: realOf(ctx.workspace), protectedReal: ctx.protectedPaths.map(realOf) };
  for (const statement of statements) {
    const [first, ...args] = statement;
    if (first === undefined || /[\\/]/.test(first)) return fail('a command must be a plain name');
    const name = first.toLowerCase().replace(/\.exe$/, '');
    let problem: string | undefined;
    switch (name) {
      case 'remove-item': case 'rm': case 'del': case 'erase': case 'rd': case 'rmdir': case 'ri': problem = deleteStatement(args, shared); break;
      case 'node': problem = nodeStatement(args, shared); break;
      case 'npm': problem = npmStatement(args, shared); break;
      case 'python': case 'py': problem = pythonStatement(name, args, shared); break;
      case 'powershell': case 'pwsh': problem = powershellStatement(args, shared); break;
      case 'tsc': case 'vitest': case 'eslint': problem = toolStatement(args, shared); break;
      default: problem = `${first} is not a covered command`;
    }
    if (problem) return fail(problem);
  }
  return { ok: true };
}
