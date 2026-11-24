import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Config } from './types.js';

function within(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel));
}

export class ExecutionPolicy {
  private readonly reads: string[];
  private readonly writes: string[];

  constructor(config: Config) {
    this.reads = config.readRoots.map((root) => realpathSync.native(root));
    this.writes = config.writeRoots.map((root) => realpathSync.native(root));
  }

  read(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    const resolved = realpathSync.native(resolve(path));
    if (!this.reads.some((root) => within(resolved, root))) throw new Error('Read path is outside permitted roots');
    if (!lstatSync(resolved).isFile()) throw new Error('Source must be a regular file');
    return resolved;
  }

  write(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    const normalized = resolve(path);
    const parent = realpathSync.native(dirname(normalized));
    const resolved = resolve(parent, basename(normalized));
    if (!this.writes.some((root) => within(resolved, root))) throw new Error('Write path is outside permitted roots');
    try {
      lstatSync(resolved);
      throw new Error('Destination already exists');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return resolved;
  }
}
