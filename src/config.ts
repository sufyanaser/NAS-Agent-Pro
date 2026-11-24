import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { Config } from './types.js';

export function loadConfig(path: string): Config {
  const configPath = resolve(path);
  const raw: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
  if (!raw || typeof raw !== 'object') throw new Error('Invalid configuration');
  const value = raw as Record<string, unknown>;
  const roots = (key: string): string[] => {
    const list = value[key];
    if (!Array.isArray(list) || !list.every((item) => typeof item === 'string' && isAbsolute(item))) {
      throw new Error(`${key} must contain absolute paths`);
    }
    return list.map((item) => resolve(item));
  };
  if (typeof value.stateDir !== 'string' || !isAbsolute(value.stateDir)) {
    throw new Error('stateDir must be an absolute path');
  }
  const pollMs = value.pollMs === undefined ? 250 : value.pollMs;
  if (typeof pollMs !== 'number' || !Number.isInteger(pollMs) || pollMs < 50 || pollMs > 60_000) {
    throw new Error('pollMs must be an integer from 50 to 60000');
  }
  const stateDir = resolve(value.stateDir);
  const readRoots = roots('readRoots');
  const writeRoots = roots('writeRoots');
  if (readRoots.length === 0) throw new Error('At least one read root is required');
  if (writeRoots.some((root) => root === stateDir || stateDir.startsWith(root + '\\') || stateDir.startsWith(root + '/'))) {
    throw new Error('State directory cannot be inside a write root');
  }
  if (dirname(configPath) === stateDir) throw new Error('Configuration cannot be in state directory');
  return { stateDir, readRoots, writeRoots, pollMs };
}
