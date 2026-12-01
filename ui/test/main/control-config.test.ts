// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { liveControlConfig } from '../../electron/control-config';

// Regression: in the packaged app the configured default is app\resources\data\config.json, which does not exist, while the running
// daemon uses the installed data\config.json. Control commands must use the daemon's own config, or every control run fails with ENOENT.
let dir: string;
let holders: ChildProcess[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nas-ui-control-')); });
afterEach(() => {
  for (const holder of holders) holder.kill();
  holders = [];
  rmSync(dir, { recursive: true, force: true });
});

const sleeper = (): ChildProcess => { const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); holders.push(child); return child; };

function writeInstance(pid: number, configPath: string, stateDir: string): string {
  const instanceDir = join(dir, 'instance'); mkdirSync(instanceDir, { recursive: true });
  writeFileSync(join(instanceDir, 'instance.json'), JSON.stringify({
    instanceId: 'b'.repeat(8), pid, port: 4405, startedAt: new Date().toISOString(), version: '0.3.3', commit: 'e2fef58', protocolVersion: 1, eventVersion: 1, configPath, stateDir,
  }));
  return instanceDir;
}

describe('liveControlConfig (packaged layout)', () => {
  it('uses the running daemon’s installed config, never the missing app\\resources default', () => {
    const configured = join(dir, 'app', 'resources', 'data', 'config.json'); // does not exist, as in the installed app
    const installed = join(dir, 'install', 'data', 'config.json');
    mkdirSync(join(dir, 'install', 'data'), { recursive: true });
    writeFileSync(installed, JSON.stringify({ stateDir: join(dir, 'install', 'data') }));
    expect(existsSync(configured)).toBe(false);

    const holder = sleeper();
    const resolved = liveControlConfig(configured, writeInstance(holder.pid!, installed, join(dir, 'install', 'data')));
    expect(resolved).toBe(installed);
    expect(resolved).not.toBe(configured);
  });

  it('keeps the configured path when no daemon answers', () => {
    const configured = join(dir, 'app', 'resources', 'data', 'config.json');
    expect(liveControlConfig(configured, join(dir, 'no-instance-here'))).toBe(configured);
  });
});
