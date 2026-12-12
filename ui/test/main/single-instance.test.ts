// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { duplicateNotice, logDuplicate, readInstance, sameCopy, userDataPath, writeInstance, type UiInstance } from '../../electron/single-instance';

const dirs: string[] = [];
const temp = (): string => { const dir = mkdtempSync(join(tmpdir(), 'nas-ui-single-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const installed: UiInstance = { pid: 4100, version: '0.3.2', commit: 'abc1234', exe: 'C:\\Program Files\\NAS Agent Pro\\NAS Agent Pro.exe', packaged: true, startedAt: '2026-12-01T10:00:00.000Z' };
const dev: UiInstance = { pid: 59964, version: '0.3.1', commit: 'unknown', exe: 'G:\\PROJECTS\\NAS Agent Pro\\ui\\node_modules\\electron\\dist\\electron.exe', packaged: false, startedAt: '2026-12-01T09:00:00.000Z' };

describe('userDataPath: a development run never shares the installed window\'s lock', () => {
  it('keeps the installed window on the normal folder and gives an unpackaged run its own', () => {
    expect(userDataPath('C:\\Users\\x\\AppData\\Roaming\\nas-agent-ui', true)).toBe('C:\\Users\\x\\AppData\\Roaming\\nas-agent-ui');
    expect(userDataPath('C:\\Users\\x\\AppData\\Roaming\\nas-agent-ui', false)).toBe('C:\\Users\\x\\AppData\\Roaming\\nas-agent-ui (dev)');
  });
  it('lets the environment name the folder for either, and ignores a blank value', () => {
    expect(userDataPath('C:\\base', false, 'D:\\verify')).toMatch(/verify$/);
    expect(userDataPath('C:\\base', true, 'D:\\verify')).toMatch(/verify$/);
    expect(userDataPath('C:\\base', false, '   ')).toBe('C:\\base (dev)');
  });
});

describe('the running window leaves a record the second one can read', () => {
  it('round-trips, and reads nothing from a missing, damaged or wrongly shaped file', () => {
    const file = join(temp(), 'ui-instance.json');
    expect(readInstance(file)).toBeNull();
    writeInstance(file, installed);
    expect(readInstance(file)).toEqual(installed);
    writeFileSync(file, 'not json');
    expect(readInstance(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ ...installed, pid: 'x' }));
    expect(readInstance(file)).toBeNull();
    writeFileSync(file, JSON.stringify([1, 2]));
    expect(readInstance(file)).toBeNull();
  });
});

describe('duplicateNotice: a second window says who is already running instead of leaving silently', () => {
  it('names both windows, their versions, their PIDs and where they run from', () => {
    const notice = duplicateNotice(installed, dev, false);
    const text = `${notice.title}\n${notice.message}`;
    expect(text).toContain('already running');
    expect(text).toContain('0.3.1');
    expect(text).toContain('59964');
    expect(text).toContain(dev.exe);
    expect(text).toContain('0.3.2');
    expect(text).toContain('4100');
    expect(text).toContain(installed.exe);
  });
  it('says which one is the development run and which the installed one, so the mix-up is visible', () => {
    const text = duplicateNotice(installed, dev, false).message;
    expect(text).toMatch(/development/i);
    expect(text).toMatch(/installed/i);
  });
  it('still says something useful when the running window left no record', () => {
    const notice = duplicateNotice(installed, null, false);
    expect(notice.message).toContain('already running');
    expect(notice.message).toContain('0.3.2');
    expect(notice.message).toMatch(/unknown/i);
  });
  it('is written in Arabic when asked, with the technical values untouched', () => {
    const notice = duplicateNotice(installed, dev, true);
    expect(notice.message).toMatch(/[\u0600-\u06FF]/);
    expect(notice.message).toContain('59964');
    expect(notice.message).toContain(dev.exe);
  });
});

describe('logDuplicate: the refusal is also written down', () => {
  it('appends a timestamped line with the reason and keeps earlier lines', () => {
    const file = join(temp(), 'ui-single-instance.log');
    logDuplicate(file, 'second window refused: running 0.3.1 pid 59964', new Date('2026-12-01T10:05:00.000Z'));
    logDuplicate(file, 'again', new Date('2026-12-01T10:06:00.000Z'));
    const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('2026-12-01T10:05:00.000Z second window refused: running 0.3.1 pid 59964');
  });
  it('never throws when the folder cannot be written', () => {
    expect(() => logDuplicate(join(temp(), 'bad\0name', 'x.log'), 'x')).not.toThrow();
  });
});

describe('sameCopy: the same window opened again needs no message', () => {
  it('is the same copy only with the same program, version and commit', () => {
    expect(sameCopy({ ...installed, pid: 9 }, installed)).toBe(true);
    expect(sameCopy({ ...installed, exe: installed.exe.toUpperCase() }, installed)).toBe(true);
    expect(sameCopy({ ...installed, commit: 'def5678' }, installed)).toBe(false);
    expect(sameCopy({ ...installed, version: '0.4.2' }, installed)).toBe(false);
    expect(sameCopy({ ...installed, exe: 'G:\\\\dev\\\\electron.exe', packaged: false }, installed)).toBe(false);
    expect(sameCopy(installed, null)).toBe(false);
  });
});