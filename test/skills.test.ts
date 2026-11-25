import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { parseManifest, splitList } from '../src/skill-frontmatter.js';
import { parseSkillsConfig, skillsConfigExample } from '../src/skills-config.js';
import { SkillConflictError, SkillScriptsError, SkillsService, skillFolderName, toolRequirements, type SkillSummary } from '../src/skills.js';
import { readZip, writeStoredZip } from '../src/zip-read.js';
import { ExecutionPolicy, remotePolicy } from '../src/policy.js';
import { openStore } from '../src/store.js';
import { Ledger } from '../src/ledger.js';
import { createNasMcpServer } from '../src/mcp-server.js';
import { createWorkbenches } from '../src/workbench.js';
import type { Config } from '../src/types.js';

const text = (reply: { content: unknown }): Record<string, unknown> => JSON.parse(((reply.content as { text: string }[])[0]!).text) as Record<string, unknown>;

const manifest = (name: string, description = 'Does a thing.', extra = ''): string => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n# ${name}\n\nBody.\n`;

interface Fixture { root: string; user: string; project: string; outside: string; config: Config; db: ReturnType<typeof openStore>; service: SkillsService; cleanup: () => void }

function fixture(overrides: (base: { user: string; project: string }) => Partial<Config> = () => ({})): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'nas-skills-test-'));
  const user = join(root, 'user-skills');
  const project = join(root, 'project-skills');
  const outside = join(root, 'outside');
  for (const dir of [user, project, outside, join(root, 'incoming')]) mkdirSync(dir, { recursive: true });
  const base: Config = { stateDir: join(root, 'state'), readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [],
    skills: { roots: [{ path: user, writable: true, label: 'user' }, { path: project, writable: false, label: 'project' }], importDir: user } };
  const config = { ...base, ...overrides({ user, project }) };
  const db = openStore(config.stateDir);
  const service = new SkillsService({ config, db, policy: new ExecutionPolicy(config) });
  return { root, user, project, outside, config, db, service, cleanup: () => {
    db.close();
    const target = resolve(root);
    if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('nas-skills-test-')) throw new Error('Refusing to remove a path outside the test workspace');
    rmSync(target, { recursive: true, force: true });
  } };
}

function skill(dir: string, content: string, files: Record<string, string> = {}): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), content);
  for (const [name, body] of Object.entries(files)) { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), body); }
  return dir;
}

const listed = (service: SkillsService, filter = {}): { skills: SkillSummary[]; problems: { path: string; reason: string }[] } & Record<string, unknown> =>
  service.list(filter) as { skills: SkillSummary[]; problems: { path: string; reason: string }[] } & Record<string, unknown>;
const byFolder = (service: SkillsService, folder: string): SkillSummary => listed(service).skills.find((entry) => entry.folder === folder)!;

test('frontmatter: plain, quoted, block and flow values, BOM and CRLF, Arabic, tool lists', () => {
  const source = '\uFEFF---\r\nname: "pdf-tools"\r\ndescription: >\r\n  Reads PDFs\r\n  and fills forms.\r\nversion: 1.2.0\r\ncategory: documents  # trailing comment\r\n'
    + 'tags: [pdf, "forms, fields", office]\r\nallowed-tools: Read, Grep, Bash(git log:*)\r\nrequires:\r\n  tools:\r\n    - mcp__playwright__browser_navigate\r\n  python: ">=3.10"\r\n'
    + 'notes: |\r\n  line one\r\n    indented\r\n---\r\n# Body\r\n';
  const parsed = parseManifest(source, 'pdf-tools');
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.reason);
  assert.equal(parsed.lineEnding, 'crlf');
  assert.equal(parsed.fields.name, 'pdf-tools');
  assert.equal(parsed.fields.description, 'Reads PDFs and fills forms.', 'fields are trimmed');
  assert.equal(parsed.frontmatter.description, 'Reads PDFs and fills forms.\n', 'folded block keeps its final line break');
  assert.equal(parsed.fields.version, '1.2.0');
  assert.equal(parsed.fields.category, 'documents');
  assert.deepEqual(parsed.fields.tags, ['pdf', 'forms, fields', 'office']);
  assert.deepEqual(parsed.fields.tools, ['Read', 'Grep', 'Bash(git log:*)', 'mcp__playwright__browser_navigate']);
  assert.deepEqual(parsed.fields.requires, ['python: >=3.10']);
  assert.equal(parsed.frontmatter.notes, 'line one\n  indented\n');
  assert.deepEqual(parsed.fields.warnings, []);
  assert.equal(parsed.body.trim(), '# Body');

  const arabic = parseManifest('---\nname: كاتب-عربي\ndescription: "يكتب نصوصاً عربية واضحة \\u0021"\ntags:\n- عربي\n- كتابة\nallowed-tools: Read Write Edit Glob Grep\n---\nنص\n');
  assert.ok(arabic.ok, arabic.ok ? '' : arabic.reason);
  assert.equal(arabic.fields.name, 'كاتب-عربي');
  assert.equal(arabic.fields.description, 'يكتب نصوصاً عربية واضحة !');
  assert.deepEqual(arabic.fields.tags, ['عربي', 'كتابة']);
  assert.deepEqual(arabic.fields.tools, ['Read', 'Write', 'Edit', 'Glob', 'Grep'], 'space-separated allowed-tools');
  assert.ok(arabic.fields.warnings.some((warning) => /lowercase/.test(warning)), 'the Claude Code name convention is a warning, not an error');

  const wrapped = parseManifest("---\nname: x\ndescription: first part\n  continues here\nother: 'it''s'\n---\n");
  assert.ok(wrapped.ok);
  assert.equal(wrapped.fields.description, 'first part continues here');
  assert.equal(wrapped.frontmatter.other, "it's");
  assert.deepEqual(splitList('a,b  c, Bash(npm run test:*)'), ['a', 'b', 'c', 'Bash(npm run test:*)']);
});

test('frontmatter: what cannot be understood is refused with a reason', () => {
  const reason = (source: string): string => { const parsed = parseManifest(source); assert.equal(parsed.ok, false, source); return parsed.ok ? '' : parsed.reason; };
  assert.match(reason('# no frontmatter\n'), /must start with a "---"/);
  assert.match(reason('---\nname: a\ndescription: b\n'), /not closed/);
  assert.match(reason('---\ndescription: only\n---\n'), /needs a "name"/);
  assert.match(reason('---\nname: a\n---\n'), /needs a "description"/);
  assert.match(reason('---\nname: a\nname: b\ndescription: c\n---\n'), /duplicate key "name"/);
  assert.match(reason('---\nname: &anchor a\ndescription: b\n---\n'), /anchors, aliases and tags/);
  assert.match(reason('---\nname: a\ndescription: b\nx: *ref\n---\n'), /anchors, aliases and tags/);
  assert.match(reason('---\nname: a\n\tdescription: b\n---\n'), /tabs/);
  assert.match(reason('---\nname: a\ndescription: "unterminated\n---\n'), /unterminated/);
  assert.match(reason('---\nname: a\ndescription: b\ntags: [a, b\n---\n'), /close on the same line/);
  assert.match(reason('---\nname: a\ndescription: b\n__proto__: x\n---\n'), /reserved key/);
  assert.match(reason('---\n---\n'), /empty/);
  assert.match(reason(`---\nname: a\ndescription: ${'x'.repeat(40_000)}\n---\n`), /larger than 32 KiB/);
  assert.match(reason('---\nname: a\ndescription: b\0\n---\n'), /NUL/);
});

test('config: strict skills section, overlaps refused, import folder must be a writable root', () => {
  const ctx = { stateDir: 'C:\\nas\\data', configPath: 'C:\\nas\\data\\config.json', protectedPaths: ['D:\\private'] };
  const parsed = parseSkillsConfig({ roots: [{ path: 'C:\\Users\\me\\.claude\\skills', writable: true, label: 'claude' }, { path: 'G:\\work\\.claude\\skills', writable: false }], importDir: 'c:\\users\\me\\.claude\\skills' }, ctx)!;
  assert.equal(parsed.roots[1]!.label, 'root-2');
  assert.equal(parsed.importDir, 'C:\\Users\\me\\.claude\\skills');
  assert.equal(parseSkillsConfig(undefined, ctx), undefined, 'absent means off');
  const bad = (raw: unknown, pattern: RegExp) => assert.throws(() => parseSkillsConfig(raw, ctx), pattern);
  bad({ roots: [] }, /1 to 20/);
  bad({ roots: [{ path: 'relative\\skills', writable: true }] }, /absolute/);
  bad({ roots: [{ path: 'C:\\s', writable: 'yes' }] }, /writable must be true or false/);
  bad({ roots: [{ path: 'C:\\s', writable: true, extra: 1 }] }, /not a known setting/);
  bad({ roots: [{ path: 'C:\\s', writable: true }], other: true }, /skills.other is not a known setting/);
  bad({ roots: [{ path: 'C:\\nas', writable: true }] }, /overlaps the state directory/);
  bad({ roots: [{ path: 'C:\\nas\\data\\skills', writable: true }] }, /overlaps the state directory/);
  bad({ roots: [{ path: 'D:\\private\\skills', writable: true }] }, /protected path/);
  bad({ roots: [{ path: 'C:\\s', writable: true }, { path: 'C:\\s\\inner', writable: true }] }, /overlap/);
  bad({ roots: [{ path: 'C:\\a', writable: true, label: 'x' }, { path: 'C:\\b', writable: true, label: 'X' }] }, /labels must be unique/);
  bad({ roots: [{ path: 'C:\\a', writable: false }], importDir: 'C:\\a' }, /writable root/);
  bad({ roots: [{ path: 'C:\\a', writable: true }], importDir: 'C:\\b' }, /one of skills.roots/);
  bad({ roots: [{ path: 'C:\\Users\\me\\.ssh', writable: true }] }, /private configuration/);
  bad({ roots: [{ path: 'C:\\', writable: true }] }, /whole drive/);
  bad({ roots: [{ path: 'C:\\s:stream', writable: true }] }, /alternate data streams/);
});

test('discovery: depth one, group and plugin nesting, invalid manifests reported, links outside a root refused', () => {
  const fx = fixture();
  try {
    skill(join(fx.user, 'alpha'), manifest('alpha', 'First skill.', 'allowed-tools: Read, Grep\n'));
    skill(join(fx.user, 'group', 'beta'), manifest('beta'));
    skill(join(fx.user, 'my-plugin', 'skills', 'gamma'), manifest('gamma'));
    skill(join(fx.user, 'broken'), '---\nname: broken\n---\n');
    skill(join(fx.user, '.hidden'), manifest('hidden'));
    skill(join(fx.project, 'delta'), manifest('delta', 'Project skill.'));
    skill(join(fx.outside, 'evil'), manifest('evil'));
    symlinkSync(join(fx.outside, 'evil'), join(fx.user, 'evil-link'), 'junction');
    symlinkSync(join(fx.user, 'alpha'), join(fx.user, 'alpha-link'), 'junction');
    const result = listed(fx.service);
    const folders = result.skills.map((entry) => entry.folder).sort();
    assert.deepEqual(folders, ['alpha', 'beta', 'broken', 'delta', 'gamma'], 'nested layouts found, the dot folder skipped, the inside link de-duplicated');
    assert.equal(result.skills.find((entry) => entry.folder === 'gamma')!.relPath, 'my-plugin/skills/gamma');
    const broken = result.skills.find((entry) => entry.folder === 'broken')!;
    assert.equal(broken.valid, false);
    assert.match(broken.problem ?? '', /needs a "description"/);
    assert.ok(result.problems.some((problem) => problem.path.endsWith('evil-link') && /outside the skills root/.test(problem.reason)), 'a junction to a folder outside the root is reported, not followed');
    assert.equal(result.skills.some((entry) => entry.name === 'evil'), false);
    const delta = result.skills.find((entry) => entry.folder === 'delta')!;
    assert.equal(delta.root, 'project');
    assert.equal(delta.writable, false);
    assert.deepEqual(listed(fx.service, { query: 'project skill' }).skills.map((entry) => entry.folder), ['delta']);
    assert.deepEqual(listed(fx.service, { root: 'project' }).skills.map((entry) => entry.folder), ['delta']);
    const alpha = result.skills.find((entry) => entry.folder === 'alpha')!;
    assert.deepEqual(alpha.tools, ['Read', 'Grep']);
    assert.equal(alpha.id, byFolder(fx.service, 'alpha').id, 'ids are stable between scans');
  } finally { fx.cleanup(); }
});

test('discovery: a missing root is reported; the feature off explains how to enable it', () => {
  const fx = fixture(({ user }) => ({ skills: { roots: [{ path: user, writable: true, label: 'user' }, { path: join(user, '..', 'nope'), writable: false, label: 'gone' }] } }));
  try {
    const result = listed(fx.service);
    assert.ok(result.problems.some((problem) => /does not exist/.test(problem.reason)));
    assert.equal((result.roots as { exists: boolean }[])[1]!.exists, false);
  } finally { fx.cleanup(); }
  const off = fixture(() => ({ skills: undefined }));
  try {
    const answer = off.service.list();
    assert.equal(answer.enabled, false);
    assert.match(String(answer.howToEnable), /never changed by this tool/);
    assert.ok((answer.example as { skills: { roots: unknown[] } }).skills.roots.length > 0);
    assert.throws(() => off.service.setEnabled('0123456789abcdef', false), /Skills Manager is off/);
    // The example is filled in for this PC: the user's Claude Code folder, plus the project's .claude\skills when it exists.
    const plain = skillsConfigExample(join(off.root, 'data', 'config.json'));
    assert.deepEqual(plain, { skills: { roots: [{ path: join(homedir(), '.claude', 'skills'), writable: true, label: 'claude-user' }], importDir: join(homedir(), '.claude', 'skills') } });
    mkdirSync(join(off.root, '.claude', 'skills'), { recursive: true });
    assert.deepEqual(skillsConfigExample(join(off.root, 'data', 'config.json')).skills.roots[1], { path: join(off.root, '.claude', 'skills'), writable: false, label: 'project' });
    assert.deepEqual(parseSkillsConfig(skillsConfigExample(join(off.root, 'data', 'config.json')).skills, { stateDir: join(off.root, 'data'), protectedPaths: [] })!.roots.length, 2, 'the example passes the strict parser');
  } finally { off.cleanup(); }
});

test('state: enable and disable (flag and rename), categories with Arabic, projects inside the read roots only', () => {
  const fx = fixture();
  try {
    skill(join(fx.user, 'alpha'), manifest('alpha'));
    skill(join(fx.project, 'delta'), manifest('delta'));
    const alpha = byFolder(fx.service, 'alpha');
    assert.equal(alpha.enabled, true, 'enabled by default');
    fx.service.setEnabled(alpha.id, false);
    assert.equal(byFolder(fx.service, 'alpha').enabled, false);
    assert.equal(existsSync(join(fx.user, 'alpha', 'SKILL.md')), true, 'the flag leaves the files alone');
    assert.deepEqual(listed(fx.service, { enabled: true }).skills.map((entry) => entry.folder), ['delta']);
    fx.service.setEnabled(alpha.id, true);
    fx.service.setEnabled(alpha.id, false, 'rename');
    assert.equal(existsSync(join(fx.user, 'alpha', 'SKILL.md.disabled')), true);
    const renamed = byFolder(fx.service, 'alpha');
    assert.equal(renamed.disabledOnDisk, true);
    assert.equal(renamed.id, alpha.id, 'the id follows the folder, not the manifest name');
    assert.throws(() => fx.service.setEnabled(alpha.id, true), /mode "rename"/);
    fx.service.setEnabled(alpha.id, true, 'rename');
    assert.equal(existsSync(join(fx.user, 'alpha', 'SKILL.md')), true);
    assert.equal(byFolder(fx.service, 'alpha').enabled, true);
    const delta = byFolder(fx.service, 'delta');
    assert.throws(() => fx.service.setEnabled(delta.id, false, 'rename'), /read-only/);
    fx.service.setEnabled(delta.id, false);
    assert.equal(byFolder(fx.service, 'delta').enabled, false, 'a read-only root still takes the flag');

    fx.service.setCategories(alpha.id, ['  كتابة  ', 'Writing', 'writing', '']);
    assert.deepEqual(byFolder(fx.service, 'alpha').categories, ['كتابة', 'Writing']);
    assert.deepEqual(listed(fx.service, { category: 'كتابة' }).skills.map((entry) => entry.folder), ['alpha']);
    assert.ok((listed(fx.service).categories as string[]).includes('كتابة'));
    assert.throws(() => fx.service.setCategories(alpha.id, ['x'.repeat(41)]), /1 to 40/);
    assert.throws(() => fx.service.setCategories(alpha.id, Array.from({ length: 21 }, (_, i) => `c${i}`)), /At most 20/);

    const work = join(fx.root, 'incoming');
    fx.service.setProjects(alpha.id, [work, work]);
    assert.equal(byFolder(fx.service, 'alpha').projects.length, 1);
    assert.deepEqual(listed(fx.service, { project: join(work, 'sub') }).skills.map((entry) => entry.folder), ['alpha'], 'a folder inside an associated project matches');
    assert.throws(() => fx.service.setProjects(alpha.id, [join(fx.config.stateDir)]), /protected/);
    assert.throws(() => fx.service.setProjects(alpha.id, [join(tmpdir(), 'definitely-not-here-nas')]), /outside permitted roots|no such file|ENOENT/i);
    assert.ok((listed(fx.service).projectCandidates as string[]).some((path) => path.toLowerCase() === resolve(fx.root).toLowerCase()), 'the read roots are candidates');
    fx.service.setProjects(alpha.id, []);
    assert.deepEqual(byFolder(fx.service, 'alpha').projects, []);
    const audit = fx.db.prepare("SELECT tool FROM interactive_audit WHERE tool LIKE 'skills_%'").all() as { tool: string }[];
    assert.ok(audit.length >= 8, 'every mutation is audited');
  } finally { fx.cleanup(); }
});

test('editing: sha concurrency, backup, validation, writable roots only, no escapes, links or credential files', () => {
  const fx = fixture();
  try {
    skill(join(fx.user, 'alpha'), manifest('alpha'), { 'references/guide.md': 'guide v1\n', '.env': 'SECRET=1', 'tokens.json': '{}' });
    skill(join(fx.project, 'delta'), manifest('delta'));
    mkdirSync(join(fx.outside, 'target'));
    writeFileSync(join(fx.outside, 'target', 'x.md'), 'outside');
    symlinkSync(join(fx.outside, 'target'), join(fx.user, 'alpha', 'linked'), 'junction');
    const alpha = byFolder(fx.service, 'alpha');
    const got = fx.service.get(alpha.id, undefined) as { manifest: { sha256: string; content: string }; files: { path: string }[]; hiddenFiles: number };
    assert.deepEqual(got.files.map((file) => file.path), ['references/guide.md', 'SKILL.md'].sort((a, b) => a.localeCompare(b)), 'credential files and links are not listed');
    assert.equal(got.hiddenFiles, 2);
    const next = got.manifest.content.replace('Does a thing.', 'Does a better thing — بشكل أفضل.');
    const saved = fx.service.update({ id: alpha.id, content: next, expectedSha256: got.manifest.sha256 });
    assert.equal(saved.saved, true);
    assert.equal(readFileSync(join(fx.user, 'alpha', 'SKILL.md'), 'utf8'), next);
    assert.equal(byFolder(fx.service, 'alpha').description, 'Does a better thing — بشكل أفضل.');
    const backups = readdirSync(join(fx.config.stateDir, 'skill-backups', alpha.id));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(fx.config.stateDir, 'skill-backups', alpha.id, backups[0]!), 'utf8'), got.manifest.content, 'the previous content is backed up');

    // A stale sha is a conflict that names the current sha, and nothing is written.
    assert.throws(() => fx.service.update({ id: alpha.id, content: manifest('alpha', 'lost update'), expectedSha256: got.manifest.sha256 }),
      (error: unknown) => error instanceof SkillConflictError && error.currentSha256 === saved.sha256);
    assert.equal(readFileSync(join(fx.user, 'alpha', 'SKILL.md'), 'utf8'), next);
    assert.throws(() => fx.service.update({ id: alpha.id, content: next }), /expectedSha256 is required/);
    assert.throws(() => fx.service.update({ id: alpha.id, content: '---\nname: alpha\n---\n', expectedSha256: String(saved.sha256) }), /not valid: the frontmatter needs a "description"/);

    const guide = fx.service.get(alpha.id, 'references/guide.md') as { file: { sha256: string; content: string } };
    assert.equal(guide.file.content, 'guide v1\n');
    fx.service.update({ id: alpha.id, file: 'references\\guide.md', content: 'guide v2\n', expectedSha256: guide.file.sha256 });
    assert.equal(readFileSync(join(fx.user, 'alpha', 'references', 'guide.md'), 'utf8'), 'guide v2\n');
    assert.throws(() => fx.service.update({ id: alpha.id, file: 'notes/new.md', content: 'x' }), /create: true/);
    fx.service.update({ id: alpha.id, file: 'notes/new.md', content: 'new', create: true });
    assert.equal(readFileSync(join(fx.user, 'alpha', 'notes', 'new.md'), 'utf8'), 'new');
    assert.throws(() => fx.service.update({ id: alpha.id, file: 'tool.py', content: 'print(1)', create: true }), (error: unknown) => error instanceof SkillScriptsError);
    fx.service.update({ id: alpha.id, file: 'tool.py', content: 'print(1)', create: true, confirmScripts: true });
    assert.throws(() => fx.service.update({ id: alpha.id, file: 'blob.bin', content: 'x', create: true, confirmScripts: true }), /Only text files|scripts/);

    for (const [file, pattern] of [['../escape.md', /inside the skill folder/], ['C:\\Windows\\x.md', /relative/], ['/etc/x.md', /relative/], ['.env', /Protected/],
      ['secrets.md', /Protected/], ['linked/x.md', /Links and junctions/], ['.git/config', /\.git/], ['notes/a:b.md', /alternate data streams/], ['SKILL.md.disabled', /mode "rename"/]] as const) {
      assert.throws(() => fx.service.update({ id: alpha.id, file, content: 'x', create: true }), pattern, file);
    }
    assert.throws(() => fx.service.get(alpha.id, 'linked/x.md'), /Links and junctions/);
    assert.throws(() => fx.service.get(alpha.id, '.env'), /Protected/);
    const delta = byFolder(fx.service, 'delta');
    const deltaGot = fx.service.get(delta.id, undefined) as { manifest: { sha256: string } };
    assert.throws(() => fx.service.update({ id: delta.id, content: manifest('delta', 'changed'), expectedSha256: deltaGot.manifest.sha256 }), /read-only/);
    assert.throws(() => fx.service.update({ id: 'ffffffffffffffff', content: 'x' }), /Unknown skill id/);
  } finally { fx.cleanup(); }
});

test('import: folder and zip into the import folder, scripts need confirmation, no overwrite unless asked, refusals', () => {
  const fx = fixture();
  try {
    const incoming = join(fx.root, 'incoming');
    skill(join(incoming, 'folder-skill'), manifest('folder-skill', 'From a folder.'), { 'references/a.md': 'a' });
    const first = fx.service.import({ source: join(incoming, 'folder-skill') });
    assert.equal(first.folder, 'folder-skill');
    assert.equal((first.imported as SkillSummary).description, 'From a folder.');
    assert.equal(readFileSync(join(fx.user, 'folder-skill', 'references', 'a.md'), 'utf8'), 'a');
    assert.throws(() => fx.service.import({ source: join(incoming, 'folder-skill') }), /already exists; pass overwrite/);
    writeFileSync(join(incoming, 'folder-skill', 'references', 'a.md'), 'a2');
    const replaced = fx.service.import({ source: join(incoming, 'folder-skill'), overwrite: true });
    assert.equal(replaced.replaced, true);
    assert.equal(readFileSync(join(fx.user, 'folder-skill', 'references', 'a.md'), 'utf8'), 'a2');
    assert.equal(readFileSync(join(fx.config.stateDir, String(replaced.backup), 'references', 'a.md'), 'utf8'), 'a', 'the replaced folder is backed up');

    // A zip that wraps the skill in a top folder, with an Arabic name.
    const zipPath = join(incoming, 'pack.zip');
    writeFileSync(zipPath, writeStoredZip([{ name: 'wrapper/SKILL.md', data: manifest('مساعد', 'مهارة من أرشيف.') }, { name: 'wrapper/docs/readme.md', data: 'اقرأ' }]));
    const zipped = fx.service.import({ source: zipPath });
    assert.equal(zipped.folder, 'مساعد');
    assert.equal(readFileSync(join(fx.user, 'مساعد', 'docs', 'readme.md'), 'utf8'), 'اقرأ');

    const scripted = join(incoming, 'scripted');
    skill(scripted, manifest('scripted'), { 'scripts/run.ps1': 'Write-Host hi', 'bin/tool': 'MZ\x90\x00' });
    assert.throws(() => fx.service.import({ source: scripted }), (error: unknown) => error instanceof SkillScriptsError && error.scripts.length === 2);
    assert.equal(existsSync(join(fx.user, 'scripted')), false);
    fx.service.import({ source: scripted, confirmScripts: true });
    assert.equal(existsSync(join(fx.user, 'scripted', 'scripts', 'run.ps1')), true);

    const leaky = join(incoming, 'leaky');
    skill(leaky, manifest('leaky'), { '.env': 'X=1' });
    assert.throws(() => fx.service.import({ source: leaky, confirmScripts: true }), /credential-looking/);
    const invalid = join(incoming, 'invalid');
    skill(invalid, '---\nname: invalid\n---\n');
    assert.throws(() => fx.service.import({ source: invalid }), /SKILL.md is not valid/);
    mkdirSync(join(incoming, 'empty'));
    assert.throws(() => fx.service.import({ source: join(incoming, 'empty') }), /No SKILL.md/);
    const linked = join(incoming, 'linked');
    skill(linked, manifest('linked'));
    symlinkSync(fx.outside, join(linked, 'out'), 'junction');
    assert.throws(() => fx.service.import({ source: linked }), /Links and junctions/);
    writeFileSync(join(incoming, 'escape.zip'), writeStoredZip([{ name: 'SKILL.md', data: manifest('escape') }, { name: '../evil.md', data: 'x' }]));
    assert.throws(() => fx.service.import({ source: join(incoming, 'escape.zip') }), /Unsafe path/);
    writeFileSync(join(incoming, 'link.zip'), writeStoredZip([{ name: 'SKILL.md', data: manifest('link') }, { name: 'l', data: '/etc/passwd', mode: 0o120777 }]));
    assert.throws(() => fx.service.import({ source: join(incoming, 'link.zip') }), /Symbolic links/);
    writeFileSync(join(incoming, 'not.zip'), 'not a zip');
    assert.throws(() => fx.service.import({ source: join(incoming, 'not.zip') }), /Not a zip/);
    assert.throws(() => fx.service.import({ source: join(tmpdir(), 'nas-skills-elsewhere') }), /outside permitted roots/);
    assert.throws(() => fx.service.import({ source: join(fx.config.stateDir, 'workbench.db') }), /protected/);
    assert.throws(() => fx.service.import({ source: join(incoming, 'folder-skill'), name: 'con' }), /usable folder name/);
    assert.equal(readdirSync(fx.user).some((name) => name.startsWith('.nas-import-')), false, 'no staging folder is left behind');
  } finally { fx.cleanup(); }
});

test('zip reader: CRC, sizes and limits are enforced', () => {
  const good = writeStoredZip([{ name: 'a.txt', data: 'hello' }, { name: 'dir/b.txt', data: 'world' }]);
  assert.deepEqual(readZip(good, { maxEntries: 10, maxFileBytes: 100, maxTotalBytes: 100 }).map((entry) => [entry.name, entry.data.toString()]), [['a.txt', 'hello'], ['dir/b.txt', 'world']]);
  assert.throws(() => readZip(good, { maxEntries: 1, maxFileBytes: 100, maxTotalBytes: 100 }), /more than 1 entries/);
  assert.throws(() => readZip(good, { maxEntries: 10, maxFileBytes: 3, maxTotalBytes: 100 }), /larger than 3 bytes/);
  assert.throws(() => readZip(good, { maxEntries: 10, maxFileBytes: 100, maxTotalBytes: 7 }), /unpacks to more than/);
  const corrupt = Buffer.from(good);
  corrupt[30 + 'a.txt'.length] = 'j'.charCodeAt(0);
  assert.throws(() => readZip(corrupt, { maxEntries: 10, maxFileBytes: 100, maxTotalBytes: 100 }), /CRC mismatch/);
  assert.throws(() => readZip(writeStoredZip([{ name: 'a', data: '1' }, { name: 'A', data: '2' }]), { maxEntries: 10, maxFileBytes: 100, maxTotalBytes: 100 }), /Duplicate/);
  assert.equal(skillFolderName('My Skill: v2?'), 'My-Skill-v2');
});

test('tool requirements: NAS tools, Claude Code equivalents, hosted MCP tools and gaps', () => {
  const registered = ['fs_read', 'fs_search', 'run_command', 'hub_call_tool', 'skills_list'];
  const hub = [{ name: 'playwright', allowedTools: ['browser_navigate'] }];
  const report = toolRequirements(['skills_list', 'Read', 'Bash(git log:*)', 'WebSearch', 'mcp__playwright__browser_navigate', 'mcp__playwright__browser_click', 'mcp__figma__x', 'Write'], registered, hub);
  const status = Object.fromEntries(report.map((entry) => [entry.declared, entry.status]));
  assert.deepEqual(status, { skills_list: 'available', Read: 'equivalent', 'Bash(git log:*)': 'equivalent', WebSearch: 'unavailable', mcp__playwright__browser_navigate: 'available',
    mcp__playwright__browser_click: 'unavailable', mcp__figma__x: 'unavailable', Write: 'unavailable' });
  assert.match(report.find((entry) => entry.base === 'Bash')!.note ?? '', /never a shell/);
  assert.equal(toolRequirements(['mcp__playwright__browser_navigate'], ['fs_read'], hub)[0]!.status, 'unavailable', 'without hub_call_tool on the connection a hosted tool is not offered');
});

test('MCP: seven skills tools on the PC with hints, none on the relay connection, availability against the real tool list', async () => {
  const fx = fixture(() => ({ remote: { relayUrl: 'https://relay.example', readRoots: [], writeRoots: [], allowedKinds: ['verify_file'],
    interactive: { sessions: true, commands: [], git: true, memory: true, browser: true, computer: true, bridge: true } } }));
  fx.config.remote!.readRoots = [fx.root]; fx.config.remote!.writeRoots = [fx.root];
  skill(join(fx.user, 'alpha'), manifest('alpha', 'First.', 'allowed-tools: Read, Grep, WebSearch, skills_get\n'));
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  const benches = createWorkbenches(fx.config, policy, remotePolicy(fx.config), fx.db);
  const local = createNasMcpServer(ledger, policy, { config: fx.config, workbench: benches.local });
  const remote = createNasMcpServer(ledger, remotePolicy(fx.config), { config: fx.config, workbench: benches.remote, origin: 'remote' });
  const client = new Client({ name: 'skills-local', version: '1.0.0' });
  const remoteClient = new Client({ name: 'skills-remote', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const [c, d] = InMemoryTransport.createLinkedPair();
  try {
    await local.connect(b); await client.connect(a);
    await remote.connect(d); await remoteClient.connect(c);
    const tools = (await client.listTools()).tools;
    const names = ['skills_list', 'skills_get', 'skills_update', 'skills_set_enabled', 'skills_set_categories', 'skills_set_projects', 'skills_import'];
    for (const name of names) assert.ok(tools.some((tool) => tool.name === name), name);
    assert.equal(tools.find((tool) => tool.name === 'skills_list')!.annotations?.readOnlyHint, true);
    assert.equal(tools.find((tool) => tool.name === 'skills_get')!.annotations?.readOnlyHint, true);
    assert.equal(tools.find((tool) => tool.name === 'skills_update')!.annotations?.readOnlyHint, false);
    assert.equal(tools.find((tool) => tool.name === 'skills_import')!.annotations?.destructiveHint, true, 'overwrite can replace a folder');
    const remoteNames = (await remoteClient.listTools()).tools.map((tool) => tool.name);
    assert.equal(remoteNames.some((name) => name.startsWith('skills_')), false, 'no skills tool on the relay, even with every remote switch on');

    const list = text(await client.callTool({ name: 'skills_list', arguments: {} })) as { skills: SkillSummary[] };
    const alpha = list.skills[0]!;
    assert.equal(alpha.toolsUnavailable, 1, 'only WebSearch is missing here');
    const detail = text(await client.callTool({ name: 'skills_get', arguments: { id: alpha.id } })) as { toolRequirements: { declared: string; status: string; provides: string[] }[]; manifest: { sha256: string; content: string } };
    assert.deepEqual(detail.toolRequirements.map((entry) => `${entry.declared}:${entry.status}`), ['Read:equivalent', 'Grep:equivalent', 'WebSearch:unavailable', 'skills_get:available']);
    const conflict = await client.callTool({ name: 'skills_update', arguments: { id: alpha.id, content: detail.manifest.content, expectedSha256: 'a'.repeat(64) } });
    assert.equal(conflict.isError, true);
    assert.equal(text(conflict).conflict, true);
    assert.equal(text(conflict).currentSha256, detail.manifest.sha256);
    const ok = await client.callTool({ name: 'skills_update', arguments: { id: alpha.id, content: detail.manifest.content.replace('First.', 'Second.'), expectedSha256: detail.manifest.sha256 } });
    assert.equal(ok.isError, undefined);
    const scripts = await client.callTool({ name: 'skills_update', arguments: { id: alpha.id, file: 'x.ps1', content: 'x', create: true } });
    assert.equal(text(scripts).needsConfirmation, 'confirmScripts');
  } finally { await client.close(); await remoteClient.close(); await local.close(); await remote.close(); ledger.close(); await benches.close(); fx.db.close = () => undefined; fx.cleanup(); }
});

test('MCP: with the feature off the tools are still there and say how to enable it', async () => {
  const fx = fixture(() => ({ skills: undefined }));
  const ledger = new Ledger(fx.config.stateDir);
  const policy = new ExecutionPolicy(fx.config);
  const benches = createWorkbenches(fx.config, policy, undefined, fx.db);
  const server = createNasMcpServer(ledger, policy, { config: fx.config, workbench: benches.local });
  const client = new Client({ name: 'skills-off', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const list = text(await client.callTool({ name: 'skills_list', arguments: {} }));
    assert.equal(list.enabled, false);
    assert.ok(list.example);
    const change = await client.callTool({ name: 'skills_set_enabled', arguments: { id: '0123456789abcdef', enabled: false } });
    assert.equal(change.isError, true);
    assert.match(String(text(change).error), /Skills Manager is off/);
  } finally { await client.close(); await server.close(); ledger.close(); await benches.close(); fx.db.close = () => undefined; fx.cleanup(); }
});
