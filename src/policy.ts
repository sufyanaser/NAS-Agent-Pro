import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Config } from './types.js';

function within(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel));
}

export class ExecutionPolicy {
  private readonly reads: string[];
  private readonly writes: string[];
  private readonly protectedState: string;
  private readonly protectedConfig?: string;

  constructor(config: Config) {
    this.reads = config.readRoots.map((root) => realpathSync.native(root));
    this.writes = config.writeRoots.map((root) => realpathSync.native(root));
    this.protectedState = existsSync(config.stateDir) ? realpathSync.native(config.stateDir) : resolve(config.stateDir);
    this.protectedConfig = config.configPath ? realpathSync.native(config.configPath) : undefined;
  }

  private protect(path: string): void {
    if (within(path, this.protectedState) || path === this.protectedConfig) {
      throw new Error('Agent state and configuration are protected');
    }
  }

  read(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    const resolved = realpathSync.native(resolve(path));
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root))) throw new Error('Read path is outside permitted roots');
    if (!lstatSync(resolved).isFile()) throw new Error('Source must be a regular file');
    return resolved;
  }

  write(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    const normalized = resolve(path);
    const parent = realpathSync.native(dirname(normalized));
    const resolved = resolve(parent, basename(normalized));
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw new Error('Write path is outside permitted roots');
    try {
      lstatSync(resolved);
      throw new Error('Destination already exists');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return resolved;
  }

  existingWrite(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    const resolved = realpathSync.native(resolve(path));
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw new Error('Write path is outside permitted roots');
    if (!lstatSync(resolved).isFile()) throw new Error('Destination must be a regular file');
    return resolved;
  }

  roots(): { read: string[]; write: string[] } {
    return { read: [...this.reads], write: [...this.writes] };
  }

  /** A directory an agent may read but not write, used for remote read-only agent tasks. */
  readWorkspace(path: string): string {
    if (!isAbsolute(path)) throw new Error('Workspace path must be absolute');
    const resolved = realpathSync.native(resolve(path));
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root))) throw new Error('Workspace is outside permitted roots');
    if (!lstatSync(resolved).isDirectory()) throw new Error('Workspace must be a directory');
    return resolved;
  }

  workspace(path: string): string {
    if (!isAbsolute(path)) throw new Error('Workspace path must be absolute');
    const resolved = realpathSync.native(resolve(path));
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root)) || !this.writes.some((root) => within(resolved, root))) {
      throw new Error('Workspace is outside permitted roots');
    }
    if (!lstatSync(resolved).isDirectory()) throw new Error('Workspace must be a directory');
    return resolved;
  }
}

/** Policy for jobs submitted through the remote control plane: narrower roots, same protected state. */
export function remotePolicy(config: Config): ExecutionPolicy {
  if (!config.remote) throw new Error('Remote control is not configured');
  return new ExecutionPolicy({ ...config, readRoots: config.remote.readRoots, writeRoots: config.remote.writeRoots });
}
