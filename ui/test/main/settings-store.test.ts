// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../shared/contracts';
import { SettingsStore } from '../../electron/settings-store';

describe('SettingsStore', () => {
  it('returns defaults when there is no file or it is damaged, and validates what it saves', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nas-ui-set-'));
    try {
      const path = join(dir, 'nested', 'ui-settings.json');
      const store = new SettingsStore(path);
      expect(store.load()).toEqual(DEFAULT_SETTINGS);
      const dark = { ...DEFAULT_SETTINGS, theme: 'dark', language: 'ar' };
      expect(store.save({ theme: 'dark', language: 'ar', extra: 'ignored' })).toEqual(dark);
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(dark);
      expect(store.load()).toEqual(dark);
      expect(store.save({ theme: '<script>', language: 7 })).toEqual(DEFAULT_SETTINGS);
      writeFileSync(path, '{not json');
      expect(store.load()).toEqual(DEFAULT_SETTINGS);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
