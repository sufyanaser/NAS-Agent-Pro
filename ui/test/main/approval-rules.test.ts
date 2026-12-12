// @vitest-environment node
// Standing approval rules, their history and the engine restart: what the window may ask, the exact command each becomes, and the restart
// flow, which stops only the engine and never acts without the start task.
import { describe, expect, it } from 'vitest';
import { ownerControlSpec } from '../../electron/desktop-api';
import { restartEngine } from '../../electron/engine-restart';
import { validateControl } from '../../shared/desktop-api';

const DELETE = 'deletes recursively, by force or by wildcard';
const spec = (value: unknown) => ownerControlSpec(value, 'G:\\proj', 'G:\\proj\\data\\config.json', 'node');

describe('approval rule commands', () => {
  it('accepts only the known shapes', () => {
    expect(validateControl({ method: 'approval-rules' })).toEqual({ method: 'approval-rules' });
    expect(validateControl({ method: 'approval-history' })).toEqual({ method: 'approval-history' });
    expect(validateControl({ method: 'engine-restart' })).toEqual({ method: 'engine-restart' });
    expect(validateControl({ method: 'approval-rule-revoke', origin: 'remote', reason: DELETE })).toEqual({ method: 'approval-rule-revoke', origin: 'remote', reason: DELETE });
    expect(validateControl({ method: 'approval-rule-expiry', origin: 'local', reason: DELETE, limit: 24 })).toMatchObject({ limit: 24 });
    expect(validateControl({ method: 'approval-rule-expiry', origin: 'local', reason: DELETE, limit: 'never' })).toMatchObject({ limit: 'never' });
  });

  it('refuses another origin, a time limit outside the list, and a reason the command line could read as an option', () => {
    expect(validateControl({ method: 'approval-rule-revoke', origin: 'relay', reason: DELETE })).toBeNull();
    for (const limit of [0, 2, 25, 8761, '24', 'forever', null]) expect(validateControl({ method: 'approval-rule-expiry', origin: 'local', reason: DELETE, limit })).toBeNull();
    for (const reason of ['', '--config C:\\x.json', '-x', 'a\nb', 'x'.repeat(201), 42]) expect(validateControl({ method: 'approval-rule-revoke', origin: 'local', reason })).toBeNull();
  });

  it('becomes exactly one engine command, with the reason as a single argument', () => {
    expect(spec({ method: 'approval-rules' })?.args.slice(1)).toEqual(['--config', 'G:\\proj\\data\\config.json', 'desktop-grants']);
    expect(spec({ method: 'approval-history' })?.args.slice(-2)).toEqual(['desktop-history', '100']);
    expect(spec({ method: 'approval-rule-revoke', origin: 'remote', reason: DELETE })?.args.slice(-3)).toEqual(['desktop-revoke-grant', 'remote', DELETE]);
    expect(spec({ method: 'approval-rule-expiry', origin: 'local', reason: DELETE, limit: 168 })?.args.slice(-4)).toEqual(['desktop-grant-expiry', 'local', '168', DELETE]);
    expect(spec({ method: 'engine-restart' })).toBeNull();
  });
});

describe('engine restart', () => {
  const healthOf = (pids: (number | undefined)[]) => {
    let call = 0;
    return async () => { const pid = pids[Math.min(call++, pids.length - 1)]; return pid === undefined ? undefined : { pid, version: '0.4.2' } as never; };
  };
  const onWindows = process.platform === 'win32';

  it.runIf(onWindows)('stops the engine through the start task and waits for a new process', async () => {
    let asked = -1;
    const reply = await restartEngine({ port: () => 4405, health: healthOf([100, undefined, 200]), run: async (pid) => { asked = pid; return { code: 0, out: 'STARTED' }; }, sleep: async () => undefined });
    expect(asked).toBe(100);
    expect(reply).toEqual({ ok: true, value: { output: JSON.stringify({ restarted: true, pid: 200, version: '0.4.2' }) } });
  });

  it.runIf(onWindows)('changes nothing without the start task, and refuses a process that is not the engine', async () => {
    const noTask = await restartEngine({ port: () => 4405, health: healthOf([100]), run: async () => ({ code: 3, out: 'NO_TASK' }), sleep: async () => undefined });
    expect(noTask.ok).toBe(false);
    const foreign = await restartEngine({ port: () => 4405, health: healthOf([100]), run: async () => ({ code: 4, out: 'NOT_ENGINE' }), sleep: async () => undefined });
    expect(foreign).toMatchObject({ ok: false, error: expect.stringContaining('not the NAS Agent Pro engine') });
  });

  it.runIf(onWindows)('reports when the engine does not come back in time, and when the port is unknown', async () => {
    const late = await restartEngine({ port: () => 4405, health: healthOf([100, 100]), run: async () => ({ code: 0, out: 'STARTED' }), sleep: async () => undefined, waitMs: 5 });
    expect(late.ok).toBe(false);
    expect((await restartEngine({ port: () => null })).ok).toBe(false);
  });
});
