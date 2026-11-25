// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { handleApi, mainWindowOnly, validateRequest } from '../../electron/local-api';

const ID = '7ba3711d-3fdc-48e4-955e-afd9d06e10a5';
const task = (over: Record<string, unknown> = {}) => ({ id: ID, kind: 'verify_file', source: 'G:\\a.json', destination: null, expectedSha256: null, engine: null, origin: 'local', status: 'succeeded',
  createdAt: '2026-11-24T21:40:26.442Z', updatedAt: '2026-11-24T21:40:26.461Z', error: null, cancelRequested: false, attempts: 1, ...over });

describe('validateRequest: only the fixed requests pass', () => {
  it('accepts each allowed shape', () => {
    expect(validateRequest({ method: 'tasks.list' })).toEqual({ method: 'tasks.list' });
    expect(validateRequest({ method: 'tasks.detail', id: ID })).toEqual({ method: 'tasks.detail', id: ID });
    expect(validateRequest({ method: 'tasks.cancel', id: ID })).toEqual({ method: 'tasks.cancel', id: ID });
    expect(validateRequest({ method: 'hub.servers' })).toEqual({ method: 'hub.servers' });
    expect(validateRequest({ method: 'hub.tools', server: 'playwright' })).toEqual({ method: 'hub.tools', server: 'playwright' });
    expect(validateRequest({ method: 'memory.search', query: 'x' })).toEqual({ method: 'memory.search', query: 'x' });
    expect(validateRequest({ method: 'memory.search' })).toEqual({ method: 'memory.search' });
    expect(validateRequest({ method: 'memory.get', id: ID })).toEqual({ method: 'memory.get', id: ID });
    expect(validateRequest({ method: 'work.list', status: 'blocked' })).toEqual({ method: 'work.list', status: 'blocked' });
  });

  it('drops extra fields and rejects everything else', () => {
    expect(validateRequest({ method: 'tasks.list', tool: 'submit_command_task' })).toEqual({ method: 'tasks.list' });
    for (const bad of [null, 'tasks.list', [], {}, { method: 'submit_task' }, { method: 'tool.call', name: 'run_command' }, { method: 'tasks.detail' }, { method: 'tasks.detail', id: 'not-a-uuid' },
      { method: 'tasks.cancel', id: '../../etc' }, { method: 'hub.tools', server: 'a b' }, { method: 'hub.tools', server: '../x' }, { method: 'hub.tools' },
      { method: 'memory.search', query: 'x'.repeat(201) }, { method: 'memory.search', query: 5 }, { method: 'work.list', status: 'deleted' }]) {
      expect(validateRequest(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('handleApi', () => {
  it('refuses anything outside the list without calling the daemon', async () => {
    let called = false;
    const reply = await handleApi({ method: 'run_command' }, async () => { called = true; return {}; });
    expect(reply).toMatchObject({ ok: false });
    expect(called).toBe(false);
  });

  it('lists tasks through list_tasks and drops entries it cannot validate', async () => {
    const seen: string[] = [];
    const reply = await handleApi({ method: 'tasks.list' }, async (name) => { seen.push(name); return [task(), { id: 'broken' }, task({ id: '97f70ae8-0ac4-4b68-a837-717f6c5f5a76', status: 'failed' }), task({ status: 'exploded' })]; });
    expect(seen).toEqual(['list_tasks']);
    expect(reply.ok && (reply.value as { status: string }[]).map((entry) => entry.status)).toEqual(['succeeded', 'failed']);
  });

  it('an answer that is not a list is an error, not an empty list', async () => {
    expect(await handleApi({ method: 'tasks.list' }, async () => ({ oops: true }))).toMatchObject({ ok: false, error: expect.stringContaining('not a list') });
  });

  it('combines get_status and get_result into one task detail and keeps the untrusted flag', async () => {
    const reply = await handleApi({ method: 'tasks.detail', id: ID }, async (name) => name === 'get_status' ? task({ kind: 'browser_task', status: 'failed', error: 'boom' })
      : { id: ID, kind: 'browser_task', status: 'failed', error: 'boom', contentTrust: 'untrusted', result: null });
    expect(reply).toMatchObject({ ok: true, value: { task: { kind: 'browser_task' }, resultError: 'boom', untrusted: true, result: null } });
  });

  it('cancel reports whether the daemon really cancelled', async () => {
    expect(await handleApi({ method: 'tasks.cancel', id: ID }, async () => ({ cancelled: true }))).toEqual({ ok: true, value: { cancelled: true } });
    expect(await handleApi({ method: 'tasks.cancel', id: ID }, async () => ({ cancelled: false }))).toEqual({ ok: true, value: { cancelled: false } });
  });

  it('reads hub servers and tools', async () => {
    const servers = await handleApi({ method: 'hub.servers' }, async () => [{ name: 'dc', transport: 'stdio', allowedTools: ['read_file', 7], connected: false }, { nope: 1 }]);
    expect(servers).toEqual({ ok: true, value: [{ name: 'dc', transport: 'stdio', allowedTools: ['read_file'], connected: false }] });
    const tools = await handleApi({ method: 'hub.tools', server: 'dc' }, async (name, args) => (name === 'hub_list_tools' && args.server === 'dc' ? [{ name: 'read_file', description: ' Read files\nmore ' }] : []));
    expect(tools).toEqual({ ok: true, value: [{ name: 'read_file', description: 'Read files\nmore' }] });
  });

  it('reads notes and work items, and a missing note is null', async () => {
    const note = { id: ID, title: 'T', tags: ['a'], workspace: null, workId: null, updatedAt: '2026-11-25T00:00:00.000Z', snippet: 's', length: 3 };
    expect(await handleApi({ method: 'memory.search', query: 'T' }, async (name, args) => (name === 'memory_search' && args.query === 'T' ? [note] : []))).toEqual({ ok: true, value: [note] });
    expect(await handleApi({ method: 'memory.get', id: ID }, async () => ({ ...note, body: 'hello', createdAt: '2026-11-24T00:00:00.000Z' }))).toMatchObject({ ok: true, value: { body: 'hello' } });
    expect(await handleApi({ method: 'memory.get', id: ID }, async () => null)).toEqual({ ok: true, value: null });
    expect(await handleApi({ method: 'work.list', status: 'open' }, async (name, args) => (name === 'work_list' && args.status === 'open' ? [{ id: ID, title: 'W', status: 'open', workspace: null, updatedAt: '2026-11-25T00:00:00.000Z' }] : [])))
      .toMatchObject({ ok: true, value: [{ title: 'W' }] });
  });

  it('turns a daemon error into a plain failure reply instead of throwing', async () => {
    expect(await handleApi({ method: 'hub.servers' }, async () => { throw new Error('The daemon refused the local access token.'); })).toEqual({ ok: false, error: 'The daemon refused the local access token.' });
  });
});

describe('mainWindowOnly', () => {
  it('blocks skills, workbench, and write-bridge requests from the companion window', () => {
    expect(mainWindowOnly({ method: 'skills.list' })).toMatch(/skills/i);
    expect(mainWindowOnly({ method: 'skills.import', source: 'G:\\x' })).toMatch(/skills/i);
    expect(mainWindowOnly({ method: 'ws.sessions' })).toMatch(/workspace/i);
    expect(mainWindowOnly({ method: 'bridge.watch', id: ID })).toMatch(/bridge/i);
    expect(mainWindowOnly({ method: 'tasks.list' })).toBeNull();
    expect(mainWindowOnly({ method: 'desktop.status' })).toBeNull();
  });
});
