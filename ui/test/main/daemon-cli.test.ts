// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { daemonCliOf } from '../../electron/daemon-cli';

describe('daemonCliOf', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it('prefers packaged daemon/dist/src/cli.js when present and falls back to dist/src/cli.js', () => {
    const root = mkdtempSync(join(tmpdir(), 'nas-daemon-cli-'));
    dirs.push(root);
    expect(daemonCliOf(root)).toBe(join(root, 'dist', 'src', 'cli.js'));

    const packaged = join(root, 'daemon', 'dist', 'src', 'cli.js');
    mkdirSync(join(root, 'daemon', 'dist', 'src'), { recursive: true });
    writeFileSync(packaged, '// cli');
    expect(daemonCliOf(root)).toBe(packaged);
  });
});
