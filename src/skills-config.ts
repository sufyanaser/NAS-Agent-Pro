import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { SkillsConfig } from './types.js';
import { assertSafePathShape, sensitiveReason } from './path-guard.js';

const same = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** True when `path` is `root` or inside it (compared without case on Windows). */
export function isWithin(path: string, root: string): boolean {
  const rel = process.platform === 'win32' ? relative(root.toLowerCase(), path.toLowerCase()) : relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel));
}

const overlaps = (a: string, b: string): boolean => isWithin(a, b) || isWithin(b, a);

/**
 * The section the skills tools show while the feature is off, filled in for this PC: the Windows user's Claude Code skills folder
 * (writable, the import target) and, when it exists, the `.claude\skills` folder of the project that holds the config. The owner adds
 * it to the config file by hand; nothing writes the config.
 */
export function skillsConfigExample(configPath?: string): { skills: { roots: { path: string; writable: boolean; label: string }[]; importDir: string } } {
  const user = join(homedir(), '.claude', 'skills');
  const roots = [{ path: user, writable: true, label: 'claude-user' }];
  const project = configPath ? join(dirname(dirname(resolve(configPath))), '.claude', 'skills') : undefined;
  if (project && existsSync(project) && !overlaps(project, user)) roots.push({ path: project, writable: false, label: 'project' });
  return { skills: { roots, importDir: user } };
}

/**
 * `skills: { roots: [{ path, writable, label? }], importDir? }`. Strict: unknown keys are refused, every path is absolute, no root may
 * contain or sit inside another root, the state directory, the config file or a protected path, and `importDir` must be one of the
 * writable roots. Absent means the Skills Manager is off.
 */
export function parseSkillsConfig(raw: unknown, context: { stateDir: string; configPath?: string; protectedPaths: string[] }): SkillsConfig | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('skills must be an object with roots');
  const item = raw as Record<string, unknown>;
  for (const key of Object.keys(item)) if (key !== 'roots' && key !== 'importDir') throw new Error(`skills.${key} is not a known setting (roots, importDir)`);
  if (!Array.isArray(item.roots) || item.roots.length === 0 || item.roots.length > 20) throw new Error('skills.roots must list 1 to 20 folders');
  const roots = item.roots.map((entry: unknown, index) => {
    const where = `skills.roots[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${where} must be { path, writable, label? }`);
    const root = entry as Record<string, unknown>;
    for (const key of Object.keys(root)) if (!['path', 'writable', 'label'].includes(key)) throw new Error(`${where}.${key} is not a known setting (path, writable, label)`);
    if (typeof root.path !== 'string' || !isAbsolute(root.path) || /^[\\/]{2}/.test(root.path)) throw new Error(`${where}.path must be an absolute local path`);
    assertSafePathShape(root.path);
    const path = resolve(root.path);
    if (/^[A-Za-z]:\\?$/.test(path) || path === '/') throw new Error(`${where}.path must not be a whole drive`);
    const reason = sensitiveReason(path);
    if (reason) throw new Error(`${where}.path is refused: ${reason}`);
    if (typeof root.writable !== 'boolean') throw new Error(`${where}.writable must be true or false`);
    if (root.label !== undefined && (typeof root.label !== 'string' || !/^[\p{L}\p{N} ._-]{1,40}$/u.test(root.label))) throw new Error(`${where}.label must be 1 to 40 letters, digits, spaces, dots, hyphens or underscores`);
    if (overlaps(path, resolve(context.stateDir))) throw new Error(`${where}.path overlaps the state directory`);
    if (context.configPath && isWithin(resolve(context.configPath), path)) throw new Error(`${where}.path contains the config file`);
    for (const guarded of context.protectedPaths) if (overlaps(path, resolve(guarded))) throw new Error(`${where}.path overlaps the protected path ${guarded}`);
    return { path, writable: root.writable, label: (root.label as string | undefined) ?? `root-${index + 1}` };
  });
  roots.forEach((root, index) => roots.forEach((other, otherIndex) => {
    if (otherIndex > index && overlaps(root.path, other.path)) throw new Error(`skills.roots[${index}] and skills.roots[${otherIndex}] overlap; list each folder once and not inside another`);
    if (otherIndex > index && same(root.label, other.label)) throw new Error(`skills.roots labels must be unique (${root.label})`);
  }));
  let importDir: string | undefined;
  if (item.importDir !== undefined) {
    if (typeof item.importDir !== 'string' || !isAbsolute(item.importDir)) throw new Error('skills.importDir must be an absolute path');
    const wanted = resolve(item.importDir);
    const match = roots.find((root) => same(root.path, wanted));
    if (!match) throw new Error('skills.importDir must be one of skills.roots');
    if (!match.writable) throw new Error('skills.importDir must be a writable root');
    importDir = match.path;
  }
  return { roots, ...(importDir ? { importDir } : {}) };
}
