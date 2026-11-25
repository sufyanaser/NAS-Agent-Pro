import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge } from '../../shared/contracts';
import type { SkillDetail, SkillItem, SkillsOverview } from '../../shared/skills-api';
import { draftStore } from '../../src/screens/skills-logic';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };
const P = '1111111111111111';
const R = '2222222222222222';
const BAD = '3333333333333333';
const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);
const SHA3 = 'c'.repeat(64);

const skill = (id: string, over: Partial<SkillItem> = {}): SkillItem => ({ id, name: 'pdf-tools', description: 'Reads PDF files and fills forms.', version: '1.0', category: 'documents', tags: ['pdf'],
  tools: ['Read', 'WebSearch'], requires: [], folder: 'pdf-tools', relPath: 'pdf-tools', path: 'C:\\Users\\me\\.claude\\skills\\pdf-tools', root: 'user', writable: true, manifest: 'SKILL.md',
  valid: true, problem: null, warnings: [], enabled: true, enabledFlag: true, disabledOnDisk: false, categories: [], projects: [], toolsUnavailable: 1, size: 120, modifiedAt: '2026-11-25T10:00:00.000Z', ...over });

const skills = [
  skill(P),
  skill(R, { name: 'كاتب-عربي', description: 'يكتب نصوصاً عربية واضحة.', root: 'project', writable: false, folder: 'arabic', tools: [], toolsUnavailable: 0, enabled: false, path: 'G:\\work\\.claude\\skills\\arabic' }),
  skill(BAD, { name: 'broken', description: '', valid: false, problem: 'the frontmatter needs a "description"', enabled: false, tools: [], toolsUnavailable: 0, folder: 'broken' }),
];
const overview: SkillsOverview = { enabled: true, importDir: 'C:\\Users\\me\\.claude\\skills', truncated: false, total: 3, categories: ['documents'], projectCandidates: ['G:\\PROJECTS\\app'],
  roots: [{ label: 'user', path: 'C:\\Users\\me\\.claude\\skills', writable: true, exists: true, problem: null, skills: 2, importTarget: true },
    { label: 'project', path: 'G:\\work\\.claude\\skills', writable: false, exists: true, problem: null, skills: 1, importTarget: false }],
  skills, problems: [{ path: 'C:\\Users\\me\\.claude\\skills\\figma-build', reason: 'link or junction pointing outside the skills root; not followed' }] };

const manifest = '---\r\nname: pdf-tools\r\ndescription: Reads PDF files and fills forms.\r\n---\r\n# PDF tools\r\n';
const detail = (item: SkillItem, content = manifest, sha = SHA): SkillDetail => ({ skill: item, frontmatter: { name: item.name }, manifest: { file: 'SKILL.md', content, sha256: sha, lineEnding: 'crlf' },
  files: [{ path: 'SKILL.md', size: 120, text: true, script: false }, { path: 'scripts/run.ps1', size: 20, text: true, script: true }], hiddenFiles: 1, filesTruncated: false, file: null,
  toolRequirements: item.tools.map((declared) => ({ declared, status: declared === 'Read' ? 'equivalent' : 'unavailable', provides: declared === 'Read' ? ['fs_read'] : [], note: declared === 'Read' ? 'NAS session file tool' : 'no NAS tool of that name' })) });

type Handler = (request: ApiRequest) => ApiReply<unknown> | undefined;
interface Fake { requests: ApiRequest[]; bridge: NasBridge }

function fake(handler: Handler, lang: 'en' | 'ar' = 'en'): Fake {
  const requests: ApiRequest[] = [];
  const base = (request: ApiRequest): ApiReply<unknown> => {
    const answer = handler(request);
    if (answer) return answer;
    if (request.method === 'skills.list') return { ok: true, value: overview };
    if (request.method === 'skills.get') {
      const found = skills.find((entry) => entry.id === request.id)!;
      return { ok: true, value: request.file ? { ...detail(found), file: { file: request.file, content: 'Write-Host hi', sha256: SHA, lineEnding: 'lf' } } : detail(found) };
    }
    return { ok: false, error: 'unexpected' };
  };
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: ONLINE, feed: [], settings: { ...DEFAULT_SETTINGS, language: lang }, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control: async () => ({ ok: false as const, error: 'not used' }), openApp: () => undefined,
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    setSettings: async (next) => next,
    request: (async (request: ApiRequest) => { requests.push(request); return base(request); }) as NasBridge['request'],
  };
  return { requests, bridge };
}

async function open(f: Fake): Promise<void> {
  window.location.hash = '#/skills';
  render(<AppStateProvider bridge={f.bridge}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation');
  await act(async () => { await Promise.resolve(); });
}

const pick = async (name: RegExp | string) => { fireEvent.click(await screen.findByRole('button', { name })); await screen.findByRole('heading', { level: 3, name }); };

beforeEach(() => { window.location.hash = ''; draftStore.clearAll(); });

describe('Skills screen', () => {
  it('feature off: says so and shows the daemon\'s example config, with no controls that would do nothing', async () => {
    const f = fake((request) => (request.method === 'skills.list' ? { ok: true, value: { enabled: false, reason: 'The Skills Manager is off.', howToEnable: 'Add a "skills" section.', example: '{\n  "skills": { "roots": [] }\n}' } } : undefined));
    await open(f);
    expect(await screen.findByRole('heading', { name: 'The Skills Manager is off' })).toBeInTheDocument();
    expect(screen.getByText(/"roots": \[\]/)).toBeInTheDocument();
    // One explanation (the daemon's own, written for this PC), not ours and the daemon's one after the other.
    expect(screen.getByText('The Skills Manager is off. Add a "skills" section.')).toBeInTheDocument();
    expect(screen.queryByText(/never changes the config/)).toBeNull();
    const main = screen.getByRole('main');
    expect(within(main).queryAllByRole('button')).toHaveLength(0);
    expect(within(main).queryAllByRole('textbox')).toHaveLength(0);
  });

  it('lists the real skills densely with roots, problems, filters and a detail pane with tool availability', async () => {
    const f = fake(() => undefined);
    await open(f);
    expect(await screen.findByText('3 of 3 skills shown')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Skills' })).toBeInTheDocument();
    expect(screen.getByText(/Discovery problems \(1\)/)).toBeInTheDocument();
    expect(screen.getByText('1 not offered')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Invalid' }));
    expect(screen.getByText('1 of 3 skills shown')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search skills' }), { target: { value: 'عربية' } });
    expect(screen.getByText('1 of 3 skills shown')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search skills' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Category' }), { target: { value: 'documents' } });
    expect(screen.getByText('3 of 3 skills shown')).toBeInTheDocument(); // the fixtures all carry the frontmatter category
    await pick('pdf-tools');
    const table = screen.getByRole('table', { name: 'Tool requirements' });
    expect(within(table).getByText('Read')).toBeInTheDocument();
    expect(within(table).getByText('NAS equivalent')).toBeInTheDocument();
    expect(within(table).getByText('Not offered')).toBeInTheDocument();
    expect(screen.getByText('1 credential-looking files are hidden.')).toBeInTheDocument();
    expect(screen.getByText('program or script')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View scripts/run.ps1' }));
    expect(await screen.findByText('Write-Host hi')).toBeInTheDocument();
    expect(f.requests).toContainEqual({ method: 'skills.get', id: P, file: 'scripts/run.ps1' });
    for (const button of within(screen.getByRole('main')).getAllByRole('button')) expect(button).toHaveAccessibleName();
  });

  it('a read-only skill cannot be edited; an invalid one shows why', async () => {
    await open(fake(() => undefined));
    await pick('كاتب-عربي');
    expect(screen.getByText(/read-only folder/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit SKILL.md' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /rename SKILL.md/ })).toBeNull();
    await pick('broken');
    expect(screen.getByRole('alert')).toHaveTextContent('SKILL.md could not be read: the frontmatter needs a "description"');
  });

  it('saves SKILL.md with the sha it read and the file\'s CRLF line endings', async () => {
    const f = fake((request) => (request.method === 'skills.save' ? { ok: true, value: { saved: true, sha256: SHA2, backup: 'skill-backups/x', skill: skills[0] } } : undefined));
    await open(f);
    await pick('pdf-tools');
    fireEvent.click(screen.getByRole('button', { name: 'Edit SKILL.md' }));
    const editor = screen.getByRole('textbox', { name: 'Content of SKILL.md' });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(editor, { target: { value: (editor as HTMLTextAreaElement).value.replace('# PDF tools', '# PDF tools v2') } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Saved\. The daemon kept a backup/)).toBeInTheDocument();
    const save = f.requests.find((request) => request.method === 'skills.save') as Extract<ApiRequest, { method: 'skills.save' }>;
    expect(save.expectedSha256).toBe(SHA);
    expect(save.content).toBe(manifest.replace('# PDF tools', '# PDF tools v2'));
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('a conflict keeps the edits and offers to overwrite with the current sha or to load the disk version', async () => {
    let saves = 0;
    const f = fake((request) => {
      if (request.method !== 'skills.save') return undefined;
      saves += 1;
      return saves === 1 ? { ok: true, value: { saved: false, conflict: true, currentSha256: SHA3 } } : { ok: true, value: { saved: true, sha256: SHA2, backup: null, skill: skills[0] } };
    });
    await open(f);
    await pick('pdf-tools');
    fireEvent.click(screen.getByRole('button', { name: 'Edit SKILL.md' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Content of SKILL.md' }), { target: { value: 'my version' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog', { name: /changed on disk/ });
    expect(screen.getByRole('textbox', { name: 'Content of SKILL.md' })).toHaveValue('my version');
    expect(within(dialog).getByRole('button', { name: 'Keep editing' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save my version over it' }));
    await screen.findByText(/Saved\./);
    const second = f.requests.filter((request) => request.method === 'skills.save')[1] as Extract<ApiRequest, { method: 'skills.save' }>;
    expect(second.expectedSha256).toBe(SHA3);
    expect(second.content).toBe('my version');
  });

  it('guards unsaved edits when switching skills, and keeps a draft when leaving the screen', async () => {
    const f = fake(() => undefined);
    await open(f);
    await pick('pdf-tools');
    fireEvent.click(screen.getByRole('button', { name: 'Edit SKILL.md' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Content of SKILL.md' }), { target: { value: 'draft text' } });
    fireEvent.click(screen.getByRole('button', { name: 'broken' }));
    const dialog = await screen.findByRole('alertdialog', { name: /unsaved changes/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('textbox', { name: 'Content of SKILL.md' })).toHaveValue('draft text');
    expect(draftStore.get(P)?.draft).toBe('draft text');
    fireEvent.click(screen.getByRole('button', { name: 'broken' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'broken' })).toBeInTheDocument();
    expect(draftStore.get(P)).toBeUndefined();
  });

  it('restores a draft kept from earlier', async () => {
    draftStore.set(P, { file: 'SKILL.md', content: manifest, sha256: SHA, lineEnding: 'crlf' }, 'kept from before');
    await open(fake(() => undefined));
    await pick('pdf-tools');
    expect(screen.getByRole('textbox', { name: 'Content of SKILL.md' })).toHaveValue('kept from before');
    expect(screen.getByText(/were restored/)).toBeInTheDocument();
  });

  it('disables by flag or by renaming SKILL.md, and edits categories and projects through the daemon', async () => {
    const f = fake((request) => {
      if (request.method === 'skills.setEnabled' || request.method === 'skills.setCategories' || request.method === 'skills.setProjects') return { ok: true, value: skills[0] };
      return undefined;
    });
    await open(f);
    await pick('pdf-tools');
    fireEvent.click(screen.getByRole('checkbox', { name: /rename SKILL.md/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Disable' }));
    expect(await screen.findByText('Disabled.')).toBeInTheDocument();
    expect(f.requests).toContainEqual({ method: 'skills.setEnabled', id: P, enabled: false, mode: 'rename' });
    fireEvent.change(screen.getByRole('textbox', { name: 'New category' }), { target: { value: ' كتابة ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(f.requests).toContainEqual({ method: 'skills.setCategories', id: P, categories: ['كتابة'] });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project folder' }), { target: { value: 'relative' } });
    expect(screen.getByRole('button', { name: 'Add project' })).toBeDisabled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Project folder' }), { target: { value: 'G:\\PROJECTS\\app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(f.requests).toContainEqual({ method: 'skills.setProjects', id: P, projects: ['G:\\PROJECTS\\app'] }));
  });

  it('imports by path; scripts need an explicit second confirmation', async () => {
    const f = fake((request) => {
      if (request.method !== 'skills.import') return undefined;
      return request.confirmScripts ? { ok: true, value: { imported: true, folder: 'new-skill', files: 4, scripts: ['run.ps1'], replaced: false, backup: null, skill: null } }
        : { ok: true, value: { imported: false, needsConfirmation: true, scripts: ['run.ps1'] } };
    });
    await open(f);
    fireEvent.click(await screen.findByRole('button', { name: 'Import a skill' }));
    const source = screen.getByRole('textbox', { name: 'Folder or .zip path' });
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
    fireEvent.change(source, { target: { value: 'C:\\Downloads\\new-skill.zip' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('run.ps1')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Import including these files' }));
    expect(await screen.findByText('Imported "new-skill" (4 files).')).toBeInTheDocument();
    expect(f.requests.filter((request) => request.method === 'skills.import')).toEqual([
      { method: 'skills.import', source: 'C:\\Downloads\\new-skill.zip', overwrite: false, confirmScripts: false },
      { method: 'skills.import', source: 'C:\\Downloads\\new-skill.zip', overwrite: false, confirmScripts: true },
    ]);
  });

  it('renders right-to-left in Arabic with Arabic labels', async () => {
    await open(fake(() => undefined, 'ar'));
    expect(document.documentElement.dir).toBe('rtl');
    expect(await screen.findByRole('heading', { level: 2, name: 'مجلدات المهارات' })).toBeInTheDocument();
    expect(screen.getByText('تظهر 3 من 3 مهارة')).toBeInTheDocument();
  });
});
