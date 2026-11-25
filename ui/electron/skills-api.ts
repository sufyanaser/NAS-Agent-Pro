import {
  type SkillsRequest, type SkillsResults, MANIFEST_MAX_BYTES, SHA256, SKILL_ID, parseSkillChange, parseSkillDetail, parseSkillImport, parseSkillSave, parseSkillsOverview, readToolError,
} from '../shared/skills-api.js';
import type { ApiReply } from '../shared/api.js';

type CallTool = (name: string, args: Record<string, unknown>) => Promise<unknown>;

// Paths the window may send: absolute Windows paths (drive letter), no NUL or control characters, no device or stream tricks.
// The daemon applies its own path guard again; this only keeps obviously wrong input from reaching it.
const ABSOLUTE = /^[A-Za-z]:\\(?!.*[\p{Cc}]).{0,496}$/u;
const RELATIVE_FILE = /^(?![\\/])(?!.*\.\.)(?!.*[\p{Cc}:*?"<>|]).{1,300}$/u;
const LABEL = /^(?!.*\p{Cc}).{1,40}$/u;

const METHODS = new Set(['skills.list', 'skills.get', 'skills.save', 'skills.setEnabled', 'skills.setCategories', 'skills.setProjects', 'skills.import']);

export function isSkillsRequest(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && METHODS.has(String((value as { method?: unknown }).method));
}

/** Checks an untrusted request from the renderer. Returns null unless it is exactly one of the allowed shapes; extra fields are dropped. */
export function validateSkillsRequest(value: unknown): SkillsRequest | null {
  if (!isSkillsRequest(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' && SKILL_ID.test(raw.id) ? raw.id : null;
  switch (raw.method) {
    case 'skills.list': return { method: 'skills.list' };
    case 'skills.get':
      if (!id) return null;
      if (raw.file === undefined) return { method: 'skills.get', id };
      return typeof raw.file === 'string' && RELATIVE_FILE.test(raw.file) ? { method: 'skills.get', id, file: raw.file } : null;
    case 'skills.save':
      if (!id || typeof raw.content !== 'string' || typeof raw.expectedSha256 !== 'string' || !SHA256.test(raw.expectedSha256)) return null;
      if (new TextEncoder().encode(raw.content).length > MANIFEST_MAX_BYTES || raw.content.includes('\0')) return null;
      return { method: 'skills.save', id, content: raw.content, expectedSha256: raw.expectedSha256 };
    case 'skills.setEnabled':
      if (!id || typeof raw.enabled !== 'boolean' || (raw.mode !== 'flag' && raw.mode !== 'rename')) return null;
      return { method: 'skills.setEnabled', id, enabled: raw.enabled, mode: raw.mode };
    case 'skills.setCategories':
      if (!id || !Array.isArray(raw.categories) || raw.categories.length > 20 || !raw.categories.every((item) => typeof item === 'string' && LABEL.test(item))) return null;
      return { method: 'skills.setCategories', id, categories: raw.categories as string[] };
    case 'skills.setProjects':
      if (!id || !Array.isArray(raw.projects) || raw.projects.length > 50 || !raw.projects.every((item) => typeof item === 'string' && ABSOLUTE.test(item))) return null;
      return { method: 'skills.setProjects', id, projects: raw.projects as string[] };
    case 'skills.import': {
      if (typeof raw.source !== 'string' || !ABSOLUTE.test(raw.source) || typeof raw.overwrite !== 'boolean' || typeof raw.confirmScripts !== 'boolean') return null;
      if (raw.name !== undefined && (typeof raw.name !== 'string' || !/^(?!.*[\p{Cc}<>:"/\\|?*]).{1,64}$/u.test(raw.name))) return null;
      return { method: 'skills.import', source: raw.source, ...(raw.name !== undefined ? { name: raw.name as string } : {}), overwrite: raw.overwrite, confirmScripts: raw.confirmScripts };
    }
    default: return null;
  }
}

/** Runs one validated Skills request through the daemon's skills_* tools and re-validates the answer. */
export async function handleSkillsApi(value: unknown, call: CallTool): Promise<ApiReply<SkillsResults[keyof SkillsResults]>> {
  const request = validateSkillsRequest(value);
  if (!request) return { ok: false, error: 'This request is not one the desktop window is allowed to make.' };
  try {
    switch (request.method) {
      case 'skills.list': return { ok: true, value: parseSkillsOverview(await call('skills_list', {})) };
      case 'skills.get': return { ok: true, value: parseSkillDetail(await call('skills_get', request.file ? { id: request.id, file: request.file } : { id: request.id })) };
      case 'skills.save':
        try { return { ok: true, value: parseSkillSave(await call('skills_update', { id: request.id, content: request.content, expectedSha256: request.expectedSha256 })) }; }
        catch (error) {
          const refused = readToolError(error instanceof Error ? error.message : String(error));
          if (refused.conflict) return { ok: true, value: { saved: false, conflict: true, currentSha256: refused.currentSha256 ?? null } };
          throw new Error(refused.error);
        }
      case 'skills.setEnabled': return { ok: true, value: parseSkillChange(await call('skills_set_enabled', { id: request.id, enabled: request.enabled, mode: request.mode }), 'skills_set_enabled') };
      case 'skills.setCategories': return { ok: true, value: parseSkillChange(await call('skills_set_categories', { id: request.id, categories: request.categories }), 'skills_set_categories') };
      case 'skills.setProjects': return { ok: true, value: parseSkillChange(await call('skills_set_projects', { id: request.id, projects: request.projects }), 'skills_set_projects') };
      case 'skills.import': {
        const args = { source: request.source, ...(request.name ? { name: request.name } : {}), overwrite: request.overwrite, confirmScripts: request.confirmScripts };
        try { return { ok: true, value: parseSkillImport(await call('skills_import', args)) }; }
        catch (error) {
          const refused = readToolError(error instanceof Error ? error.message : String(error));
          if (refused.scripts && !request.confirmScripts) return { ok: true, value: { imported: false, needsConfirmation: true, scripts: refused.scripts } };
          throw new Error(refused.error);
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: readToolError(message).error.slice(0, 400) };
  }
}
