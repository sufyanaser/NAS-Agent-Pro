import { describe, expect, it } from 'vitest';
import type { ApiReply, ApiRequest, TaskSummary } from '../../shared/api';
import type { DaemonState } from '../../shared/contracts';
import { MIN_ID_CHARS, parseCommand, runCommand, type CommandEnv } from '../../src/companion/commands';
import { translate } from '../../src/i18n';

const A = '7ba3711d-3fdc-48e4-955e-afd9d06e10a5';
const B = '7ba3aaaa-3fdc-48e4-955e-afd9d06e10a5';
const C = '97f70ae8-0ac4-4b68-a837-717f6c5f5a76';
const task = (id: string, status: TaskSummary['status'], kind = 'git_task'): TaskSummary => ({ id, kind, origin: 'local', status, source: '', destination: null, engine: null, expectedSha256: null,
  createdAt: '2026-11-25T00:00:00.000Z', updatedAt: '2026-11-25T00:00:00.000Z', error: null, cancelRequested: false, attempts: 1 });

function env(over: Partial<CommandEnv> = {}, tasks: TaskSummary[] = []): CommandEnv & { calls: ApiRequest[]; opened: (string | undefined)[]; controlled: string[] } {
  const calls: ApiRequest[] = []; const opened: (string | undefined)[] = []; const controlled: string[] = [];
  const state: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: { running: 2, queued: 1, succeeded: 213, failed: 65, cancelled: 31 } };
  return {
    state, t: (key, params) => translate('en', key, params), num: (n) => String(n), calls, opened, controlled,
    request: (async (request: ApiRequest): Promise<ApiReply<unknown>> => {
      calls.push(request);
      if (request.method === 'tasks.list') return { ok: true, value: tasks };
      if (request.method === 'tasks.cancel') return { ok: true, value: { cancelled: true } };
      return { ok: false, error: 'unexpected' };
    }) as CommandEnv['request'],
    control: async (method) => { controlled.push(typeof method === 'string' ? method : method.method); return { ok: true, value: { output: 'ok' } }; },
    openApp: (screen) => { opened.push(screen); },
    ...over,
  };
}

describe('parseCommand', () => {
  it('ignores a leading slash, case and extra spaces', () => {
    expect(parseCommand('/status')).toEqual({ name: 'status', args: [] });
    expect(parseCommand('  TASKS   all ')).toEqual({ name: 'tasks', args: ['all'] });
    expect(parseCommand('open  settings')).toEqual({ name: 'open', args: ['settings'] });
    expect(parseCommand('   ')).toBeNull();
    expect(parseCommand('/')).toBeNull();
  });
});

describe('runCommand', () => {
  it('help lists every command', async () => {
    const result = await runCommand('/help', env());
    for (const word of ['/status', '/tasks', '/open', '/cancel', '/halt', '/resume']) expect(result.lines.join('\n')).toContain(word);
  });

  it('status reports the daemon\'s own numbers, and nothing invented when it is not connected', async () => {
    const online = await runCommand('/status', env());
    expect(online.lines.join('\n')).toContain('Running 2 · Queued 1 · Succeeded 213 · Failed 65 · Cancelled 31');
    expect(online.lines[0]).toBe('Daemon: Daemon online');
    const offline = await runCommand('/status', env({ state: { link: 'offline', counts: {}, relay: 'unknown' } }));
    expect(offline).toMatchObject({ tone: 'bad', lines: ['Daemon: Daemon not reachable'] });
  });

  it('tasks shows active tasks, or the latest with "all", and says when there are none', async () => {
    const list = [task(A, 'running'), task(C, 'succeeded', 'verify_file'), task(B, 'queued')];
    const active = await runCommand('/tasks', env({}, list));
    expect(active.lines).toEqual(['git_task 7ba3711d Running', 'git_task 7ba3aaaa Queued']);
    expect((await runCommand('/tasks all', env({}, list))).lines).toHaveLength(3);
    expect((await runCommand('/tasks', env({}, [task(C, 'succeeded')]))).lines).toEqual(['No active tasks.']);
    expect((await runCommand('/tasks all', env({}, []))).lines).toEqual(['The daemon has no tasks.']);
  });

  it('open asks the main window for a known screen only', async () => {
    const e = env();
    expect((await runCommand('/open tasks', e)).tone).toBe('ok');
    expect((await runCommand('/open', e)).tone).toBe('ok');
    const refused = await runCommand('/open ../../etc', e);
    expect(refused.tone).toBe('bad');
    expect(e.opened).toEqual(['tasks', undefined]);
  });

  it('cancel needs enough characters, matches only active tasks, and refuses ambiguity before calling the daemon', async () => {
    const list = [task(A, 'running'), task(B, 'queued'), task(C, 'succeeded')];
    const e = env({}, list);
    expect((await runCommand('/cancel', e)).lines[0]).toContain('Usage');
    expect((await runCommand(`/cancel ${A.slice(0, MIN_ID_CHARS - 1)}`, e)).lines[0]).toContain('Usage');
    expect((await runCommand('/cancel 7ba3', e)).lines[0]).toContain('2 active tasks start with 7ba3');
    expect((await runCommand('/cancel 97f7', e)).lines[0]).toContain('No active task starts with 97f7'); // finished tasks cannot be cancelled
    expect(e.calls.some((call) => call.method === 'tasks.cancel')).toBe(false);
    // A changing command asks first: without yes nothing is cancelled.
    const asked = await runCommand('/cancel 7ba37', e);
    expect(asked).toMatchObject({ tone: 'info', lines: ['Cancel git_task 7ba3711d? Type /cancel 7ba37 yes to do it.'] });
    expect(e.calls.some((call) => call.method === 'tasks.cancel')).toBe(false);
    const done = await runCommand('/cancel 7ba37 yes', e);
    expect(done).toMatchObject({ tone: 'ok', lines: ['Cancellation requested for git_task 7ba3711d.'] });
    expect(e.calls).toContainEqual({ method: 'tasks.cancel', id: A });
    expect((await runCommand('/cancel yes 7ba37', e)).tone).toBe('ok'); // the word may come first too
  });

  it('halt and resume use the daemon\'s own switch and report success or the real error', async () => {
    const e = env();
    // Like /stop, /halt and /resume change something, so they ask first and run only with yes.
    expect(await runCommand('/halt', e)).toEqual({ tone: 'info', lines: ['This stops new tasks from starting. Type /halt yes to do it.'] });
    expect(await runCommand('/resume', e)).toEqual({ tone: 'info', lines: ['This lets tasks start again. Type /resume yes to do it.'] });
    expect(e.controlled).toEqual([]);
    expect((await runCommand('/halt yes', e)).lines[0]).toContain('Halt switch turned on');
    expect((await runCommand('/resume YES', e)).lines[0]).toContain('turned off');
    expect(e.controlled).toEqual(['halt', 'resume']);
    const broken = await runCommand('/halt yes', env({ control: async () => ({ ok: false, error: 'The daemon command line was not found.' }) }));
    expect(broken).toMatchObject({ tone: 'bad', lines: ['Could not do that: The daemon command line was not found.'] });
  });

  it('anything else is not understood: there is no AI behind this box', async () => {
    const result = await runCommand('please summarise my tasks', env());
    expect(result).toMatchObject({ tone: 'bad' });
    expect(result.lines[0]).toContain('runs commands only');
    expect((await runCommand('   ', env())).lines).toEqual([]);
  });

  it('answers in Arabic with the same behaviour', async () => {
    const e = env({ t: (key, params) => translate('ar', key, params) }, [task(A, 'running')]);
    expect((await runCommand('/tasks', e)).lines).toEqual(['git_task 7ba3711d قيد التنفيذ']);
    expect((await runCommand('/hello', e)).lines[0]).toContain('هذا المرافق ينفّذ أوامر فقط');
  });
});
