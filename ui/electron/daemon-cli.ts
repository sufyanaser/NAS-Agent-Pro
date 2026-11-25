import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The daemon's command line (cli.js). A packaged release keeps the daemon in its own folder (daemon\dist\src\cli.js, next to start-daemon.cmd);
 * the development checkout keeps it at dist\src\cli.js. The packaged location is used when it exists, so the owner's checkout is unchanged.
 */
export function daemonCliOf(projectRoot: string): string {
  const packaged = join(projectRoot, 'daemon', 'dist', 'src', 'cli.js');
  return existsSync(packaged) ? packaged : join(projectRoot, 'dist', 'src', 'cli.js');
}
