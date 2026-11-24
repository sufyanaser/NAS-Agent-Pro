// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SettingsStore } from '../../electron/settings-store';

describe('SettingsStore', () => {
  it('returns defaults when there is no file or it is damaged, and validates what it saves', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-ui-set-'));
    try {
      const path = join(dir, 'nested', 'ui-settings.json');
      const store = new SettingsStore(path);
      expect(store.load()).toEqual({ theme: 'system', language: 'system' });
      expect(store.save({ theme: 'dark', language: 'ar', extra: 'ignored' })).toEqual({ theme: 'dark', language: 'ar' });
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ theme: 'dark', language: 'ar' });
      expect(store.load()).toEqual({ theme: 'dark', language: 'ar' });
      expect(store.save({ theme: '<script>', language: 7 })).toEqual({ theme: 'system', language: 'system' });
      writeFileSync(path, '{not json');
      expect(store.load()).toEqual({ theme: 'system', language: 'system' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
