// The Skills Manager's fixed requests and the validators for the daemon's answers (daemon side: src/skills.ts, tools skills_*).
// Requests are checked in the main process (electron/skills-api.ts) before any tool is called; every answer is re-validated here,
// and anything missing or malformed becomes a safe default or an error, never a guess.

export const SKILL_ID = /^[a-f0-9]{16}$/;
export const SHA256 = /^[a-f0-9]{64}$/;
export const MANIFEST_MAX_BYTES = 256 * 1024;

export interface SkillRootInfo { label: string; path: string; writable: boolean; exists: boolean; problem: string | null; skills: number; importTarget: boolean }

export interface SkillItem {
  id: string; name: string; description: string; version: string | null; category: string | null; tags: string[]; tools: string[]; requires: string[];
  folder: string; relPath: string; path: string; root: string; writable: boolean; manifest: string; valid: boolean; problem: string | null; warnings: string[];
  enabled: boolean; enabledFlag: boolean; disabledOnDisk: boolean; categories: string[]; projects: string[]; toolsUnavailable: number; size: number; modifiedAt: string | null;
}

export interface SkillProblem { path: string; reason: string }

export type SkillsOverview =
  | { enabled: false; reason: string; howToEnable: string; example: string }
  | { enabled: true; importDir: string | null; roots: SkillRootInfo[]; total: number; truncated: boolean; skills: SkillItem[]; problems: SkillProblem[]; categories: string[]; projectCandidates: string[] };

export type ToolStatus = 'available' | 'equivalent' | 'unavailable';
export interface SkillToolRequirement { declared: string; status: ToolStatus; provides: string[]; note: string | null }
export interface SkillFileInfo { path: string; size: number; text: boolean; script: boolean }
export interface SkillText { file: string; content: string; sha256: string; lineEnding: 'crlf' | 'lf' }

export interface SkillDetail {
  skill: SkillItem; frontmatter: Record<string, unknown> | null; manifest: SkillText; files: SkillFileInfo[]; hiddenFiles: number; filesTruncated: boolean;
  toolRequirements: SkillToolRequirement[]; file: SkillText | null;
}

export type SkillSaveResult =
  | { saved: true; sha256: string; backup: string | null; skill: SkillItem | null }
  | { saved: false; conflict: true; currentSha256: string | null };

export type SkillImportResult =
  | { imported: true; folder: string; files: number; scripts: string[]; replaced: boolean; backup: string | null; skill: SkillItem | null }
  | { imported: false; needsConfirmation: true; scripts: string[] };

export type SkillsRequest =
  | { method: 'skills.list' }                                                                                   // skills_list
  | { method: 'skills.get'; id: string; file?: string }                                                         // skills_get
  | { method: 'skills.save'; id: string; content: string; expectedSha256: string }                              // skills_update (SKILL.md only)
  | { method: 'skills.setEnabled'; id: string; enabled: boolean; mode: 'flag' | 'rename' }                     // skills_set_enabled
  | { method: 'skills.setCategories'; id: string; categories: string[] }                                       // skills_set_categories
  | { method: 'skills.setProjects'; id: string; projects: string[] }                                           // skills_set_projects
  | { method: 'skills.import'; source: string; name?: string; overwrite: boolean; confirmScripts: boolean };   // skills_import

export interface SkillsResults {
  'skills.list': SkillsOverview; 'skills.get': SkillDetail; 'skills.save': SkillSaveResult; 'skills.setEnabled': SkillItem; 'skills.setCategories': SkillItem;
  'skills.setProjects': SkillItem; 'skills.import': SkillImportResult;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const strOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);

export function parseSkillItem(value: unknown): SkillItem | null {
  if (!isObject(value)) return null;
  const id = str(value.id);
  if (!SKILL_ID.test(id)) return null;
  const folder = str(value.folder);
  const name = str(value.name) || folder;
  if (!name) return null;
  const valid = value.valid === true;
  return {
    id, name, description: str(value.description), version: strOrNull(value.version), category: strOrNull(value.category), tags: strings(value.tags), tools: strings(value.tools),
    requires: strings(value.requires), folder: folder || name, relPath: str(value.relPath, folder), path: str(value.path), root: str(value.root), writable: value.writable === true,
    manifest: str(value.manifest, 'SKILL.md'), valid, problem: valid ? null : str(value.problem, 'The daemon did not say why this skill is invalid.'), warnings: strings(value.warnings),
    enabled: value.enabled === true, enabledFlag: value.enabledFlag !== false, disabledOnDisk: value.disabledOnDisk === true, categories: strings(value.categories),
    projects: strings(value.projects), toolsUnavailable: count(value.toolsUnavailable), size: count(value.size), modifiedAt: strOrNull(value.modifiedAt),
  };
}

export function parseSkillsOverview(value: unknown): SkillsOverview {
  if (!isObject(value)) throw new Error('The daemon answered skills_list with something this window does not understand.');
  if (value.enabled === false) {
    return { enabled: false, reason: str(value.reason, 'The Skills Manager is off.'), howToEnable: str(value.howToEnable),
      example: value.example === undefined ? '' : JSON.stringify(value.example, null, 2) };
  }
  if (value.enabled !== true || !Array.isArray(value.skills)) throw new Error('The daemon answered skills_list with something this window does not understand.');
  const roots = Array.isArray(value.roots) ? value.roots.flatMap((entry): SkillRootInfo[] => (isObject(entry) && typeof entry.label === 'string' ? [{
    label: entry.label, path: str(entry.path), writable: entry.writable === true, exists: entry.exists === true, problem: strOrNull(entry.problem), skills: count(entry.skills), importTarget: entry.importTarget === true,
  }] : [])) : [];
  const problems = Array.isArray(value.problems) ? value.problems.flatMap((entry): SkillProblem[] => (isObject(entry) && typeof entry.path === 'string' ? [{ path: entry.path, reason: str(entry.reason) }] : [])) : [];
  const skills = value.skills.map(parseSkillItem).filter((entry): entry is SkillItem => entry !== null);
  return { enabled: true, importDir: strOrNull(value.importDir), roots, total: typeof value.total === 'number' ? count(value.total) : skills.length, truncated: value.truncated === true,
    skills, problems, categories: strings(value.categories), projectCandidates: strings(value.projectCandidates) };
}

function parseText(value: unknown, what: string): SkillText {
  if (!isObject(value) || typeof value.content !== 'string' || !SHA256.test(str(value.sha256))) throw new Error(`The daemon answered skills_get without a usable ${what}.`);
  return { file: str(value.file ?? value.path, 'SKILL.md'), content: value.content, sha256: str(value.sha256), lineEnding: value.lineEnding === 'crlf' ? 'crlf' : 'lf' };
}

export function parseSkillDetail(value: unknown): SkillDetail {
  if (!isObject(value)) throw new Error('The daemon answered skills_get with something this window does not understand.');
  const skill = parseSkillItem(value.skill);
  if (!skill) throw new Error('The daemon answered skills_get without a usable skill.');
  const files = Array.isArray(value.files) ? value.files.flatMap((entry): SkillFileInfo[] => (isObject(entry) && typeof entry.path === 'string' && entry.path ? [{
    path: entry.path, size: count(entry.size), text: entry.text === true, script: entry.script === true }] : [])) : [];
  const requirements = Array.isArray(value.toolRequirements) ? value.toolRequirements.flatMap((entry): SkillToolRequirement[] => {
    if (!isObject(entry) || typeof entry.declared !== 'string' || !entry.declared) return [];
    const status: ToolStatus = entry.status === 'available' || entry.status === 'equivalent' ? entry.status : 'unavailable';
    return [{ declared: entry.declared, status, provides: strings(entry.provides), note: strOrNull(entry.note) }];
  }) : [];
  return { skill, frontmatter: isObject(value.frontmatter) ? value.frontmatter : null, manifest: parseText(value.manifest, 'SKILL.md'), files, hiddenFiles: count(value.hiddenFiles),
    filesTruncated: value.filesTruncated === true, toolRequirements: requirements, file: value.file === undefined ? null : parseText(value.file, 'file') };
}

export function parseSkillChange(value: unknown, tool: string): SkillItem {
  const skill = isObject(value) ? parseSkillItem(value.skill) : null;
  if (!skill) throw new Error(`The daemon answered ${tool} with something this window does not understand.`);
  return skill;
}

export function parseSkillSave(value: unknown): SkillSaveResult {
  if (!isObject(value) || value.saved !== true || !SHA256.test(str(value.sha256))) throw new Error('The daemon answered skills_update with something this window does not understand.');
  return { saved: true, sha256: str(value.sha256), backup: strOrNull(value.backup), skill: parseSkillItem(value.skill) };
}

export function parseSkillImport(value: unknown): SkillImportResult {
  if (!isObject(value) || typeof value.folder !== 'string' || !value.folder) throw new Error('The daemon answered skills_import with something this window does not understand.');
  return { imported: true, folder: value.folder, files: count(value.files), scripts: strings(value.scripts), replaced: value.replaced === true, backup: strOrNull(value.backup), skill: parseSkillItem(value.imported) };
}

/**
 * A refused tool call arrives as the daemon's JSON error text. Conflicts and "needs confirmation" are answers the screen handles,
 * so they are read back out of it; anything else becomes its plain message.
 */
export function readToolError(message: string): { error: string; conflict?: true; currentSha256?: string | null; scripts?: string[] } {
  try {
    const parsed: unknown = JSON.parse(message);
    if (isObject(parsed)) {
      const error = str(parsed.error, message);
      if (parsed.conflict === true) return { error, conflict: true, currentSha256: SHA256.test(str(parsed.currentSha256)) ? str(parsed.currentSha256) : null };
      if (parsed.needsConfirmation === 'confirmScripts') return { error, scripts: strings(parsed.scripts) };
      return { error };
    }
  } catch {
    // The main process cuts long error text at 400 characters, which can cut the JSON; the markers survive at its start.
    const error = /^\{"error":"((?:[^"\\]|\\.)*)/.exec(message)?.[1]?.replace(/\\(.)/g, '$1') ?? message;
    if (message.includes('"needsConfirmation":"confirmScripts"') || /confirmScripts: true/.test(error)) return { error, scripts: [] };
    return { error };
  }
  return { error: message };
}
