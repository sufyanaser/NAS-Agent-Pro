// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { controlSpec, runControl } from '../../electron/control';

describe('controlSpec', () => {
  it('builds exactly the daemon CLI call for the two allowed words', () => {
    expect(controlSpec('halt', 'G:\\proj', 'G:\\proj\\data\\config.json', 'node')).toMatchObject({ command: 'node', args: [join('G:\\proj', 'dist', 'src', 'cli.js'), 'halt', '--config', 'G:\\proj\\data\\config.json'] });
    expect(controlSpec('resume', 'G:\\proj', 'c.json', 'node').args[1]).toBe('resume');
  });
});

describe('runControl', () => {
  it('returns the command\'s output on success and its error text on failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-ui-ctl-'));
    try {
      const good = join(dir, 'good.js');
      writeFileSync(good, 'console.log(JSON.stringify({ halted: true, args: process.argv.slice(2) }));');
      const ok = await runControl({ command: process.execPath, args: [good, 'halt', '--config', 'x.json'] });
      expect(ok).toMatchObject({ ok: true });
      expect(ok.ok && JSON.parse(ok.value.output)).toEqual({ halted: true, args: ['halt', '--config', 'x.json'] });

      const bad = join(dir, 'bad.js');
      writeFileSync(bad, 'console.error("The ledger is locked"); process.exit(3);');
      expect(await runControl({ command: process.execPath, args: [bad, 'halt'] })).toEqual({ ok: false, error: 'The ledger is locked' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('says plainly when the daemon command line has not been built', async () => {
    const reply = await runControl({ command: process.execPath, args: [join(tmpdir(), 'no-such-cli.js'), 'halt'] });
    expect(reply).toMatchObject({ ok: false, error: expect.stringContaining('was not found') });
  });

  it('stops a command that hangs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-ui-ctl-'));
    try {
      const slow = join(dir, 'slow.js');
      writeFileSync(slow, 'setTimeout(() => undefined, 60000);');
      const reply = await runControl({ command: process.execPath, args: [slow], timeoutMs: 300 });
      expect(reply.ok).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
