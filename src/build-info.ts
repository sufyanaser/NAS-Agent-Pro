import { readFileSync } from 'node:fs';

/** What this build is: written next to the compiled code by scripts/gen-build-info.mjs, so the daemon, the window and the installer name the same version and commit. */
export interface BuildInfo { version: string; commit: string; builtAt: string; dirty: boolean }

function read(relative: string): Record<string, unknown> | undefined {
  try { return JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) as Record<string, unknown>; }
  catch { return undefined; }
}

let cached: BuildInfo | undefined;

/** dist/src/build-info.js reads dist/build-info.json; without it (a plain tsc run) the package version and commit "unknown" are reported, never a guess. */
export function buildInfo(): BuildInfo {
  if (cached) return cached;
  const stamped = read('../build-info.json');
  const pkg = read('../../package.json');
  cached = {
    version: typeof stamped?.version === 'string' ? stamped.version : typeof pkg?.version === 'string' ? pkg.version : 'unknown',
    commit: typeof stamped?.commit === 'string' ? stamped.commit : 'unknown',
    builtAt: typeof stamped?.builtAt === 'string' ? stamped.builtAt : 'unknown',
    dirty: stamped?.dirty === true,
  };
  return cached;
}
