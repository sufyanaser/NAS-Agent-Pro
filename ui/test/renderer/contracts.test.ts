import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC, parseAgentEvent, parseCapabilities, parseHello, parseSettings } from '../../shared/contracts';

const at = '2026-11-25T00:00:00.000Z';

describe('parseAgentEvent', () => {
  it('accepts every event type the daemon defines (src/events.ts, version 1)', () => {
    expect(parseAgentEvent({ type: 'daemon.started', at, pid: 12 })).toMatchObject({ type: 'daemon.started' });
    expect(parseAgentEvent({ type: 'daemon.stopping', at })).toMatchObject({ type: 'daemon.stopping' });
    expect(parseAgentEvent({ type: 'task.started', at, id: 'a', kind: 'browser_task', origin: 'remote', attempt: 2 })).toMatchObject({ origin: 'remote' });
    expect(parseAgentEvent({ type: 'task.finished', at, id: 'a', kind: 'git_task', status: 'failed' })).toMatchObject({ status: 'failed' });
    expect(parseAgentEvent({ type: 'task.requeued', at, id: 'a', kind: 'git_task', status: 'queued', reason: 'halt' })).toMatchObject({ reason: 'halt' });
    expect(parseAgentEvent({ type: 'halt.changed', at, halted: true })).toMatchObject({ halted: true });
    expect(parseAgentEvent({ type: 'relay.changed', at, connected: false })).toMatchObject({ connected: false });
  });

  it('rejects unknown types, bad values and non-objects', () => {
    for (const value of [null, 'x', 4, [], {}, { type: 'daemon.started', at, pid: 1.5 }, { type: 'task.started', at, id: 'a', kind: 'rm_rf', origin: 'local', attempt: 1 },
      { type: 'task.finished', at, id: 'a', kind: 'git_task', status: 'exploded' }, { type: 'halt.changed', at, halted: 'yes' }, { type: 'relay.changed', at: 'yesterday', connected: true }, { type: 'future.event', at }]) {
      expect(parseAgentEvent(value)).toBeNull();
    }
  });
});

describe('other parsers', () => {
  it('parseHello keeps only numeric counts', () => {
    expect(parseHello({ version: 1, at, halted: false, tasks: { succeeded: 3, odd: 'x' } })).toEqual({ version: 1, at, halted: false, tasks: { succeeded: 3 } });
    expect(parseHello({ version: 1 })).toBeNull();
  });

  it('parseCapabilities tolerates missing sections', () => {
    expect(parseCapabilities({ name: 'n', version: '1' })).toMatchObject({ taskKinds: [], hubServers: [], attemptsPerTask: 0 });
    expect(parseCapabilities({ version: '1' })).toBeNull();
  });

  it('parseSettings falls back to defaults for anything invalid', () => {
    expect(parseSettings({ theme: 'neon', language: 42 })).toEqual({ theme: 'system', language: 'system' });
    expect(parseSettings({ theme: 'dark', language: 'ar' })).toEqual({ theme: 'dark', language: 'ar' });
    expect(parseSettings(undefined)).toEqual({ theme: 'system', language: 'system' });
  });
});

describe('preload channel names', () => {
  it('are repeated verbatim in the sandboxed preload script', () => {
    const preload = readFileSync(resolve(process.cwd(), 'electron/preload.cts'), 'utf8');
    for (const channel of Object.values(IPC)) expect(preload).toContain(`'${channel}'`);
  });
});
