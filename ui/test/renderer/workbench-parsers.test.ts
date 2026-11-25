import { describe, expect, it } from 'vitest';
import {
  asList, parseFileText, parseListing, parseLocalCapabilities, parseRemoteStatus, parseRun, parseScheduledTask, parseSessionInfo, parseSessionList, psDate,
} from '../../shared/api-workbench';
import { parseDesktopStatus } from '../../shared/desktop-api';
import { ar } from '../../src/i18n/ar';
import { en } from '../../src/i18n/en';
import { wizardAr } from '../../src/i18n/wizard.ar';
import { wizardEn } from '../../src/i18n/wizard.en';
import { workspaceAr } from '../../src/i18n/workspace.ar';
import { workspaceEn } from '../../src/i18n/workspace.en';
import { REAL_DESKTOP_STATUS, REAL_TASK_OUTPUT } from './workbench-snapshots';

const S = '2f1c1a9e-5b7d-4c1e-9a3b-0d6e8f1a2b3c';
const R = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

describe('PowerShell JSON quirks', () => {
  it('asList: a real list, a lone object (one-element list), {} or nothing (empty list)', () => {
    expect(asList([1, 2])).toEqual([1, 2]);
    expect(asList({ kind: 'MSFT_TaskLogonTrigger' })).toEqual([{ kind: 'MSFT_TaskLogonTrigger' }]);
    expect(asList({})).toEqual([]);
    expect(asList(null)).toEqual([]);
    expect(asList(undefined)).toEqual([]);
    expect(asList('')).toEqual([]);
    expect(asList(4)).toEqual([]);
  });

  it('psDate accepts ISO and the Windows PowerShell 5.1 /Date(ms)/ form', () => {
    expect(psDate('2026-11-25T00:58:50.0000000Z')).toBe('2026-11-25T00:58:50.0000000Z');
    expect(psDate('/Date(1764032330000)/')).toBe(new Date(1764032330000).toISOString());
    expect(psDate('/Date(1764032330000+0300)/')).toBe(new Date(1764032330000).toISOString());
    expect(psDate('soon')).toBeNull();
    expect(psDate(null)).toBeNull();
  });

  it('parses the real Get-ScheduledTask answer from this PC', () => {
    expect(parseScheduledTask(REAL_TASK_OUTPUT)).toEqual({
      found: true, name: 'NASAgentPro-Daemon', state: 'Running', enabled: true, runLevel: 'Limited', multipleInstances: 'IgnoreNew',
      triggers: [{ kind: 'MSFT_TaskLogonTrigger', enabled: true, interval: null }, { kind: 'MSFT_TaskTimeTrigger', enabled: true, interval: 'PT5M' }],
      lastRunTime: '2026-11-25T00:58:50.0000000Z', lastTaskResult: 2147946720, nextRunTime: '2026-11-25T01:03:49.0000000Z',
    });
  });

  it('parses a lone trigger object, an empty {} trigger list, a lone top-level object in a list, and the not-found answer', () => {
    const base = JSON.parse(REAL_TASK_OUTPUT) as Record<string, unknown>;
    const single = parseScheduledTask(JSON.stringify({ ...base, triggers: { kind: 'MSFT_TaskLogonTrigger', enabled: true, interval: '' } }));
    expect(single.found && single.triggers).toEqual([{ kind: 'MSFT_TaskLogonTrigger', enabled: true, interval: null }]);
    const none = parseScheduledTask(JSON.stringify({ ...base, triggers: {} }));
    expect(none.found && none.triggers).toEqual([]);
    expect(parseScheduledTask(JSON.stringify([base]))).toMatchObject({ found: true, state: 'Running' });
    expect(parseScheduledTask('{"found":false,"reason":"No MSFT_ScheduledTask objects found with property \'TaskName\' equal to \'NASAgentPro-Daemon\'."}')).toEqual({ found: false, reason: expect.stringContaining('No MSFT_ScheduledTask') });
    expect(() => parseScheduledTask('')).toThrow();
    expect(() => parseScheduledTask('[]')).toThrow();
  });
});

describe('daemon answer parsers', () => {
  it('desktop_status: the real answer of the running daemon, through the one parser the Computer screen uses too', () => {
    const status = parseDesktopStatus(REAL_DESKTOP_STATUS);
    expect(status.host).toMatchObject({ running: true, elevated: false, starts: 1, restarts: 0 });
    expect(status.stop).toEqual({ stopped: false, at: null, by: null, reason: null });
    expect(status.tiers).toEqual([{ app: 'notepad.exe', tier: 'manage' }, { app: 'figma.exe', tier: 'manage' }, { app: 'photoshop.exe', tier: 'manage' }]);
    expect(status.pendingApprovals).toEqual([]);
    expect(status.imageBudget).toBe(600000);
    // pendingApprovals as PowerShell might hand back one approval: a lone object counts as one.
    expect(parseDesktopStatus({ ...REAL_DESKTOP_STATUS, pendingApprovals: { id: R, createdAt: '2026-11-25T00:00:00.000Z' } }).pendingApprovals).toHaveLength(1);
  });

  it('session_info: list and detail, with the database\'s snake_case run rows', () => {
    const session = { id: S, origin: 'local', workspace: 'G:\\work\\demo', label: 'Demo', workId: null, status: 'open', createdAt: 'a', updatedAt: 'b' };
    expect(parseSessionList({ sessions: [session, { id: 'bad' }], commands: ['npm-test'], git: true })).toEqual({ sessions: [{ ...session, origin: 'local' }], commands: ['npm-test'], git: true });
    expect(() => parseSessionList({ sessions: {} })).toThrow();
    const info = parseSessionInfo({ session, changeCount: 2, recentChanges: [{ seq: 1, path: 'a.txt', op: 'create', at: 'x', undone: false }], checkpoints: [{ id: 1, name: 'start', seq: 0, at: 'y' }],
      recentRuns: [{ id: R, command: 'npm-test', status: 'succeeded', exit_code: 0, started_at: 's', finished_at: 'f' }], lastVerification: { at: 'z', passed: true, detail: 'npm-test', coversCurrentState: true }, verified: true });
    expect(info.recentRuns).toEqual([{ id: R, command: 'npm-test', status: 'succeeded', exitCode: 0, startedAt: 's', finishedAt: 'f' }]);
    expect(info.lastVerification).toEqual({ at: 'z', passed: true, detail: 'npm-test', coversCurrentState: true });
    expect(info.verified).toBe(true);
  });

  it('fs_list, fs_read, run_status and get_capabilities', () => {
    expect(parseListing({ path: '.', entries: [{ name: 'src', type: 'dir' }, { name: 'a.txt', type: 'file', bytes: 3 }, { name: 'x', type: 'link' }] }).entries)
      .toEqual([{ name: 'src', type: 'dir', bytes: null }, { name: 'a.txt', type: 'file', bytes: 3 }]);
    expect(parseFileText({ path: 'a.txt', sha256: 'A'.repeat(64), bytes: 3, lineCount: 1, startLine: 1, endLine: 1, lineEnding: 'crlf', truncated: false, text: 'abc', contentTrust: 'untrusted' }))
      .toMatchObject({ sha256: 'a'.repeat(64), lineEnding: 'crlf' });
    expect(parseRun({ id: R, sessionId: S, command: 'npm-test', args: [], status: 'running', exitCode: null, startedAt: 's', finishedAt: null, output: '', changeSeq: 0 })).toMatchObject({ status: 'running', finishedAt: null });
    expect(() => parseRun({ id: 'x', status: 'running' })).toThrow();
    expect(parseLocalCapabilities({ name: 'nas-agent', version: '0.3.0', connection: 'local', readRoots: ['G:\\a'], writeRoots: ['G:\\a'], computerUse: ['notepad.exe'],
      interactive: { sessions: true, memory: true, git: true, commands: ['npm-test'], features: ['browser', 'computer'] }, halted: false }, 12.6)).toMatchObject({ latencyMs: 13, interactive: { features: ['browser', 'computer'] } });
    expect(parseRemoteStatus('{"deviceConnected":false,"grants":0,"origin":"https://relay.example"}')).toEqual({ deviceConnected: false, grants: 0, origin: 'https://relay.example' });
    expect(() => parseRemoteStatus('Relay answered 401')).toThrow();
  });
});

const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();

describe('wizard and workspace dictionaries', () => {
  for (const [name, english, arabic] of [['wizard', wizardEn, wizardAr], ['workspace', workspaceEn, workspaceAr]] as const) {
    it(`${name}: same keys and placeholders in both languages, and merged into the main dictionaries`, () => {
      expect(Object.keys(arabic).sort()).toEqual(Object.keys(english).sort());
      for (const key of Object.keys(english) as (keyof typeof english)[]) {
        expect(placeholders((arabic as Record<string, string>)[key]!), key).toEqual(placeholders(english[key]));
        expect((en as Record<string, string>)[key], key).toBe(english[key]);
        expect((ar as Record<string, string>)[key], key).toBe((arabic as Record<string, string>)[key]);
      }
    });
  }

  it('keeps paths and names left-to-right inside Arabic sentences with Unicode isolates', () => {
    expect(workspaceAr['ws.deleteConfirm']).toContain('\u2068{path}\u2069');
    expect(wizardAr['wizard.fix.switches']).toContain('\u2068{path}\u2069');
    for (const value of [...Object.values(wizardAr), ...Object.values(workspaceAr)]) {
      expect(value.split('\u2068').length, value).toBe(value.split('\u2069').length);
    }
  });
});
