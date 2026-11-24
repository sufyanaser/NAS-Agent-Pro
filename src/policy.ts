import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Config } from './types.js';
import { assertNotSensitive, assertSafePathShape } from './path-guard.js';

function within(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel));
}

/**
 * The single gate for every path the agent reads or writes, whoever asks: queued jobs, the coding harness,
 * interactive sessions and the tools of downstream MCP servers. The state directory, the config file and any
 * `protectedPaths` are never usable; credential-looking files and private folders are refused anywhere (see `path-guard.ts`).
 */
export class ExecutionPolicy {
  private readonly reads: string[];
  private readonly writes: string[];
  private readonly protectedState: string;
  private readonly protectedConfig?: string;
  private readonly protectedExtra: string[];

  constructor(config: Config) {
    this.reads = config.readRoots.map((root) => realpathSync.native(root));
    this.writes = config.writeRoots.map((root) => realpathSync.native(root));
    this.protectedState = existsSync(config.stateDir) ? realpathSync.native(config.stateDir) : resolve(config.stateDir);
    this.protectedConfig = config.configPath ? realpathSync.native(config.configPath) : undefined;
    this.protectedExtra = (config.protectedPaths ?? []).map((path) => existsSync(path) ? realpathSync.native(path) : resolve(path));
  }

  private protect(path: string): void {
    if (within(path, this.protectedState) || path === this.protectedConfig || this.protectedExtra.some((entry) => within(path, entry))) {
      throw new Error('Agent state and configuration are protected');
    }
  }

  /** Credentials and private folders. Runs after the root check so that a path outside the roots keeps its own message. */
  private screen(path: string): void { assertNotSensitive(path); }

  read(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const resolved = realpathSync.native(resolve(path));
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root))) throw new Error('Read path is outside permitted roots');
    this.screen(resolved);
    if (!lstatSync(resolved).isFile()) throw new Error('Source must be a regular file');
    return resolved;
  }

  write(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    const parent = realpathSync.native(dirname(normalized));
    const resolved = resolve(parent, basename(normalized));
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw new Error('Write path is outside permitted roots');
    this.screen(resolved);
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
    assertSafePathShape(path);
    const resolved = realpathSync.native(resolve(path));
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw new Error('Write path is outside permitted roots');
    this.screen(resolved);
    if (!lstatSync(resolved).isFile()) throw new Error('Destination must be a regular file');
    return resolved;
  }

  /**
   * A path inside the write roots where a file may be created or replaced; it need not exist yet. The same checks as `write`
   * and `existingWrite`, without refusing an existing destination. Used by interactive sessions.
   */
  writable(path: string): { path: string; existed: boolean } {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let existed = false;
    let resolved: string;
    try { resolved = realpathSync.native(normalized); existed = true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      resolved = resolve(realpathSync.native(dirname(normalized)), basename(normalized));
    }
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw new Error('Write path is outside permitted roots');
    this.screen(resolved);
    if (existed && !lstatSync(resolved).isFile()) throw new Error('Destination must be a regular file');
    return { path: resolved, existed };
  }

  /** An existing file or directory that may be read. Used for downstream tools that list, search or read. */
  readPath(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    let resolved: string;
    try { resolved = realpathSync.native(resolve(path)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // The answer must not reveal whether something exists outside the permitted roots.
      if (!this.reads.some((root) => within(resolve(path), root))) throw new Error('Read path is outside permitted roots');
      throw new Error('Path does not exist');
    }
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root))) throw new Error('Read path is outside permitted roots');
    this.screen(resolved);
    return resolved;
  }

  /** A file or directory, existing or not, that may be created, changed or moved. Used for downstream tools that write. */
  writePath(path: string): string {
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let resolved: string;
    try { resolved = realpathSync.native(normalized); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // The deepest existing ancestor decides: a new folder tree is judged by where it would really land.
      let ancestor = dirname(normalized);
      const tail: string[] = [basename(normalized)];
      while (!existsSync(ancestor)) { tail.unshift(basename(ancestor)); const next = dirname(ancestor); if (next === ancestor) throw new Error('Path has no existing ancestor'); ancestor = next; }
      resolved = resolve(realpathSync.native(ancestor), ...tail);
    }
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw new Error('Write path is outside permitted roots');
    this.screen(resolved);
    return resolved;
  }

  roots(): { read: string[]; write: string[] } {
    return { read: [...this.reads], write: [...this.writes] };
  }

  /** A directory an agent may read but not write, used for remote read-only agent tasks. */
  readWorkspace(path: string): string {
    if (!isAbsolute(path)) throw new Error('Workspace path must be absolute');
    assertSafePathShape(path);
    const resolved = realpathSync.native(resolve(path));
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root))) throw new Error('Workspace is outside permitted roots');
    this.screen(resolved);
    if (!lstatSync(resolved).isDirectory()) throw new Error('Workspace must be a directory');
    return resolved;
  }

  workspace(path: string): string {
    if (!isAbsolute(path)) throw new Error('Workspace path must be absolute');
    assertSafePathShape(path);
    const resolved = realpathSync.native(resolve(path));
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root)) || !this.writes.some((root) => within(resolved, root))) {
      throw new Error('Workspace is outside permitted roots');
    }
    this.screen(resolved);
    if (!lstatSync(resolved).isDirectory()) throw new Error('Workspace must be a directory');
    return resolved;
  }
}

/** Policy for jobs submitted through the remote control plane: narrower roots, same protected state. */
export function remotePolicy(config: Config): ExecutionPolicy {
  if (!config.remote) throw new Error('Remote control is not configured');
  return new ExecutionPolicy({ ...config, readRoots: config.remote.readRoots, writeRoots: config.remote.writeRoots });
}
