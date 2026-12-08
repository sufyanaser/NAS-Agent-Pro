// Looks for credentials in the repository: every tracked file as it is now, and every line ever added in Git history (all refs).
// Usage: node scripts/secret-scan.mjs [--no-history] [--self-test]
// It prints the file (and commit) and the kind of secret, never the value. Exit code 1 means something was found.
// Test fixtures hold made-up secrets on purpose (the redaction tests need them); those paths are listed in ALLOWED_PATHS below, and a
// fixture must look made up. This is a first line of defence that runs anywhere Node runs; it does not replace a dedicated scanner.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

/** [kind, pattern]. Patterns are anchored to the token's own shape, so ordinary prose about tokens does not match. */
export const PATTERNS = [
  ['GitHub token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ['API key (sk-)', /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}\b/],
  ['AWS access key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Cloudflare API token', /\b[Cc]loudflare[^\n]{0,40}[=:]\s*["']?[A-Za-z0-9_-]{40}\b/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['enrollment key value', /"?enroll(Key|_key)"?\s*[:=]\s*["'][A-Za-z0-9_-]{16,}["']/],
  ['token or secret assigned a long literal', /\b[A-Za-z0-9_]*(token|secret|password|passwd|api[_-]?key)["']?\s*[:=]\s*["'][A-Za-z0-9+/_-]{40,}["']/i],
];

/** Paths whose secrets are made up on purpose. Keep this list short and specific. */
export const ALLOWED_PATHS = [/^test\//, /^ui\/test\//, /^relay\/test\//, /^scripts\/secret-scan\.mjs$/, /^scripts\/release-kit\/content-gate\.mjs$/];

/** A value that is plainly a placeholder: one character repeated, or a name that says so. */
const PLACEHOLDER = /(.)\1{15,}|example|placeholder|synthetic|your[-_]|<[a-z-]+>|\$\{/i;

export function findings(path, text) {
  if (ALLOWED_PATHS.some((allowed) => allowed.test(path))) return [];
  const found = [];
  for (const line of text.split('\n')) {
    if (line.length > 4000) continue; // minified bundles and lockfile integrity lines are not where a hand-written secret lives
    for (const [kind, pattern] of PATTERNS) {
      const match = pattern.exec(line);
      if (match && !PLACEHOLDER.test(match[0])) found.push(kind);
    }
  }
  return [...new Set(found)];
}

const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 30 });

function scanTree() {
  const problems = [];
  for (const path of git('ls-files', '-z').split('\0').filter(Boolean)) {
    if (/\.(png|jpg|jpeg|gif|ico|woff2?|ttf|zip|exe|dll|pdf|cer)$/i.test(path) || /package-lock\.json$/.test(path)) continue;
    let text;
    try { text = readFileSync(join(root, path), 'utf8'); } catch { continue; }
    for (const kind of findings(path, text)) problems.push(`${path}: ${kind}`);
  }
  return problems;
}

function scanHistory() {
  // One pass over every added line of every commit on every ref. The commit and file are tracked from the patch headers.
  const log = git('log', '--all', '-p', '--no-color', '--no-ext-diff', '--format=@@commit %h');
  const problems = new Set();
  let commit = ''; let path = '';
  for (const line of log.split('\n')) {
    if (line.startsWith('@@commit ')) { commit = line.slice(9); continue; }
    if (line.startsWith('+++ b/')) { path = line.slice(6); continue; }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    for (const kind of findings(path, line.slice(1))) problems.add(`${commit} ${path}: ${kind}`);
  }
  return [...problems];
}

function selfTest() {
  const results = [];
  const check = (name, pass) => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`); };
  const made = (prefix, n) => prefix + Array.from({ length: n }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789'[(i * 7 + 3) % 36]).join('');
  const cases = [
    ['GitHub token', `const t = "${made('ghp_', 36)}";`],
    ['API key (sk-)', `key ${made('sk-ant-', 40)} here`],
    ['AWS access key', `id = ${made('AKIA', 16).toUpperCase()}`],
    ['private key block', '-----BEGIN RSA PRIVATE KEY-----'],
    ['enrollment key value', `"enrollKey": "${made('', 32)}"`],
    ['token or secret assigned a long literal', `deviceToken = "${made('', 64)}"`],
  ];
  for (const [kind, line] of cases) {
    check(`finds a ${kind} in source`, findings('src/x.ts', line).includes(kind));
    check(`leaves the same line alone in a test fixture`, findings('test/x.test.ts', line).length === 0);
  }
  check('a placeholder is not a finding', findings('docs/x.md', '"enrollKey": "your-enrollment-key-here-1234"').length === 0 && findings('src/x.ts', `token = "${'a'.repeat(64)}"`).length === 0);
  check('prose about tokens is not a finding', findings('docs/x.md', 'The device token is a 32-byte value; the relay stores its SHA-256.').length === 0);
  check('a SHA-256 in a document is not a finding', findings('docs/x.md', 'sha256 eabbdd9b842bbd5733742516f0664b430de3c8a03a894033592abf4435caf9d7').length === 0);
  const failed = results.filter((pass) => !pass).length;
  console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (args.includes('--self-test')) selfTest();
  const problems = [...scanTree().map((p) => `tree     ${p}`), ...(args.includes('--no-history') ? [] : scanHistory().map((p) => `history  ${p}`))];
  for (const problem of problems) console.log(problem);
  console.log(problems.length ? `secret scan: ${problems.length} finding(s). Values are not printed; open the file to see them.` : `secret scan: clean (tracked files${args.includes('--no-history') ? '' : ' and all history'})`);
  process.exit(problems.length ? 1 : 0);
}
