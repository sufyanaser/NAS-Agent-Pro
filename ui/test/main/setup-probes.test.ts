// @vitest-environment node
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TASK_NAME, TASK_SCRIPT, approveSpec, powershellPath, readConfigFlags, remoteStatusSpec, scheduledTaskSpec } from '../../electron/setup-probes';

describe('read-only setup probes', () => {
  it('reads only the fixed switches from the daemon configuration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-ui-'));
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({
      stateDir: 'state', mcpHttpPort: 4395, readRoots: ['G:\\private'], commands: { 'npm-test': { executable: 'npm.cmd' } }, engines: { x: { executable: 'secret.exe' } },
      remote: { relayUrl: 'https://relay.example/path', readRoots: ['G:\\remote'], interactive: { sessions: true, computer: true, git: 'yes', commands: ['npm-test'], desktop: { 'notepad.exe': 'manage', 'evil.exe': 'root' } } },
      computerUse: { enabled: true, allowedApps: ['notepad.exe'], screenCapture: true, manage: false, launchPaths: { 'notepad.exe': 'C:\\Windows\\notepad.exe' } },
    }));
    const flags = readConfigFlags(path, 'G:\\project');
    expect(flags).toEqual({
      configPath: path, projectRoot: 'G:\\project', cliPath: join('G:\\project', 'dist', 'src', 'cli.js'), cliBuilt: false,
      remote: { configured: true, enrolled: false, relayHost: 'relay.example', interactive: { sessions: true, git: false, memory: false, browser: false, computer: true, bridge: false }, commands: ['npm-test'], desktop: { 'notepad.exe': 'manage' } },
      computerUse: { enabled: true, allowedApps: ['notepad.exe'], screenCapture: true, manage: false, apps: {} },
    });
    expect(JSON.stringify(flags)).not.toMatch(/private|secret|launchPaths|4395|remote\\\\/);
  });

  it('says an install is enrolled without exposing the enrollment key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-ui-'));
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ stateDir: 'state', remote: { relayUrl: 'https://relay.example', readRoots: [], writeRoots: [], enrollKey: 'super-secret-key-123' } }));
    const flags = readConfigFlags(path, dir);
    expect(flags.remote.enrolled).toBe(true);
    expect(JSON.stringify(flags)).not.toContain('super-secret-key-123');
  });

  it('approves a code through the daemon command line only, with the code as one argument', () => {
    expect(approveSpec('G:\\project', 'G:\\project\\data\\config.json', 'ABCD2345', 'node')).toEqual({
      command: 'node', args: [join('G:\\project', 'dist', 'src', 'cli.js'), 'remote-approve', 'ABCD2345', '--config', 'G:\\project\\data\\config.json'], timeoutMs: 30_000,
    });
  });

  it('a configuration without remote control or computer use reads as off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-ui-'));
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ stateDir: 'state' }));
    const flags = readConfigFlags(path, dir);
    expect(flags.remote).toMatchObject({ configured: false, enrolled: false, relayHost: null, desktop: {} });
    expect(flags.computerUse).toEqual({ enabled: false, allowedApps: [], screenCapture: false, manage: false, apps: {} });
  });

  it('runs Windows PowerShell by its full path with the fixed, read-only script', () => {
    const spec = scheduledTaskSpec();
    expect(spec.command).toBe(powershellPath());
    expect(spec.command).toMatch(/System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
    expect(spec.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    expect(Buffer.from(spec.args[3]!, 'base64').toString('utf16le')).toBe(TASK_SCRIPT);
    expect(TASK_SCRIPT).toContain(`'${TASK_NAME}'`);
    // Reading only: no cmdlet that changes a task appears in the script.
    expect(TASK_SCRIPT).not.toMatch(/Register-|Set-ScheduledTask|Start-ScheduledTask|Stop-ScheduledTask|Enable-|Disable-|Unregister-|Remove-/);
  });

  it('asks the daemon command line for remote-status only', () => {
    expect(remoteStatusSpec('G:\\project', 'G:\\project\\data\\config.json', 'node')).toEqual({
      command: 'node', args: [join('G:\\project', 'dist', 'src', 'cli.js'), 'remote-status', '--config', 'G:\\project\\data\\config.json'], timeoutMs: 30_000,
    });
  });
});
