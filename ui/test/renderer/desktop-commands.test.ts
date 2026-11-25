import { describe, expect, it } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import type { DaemonState } from '../../shared/contracts';
import type { ControlRequest, DesktopStatus } from '../../shared/desktop-api';
import { runCommand, type CommandEnv } from '../../src/companion/commands';
import { translate } from '../../src/i18n';

const ID = '7ba3711d-3fdc-48e4-955e-afd9d06e10a5';
const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };
const status = (pending: DesktopStatus['pendingApprovals']): DesktopStatus => ({ host: { running: false, pid: null, elevated: null, starts: 0, restarts: 0, lastStartupMs: null, lastError: null, actions: [] },
  imageBudget: null, stop: { stopped: false, at: null, by: null, reason: null }, tiers: [], pendingApprovals: pending });

function env(options: { state?: DaemonState; output?: string; controlError?: string; status?: ApiReply<DesktopStatus> } = {}): CommandEnv & { controls: ControlRequest[]; requests: ApiRequest[] } {
  const controls: ControlRequest[] = []; const requests: ApiRequest[] = [];
  return {
    state: options.state ?? ONLINE, t: (key, params) => translate('en', key, params), num: (n) => String(n), controls, requests,
    request: (async (request: ApiRequest) => { requests.push(request); return options.status ?? { ok: true, value: status([]) }; }) as CommandEnv['request'],
    control: async (command) => { controls.push(command); return options.controlError ? { ok: false, error: options.controlError } : { ok: true, value: { output: options.output ?? '' } }; },
    openApp: () => undefined,
  };
}

describe('/stop', () => {
  it('asks first and does nothing until confirmed', async () => {
    const e = env();
    const result = await runCommand('/stop', e);
    expect(result.tone).toBe('info');
    expect(result.lines[0]).toContain('/stop yes');
    expect((await runCommand('/stop now please', e)).tone).toBe('info');
    expect(e.controls).toEqual([]);
  });

  it('runs the daemon CLI stop with the reason and reports only what the command line confirmed', async () => {
    const e = env({ output: JSON.stringify({ stopped: true, at: '2026-11-25T01:02:03.000Z', by: 'owner (CLI)', reason: 'wrong window' }) });
    const result = await runCommand('/stop yes wrong window', e);
    expect(e.controls).toEqual([{ method: 'desktop-stop', reason: 'wrong window' }]);
    expect(result).toEqual({ tone: 'ok', lines: [expect.stringContaining('since 2026-11-25T01:02:03.000Z')] });
    await runCommand('/STOP confirm', e);
    expect(e.controls[1]).toEqual({ method: 'desktop-stop' });
  });

  it('works without the daemon connection, because the stop is the command line\'s own', async () => {
    const e = env({ state: { link: 'offline', counts: {}, relay: 'unknown' }, output: '{"stopped":true,"at":"2026-11-25T01:00:00.000Z"}' });
    expect((await runCommand('/stop yes', e)).tone).toBe('ok');
  });

  it('says so when the command failed or did not confirm the stop, and refuses a reason that is too long', async () => {
    expect(await runCommand('/stop yes', env({ controlError: 'The daemon command line was not found' }))).toMatchObject({ tone: 'bad', lines: [expect.stringContaining('was not found')] });
    expect(await runCommand('/stop yes', env({ output: '{"stopped":false}' }))).toMatchObject({ tone: 'bad', lines: [expect.stringContaining('did not confirm')] });
    expect(await runCommand('/stop yes', env({ output: 'garbage' }))).toMatchObject({ tone: 'bad' });
    const e = env();
    expect((await runCommand(`/stop yes ${'x'.repeat(201)}`, e)).tone).toBe('bad');
    expect(e.controls).toEqual([]);
  });
});

describe('/approvals', () => {
  it('lists the pending requests the daemon reports, with a short id and where to decide', async () => {
    const e = env({ status: { ok: true, value: status([{ id: ID, origin: 'remote', action: 'launch', detail: 'notepad.exe', status: 'pending', createdAt: '2026-11-25T00:00:00.000Z', decidedAt: null }]) } });
    const result = await runCommand('/approvals', e);
    expect(e.requests).toEqual([{ method: 'desktop.status' }]);
    expect(result.lines).toEqual(['launch notepad.exe · remote · 7ba3711d', expect.stringContaining('/open computer')]);
    expect(e.controls).toEqual([]);
  });

  it('none, not reported, an error, and offline are each said plainly', async () => {
    expect((await runCommand('/approvals', env())).lines).toEqual(['No request is waiting for your approval.']);
    expect((await runCommand('/approvals', env({ status: { ok: true, value: status(null) } }))).tone).toBe('bad');
    expect((await runCommand('/approvals', env({ status: { ok: false, error: 'Unknown tool desktop_status' } }))).lines[0]).toContain('Unknown tool');
    expect((await runCommand('/approvals', env({ state: { link: 'offline', counts: {}, relay: 'unknown' } }))).lines).toEqual(['The daemon is not connected.']);
  });

  it('help lists both new commands', async () => {
    const lines = (await runCommand('/help', env())).lines.join('\n');
    expect(lines).toContain('/stop');
    expect(lines).toContain('/approvals');
  });
});
