// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { handleApi, validateRequest } from '../../electron/local-api';
import type { SetupProbes } from '../../electron/setup-probes';
import { absolutePath, daemonMessage, handleWorkbenchApi, isWorkbenchRequest, relativePath, toolMissing, validateGit, validateWorkbenchRequest } from '../../electron/workbench-api';
import type { WorkbenchRequest } from '../../shared/api-workbench';

const S = '2f1c1a9e-5b7d-4c1e-9a3b-0d6e8f1a2b3c';
const R = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const SHA = 'a'.repeat(64);
const session = { id: S, origin: 'local', workspace: 'G:\\work\\demo', label: null, workId: null, status: 'open', createdAt: '2026-11-25T01:00:00.000Z', updatedAt: '2026-11-25T01:05:00.000Z' };
const run = { id: R, sessionId: S, command: 'npm-test', args: [], status: 'running', exitCode: null, startedAt: '2026-11-25T01:06:00.000Z', finishedAt: null, output: '', changeSeq: 0 };

describe('workbench request validation', () => {
  it('accepts each allowed shape and drops anything extra', () => {
    expect(validateWorkbenchRequest({ method: 'ws.sessions', tool: 'fs_delete' })).toEqual({ method: 'ws.sessions' });
    expect(validateWorkbenchRequest({ method: 'ws.open', workspace: 'G:\\work\\demo', label: 'Demo' })).toEqual({ method: 'ws.open', workspace: 'G:\\work\\demo', label: 'Demo' });
    expect(validateWorkbenchRequest({ method: 'ws.list', sessionId: S })).toEqual({ method: 'ws.list', sessionId: S });
    expect(validateWorkbenchRequest({ method: 'ws.read', sessionId: S, path: 'src/a.ts', startLine: 1, endLine: 400 })).toEqual({ method: 'ws.read', sessionId: S, path: 'src/a.ts', startLine: 1, endLine: 400 });
    expect(validateWorkbenchRequest({ method: 'ws.write', sessionId: S, path: 'a.txt', content: 'x', expectedSha256: SHA })).toMatchObject({ expectedSha256: SHA });
    expect(validateWorkbenchRequest({ method: 'ws.edit', sessionId: S, path: 'a.txt', oldText: 'a', newText: '' })).toEqual({ method: 'ws.edit', sessionId: S, path: 'a.txt', oldText: 'a', newText: '', replaceAll: false });
    expect(validateWorkbenchRequest({ method: 'ws.run', sessionId: S, command: 'npm-test', args: ['--', 'x'], waitSeconds: 99 })).toEqual({ method: 'ws.run', sessionId: S, command: 'npm-test', args: ['--', 'x'], waitSeconds: 15 });
    expect(validateWorkbenchRequest({ method: 'ws.verify', sessionId: S, checks: ['npm-lint', 'npm-test'] })).toMatchObject({ checks: ['npm-lint', 'npm-test'], waitSeconds: 0 });
    expect(validateWorkbenchRequest({ method: 'ws.runStatus', runId: R, waitSeconds: 5 })).toEqual({ method: 'ws.runStatus', runId: R, waitSeconds: 5 });
    expect(validateWorkbenchRequest({ method: 'ws.rollback', sessionId: S, checkpointId: 3 })).toEqual({ method: 'ws.rollback', sessionId: S, checkpointId: 3, force: false });
    expect(validateWorkbenchRequest({ method: 'ws.rollback', sessionId: S, all: true, force: true })).toEqual({ method: 'ws.rollback', sessionId: S, all: true, force: true });
    expect(validateWorkbenchRequest({ method: 'ws.git', sessionId: S, operation: { op: 'log' } })).toEqual({ method: 'ws.git', sessionId: S, operation: { op: 'log', limit: 20 } });
    expect(validateWorkbenchRequest({ method: 'setup.hub', health: 'yes' })).toEqual({ method: 'setup.hub', health: false });
    expect(validateWorkbenchRequest({ method: 'connector.approve', code: 'abcd-2345', extra: 1 })).toEqual({ method: 'connector.approve', code: 'ABCD2345' });
    for (const bad of ['', 'ABCD', 'ABCD-23456', 'ABC$-2345', 'ABCD2345; calc', 5]) expect(validateWorkbenchRequest({ method: 'connector.approve', code: bad })).toBeNull();
    for (const method of ['setup.local', 'setup.config', 'setup.remote', 'setup.desktop', 'setup.task']) expect(validateWorkbenchRequest({ method })).toEqual({ method });
  });

  it('refuses paths that leave the workspace, bad ids, unknown commands and anything not on the list', () => {
    const bad: unknown[] = [
      null, [], 'ws.sessions', { method: 'ws.exec' }, { method: 'hub_call_tool' }, { method: 'ws.session' }, { method: 'ws.session', sessionId: 'abc' },
      { method: 'ws.read', sessionId: S, path: '../secret.txt' }, { method: 'ws.read', sessionId: S, path: 'a/../../b' }, { method: 'ws.read', sessionId: S, path: 'C:\\Windows\\win.ini' },
      { method: 'ws.read', sessionId: S, path: '\\\\server\\share\\x' }, { method: 'ws.read', sessionId: S, path: '/etc/passwd' }, { method: 'ws.read', sessionId: S, path: '' },
      { method: 'ws.read', sessionId: S, path: 'a\0b' }, { method: 'ws.read', sessionId: S, path: 'a', startLine: 0 }, { method: 'ws.list', sessionId: S, path: '..' },
      { method: 'ws.write', sessionId: S, path: 'a', content: 5 }, { method: 'ws.write', sessionId: S, path: 'a', content: 'x', expectedSha256: 'nothex' },
      { method: 'ws.edit', sessionId: S, path: 'a', oldText: '', newText: 'x' }, { method: 'ws.delete', sessionId: S, path: '../a' },
      { method: 'ws.open', workspace: 'relative\\folder' }, { method: 'ws.open', workspace: 'G:\\a\\..\\b' }, { method: 'ws.open', workspace: 'G:\\a', label: 'x'.repeat(121) },
      { method: 'ws.run', sessionId: S, command: 'cmd /c del' }, { method: 'ws.run', sessionId: S, command: 'NPM' }, { method: 'ws.run', sessionId: S, command: 'npm-test', args: [1] },
      { method: 'ws.run', sessionId: S, command: 'npm-test', args: Array.from({ length: 65 }, () => 'a') },
      { method: 'ws.verify', sessionId: S, checks: [] }, { method: 'ws.verify', sessionId: S, checks: ['a b'] },
      { method: 'ws.rollback', sessionId: S }, { method: 'ws.rollback', sessionId: S, checkpointId: 2, all: true }, { method: 'ws.rollback', sessionId: S, checkpointId: 1.5 },
      { method: 'ws.checkpoint', sessionId: S, name: '   ' }, { method: 'ws.runCancel', runId: 'x' },
      { method: 'ws.git', sessionId: S, operation: { op: 'push' } }, { method: 'ws.git', sessionId: S, operation: { op: 'reset', hard: true } },
      { method: 'ws.git', sessionId: S, operation: { op: 'show', rev: '--output=x' } }, { method: 'ws.git', sessionId: S, operation: { op: 'branch', name: 'a..b' } },
      { method: 'ws.git', sessionId: S, operation: { op: 'add', paths: [] } }, { method: 'ws.git', sessionId: S, operation: { op: 'add', paths: ['../x'] } },
      { method: 'ws.git', sessionId: S, operation: { op: 'log', limit: 101 } }, { method: 'ws.git', sessionId: S, operation: { op: 'commit', message: '' } },
    ];
    for (const value of bad) expect(validateWorkbenchRequest(value), JSON.stringify(value)).toBeNull();
    expect(validateRequest({ method: 'ws.read', sessionId: S, path: '../x' })).toBeNull();
  });

  it('path and Git helpers follow the daemon rules', () => {
    expect(relativePath('src\\a.ts')).toBe(true);
    expect(relativePath('.hidden/a')).toBe(true);
    expect(relativePath('a/..b')).toBe(true);
    expect(absolutePath('G:/work')).toBe(true);
    expect(absolutePath('\\\\server\\share')).toBe(false);
    expect(validateGit({ op: 'branch', name: 'feature/x', create: false })).toEqual({ op: 'branch', name: 'feature/x', create: false });
    expect(validateGit({ op: 'diff', staged: true })).toEqual({ op: 'diff', staged: true, stat: false });
    expect(validateGit({ op: 'branch', name: '-x' })).toBeNull();
  });

  it('marks workbench requests so the main process keeps them to the main window', () => {
    expect(isWorkbenchRequest({ method: 'ws.write' })).toBe(true);
    expect(isWorkbenchRequest({ method: 'setup.task' })).toBe(true);
    expect(isWorkbenchRequest({ method: 'tasks.list' })).toBe(false);
    expect(isWorkbenchRequest(null)).toBe(false);
  });
});

function recorder(answers: Record<string, unknown | ((args: Record<string, unknown>) => unknown)>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    calls.push({ name, args });
    const answer = answers[name];
    if (answer === undefined) throw new Error(`Tool ${name} not found`);
    const value = typeof answer === 'function' ? (answer as (a: Record<string, unknown>) => unknown)(args) : answer;
    if (value instanceof Error) throw value;
    return value;
  };
  return { calls, call };
}

const run1 = async (request: WorkbenchRequest, answers: Parameters<typeof recorder>[0], probes?: SetupProbes) => {
  const r = recorder(answers);
  return { reply: await handleWorkbenchApi(request, r.call, probes), calls: r.calls };
};

describe('workbench requests reach exactly one daemon tool with exactly its arguments', () => {
  it('maps every workspace request to its tool and leaves out the method name', async () => {
    const cases: [WorkbenchRequest, string, Record<string, unknown>, unknown][] = [
      [{ method: 'ws.sessions' }, 'session_info', {}, { sessions: [session], commands: ['npm-test'], git: true }],
      [{ method: 'ws.open', workspace: 'G:\\work\\demo' }, 'session_open', { workspace: 'G:\\work\\demo' }, session],
      [{ method: 'ws.close', sessionId: S }, 'session_close', { sessionId: S }, { ...session, status: 'closed' }],
      [{ method: 'ws.list', sessionId: S, path: 'src' }, 'fs_list', { sessionId: S, path: 'src' }, { path: 'src', entries: [] }],
      [{ method: 'ws.read', sessionId: S, path: 'a.txt', startLine: 1, endLine: 400 }, 'fs_read', { sessionId: S, path: 'a.txt', startLine: 1, endLine: 400 }, { path: 'a.txt', sha256: SHA, text: '', bytes: 0 }],
      [{ method: 'ws.write', sessionId: S, path: 'a.txt', content: 'x', expectedSha256: SHA }, 'fs_write', { sessionId: S, path: 'a.txt', content: 'x', expectedSha256: SHA }, { seq: 1 }],
      [{ method: 'ws.edit', sessionId: S, path: 'a.txt', oldText: 'a', newText: 'b', replaceAll: false }, 'fs_edit', { sessionId: S, path: 'a.txt', oldText: 'a', newText: 'b', replaceAll: false }, { replaced: 1 }],
      [{ method: 'ws.patch', sessionId: S, patch: 'diff' }, 'fs_patch', { sessionId: S, patch: 'diff' }, { files: [] }],
      [{ method: 'ws.delete', sessionId: S, path: 'a.txt' }, 'fs_delete', { sessionId: S, path: 'a.txt' }, { seq: 2 }],
      [{ method: 'ws.run', sessionId: S, command: 'npm-test', args: [], waitSeconds: 10 }, 'run_command', { sessionId: S, command: 'npm-test', args: [], waitSeconds: 10 }, run],
      [{ method: 'ws.verify', sessionId: S, checks: ['npm-test'], waitSeconds: 10 }, 'verify', { sessionId: S, checks: ['npm-test'], waitSeconds: 10 }, run],
      [{ method: 'ws.runStatus', runId: R, waitSeconds: 5 }, 'run_status', { runId: R, waitSeconds: 5 }, run],
      [{ method: 'ws.runCancel', runId: R }, 'run_cancel', { runId: R }, { cancelled: true }],
      [{ method: 'ws.checkpoint', sessionId: S, name: 'before' }, 'checkpoint_create', { sessionId: S, name: 'before' }, { id: 1 }],
      [{ method: 'ws.rollback', sessionId: S, checkpointId: 1, force: false }, 'rollback', { sessionId: S, checkpointId: 1, force: false }, { rolledBack: 2 }],
      [{ method: 'ws.git', sessionId: S, operation: { op: 'status' } }, 'git', { sessionId: S, operation: { op: 'status' } }, { op: 'status', ok: true, exitCode: 0, output: '' }],
    ];
    for (const [request, tool, args, answer] of cases) {
      const { reply, calls } = await run1(request, { [tool]: answer });
      expect(calls, request.method).toEqual([{ name: tool, args }]);
      expect(reply.ok, request.method).toBe(true);
    }
  });

  it('returns a changing tool\'s answer verbatim, and its refusal verbatim', async () => {
    expect((await run1({ method: 'ws.delete', sessionId: S, path: 'a.txt' }, { fs_delete: { path: 'a.txt', seq: 7 } })).reply).toEqual({ ok: true, value: { answer: { path: 'a.txt', seq: 7 } } });
    const refused = await run1({ method: 'ws.open', workspace: 'C:\\Windows' }, { session_open: new Error('{"error":"Workspace is outside permitted roots"}') });
    expect(refused.reply).toEqual({ ok: false, error: 'Workspace is outside permitted roots' });
    expect(daemonMessage(new Error('plain text'))).toBe('plain text');
  });

  it('refuses through handleApi without calling the daemon when the shape is wrong, and delegates the right shapes', async () => {
    const r = recorder({ session_info: { sessions: [], commands: [], git: false } });
    expect(await handleApi({ method: 'ws.read', sessionId: S, path: '../x' }, r.call)).toMatchObject({ ok: false });
    expect(r.calls).toHaveLength(0);
    expect(await handleApi({ method: 'ws.sessions' }, r.call)).toEqual({ ok: true, value: { sessions: [], commands: [], git: false } });
  });

  it('setup.hub: the health check when asked, the plain list otherwise, and the list when this daemon has no health tool', async () => {
    const servers = [{ name: 'dc', transport: 'stdio', allowedTools: ['list_directory'], connected: false }];
    const plain = await run1({ method: 'setup.hub', health: false }, { hub_list_servers: servers });
    expect(plain.calls.map((c) => c.name)).toEqual(['hub_list_servers']);
    expect(plain.reply).toMatchObject({ ok: true, value: { kind: 'list', healthUnavailable: null } });
    const health = await run1({ method: 'setup.hub', health: true }, { mcp_hub_status: { servers: [{ name: 'dc', transport: 'stdio', reachable: true, toolCount: 26, permittedAdvertised: 12, latencyMs: 812, coldStart: true, checkedAt: '2026-11-25T01:00:00.000Z' }], checkedAt: '2026-11-25T01:00:00.000Z', cached: false } });
    expect(health.reply).toMatchObject({ ok: true, value: { kind: 'health', servers: [{ name: 'dc', reachable: true, toolCount: 26, missingTools: [] }] } });
    const old = await run1({ method: 'setup.hub', health: true }, { hub_list_servers: servers });
    expect(old.calls.map((c) => c.name)).toEqual(['mcp_hub_status', 'hub_list_servers']);
    expect(old.reply).toMatchObject({ ok: true, value: { kind: 'list', healthUnavailable: 'Tool mcp_hub_status not found' } });
    expect((await run1({ method: 'setup.hub', health: true }, { mcp_hub_status: new Error('{"error":"timeout"}') })).reply).toEqual({ ok: false, error: 'timeout' });
  });

  it('setup.desktop says "not offered" when computer use is off (no desktop_status tool)', async () => {
    expect((await run1({ method: 'setup.desktop' }, {})).reply).toEqual({ ok: true, value: { available: false, reason: 'Tool desktop_status not found' } });
    expect(toolMissing('MCP error -32602: Tool desktop_status not found')).toBe(true);
    expect(toolMissing('Session not found')).toBe(false);
  });

  it('setup.local times get_capabilities; setup probes need the main process', async () => {
    const local = await run1({ method: 'setup.local' }, { get_capabilities: { name: 'nas-agent', version: '0.3.0', connection: 'local', halted: false } });
    expect(local.reply).toMatchObject({ ok: true, value: { name: 'nas-agent', version: '0.3.0', halted: false } });
    expect((await run1({ method: 'setup.task' }, {})).reply).toMatchObject({ ok: false });
    const probes: SetupProbes = {
      config: () => { throw new Error('not used'); },
      remoteStatus: async () => ({ ok: true, value: { output: '{"deviceConnected":true,"grants":1,"origin":"https://relay.example"}' } }),
      scheduledTask: async () => ({ ok: false, error: 'Access is denied.' }),
      approve: async (code) => ({ ok: true, value: { output: code === 'ABCD2345' ? '{"approved":true,"client":"ChatGPT","redirectHost":"chatgpt.com"}' : '{"nope":1}' } }),
      identity: async () => ({ ok: true, value: { output: '{"mode":"key","identity":{"deviceId":"0123456789abcdef0123456789abcdef","publicKeyFingerprint":"0123456789abcdef","protection":"dpapi-current-user","createdAt":"2026-12-08T10:00:00.000Z","rotationPending":false},"link":{"enabled":false},"connectorUrl":"https://relay.example/mcp"}' } }),
    };
    expect((await run1({ method: 'connector.identity' }, {}, probes)).reply).toEqual({ ok: true, value: {
      mode: 'key', deviceId: '0123456789abcdef0123456789abcdef', fingerprint: '0123456789abcdef', protection: 'dpapi-current-user', createdAt: '2026-12-08T10:00:00.000Z', rotationPending: false, linked: false } });
    expect((await run1({ method: 'connector.identity' }, {})).reply).toMatchObject({ ok: false });
    expect((await run1({ method: 'connector.approve', code: 'ABCD2345' }, {}, probes)).reply).toEqual({ ok: true, value: { approved: true, client: 'ChatGPT' } });
    expect((await run1({ method: 'connector.approve', code: 'WXYZ6789' }, {}, probes)).reply).toMatchObject({ ok: false });
    expect((await run1({ method: 'setup.remote' }, {}, probes)).reply).toEqual({ ok: true, value: { deviceConnected: true, grants: 1, origin: 'https://relay.example' } });
    expect((await run1({ method: 'setup.task' }, {}, probes)).reply).toEqual({ ok: false, error: 'Access is denied.' });
  });

  it('rejects answers it does not understand instead of passing them on', async () => {
    expect((await run1({ method: 'ws.read', sessionId: S, path: 'a' }, { fs_read: { path: 'a', text: 'x', sha256: 'short' } })).reply).toMatchObject({ ok: false });
    expect((await run1({ method: 'ws.open', workspace: 'G:\\a' }, { session_open: { id: 'nope' } })).reply).toMatchObject({ ok: false });
  });
});
