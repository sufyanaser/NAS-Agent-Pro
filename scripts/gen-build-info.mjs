// Writes dist/build-info.json: the version of package.json and the Git commit this build was made from.
// Run after tsc (npm run build). In CI the commit comes from GITHUB_SHA; locally from git. Without either the commit is "unknown", never invented.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const commit = process.env.GITHUB_SHA?.trim() || git('rev-parse', 'HEAD') || 'unknown';
const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'build-info.json'), JSON.stringify({ version, commit, dirty, builtAt: new Date().toISOString() }, null, 2) + '\n');
console.log(`build-info: ${version} ${commit.slice(0, 7)}${dirty ? ' (dirty)' : ''}`);
