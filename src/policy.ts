import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Config, JobOrigin } from './types.js';
import { assertNotSensitive, assertSafePathShape } from './path-guard.js';

function within(path: string, root: string): boolean {
  const rel = process.platform === 'win32' ? relative(root.toLowerCase(), path.toLowerCase()) : relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel));
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function resolveRoot(root: string): string {
  return existsSync(root) ? realpathSync.native(root) : resolve(root);
}

/**
 * The single gate for every path the agent reads or writes, whoever asks: queued jobs, the coding harness,
 * interactive sessions and the tools of downstream MCP servers. The state directory, the config file and any
 * `protectedPaths` are never usable; credential-looking files and private folders are refused anywhere (see `path-guard.ts`).
 */
export class ExecutionPolicy {
  private reads: string[] = [];
  private writes: string[] = [];
  private readonly protectedState: string;
  private readonly protectedConfig?: string;
  private protectedExtra: string[] = [];
  private origin: JobOrigin;
  private lockdownReason?: string;

  constructor(config: Config, origin: JobOrigin = 'local') {
    this.origin = origin;
    this.protectedState = existsSync(config.stateDir) ? realpathSync.native(config.stateDir) : resolve(config.stateDir);
    this.protectedConfig = config.configPath && existsSync(config.configPath) ? realpathSync.native(config.configPath) : config.configPath ? resolve(config.configPath) : undefined;
    this.applyConfig(config, origin);
  }

  /** Atomically replaces the active roots, extra protected paths, and lockdown state from a reloaded configuration. */
  applyConfig(config: Config, origin: JobOrigin = this.origin): void {
    const lockdownReason = config.permissions?.lockdown
      ? (config.permissions.error ?? 'Permissions policy failed validation (lockdown)')
      : undefined;
    const rawReads = lockdownReason ? [] : origin === 'remote' ? (config.remote?.readRoots ?? []) : config.readRoots;
    const rawWrites = lockdownReason ? [] : origin === 'remote' ? (config.remote?.writeRoots ?? []) : config.writeRoots;
    const nextReads = rawReads.map(resolveRoot);
    const nextWrites = rawWrites.map(resolveRoot);
    const nextProtectedExtra = (config.protectedPaths ?? []).map(resolveRoot);
    this.origin = origin;
    this.reads = nextReads;
    this.writes = nextWrites;
    this.protectedExtra = nextProtectedExtra;
    this.lockdownReason = lockdownReason;
  }

  isLockedDown(): boolean { return this.lockdownReason !== undefined; }
  lockdownError(): string | undefined { return this.lockdownReason; }

  private assertNotLockedDown(): void {
    if (this.lockdownReason) {
      throw new Error(`Permissions are in fail-closed lockdown (${this.lockdownReason}). Re-approve or revoke permissions in NAS Agent Pro -> Permissions & Access.`);
    }
  }

  private outsideError(kind: 'Read path' | 'Write path' | 'Workspace', targetPath: string): Error {
    return new Error(`${kind} "${targetPath}" is outside permitted roots for ${this.origin} connections. Authorize this folder in NAS Agent Pro -> Permissions & Access.`);
  }

  private protect(path: string): void {
    if (within(path, this.protectedState) || (this.protectedConfig !== undefined && samePath(path, this.protectedConfig)) || this.protectedExtra.some((entry) => within(path, entry))) {
      throw new Error('Agent state and configuration are protected');
    }
  }

  /**
   * Resolves a path that may not exist yet, inspecting `lstatSync` along missing tails and existing ancestors so a dangling
   * symlink (whose `realpathSync` throws ENOENT) cannot point outside `writeRoots` or into protected/sensitive paths.
   */
  private resolveUncreatedWrite(normalized: string, requested: string = normalized, depth = 0): string {
    if (depth > 16) throw new Error('Too many levels of symbolic links');
    try { return realpathSync.native(normalized); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const tail: string[] = [];
    let current = normalized;
    let stat: ReturnType<typeof lstatSync>;
    for (;;) {
      try { stat = lstatSync(current); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const parent = dirname(current);
        if (parent === current) throw new Error('Path has no existing ancestor');
        tail.unshift(basename(current));
        current = parent;
      }
    }
    if (stat.isSymbolicLink()) {
      try { return resolve(realpathSync.native(current), ...tail); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const linkTarget = resolve(dirname(current), readlinkSync(current));
        const resolvedTarget = this.resolveUncreatedWrite(linkTarget, requested, depth + 1);
        this.protect(resolvedTarget);
        if (!this.writes.some((root) => within(resolvedTarget, root))) throw this.outsideError('Write path', requested);
        this.screen(resolvedTarget);
        return tail.length === 0 ? resolvedTarget : this.resolveUncreatedWrite(resolve(resolvedTarget, ...tail), requested, depth + 1);
      }
    }
    return resolve(realpathSync.native(current), ...tail);
  }

  /** Credentials and private folders. Runs after the root check so that a path outside the roots keeps its own message. */
  private screen(path: string): void { assertNotSensitive(path); }

  read(path: string): string {
    this.assertNotLockedDown();
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let resolved: string;
    try { resolved = realpathSync.native(normalized); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.reads.some((root) => within(normalized, root))) {
        throw this.outsideError('Read path', normalized);
      }
      throw error;
    }
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root))) throw this.outsideError('Read path', normalized);
    this.screen(resolved);
    if (!lstatSync(resolved).isFile()) throw new Error('Source must be a regular file');
    return resolved;
  }

  write(path: string): string {
    this.assertNotLockedDown();
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let parent: string;
    try { parent = realpathSync.native(dirname(normalized)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.writes.some((root) => within(normalized, root))) {
        throw this.outsideError('Write path', normalized);
      }
      throw error;
    }
    const resolved = resolve(parent, basename(normalized));
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw this.outsideError('Write path', normalized);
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
    this.assertNotLockedDown();
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let resolved: string;
    try { resolved = realpathSync.native(normalized); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.writes.some((root) => within(normalized, root))) {
        throw this.outsideError('Write path', normalized);
      }
      throw error;
    }
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw this.outsideError('Write path', normalized);
    this.screen(resolved);
    if (!lstatSync(resolved).isFile()) throw new Error('Destination must be a regular file');
    return resolved;
  }

  /**
   * A path inside the write roots where a file may be created or replaced; it need not exist yet. The same checks as `write`
   * and `existingWrite`, without refusing an existing destination. Used by interactive sessions.
   */
  writable(path: string): { path: string; existed: boolean } {
    this.assertNotLockedDown();
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let existed = false;
    let resolved: string;
    try { resolved = realpathSync.native(normalized); existed = true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      resolved = this.resolveUncreatedWrite(normalized, normalized);
    }
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw this.outsideError('Write path', normalized);
    this.screen(resolved);
    if (existed && !lstatSync(resolved).isFile()) throw new Error('Destination must be a regular file');
    return { path: resolved, existed };
  }

  /** An existing file or directory that may be read. Used for downstream tools that list, search or read. */
  readPath(path: string): string {
    this.assertNotLockedDown();
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let resolved: string;
    try { resolved = realpathSync.native(normalized); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // The answer must not reveal whether something exists outside the permitted roots.
      if (!this.reads.some((root) => within(normalized, root))) throw this.outsideError('Read path', normalized);
      throw new Error('Path does not exist');
    }
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root))) throw this.outsideError('Read path', normalized);
    this.screen(resolved);
    return resolved;
  }

  /** A file or directory, existing or not, that may be created, changed or moved. Used for downstream tools that write. */
  writePath(path: string): string {
    this.assertNotLockedDown();
    if (!isAbsolute(path)) throw new Error('Path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    const resolved = this.resolveUncreatedWrite(normalized, normalized);
    this.protect(resolved);
    if (!this.writes.some((root) => within(resolved, root))) throw this.outsideError('Write path', normalized);
    this.screen(resolved);
    return resolved;
  }

  roots(): { read: string[]; write: string[] } {
    return { read: [...this.reads], write: [...this.writes] };
  }

  /** A directory an agent may read but not write, used for remote read-only agent tasks. */
  readWorkspace(path: string): string {
    this.assertNotLockedDown();
    if (!isAbsolute(path)) throw new Error('Workspace path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let resolved: string;
    try { resolved = realpathSync.native(normalized); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.reads.some((root) => within(normalized, root))) {
        throw this.outsideError('Workspace', normalized);
      }
      throw error;
    }
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root))) throw this.outsideError('Workspace', normalized);
    this.screen(resolved);
    if (!lstatSync(resolved).isDirectory()) throw new Error('Workspace must be a directory');
    return resolved;
  }

  workspace(path: string): string {
    this.assertNotLockedDown();
    if (!isAbsolute(path)) throw new Error('Workspace path must be absolute');
    assertSafePathShape(path);
    const normalized = resolve(path);
    let resolved: string;
    try { resolved = realpathSync.native(normalized); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && (!this.reads.some((root) => within(normalized, root)) || !this.writes.some((root) => within(normalized, root)))) {
        throw this.outsideError('Workspace', normalized);
      }
      throw error;
    }
    this.protect(resolved);
    if (!this.reads.some((root) => within(resolved, root)) || !this.writes.some((root) => within(resolved, root))) {
      throw this.outsideError('Workspace', normalized);
    }
    this.screen(resolved);
    if (!lstatSync(resolved).isDirectory()) throw new Error('Workspace must be a directory');
    return resolved;
  }
}

/** Policy for jobs submitted through the remote control plane: narrower roots, same protected state. */
export function remotePolicy(config: Config): ExecutionPolicy {
  if (!config.remote) throw new Error('Remote control is not configured');
  return new ExecutionPolicy(config, 'remote');
}
