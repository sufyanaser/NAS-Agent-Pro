// Pure logic of the Skills Manager screen: filtering, category and project edits, line endings and the SKILL.md editor's states.
// Kept apart from the component so each rule is tested on its own.
import type { SkillItem, SkillText } from '../../shared/skills-api';

export type StateFilter = 'all' | 'enabled' | 'disabled' | 'invalid';

const fold = (text: string): string => text.normalize('NFKC').toLocaleLowerCase();

export function filterSkills(skills: SkillItem[], filter: { query: string; state: StateFilter; category: string }): SkillItem[] {
  const query = fold(filter.query.trim());
  const category = fold(filter.category);
  return skills.filter((skill) => {
    if (filter.state === 'enabled' && !(skill.valid && skill.enabled)) return false;
    if (filter.state === 'disabled' && !(skill.valid && !skill.enabled)) return false;
    if (filter.state === 'invalid' && skill.valid) return false;
    if (category && ![...skill.categories, skill.category ?? '', ...skill.tags].some((item) => fold(item) === category)) return false;
    if (query && ![skill.name, skill.description, skill.folder, skill.relPath, skill.root, ...skill.tags, ...skill.categories].some((item) => fold(item).includes(query))) return false;
    return true;
  });
}

/** Adds a category if it is new (compared without case), 1 to 40 characters, and the skill has fewer than 20. null means refused. */
export function addCategory(current: string[], value: string): string[] | null {
  const clean = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!clean || clean.length > 40 || /\p{Cc}/u.test(clean) || current.length >= 20) return null;
  if (current.some((item) => fold(item) === fold(clean))) return null;
  return [...current, clean];
}

/** An absolute Windows folder path the daemon will check again; trailing separators are removed so duplicates compare equal. */
export function addProject(current: string[], value: string): string[] | null {
  const clean = value.trim().replace(/[\\/]+$/, '');
  const path = /^[A-Za-z]:$/.test(clean) ? `${clean}\\` : clean;
  if (!/^[A-Za-z]:\\/.test(path) || path.length > 500 || /\p{Cc}/u.test(path) || current.length >= 50) return null;
  if (current.some((item) => item.toLowerCase() === path.toLowerCase())) return null;
  return [...current, path];
}

export const isAbsolutePath = (value: string): boolean => /^[A-Za-z]:\\./.test(value.trim()) && !/\p{Cc}/u.test(value);

/** A textarea always gives "\n"; a file that used "\r\n" is saved with "\r\n" again so an edit does not rewrite every line. */
export const toLf = (text: string): string => text.replace(/\r\n?/g, '\n');
export const withLineEnding = (text: string, ending: 'crlf' | 'lf'): string => (ending === 'crlf' ? toLf(text).replace(/\n/g, '\r\n') : toLf(text));

export type EditorState =
  | { mode: 'closed' }
  | { mode: 'editing'; base: SkillText; draft: string; status: 'idle' | 'saving' | 'saved' | 'conflict' | 'failed'; currentSha256: string | null; error: string | null; restored: boolean };

export type EditorAction =
  | { type: 'open'; base: SkillText; draft?: string }
  | { type: 'change'; draft: string }
  | { type: 'saving' }
  | { type: 'saved'; sha256: string }
  | { type: 'conflict'; currentSha256: string | null }
  | { type: 'failed'; error: string }
  | { type: 'reload'; base: SkillText }
  | { type: 'dismiss' }
  | { type: 'close' };

export const isDirty = (state: EditorState): boolean => state.mode === 'editing' && toLf(state.draft) !== toLf(state.base.content);

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'open': return { mode: 'editing', base: action.base, draft: toLf(action.draft ?? action.base.content), status: 'idle', currentSha256: null, error: null, restored: action.draft !== undefined };
    case 'close': return { mode: 'closed' };
  }
  if (state.mode !== 'editing') return state;
  switch (action.type) {
    case 'change': return { ...state, draft: action.draft, status: state.status === 'saving' ? 'saving' : state.status === 'conflict' ? 'conflict' : 'idle', error: null, restored: false };
    case 'saving': return { ...state, status: 'saving', error: null };
    // What was saved becomes the new base, so the editor is clean and the next save uses the new sha.
    case 'saved': return { ...state, base: { ...state.base, content: state.draft, sha256: action.sha256 }, status: 'saved', currentSha256: null, error: null };
    case 'conflict': return { ...state, status: 'conflict', currentSha256: action.currentSha256 };
    case 'failed': return { ...state, status: 'failed', error: action.error };
    case 'reload': return { ...state, base: action.base, draft: toLf(action.base.content), status: 'idle', currentSha256: null, error: null, restored: false };
    // Closing the conflict notice keeps the old base: the next save meets the same conflict again, so nothing is lost silently.
    case 'dismiss': return { ...state, status: 'idle', error: null };
  }
  return state;
}

/** The sha the next save must name: the file's current sha when the owner chose to overwrite after a conflict, otherwise the one read. */
export const saveSha = (state: EditorState, overwrite: boolean): string | null =>
  state.mode !== 'editing' ? null : overwrite ? state.currentSha256 : state.base.sha256;

/**
 * Unsaved drafts outlive the screen (leaving the Skills page and coming back keeps them) but not the window: they are held in memory
 * only, keyed by skill, together with the version they were based on, so a save after a change on disk still meets the conflict check.
 */
const drafts = new Map<string, { base: SkillText; draft: string }>();
export const draftStore = {
  get: (id: string) => drafts.get(id),
  set: (id: string, base: SkillText, draft: string) => { drafts.set(id, { base, draft }); },
  clear: (id: string) => { drafts.delete(id); },
  clearAll: () => { drafts.clear(); },
};
