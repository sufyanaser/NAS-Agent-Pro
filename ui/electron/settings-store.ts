import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_SETTINGS, parseSettings, type UiSettings } from '../shared/contracts.js';

/** UI preferences only (theme, language). Nothing about the daemon is stored here. */
export class SettingsStore {
  constructor(private readonly path: string) {}

  load(): UiSettings {
    try { return parseSettings(JSON.parse(readFileSync(this.path, 'utf8'))); } catch { return { ...DEFAULT_SETTINGS }; }
  }

  save(value: unknown): UiSettings {
    const settings = parseSettings(value);
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, JSON.stringify(settings, null, 2));
    renameSync(temporary, this.path);
    return settings;
  }
}
