// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ApiReply } from '../../shared/api';
import { enableDeveloperMode, type EnableDeps } from '../../electron/dev-mode';

const STATUS = JSON.stringify({ available: true, active: false, workspaces: [], roots: ['G:\\PROJECTS', 'D:\\work'] });

interface Spy { runs: string[][]; picked: Array<string | undefined>; confirmed: Array<{ folder: string; hours: number }>; refreshed: number }

function deps(over: Partial<EnableDeps> = {}, answers: { status?: ApiReply<{ output: string }>; on?: ApiReply<{ output: string }>; folder?: string | undefined; yes?: boolean } = {}): { deps: EnableDeps; spy: Spy } {
  const spy: Spy = { runs: [], picked: [], confirmed: [], refreshed: 0 };
  const folder = 'folder' in answers ? answers.folder : 'G:\\PROJECTS\\app';
  return {
    spy,
    deps: {
      run: async (args) => { spy.runs.push(args); return args[1] === 'status' ? (answers.status ?? { ok: true, value: { output: STATUS } }) : (answers.on ?? { ok: true, value: { output: '{"active":true}' } }); },
      pickFolder: async (defaultPath) => { spy.picked.push(defaultPath); return folder; },
      confirm: async (choice) => { spy.confirmed.push(choice); return answers.yes ?? true; },
      refresh: async () => { spy.refreshed += 1; },
      ...over,
    },
  };
}

describe('enableDeveloperMode: the folder and the consent come from the owner, in the main process', () => {
  it('asks the daemon which folders it may cover, lets the owner pick one, confirms, then runs the owner command with exactly that folder', async () => {
    const { deps: d, spy } = deps();
    const reply = await enableDeveloperMode(8, d);
    expect(reply).toEqual({ ok: true, value: { output: '{"active":true}' } });
    expect(spy.runs).toEqual([['dev-mode', 'status'], ['dev-mode', 'on', '8', '--workspace', 'G:\\PROJECTS\\app']]);
    expect(spy.picked).toEqual(['G:\\PROJECTS']);
    expect(spy.confirmed).toEqual([{ folder: 'G:\\PROJECTS\\app', hours: 8 }]);
    expect(spy.refreshed).toBe(1);
  });

  it('changes nothing when the owner closes the folder picker', async () => {
    const { deps: d, spy } = deps({}, { folder: undefined });
    expect(await enableDeveloperMode(8, d)).toEqual({ ok: true, value: { output: '', canceled: true } });
    expect(spy.runs).toEqual([['dev-mode', 'status']]);
    expect(spy.confirmed).toEqual([]);
    expect(spy.refreshed).toBe(0);
  });

  it('changes nothing when the owner declines the confirmation', async () => {
    const { deps: d, spy } = deps({}, { yes: false });
    expect(await enableDeveloperMode(8, d)).toEqual({ ok: true, value: { output: '', canceled: true } });
    expect(spy.runs).toEqual([['dev-mode', 'status']]);
    expect(spy.refreshed).toBe(0);
  });

  it('does not open a picker when the daemon lists no folder it may cover, and says why', async () => {
    const none = { ok: true as const, value: { output: JSON.stringify({ available: false, active: false, workspaces: [], roots: [] }) } };
    const { deps: d, spy } = deps({}, { status: none });
    const reply = await enableDeveloperMode(8, d);
    expect(reply.ok).toBe(false);
    expect(reply.ok === false && reply.error).toMatch(/no folder/i);
    expect(spy.picked).toEqual([]);
    expect(spy.runs).toEqual([['dev-mode', 'status']]);
  });

  it('reports a status that cannot be read, or a daemon command that fails, and does not refresh after a failure', async () => {
    const bad = deps({}, { status: { ok: true, value: { output: 'not json' } } });
    const r1 = await enableDeveloperMode(8, bad.deps);
    expect(r1.ok).toBe(false);
    expect(bad.spy.picked).toEqual([]);

    const failed = deps({}, { on: { ok: false, error: 'Developer Mode cannot be switched on for G:\\PROJECTS\\app: outside' } });
    const r2 = await enableDeveloperMode(8, failed.deps);
    expect(r2).toEqual({ ok: false, error: 'Developer Mode cannot be switched on for G:\\PROJECTS\\app: outside' });
    expect(failed.spy.refreshed).toBe(0);

    const down = deps({}, { status: { ok: false, error: 'cli exited with 1' } });
    expect(await enableDeveloperMode(8, down.deps)).toEqual({ ok: false, error: 'cli exited with 1' });
  });

  it('refuses hours that are not a whole number from 1 to 24 before anything is asked', async () => {
    for (const hours of [0, 25, 1.5, Number.NaN, -3]) {
      const { deps: d, spy } = deps();
      expect((await enableDeveloperMode(hours, d)).ok).toBe(false);
      expect(spy.runs).toEqual([]);
    }
  });

  it('uses pickProject with only eligible projects when daemon reports them', async () => {
    const pickedProjects: string[][] = [];
    const statusWithEligible = { ok: true as const, value: { output: JSON.stringify({ available: true, active: false, workspaces: [], roots: ['G:\\PROJECTS'], eligible: ['G:\\PROJECTS\\app', 'G:\\PROJECTS\\site'] }) } };
    const { deps: d, spy } = deps({
      pickProject: async (projects) => { pickedProjects.push(projects); return projects[1]; },
    }, { status: statusWithEligible });
    const reply = await enableDeveloperMode(4, d);
    expect(reply.ok).toBe(true);
    expect(pickedProjects).toEqual([['G:\\PROJECTS\\app', 'G:\\PROJECTS\\site']]);
    expect(spy.picked).toEqual([]);
    expect(spy.confirmed).toEqual([{ folder: 'G:\\PROJECTS\\site', hours: 4 }]);
    expect(spy.runs).toEqual([['dev-mode', 'status'], ['dev-mode', 'on', '4', '--workspace', 'G:\\PROJECTS\\site']]);
  });

  it('blocks invalid folder selections upfront before confirmation or calling dev-mode on', async () => {
    // Empty eligible list fails before any picker is opened.
    const emptyEligible = { ok: true as const, value: { output: JSON.stringify({ available: true, active: false, workspaces: [], roots: ['G:\\PROJECTS'], eligible: [] }) } };
    const e1 = deps({}, { status: emptyEligible });
    expect((await enableDeveloperMode(4, e1.deps)).ok).toBe(false);
    expect(e1.spy.picked).toEqual([]);
    expect(e1.spy.confirmed).toEqual([]);

    // Top-level folder (depth < 2) rejected before confirmation.
    const topLevel = deps({}, { folder: 'G:\\PROJECTS' });
    const rTop = await enableDeveloperMode(4, topLevel.deps);
    expect(rTop.ok).toBe(false);
    expect(topLevel.spy.confirmed).toEqual([]);
    expect(topLevel.spy.runs).toEqual([['dev-mode', 'status']]);

    // Folder outside allowed roots rejected before confirmation.
    const outside = deps({}, { folder: 'C:\\Other\\project' });
    const rOut = await enableDeveloperMode(4, outside.deps);
    expect(rOut.ok).toBe(false);
    expect(outside.spy.confirmed).toEqual([]);
    expect(outside.spy.runs).toEqual([['dev-mode', 'status']]);
  });
});
