import { describe, expect, it } from 'vitest';
import type { SkillItem, SkillText } from '../../shared/skills-api';
import { addCategory, addProject, editorReducer, filterSkills, isAbsolutePath, isDirty, saveSha, toLf, withLineEnding, type EditorState } from '../../src/screens/skills-logic';

const skill = (over: Partial<SkillItem>): SkillItem => ({ id: '0123456789abcdef', name: 'x', description: '', version: null, category: null, tags: [], tools: [], requires: [], folder: 'x', relPath: 'x',
  path: 'C:\\s\\x', root: 'user', writable: true, manifest: 'SKILL.md', valid: true, problem: null, warnings: [], enabled: true, enabledFlag: true, disabledOnDisk: false, categories: [], projects: [],
  toolsUnavailable: 0, size: 1, modifiedAt: null, ...over });

describe('filterSkills', () => {
  const all = [
    skill({ id: '1'.repeat(16), name: 'pdf-tools', description: 'Reads PDFs', tags: ['documents'] }),
    skill({ id: '2'.repeat(16), name: 'كاتب', description: 'يكتب نصوصاً عربية', categories: ['كتابة'], enabled: false }),
    skill({ id: '3'.repeat(16), name: 'broken', valid: false, enabled: false }),
    skill({ id: '4'.repeat(16), name: 'Deploy', category: 'Ops', root: 'project' }),
  ];
  const names = (filter: Partial<{ query: string; state: 'all' | 'enabled' | 'disabled' | 'invalid'; category: string }>) =>
    filterSkills(all, { query: '', state: 'all', category: '', ...filter }).map((entry) => entry.name);

  it('filters by state; an invalid skill counts as invalid, not as disabled', () => {
    expect(names({ state: 'enabled' })).toEqual(['pdf-tools', 'Deploy']);
    expect(names({ state: 'disabled' })).toEqual(['كاتب']);
    expect(names({ state: 'invalid' })).toEqual(['broken']);
  });

  it('searches name, description, tags, categories and root, without case, Arabic included', () => {
    expect(names({ query: 'PDF' })).toEqual(['pdf-tools']);
    expect(names({ query: 'عربية' })).toEqual(['كاتب']);
    expect(names({ query: 'documents' })).toEqual(['pdf-tools']);
    expect(names({ query: 'project' })).toEqual(['Deploy']);
    expect(names({ query: '  ' })).toHaveLength(4);
  });

  it('matches a category against owner categories, the frontmatter category and tags', () => {
    expect(names({ category: 'كتابة' })).toEqual(['كاتب']);
    expect(names({ category: 'ops' })).toEqual(['Deploy']);
    expect(names({ category: 'Documents' })).toEqual(['pdf-tools']);
  });
});

describe('category and project edits', () => {
  it('adds a trimmed, new category and refuses duplicates, empties, long ones and the 21st', () => {
    expect(addCategory(['Writing'], '  كتابة   عربية ')).toEqual(['Writing', 'كتابة عربية']);
    expect(addCategory(['Writing'], 'writing')).toBeNull();
    expect(addCategory([], '   ')).toBeNull();
    expect(addCategory([], 'x'.repeat(41))).toBeNull();
    expect(addCategory(Array.from({ length: 20 }, (_, i) => `c${i}`), 'new')).toBeNull();
  });

  it('adds an absolute project folder once, without a trailing separator', () => {
    expect(addProject([], 'G:\\PROJECTS\\app\\')).toEqual(['G:\\PROJECTS\\app']);
    expect(addProject(['G:\\PROJECTS\\app'], 'g:\\projects\\APP')).toBeNull();
    expect(addProject([], 'G:')).toEqual(['G:\\']);
    expect(addProject([], 'relative\\x')).toBeNull();
    expect(addProject([], '\\\\server\\share')).toBeNull();
    expect(isAbsolutePath('C:\\Downloads\\s.zip')).toBe(true);
    expect(isAbsolutePath('s.zip')).toBe(false);
    expect(isAbsolutePath('C:\\')).toBe(false);
  });
});

describe('line endings', () => {
  it('saves a CRLF file with CRLF again and an LF file with LF', () => {
    expect(withLineEnding('a\nb\n', 'crlf')).toBe('a\r\nb\r\n');
    expect(withLineEnding('a\r\nb', 'crlf')).toBe('a\r\nb');
    expect(withLineEnding('a\r\nb', 'lf')).toBe('a\nb');
    expect(toLf('a\rb\r\nc')).toBe('a\nb\nc');
  });
});

describe('SKILL.md editor states', () => {
  const base: SkillText = { file: 'SKILL.md', content: '---\r\nname: a\r\n---\r\n', sha256: 'a'.repeat(64), lineEnding: 'crlf' };
  const open = editorReducer({ mode: 'closed' }, { type: 'open', base });

  it('opens clean (CRLF and LF compare equal) and becomes dirty on a real change', () => {
    expect(open.mode).toBe('editing');
    expect(isDirty(open)).toBe(false);
    expect(isDirty(editorReducer(open, { type: 'change', draft: '---\nname: a\n---\n' }))).toBe(false);
    expect(isDirty(editorReducer(open, { type: 'change', draft: '---\nname: b\n---\n' }))).toBe(true);
  });

  it('a save makes the saved text the new base with the new sha, so the next save names it', () => {
    let state: EditorState = editorReducer(open, { type: 'change', draft: 'changed' });
    state = editorReducer(state, { type: 'saving' });
    state = editorReducer(state, { type: 'saved', sha256: 'b'.repeat(64) });
    expect(isDirty(state)).toBe(false);
    expect(saveSha(state, false)).toBe('b'.repeat(64));
    expect(state.mode === 'editing' && state.status).toBe('saved');
  });

  it('a conflict keeps the draft; overwrite uses the current sha, dismiss keeps the old base, reload discards the draft', () => {
    let state: EditorState = editorReducer(open, { type: 'change', draft: 'mine' });
    state = editorReducer(state, { type: 'conflict', currentSha256: 'c'.repeat(64) });
    expect(state.mode === 'editing' && state.draft).toBe('mine');
    expect(saveSha(state, true)).toBe('c'.repeat(64));
    expect(saveSha(state, false)).toBe('a'.repeat(64));
    const dismissed = editorReducer(state, { type: 'dismiss' });
    expect(dismissed.mode === 'editing' && dismissed.status).toBe('idle');
    expect(saveSha(dismissed, false), 'the next save meets the same conflict').toBe('a'.repeat(64));
    const reloaded = editorReducer(state, { type: 'reload', base: { ...base, content: 'theirs', sha256: 'c'.repeat(64) } });
    expect(reloaded.mode === 'editing' && reloaded.draft).toBe('theirs');
    expect(isDirty(reloaded)).toBe(false);
    expect(saveSha(editorReducer(state, { type: 'conflict', currentSha256: null }), true)).toBeNull();
  });

  it('a failure keeps the draft and shows the reason; a restored draft says so until the next change', () => {
    const failed = editorReducer(editorReducer(open, { type: 'change', draft: 'bad' }), { type: 'failed', error: 'not valid' });
    expect(failed.mode === 'editing' && [failed.draft, failed.error]).toEqual(['bad', 'not valid']);
    const restored = editorReducer({ mode: 'closed' }, { type: 'open', base, draft: 'kept' });
    expect(restored.mode === 'editing' && restored.restored).toBe(true);
    const typed = editorReducer(restored, { type: 'change', draft: 'kept2' });
    expect(typed.mode === 'editing' && typed.restored).toBe(false);
    expect(editorReducer(typed, { type: 'close' })).toEqual({ mode: 'closed' });
    expect(editorReducer({ mode: 'closed' }, { type: 'change', draft: 'x' })).toEqual({ mode: 'closed' });
  });
});
