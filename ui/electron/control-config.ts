import { resolveConnection } from './daemon-link.js';

/**
 * The config that control commands (permissions, Developer Mode, owner controls) must use: the running daemon's own config, as the
 * connection resolves it from its instance record. The configured default can point at a folder that does not exist in the packaged app
 * (app\resources\data); using it made every control run fail with ENOENT. When no daemon answers, the configured path is kept.
 */
export function liveControlConfig(configured: string, instanceDir?: string): string {
  const live = resolveConnection(configured, instanceDir);
  return 'error' in live ? (live.configPath ?? configured) : live.configPath;
}
