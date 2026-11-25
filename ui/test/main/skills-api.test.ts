// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { handleApi } from '../../electron/local-api';
import { handleSkillsApi, validateSkillsRequest } from '../../electron/skills-api';
import { parseSkillDetail, parseSkillItem, parseSkillsOverview, readToolError } from '../../shared/skills-api';

const ID = '0123456789abcdef';
const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);
const item = (over: Record<string, unknown> = {}) => ({ id: ID, name: 'pdf-tools', description: 'Reads PDFs.', folder: 'pdf-tools', relPath: 'pdf-tools', path: 'C:\\skills\\pdf-tools',
  root: 'user', writable: true, manifest: 'SKILL.md', valid: true, problem: null, warnings: [], enabled: true, enabledFlag: true, disabledOnDisk: false, categories: [], projects: [],
  tools: ['Read'], toolsUnavailable: 0, tags: [], requires: [], version: null, category: null, size: 10, modifiedAt: '2026-11-25T10:00:00.000Z', ...over });

describe('validateSkillsRequest: only the fixed shapes pass', () => {
  it('accepts each allowed shape and drops extra fields', () => {
    expect(validateSkillsRequest({ method: 'skills.list', tool: 'run_command' })).toEqual({ method: 'skills.list' });
    expect(validateSkillsRequest({ method: 'skills.get', id: ID })).toEqual({ method: 'skills.get', id: ID });
    expect(validateSkillsRequest({ method: 'skills.get', id: ID, file: 'references/guide.md' })).toEqual({ method: 'skills.get', id: ID, file: 'references/guide.md' });
    expect(validateSkillsRequest({ method: 'skills.save', id: ID, content: '---\nname: a\n---\n', expectedSha256: SHA, create: true })).toEqual({ method: 'skills.save', id: ID, content: '---\nname: a\n---\n', expectedSha256: SHA });
    expect(validateSkillsRequest({ method: 'skills.setEnabled', id: ID, enabled: false, mode: 'rename' })).toEqual({ method: 'skills.setEnabled', id: ID, enabled: false, mode: 'rename' });
    expect(validateSkillsRequest({ method: 'skills.setCategories', id: ID, categories: ['كتابة', 'Writing'] })).toEqual({ method: 'skills.setCategories', id: ID, categories: ['كتابة', 'Writing'] });
    expect(validateSkillsRequest({ method: 'skills.setProjects', id: ID, projects: ['G:\\PROJECTS\\app'] })).toEqual({ method: 'skills.setProjects', id: ID, projects: ['G:\\PROJECTS\\app'] });
    expect(validateSkillsRequest({ method: 'skills.import', source: 'C:\\Downloads\\s.zip', overwrite: false, confirmScripts: false })).toEqual({ method: 'skills.import', source: 'C:\\Downloads\\s.zip', overwrite: false, confirmScripts: false });
    expect(validateSkillsRequest({ method: 'skills.import', source: 'C:\\Downloads\\s', name: 'مساعد', overwrite: true, confirmScripts: true })).toMatchObject({ name: 'مساعد' });
  });

  it('rejects everything else', () => {
    for (const bad of [
      { method: 'skills.get' }, { method: 'skills.get', id: 'ABCDEF0123456789' }, { method: 'skills.get', id: '../../etc' }, { method: 'skills.get', id: ID, file: '../x.md' },
      { method: 'skills.get', id: ID, file: '/etc/passwd' }, { method: 'skills.get', id: ID, file: 'a:stream' }, { method: 'skills.get', id: ID, file: '' },
      { method: 'skills.save', id: ID, content: 'x' }, { method: 'skills.save', id: ID, content: 'x', expectedSha256: 'short' }, { method: 'skills.save', id: ID, content: 5, expectedSha256: SHA },
      { method: 'skills.save', id: ID, content: 'x'.repeat(256 * 1024 + 1), expectedSha256: SHA }, { method: 'skills.save', id: ID, content: 'a\0b', expectedSha256: SHA },
      { method: 'skills.setEnabled', id: ID, enabled: 'yes', mode: 'flag' }, { method: 'skills.setEnabled', id: ID, enabled: true }, { method: 'skills.setEnabled', id: ID, enabled: true, mode: 'delete' },
      { method: 'skills.setCategories', id: ID, categories: 'a' }, { method: 'skills.setCategories', id: ID, categories: ['x'.repeat(41)] }, { method: 'skills.setCategories', id: ID, categories: ['a\nb'] },
      { method: 'skills.setCategories', id: ID, categories: Array.from({ length: 21 }, (_, i) => `c${i}`) }, { method: 'skills.setProjects', id: ID, projects: ['relative\\path'] },
      { method: 'skills.setProjects', id: ID, projects: ['\\\\server\\share'] }, { method: 'skills.import', source: 'relative.zip', overwrite: false, confirmScripts: false },
      { method: 'skills.import', source: 'C:\\a.zip' }, { method: 'skills.import', source: 'C:\\a.zip', overwrite: false, confirmScripts: false, name: 'a/b' },
      { method: 'skills.delete', id: ID }, null, [], 'skills.list',
    ]) expect(validateSkillsRequest(bad), JSON.stringify(bad)?.slice(0, 80)).toBeNull();
  });
});

describe('parsers: missing and empty fields become safe defaults, malformed answers become errors', () => {
  it('fills defaults for a skill and drops entries without an id or a name', () => {
    const minimal = parseSkillItem({ id: ID, folder: 'only-folder' })!;
    expect(minimal).toMatchObject({ name: 'only-folder', description: '', tags: [], tools: [], valid: false, enabled: false, writable: false, categories: [], projects: [], modifiedAt: null });
    expect(minimal.problem).toMatch(/did not say why/);
    expect(parseSkillItem({ id: 'nope', name: 'x' })).toBeNull();
    expect(parseSkillItem({ id: ID })).toBeNull();
    expect(parseSkillItem(null)).toBeNull();
  });

  it('reads the off state with its example as text', () => {
    const off = parseSkillsOverview({ enabled: false, reason: 'off', howToEnable: 'add it', example: { skills: { roots: [] } } });
    expect(off).toEqual({ enabled: false, reason: 'off', howToEnable: 'add it', example: '{\n  "skills": {\n    "roots": []\n  }\n}' });
    expect(parseSkillsOverview({ enabled: false })).toMatchObject({ enabled: false, example: '' });
  });

  it('keeps the valid skills of a list and refuses something that is not one', () => {
    const list = parseSkillsOverview({ enabled: true, roots: [{ label: 'user', path: 'C:\\s', writable: true, exists: true }, { path: 'no label' }], skills: [item(), { id: 'bad' }], problems: [{ path: 'C:\\s\\x', reason: 'link' }, 7] });
    expect(list.enabled && list.skills.map((skill) => skill.name)).toEqual(['pdf-tools']);
    expect(list.enabled && list.roots).toHaveLength(1);
    expect(list.enabled && list.problems).toEqual([{ path: 'C:\\s\\x', reason: 'link' }]);
    expect(list.enabled && list.importDir).toBeNull();
    expect(() => parseSkillsOverview({ enabled: true })).toThrow(/does not understand/);
    expect(() => parseSkillsOverview([])).toThrow(/does not understand/);
  });

  it('requires a usable manifest with a sha in the detail', () => {
    const detail = parseSkillDetail({ skill: item(), manifest: { file: 'SKILL.md', content: 'x', sha256: SHA, lineEnding: 'crlf' }, toolRequirements: [{ declared: 'Read', status: 'equivalent', provides: ['fs_read'] }, { declared: 'X', status: 'weird' }, {}] });
    expect(detail.manifest.lineEnding).toBe('crlf');
    expect(detail.toolRequirements.map((entry) => entry.status)).toEqual(['equivalent', 'unavailable']);
    expect(detail.files).toEqual([]);
    expect(detail.file).toBeNull();
    expect(() => parseSkillDetail({ skill: item(), manifest: { content: 'x', sha256: 'nope' } })).toThrow(/usable SKILL.md/);
  });

  it('reads conflicts and confirmations out of the daemon\'s error text, also when it was cut short', () => {
    expect(readToolError(JSON.stringify({ error: 'Conflict: changed', conflict: true, currentSha256: SHA2 }))).toEqual({ error: 'Conflict: changed', conflict: true, currentSha256: SHA2 });
    expect(readToolError(JSON.stringify({ error: 'has scripts', scripts: ['a.ps1'], needsConfirmation: 'confirmScripts' }))).toEqual({ error: 'has scripts', scripts: ['a.ps1'] });
    const long = JSON.stringify({ error: 'The import contains programs or scripts (a.ps1, b.ps1); pass confirmScripts: true to accept them', scripts: Array.from({ length: 50 }, (_, i) => `s${i}.ps1`), needsConfirmation: 'confirmScripts' }).slice(0, 400);
    expect(readToolError(long)).toMatchObject({ scripts: [], error: expect.stringContaining('pass confirmScripts') });
    expect(readToolError('{"error":"Unknown skill id"}')).toEqual({ error: 'Unknown skill id' });
    expect(readToolError('plain text')).toEqual({ error: 'plain text' });
  });
});

describe('handleSkillsApi: each request maps to one skills tool', () => {
  it('calls the right tool with exactly the validated arguments', async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const call = async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      if (name === 'skills_list') return { enabled: true, roots: [], skills: [item()] };
      if (name === 'skills_get') return { skill: item(), manifest: { content: 'x', sha256: SHA } };
      if (name === 'skills_update') return { saved: true, sha256: SHA2, skill: item() };
      if (name === 'skills_import') return { folder: 'pdf-tools', files: 3, scripts: [], replaced: false, imported: item() };
      return { skill: item({ enabled: false }) };
    };
    expect(await handleSkillsApi({ method: 'skills.list' }, call)).toMatchObject({ ok: true });
    expect(await handleSkillsApi({ method: 'skills.get', id: ID, file: 'a.md' }, call)).toMatchObject({ ok: true });
    expect(await handleSkillsApi({ method: 'skills.save', id: ID, content: 'new', expectedSha256: SHA }, call)).toMatchObject({ ok: true, value: { saved: true, sha256: SHA2 } });
    expect(await handleSkillsApi({ method: 'skills.setEnabled', id: ID, enabled: false, mode: 'flag' }, call)).toMatchObject({ ok: true, value: { enabled: false } });
    await handleSkillsApi({ method: 'skills.setCategories', id: ID, categories: ['a'] }, call);
    await handleSkillsApi({ method: 'skills.setProjects', id: ID, projects: [] }, call);
    expect(await handleSkillsApi({ method: 'skills.import', source: 'C:\\in\\s.zip', overwrite: false, confirmScripts: false }, call)).toMatchObject({ ok: true, value: { imported: true, folder: 'pdf-tools', files: 3 } });
    expect(calls).toEqual([
      ['skills_list', {}], ['skills_get', { id: ID, file: 'a.md' }], ['skills_update', { id: ID, content: 'new', expectedSha256: SHA }],
      ['skills_set_enabled', { id: ID, enabled: false, mode: 'flag' }], ['skills_set_categories', { id: ID, categories: ['a'] }], ['skills_set_projects', { id: ID, projects: [] }],
      ['skills_import', { source: 'C:\\in\\s.zip', overwrite: false, confirmScripts: false }],
    ]);
  });

  it('turns a conflict into an answer, scripts into a confirmation, other refusals into plain errors', async () => {
    const refuse = (body: unknown) => async () => { throw new Error(JSON.stringify(body)); };
    expect(await handleSkillsApi({ method: 'skills.save', id: ID, content: 'x', expectedSha256: SHA }, refuse({ error: 'Conflict', conflict: true, currentSha256: SHA2 })))
      .toEqual({ ok: true, value: { saved: false, conflict: true, currentSha256: SHA2 } });
    expect(await handleSkillsApi({ method: 'skills.import', source: 'C:\\in', overwrite: false, confirmScripts: false }, refuse({ error: 'scripts', scripts: ['run.ps1'], needsConfirmation: 'confirmScripts' })))
      .toEqual({ ok: true, value: { imported: false, needsConfirmation: true, scripts: ['run.ps1'] } });
    expect(await handleSkillsApi({ method: 'skills.save', id: ID, content: 'x', expectedSha256: SHA }, refuse({ error: 'The new SKILL.md is not valid: the frontmatter needs a "description"' })))
      .toEqual({ ok: false, error: 'The new SKILL.md is not valid: the frontmatter needs a "description"' });
    expect(await handleSkillsApi({ method: 'skills.list' }, async () => ({ enabled: 'maybe' }))).toMatchObject({ ok: false, error: expect.stringContaining('does not understand') });
  });

  it('refuses an invalid request without calling the daemon, and local-api routes skills requests here', async () => {
    let called = 0;
    const call = async () => { called += 1; return { enabled: false, reason: 'off' }; };
    expect(await handleSkillsApi({ method: 'skills.get', id: 'x' }, call)).toMatchObject({ ok: false });
    expect(await handleApi({ method: 'skills.setEnabled', id: ID, enabled: true, mode: 'everything' }, call)).toMatchObject({ ok: false });
    expect(called).toBe(0);
    expect(await handleApi({ method: 'skills.list' }, call)).toEqual({ ok: true, value: { enabled: false, reason: 'off', howToEnable: '', example: '' } });
    expect(called).toBe(1);
  });
});
