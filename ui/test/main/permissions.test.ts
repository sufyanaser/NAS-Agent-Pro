// @vitest-environment node
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ownerControlSpec, permissionsSpec } from '../../electron/desktop-api';
import { managePermissions, type PermissionsDeps } from '../../electron/permissions';
import { validateControl } from '../../shared/desktop-api';
import { parsePermissionsStatus, validatePermissionsControl } from '../../shared/permissions';

const DIGEST = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const CONFIG = 'G:\\proj\\data\\config.json';
const cli = join('G:\\proj', 'dist', 'src', 'cli.js');

const summary = (over: Record<string, unknown> = {}) => ({
  tools: { sessions: true, memory: false, git: true, browser: false, computer: false, bridge: false, shell: true },
  readRoots: ['G:\\PROJECTS\\NAS Agent Pro'], writeRoots: [], allowedKinds: ['run_command'], commands: ['npm'], desktopApps: [], desktopTiers: {}, ...over,
});
const status = (over: Record<string, unknown> = {}) => JSON.stringify({
  source: 'config', effective: summary(), proposal: null, protectedFolders: ['G:\\PROJECTS\\NAS Agent Pro\\data'], ...over,
});
const proposal = (over: Record<string, unknown> = {}) => ({
  digest: DIGEST, createdAt: '2026-12-01T10:00:00.000Z', source: 'cli', summary: summary(), diff: ['tool git: off → on'], errors: [], broad: [], acknowledged: [], ...over,
});

describe('permissions requests from the window: validation', () => {
  it('accepts each fixed shape and drops every extra field (a folder can never ride along with a request that opens the native dialog)', () => {
    expect(validatePermissionsControl({ method: 'permissions-status' })).toEqual({ method: 'permissions-status' });
    expect(validatePermissionsControl({ method: 'permissions-import', file: 'C:\\x.json' })).toEqual({ method: 'permissions-import' });
    expect(validatePermissionsControl({ method: 'permissions-tool', name: 'git', on: true, extra: 1 })).toEqual({ method: 'permissions-tool', name: 'git', on: true });
    expect(validatePermissionsControl({ method: 'permissions-root-add', kind: 'read', folder: 'C:\\' })).toEqual({ method: 'permissions-root-add', kind: 'read' });
    expect(validatePermissionsControl({ method: 'permissions-root-remove', kind: 'write', folder: 'G:\\proj\\src' })).toEqual({ method: 'permissions-root-remove', kind: 'write', folder: 'G:\\proj\\src' });
    expect(validatePermissionsControl({ method: 'permissions-discard' })).toEqual({ method: 'permissions-discard' });
    expect(validatePermissionsControl({ method: 'permissions-approve', digest: DIGEST.toUpperCase() })).toEqual({ method: 'permissions-approve', digest: DIGEST });
    expect(validatePermissionsControl({ method: 'permissions-revoke' })).toEqual({ method: 'permissions-revoke' });
  });

  it('refuses unknown tools, relative or traversing folders, bad digests and unknown methods', () => {
    for (const bad of [
      { method: 'permissions-tool', name: 'secrets', on: true }, { method: 'permissions-tool', name: 'git' }, { method: 'permissions-tool', name: 'git', on: 'yes' },
      { method: 'permissions-root-add', kind: 'admin' }, { method: 'permissions-root-add' },
      { method: 'permissions-root-remove', kind: 'read' }, { method: 'permissions-root-remove', kind: 'read', folder: 'src' }, { method: 'permissions-root-remove', kind: 'read', folder: 'C:\\a\\..\\b' },
      { method: 'permissions-root-remove', kind: 'read', folder: 'C:\\a\nb' }, { method: 'permissions-root-remove', kind: 'read', folder: `C:\\${'a'.repeat(600)}` },
      { method: 'permissions-approve' }, { method: 'permissions-approve', digest: 'abc' }, { method: 'permissions-approve', digest: `${DIGEST}\n` }, { method: 'permissions-approve', digest: `${DIGEST.slice(1)}z` },
      { method: 'permissions-ack-broad', folder: 'C:\\' }, { method: 'permissions-edit' }, { method: 'permissions-' },
    ]) expect(validatePermissionsControl(bad), JSON.stringify(bad)).toBeNull();
    expect(validatePermissionsControl({ method: 'desktop-stop' })).toBeUndefined();
    expect(validatePermissionsControl('halt')).toBeUndefined();
  });

  it('is part of validateControl, so the same IPC channel carries it', () => {
    expect(validateControl({ method: 'permissions-tool', name: 'shell', on: false })).toEqual({ method: 'permissions-tool', name: 'shell', on: false });
    expect(validateControl({ method: 'permissions-approve', digest: 'nope' })).toBeNull();
    expect(validateControl({ method: 'dev-mode-on', hours: 8 })).toEqual({ method: 'dev-mode-on', hours: 8 });
  });
});

describe('permissionsSpec: the daemon command line for the permission words only', () => {
  const spec = (args: string[]) => permissionsSpec(args, 'G:\\proj', CONFIG, 'node');

  it('builds each allowed command with --config first and a larger output limit', () => {
    expect(spec(['permissions', 'status'])).toEqual({ command: 'node', args: [cli, '--config', CONFIG, 'permissions', 'status'], timeoutMs: 15_000, maxOutput: 65_536 });
    expect(spec(['permissions', 'app', 'notepad.exe', 'observe'])?.args).toEqual([cli, '--config', CONFIG, 'permissions', 'app', 'notepad.exe', 'observe']);
    expect(spec(['permissions', 'app', 'notepad.exe', 'remove'])?.args).toEqual([cli, '--config', CONFIG, 'permissions', 'app', 'notepad.exe', 'remove']);
    expect(spec(['permissions', 'tool', 'git', 'on'])?.args).toEqual([cli, '--config', CONFIG, 'permissions', 'tool', 'git', 'on']);
    expect(spec(['permissions', 'root', 'read', 'add', 'G:\\work\\site'])?.args).toEqual([cli, '--config', CONFIG, 'permissions', 'root', 'read', 'add', 'G:\\work\\site']);
    expect(spec(['permissions', 'root', 'write', 'remove', 'G:\\work\\site'])?.args.slice(-4)).toEqual(['root', 'write', 'remove', 'G:\\work\\site']);
    expect(spec(['permissions', 'ack-broad', 'G:\\work'])?.args.slice(-2)).toEqual(['ack-broad', 'G:\\work']);
    expect(spec(['permissions', 'import', 'G:\\old\\config.json'])?.args.slice(-2)).toEqual(['import', 'G:\\old\\config.json']);
    expect(spec(['permissions', 'approve', DIGEST])?.args.slice(-2)).toEqual(['approve', DIGEST]);
    expect(spec(['permissions', 'discard'])?.args.slice(-1)).toEqual(['discard']);
    expect(spec(['permissions', 'revoke'])?.args.slice(-1)).toEqual(['revoke']);
  });

  it('refuses anything else: other commands, unknown words, relative paths, option-like values, extra arguments', () => {
    for (const bad of [
      [], ['status'], ['dev-mode', 'on'], ['permissions'], ['permissions', 'edit'], ['permissions', 'tool', 'secrets', 'on'], ['permissions', 'tool', 'git', 'maybe'],
      ['permissions', 'root', 'read', 'add'], ['permissions', 'root', 'read', 'add', 'relative'], ['permissions', 'root', 'read', 'add', '--config'], ['permissions', 'root', 'admin', 'add', 'G:\\x'],
      ['permissions', 'import', 'G:\\old\\config.txt'], ['permissions', 'import', 'config.json'], ['permissions', 'approve', 'abc'], ['permissions', 'approve', DIGEST, 'extra'],
      ['permissions', 'revoke', 'now'], ['permissions', 'status', '--config', 'evil.json'], ['permissions', 'ack-broad', 'G:\\a\\..\\b'],
      ['permissions', 'app', '../bad.exe', 'observe'], ['permissions', 'app', 'notepad.exe', 'manage'],
    ]) expect(spec(bad), JSON.stringify(bad)).toBeNull();
  });

  it('ownerControlSpec never builds a plain command for the permission requests: the main process decides', () => {
    expect(ownerControlSpec({ method: 'permissions-approve', digest: DIGEST }, 'G:\\proj', CONFIG, 'node')).toBeNull();
    expect(ownerControlSpec({ method: 'permissions-status' }, 'G:\\proj', CONFIG, 'node')).toBeNull();
  });
});

describe('parsePermissionsStatus', () => {
  it('reads the daemon CLI answer into what the page shows', () => {
    const view = parsePermissionsStatus(status({ source: 'policy', digest: DIGEST, approvedAt: '2026-12-01T09:00:00.000Z', proposal: proposal() }));
    expect(view).toMatchObject({ source: 'approved', digest: DIGEST, approvedAt: '2026-12-01T09:00:00.000Z', error: null, runningDigest: null });
    expect(view.effective.tools.git).toBe(true);
    expect(view.effective.readRoots).toEqual(['G:\\PROJECTS\\NAS Agent Pro']);
    expect(view.proposal).toMatchObject({ digest: DIGEST, diff: ['tool git: off → on'], errors: [], broad: [], acknowledged: [] });
    expect(parsePermissionsStatus(status()).proposal).toBeNull();
  });

  it('keeps a reported error and never trusts a proposal with a bad digest', () => {
    expect(parsePermissionsStatus(status({ error: 'the approved permissions file was changed after approval' })).error).toContain('changed after approval');
    expect(parsePermissionsStatus(status({ proposal: proposal({ digest: 'short' }) })).proposal).toBeNull();
  });

  it('throws on anything that is not a status', () => {
    for (const bad of ['', 'not json', '[]', '{}', JSON.stringify({ source: 'other', effective: summary() }), JSON.stringify({ source: 'config' })]) expect(() => parsePermissionsStatus(bad), bad).toThrow();
  });
});

describe('managePermissions: the owner flow in the main process', () => {
  interface Fake { deps: PermissionsDeps; runs: string[][]; asks: Array<Parameters<PermissionsDeps['confirm']>[0]>; refreshed: number }
  /** `answers` map a command prefix (joined by space) to the output; the first prefix that matches wins. */
  const fake = (answers: Record<string, string | Error>, over: Partial<PermissionsDeps> = {}, approve = true): Fake => {
    const state: Fake = { deps: undefined as unknown as PermissionsDeps, runs: [], asks: [], refreshed: 0 };
    state.deps = {
      run: async (args) => {
        state.runs.push(args);
        const key = Object.keys(answers).find((prefix) => args.join(' ').startsWith(prefix));
        const answer = key === undefined ? status() : answers[key]!;
        return answer instanceof Error ? { ok: false, error: answer.message } : { ok: true, value: { output: answer } };
      },
      pickFile: async () => 'G:\\old\\config.json',
      pickFolder: async () => 'G:\\work\\site',
      confirm: async (ask) => { state.asks.push(ask); return approve; },
      refresh: async () => { state.refreshed += 1; },
      ...over,
    };
    return state;
  };
  const ok = (output: string) => ({ ok: true, value: { output } });

  it('status runs the daemon status command and returns its text', async () => {
    const f = fake({});
    expect(await managePermissions({ method: 'permissions-status' }, f.deps)).toEqual(ok(status()));
    expect(f.runs).toEqual([['permissions', 'status']]);
  });

  it('import asks for the earlier config in a native file dialog and only stages a proposal; closing the dialog does nothing', async () => {
    const f = fake({});
    expect((await managePermissions({ method: 'permissions-import' }, f.deps)).ok).toBe(true);
    expect(f.runs).toEqual([['permissions', 'import', 'G:\\old\\config.json']]);
    const closed = fake({}, { pickFile: async () => undefined });
    expect(await managePermissions({ method: 'permissions-import' }, closed.deps)).toEqual({ ok: true, value: { output: '', canceled: true } });
    expect(closed.runs).toEqual([]);
  });

  it('refuses a picked file that is not a .json file', async () => {
    const f = fake({}, { pickFile: async () => 'G:\\old\\notes.txt' });
    const reply = await managePermissions({ method: 'permissions-import' }, f.deps);
    expect(reply.ok).toBe(false);
    expect(f.runs).toEqual([]);
  });

  it('a tool switch only edits the proposal', async () => {
    const f = fake({});
    await managePermissions({ method: 'permissions-tool', name: 'browser', on: true }, f.deps);
    expect(f.runs).toEqual([['permissions', 'tool', 'browser', 'on']]);
    expect(f.asks).toEqual([]);
  });

  it('adding a folder comes from the native folder dialog, never from the page', async () => {
    const f = fake({});
    await managePermissions({ method: 'permissions-root-add', kind: 'read' }, f.deps);
    expect(f.runs[1]).toEqual(['permissions', 'root', 'add', 'read', 'G:\\work\\site', '--scope', 'both']);
    expect(f.asks).toEqual([]);
    const closed = fake({}, { pickFolder: async () => undefined });
    expect(await managePermissions({ method: 'permissions-root-add', kind: 'write' }, closed.deps)).toEqual({ ok: true, value: { output: '', canceled: true } });
    expect(closed.runs).toEqual([]);
  });

  it('preserves the selected local or remote scope without applying a policy', async () => {
    const f = fake({});
    await managePermissions({ method: 'permissions-root-add', kind: 'read', scope: 'local' }, f.deps);
    await managePermissions({ method: 'permissions-root-remove', kind: 'write', scope: 'remote', folder: 'G:\\work\\site' }, f.deps);
    expect(f.runs).toEqual([
      ['permissions', 'status'],
      ['permissions', 'root', 'add', 'read', 'G:\\work\\site', '--scope', 'local'],
      ['permissions', 'root', 'remove', 'write', 'G:\\work\\site', '--scope', 'remote'],
    ]);
    expect(f.asks).toEqual([]);
    expect(f.refreshed).toBe(0);
  });

  it('a broad folder needs the owner to acknowledge it by name; declining leaves the entire draft untouched', async () => {
    const broad = status({ proposal: proposal({ broad: ['G:\\'], acknowledged: [] }) });
    const no = fake({ 'permissions root add read': broad }, { pickFolder: async () => 'G:\\' }, false);
    const reply = await managePermissions({ method: 'permissions-root-add', kind: 'read' }, no.deps);
    expect(no.asks).toEqual([{ kind: 'broad', folder: 'G:\\' }]);
    expect(no.runs.map((run) => run.join(' '))).toEqual(['permissions status']);
    expect(reply).toMatchObject({ ok: true, value: { canceled: true } });

    const yes = fake({ 'permissions root add read': broad, 'permissions ack-broad': status({ proposal: proposal({ broad: ['G:\\'], acknowledged: ['G:\\'] }) }) }, { pickFolder: async () => 'G:\\' });
    const accepted = await managePermissions({ method: 'permissions-root-add', kind: 'read' }, yes.deps);
    expect(yes.runs.map((run) => run.join(' '))).toEqual(['permissions status', 'permissions root add read G:\\ --scope both', 'permissions ack-broad G:\\']);
    expect(accepted).toMatchObject({ ok: true });
    expect(parsePermissionsStatus((accepted as { value: { output: string } }).value.output).proposal?.acknowledged).toEqual(['G:\\']);
  });

  it('removing a folder passes only the validated folder', async () => {
    const f = fake({});
    await managePermissions({ method: 'permissions-root-remove', kind: 'read', folder: 'G:\\work\\site' }, f.deps);
    expect(f.runs).toEqual([['permissions', 'root', 'remove', 'read', 'G:\\work\\site', '--scope', 'both']]);
  });

  it('approval shows the owner the difference and the digest in a native confirmation, and approves exactly that digest', async () => {
    const f = fake({ 'permissions status': status({ proposal: proposal() }) });
    const reply = await managePermissions({ method: 'permissions-approve', digest: DIGEST }, f.deps);
    expect(f.asks).toEqual([{ kind: 'approve', digest: DIGEST, lines: ['tool git: off → on'] }]);
    expect(f.runs.map((run) => run.join(' '))).toEqual(['permissions status', `permissions approve ${DIGEST} --via ui`, 'permissions status']);
    expect(f.refreshed).toBe(1);
    expect(reply.ok).toBe(true);
  });

  it('no approval without the owner: declined means nothing is written', async () => {
    const f = fake({ 'permissions status': status({ proposal: proposal() }) }, {}, false);
    expect(await managePermissions({ method: 'permissions-approve', digest: DIGEST }, f.deps)).toEqual({ ok: true, value: { output: '', canceled: true } });
    expect(f.runs.map((run) => run[1])).toEqual(['status']);
    expect(f.refreshed).toBe(0);
  });

  it('refuses to ask the owner about a proposal that changed, has problems, or does not exist', async () => {
    const changed = fake({ 'permissions status': status({ proposal: proposal({ digest: OTHER }) }) });
    expect((await managePermissions({ method: 'permissions-approve', digest: DIGEST }, changed.deps)).ok).toBe(false);
    const problems = fake({ 'permissions status': status({ proposal: proposal({ errors: ['readRoots: C:\\ is a broad folder'] }) }) });
    const reply = await managePermissions({ method: 'permissions-approve', digest: DIGEST }, problems.deps);
    expect(reply).toMatchObject({ ok: false });
    expect((reply as { error: string }).error).toContain('broad folder');
    const none = fake({});
    expect((await managePermissions({ method: 'permissions-approve', digest: DIGEST }, none.deps)).ok).toBe(false);
    for (const f of [changed, problems, none]) { expect(f.asks).toEqual([]); expect(f.runs.some((run) => run[1] === 'approve')).toBe(false); }
  });

  it('revoke needs the owner’s confirmation; discard does not', async () => {
    const no = fake({}, {}, false);
    expect(await managePermissions({ method: 'permissions-revoke' }, no.deps)).toEqual({ ok: true, value: { output: '', canceled: true } });
    expect(no.runs).toEqual([]);
    const yes = fake({});
    await managePermissions({ method: 'permissions-revoke' }, yes.deps);
    expect(yes.asks).toEqual([{ kind: 'revoke' }]);
    expect(yes.runs.map((run) => run[1])).toEqual(['revoke', 'status']);
    expect(yes.refreshed).toBe(1);
    const discard = fake({});
    await managePermissions({ method: 'permissions-discard' }, discard.deps);
    expect(discard.runs).toEqual([['permissions', 'discard']]);
    expect(discard.asks).toEqual([]);
  });

  it('a failing command comes back as the daemon’s own error', async () => {
    const f = fake({ 'permissions tool': new Error('the configuration would not load: x') });
    expect(await managePermissions({ method: 'permissions-tool', name: 'git', on: true }, f.deps)).toEqual({ ok: false, error: 'the configuration would not load: x' });
  });
});
