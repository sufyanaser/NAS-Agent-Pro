// What must never travel in a public package: credential files, an enrollment key, a private key, and paths of the PC that built it.
// Used by scripts/build-release.mjs on the daemon folder and on the text inside app.asar. `node scripts/release-kit/content-gate.mjs
// --self-test` plants each kind of file in a temporary folder and proves the gate finds it (run by CI).
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** File names that are credentials or one PC's own settings, whatever they contain. */
export const FORBIDDEN_NAME = /(\.(key|token|pfx|p12|pem)$)|(^(config\.json|\.env.*|\.dev\.vars|device-identity.*\.json|remote-link\.json|remote-device\.(id|token))$)/i;

/** The patterns looked for inside text. `user` and `root` are the build PC's Windows user name and repository folder. */
export function needlesFor({ user, root }) {
  const needles = [
    [/"enrollKey"\s*:\s*"[^"]+"/, 'an enrollment key'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
    [/"protectedPrivateKey"\s*:\s*"[A-Za-z0-9+/=]{40,}"/, 'a device key file'],
  ];
  if (user) needles.push([new RegExp(`[\\\\/]Users[\\\\/]+${escape(user)}(?![A-Za-z0-9_-])`, 'i'), "the build user's profile path"]);
  if (root) needles.push([new RegExp(escape(root).replace(/(\\\\)+|\/+/g, '[\\\\/]+'), 'i'), 'the build folder path']);
  return needles;
}

/** Problems in one piece of text, as "<name>: holds <what>". */
export function scanText(name, text, needles) {
  return needles.filter(([pattern]) => pattern.test(text)).map(([, what]) => `${name}: holds ${what}`);
}

/** Walks a folder (dependencies excluded) and returns every problem found. */
export function findDeveloperData(dir, context) {
  const needles = needlesFor(context);
  const problems = [];
  const visit = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) { visit(path); continue; }
      const shown = relative(dir, path).replaceAll('\\', '/');
      if (FORBIDDEN_NAME.test(entry.name)) { problems.push(`${shown}: a credential or personal settings file`); continue; }
      if (statSync(path).size > 8_000_000) continue;
      problems.push(...scanText(shown, readFileSync(path, 'utf8'), needles));
    }
  };
  visit(dir);
  return problems;
}

export const buildContext = (root) => ({ user: userInfo().username, root });

function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'nas-content-gate-'));
  const context = { user: 'builduser', root: 'D:\\work\\NAS Agent Pro' };
  const results = [];
  const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 200)})` : ''}`); };
  try {
    mkdirSync(join(dir, 'dist', 'src'), { recursive: true });
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(dir, 'dist', 'src', 'ok.js'), 'export const relay = "https://relay.example"; // C:\\Users\\Public is not the build user\n');
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}');
    writeFileSync(join(dir, 'node_modules', 'pkg', 'test.pem'), 'dependencies are not scanned');
    check('a clean folder passes', findDeveloperData(dir, context).length === 0, findDeveloperData(dir, context).join(' | '));

    const planted = [
      ['dist/remote-device.token', 'a'.repeat(64), /remote-device\.token: a credential/],
      ['enroll.key', 'synthetic', /enroll\.key: a credential/],
      ['data-config.json', '{"remote":{"enrollKey":"synthetic-key-123"}}', /an enrollment key/],
      ['config.json', '{}', /config\.json: a credential or personal settings file/],
      ['dist/src/leak.js', 'const p = "C:\\\\Users\\\\builduser\\\\AppData";', /the build user's profile path/],
      ['dist/src/leak2.js', 'open("C:/Users/BuildUser/x")', /the build user's profile path/],
      ['docs.md', 'built in D:\\work\\NAS Agent Pro\\release', /the build folder path/],
      ['docs2.md', 'built in D:/work/NAS Agent Pro/release', /the build folder path/],
      ['key.txt', '-----BEGIN PRIVATE KEY-----\nsynthetic', /a private key/],
      ['device-identity.json', '{}', /device-identity\.json: a credential/],
      ['state.json', `{"protectedPrivateKey":"${'A'.repeat(60)}"}`, /a device key file/],
    ];
    for (const [name, content, expected] of planted) {
      const path = join(dir, ...name.split('/'));
      writeFileSync(path, content);
      const found = findDeveloperData(dir, context);
      check(`a planted ${name} is found`, found.length === 1 && expected.test(found[0]), found.join(' | '));
      rmSync(path);
    }
    check('a user whose name merely starts the same is not flagged', scanText('x', 'C:\\Users\\builduser2\\x', needlesFor(context)).length === 0);
    check('the folder is clean again', findDeveloperData(dir, context).length === 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const failed = results.filter((pass) => !pass).length;
  console.log(`SUMMARY pass=${results.length - failed} fail=${failed}`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--self-test')) selfTest();
