import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { test } from 'node:test';
import { gateScript } from '../src/developer-gate.js';
import { developerModeCovers, developerWorkspaces, setDeveloperMode } from '../src/developer-mode.js';
import { classifyScript } from '../src/shell.js';
import type { Config } from '../src/types.js';

const OLD = new Date('2020-01-01T00:00:00Z');
const FUTURE = new Date(Date.now() + 3_600_000);
// The fixture writes its files and then "switches the mode on". A file time has sub-millisecond digits and Date.now() has none, so a
// file written in the same millisecond can read as later than the switch, and the gate (rightly) refuses it. The switch is therefore
// placed a few milliseconds after the files, which is the order the tests mean.
const SETTLE_MS = 20;

interface Project { root: string; ws: string; outside: string; state: string; protectedPaths: string[]; ctx: { workspace: string; protectedPaths: string[]; enabledAtMs: number }; cleanup: () => void }

/** A project folder with an old package.json, old scripts, build output and (inside it) a protected data folder. */
function project(): Project {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nas-gate-')));
  const ws = join(root, 'ws'); const outside = join(root, 'outside'); const state = join(ws, 'data', 'state');
  for (const dir of [ws, outside, join(ws, 'dist', 'test'), join(ws, 'scripts'), join(ws, 'data'), state, join(ws, '.git')]) mkdirSync(dir, { recursive: true });
  const old = (file: string, text: string): void => { writeFileSync(file, text); utimesSync(file, OLD, OLD); };
  old(join(ws, 'package.json'), '{"scripts":{"build":"tsc"}}');
  old(join(ws, 'scripts', 'build.js'), 'console.log(1)');
  old(join(ws, 'scripts', 'build.ps1'), 'Write-Output 1');
  old(join(ws, 'dist', 'test', 'a.test.js'), '');
  old(join(ws, 'data', 'config.json'), '{}');
  const protectedPaths = [join(ws, 'data')];
  return { root, ws, outside, state, protectedPaths, ctx: { workspace: ws, protectedPaths, enabledAtMs: Date.now() + SETTLE_MS }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const ok = (script: string, p: Project): void => { const r = gateScript(script, p.ctx); assert.equal(r.ok, true, `${script} -> ${r.ok ? '' : r.why}`); };
const no = (script: string, p: Project): void => assert.equal(gateScript(script, p.ctx).ok, false, script);

test('gate: plain deletions of build output inside the folder are covered', () => {
  const p = project();
  try {
    for (const script of ['Remove-Item .\\dist -Recurse -Force', 'rm -r -fo dist', 'rd /s /q dist', 'Remove-Item "dist\\test" -Recurse', `Remove-Item "${join(p.ws, 'dist')}" -Recurse -Force`,
      'del .\\dist\\test\\*.js', 'Remove-Item .\\dist\\* -Recurse', 'Remove-Item -Path dist -Recurse -Force', 'Remove-Item -LiteralPath dist\\test -Recurse', 'Remove-Item dist -Recurse -Force\nRemove-Item scripts\\build.js']) ok(script, p);
  } finally { p.cleanup(); }
});

test('gate: deletions outside the folder, at its root, in .git, over protected paths or built at run time are refused', () => {
  const p = project();
  try {
    for (const script of ['Remove-Item C:\\Windows -Recurse -Force', `Remove-Item "${p.outside}" -Recurse`, 'Remove-Item ..\\outside -Recurse', 'Remove-Item .\\* -Recurse -Force', 'Remove-Item * -Recurse', 'Remove-Item . -Recurse',
      'Remove-Item .\\.git -Recurse -Force', 'Remove-Item .git\\objects -Recurse', 'Remove-Item $env:TEMP\\x -Recurse', 'Remove-Item $p -Recurse', 'Get-ChildItem | Remove-Item -Recurse', 'Remove-Item \\\\server\\share\\x -Recurse',
      'Remove-Item ~\\x -Recurse', 'Remove-Item C:\\ -Recurse -Force', 'Remove-Item dist -Recurse; Remove-Item C:\\Users -Recurse', 'cmd /c "rd /s /q C:\\Windows"', 'Remove-Item (Get-Location) -Recurse', 'echo no deletion',
      'Remove-Item dist, scripts -Recurse', 'Remove-Item dist -Recurse -Include *', 'Remove-Item dist -Recurse -Confirm:$false', 'Remove-Item dist:stream -Recurse', 'Remove-Item "dist`\\x" -Recurse', 'Remove-Item dist -Recurse # note',
      'Remove-Item (\'dist\' + \'\') -Recurse', 'Remove-Item dist -Recurse > out.txt', 'Remove-Item', 'Remove-Item dist\\*\\* -Recurse']) no(script, p);
  } finally { p.cleanup(); }
});

test('gate: the agent\'s own folders inside the authorized folder cannot be deleted, nor can their parents', () => {
  const p = project();
  try {
    for (const script of ['Remove-Item data -Recurse -Force', 'Remove-Item data\\state -Recurse', 'Remove-Item data\\config.json', 'Remove-Item .\\data\\* -Recurse', 'Remove-Item DATA -Recurse']) no(script, p);
    ok('Remove-Item dist -Recurse', p);
  } finally { p.cleanup(); }
});

test('gate: a junction or symlink cannot carry a deletion out of the folder', { skip: process.platform !== 'win32' }, () => {
  const p = project();
  try {
    mkdirSync(join(p.outside, 'victim')); writeFileSync(join(p.outside, 'victim', 'x.txt'), 'x');
    symlinkSync(p.outside, join(p.ws, 'link'), 'junction');
    no('Remove-Item link -Recurse -Force', p);
    no('Remove-Item link\\victim -Recurse -Force', p);
    no('Remove-Item link\\* -Recurse', p);
    mkdirSync(join(p.ws, 'build', 'deep'), { recursive: true });
    symlinkSync(p.outside, join(p.ws, 'build', 'deep', 'j'), 'junction');
    no('Remove-Item build -Recurse -Force', p);
  } finally { p.cleanup(); }
});

test('gate: node runs a project script or its tests, never inline code, never a script written after Developer Mode went on', () => {
  const p = project();
  try {
    for (const script of ['node scripts\\build.js', 'node .\\scripts\\build.js --flag value', 'node --no-warnings scripts/build.js', 'node --test dist\\test\\*.test.js', 'node --test --test-reporter=spec dist/test/a.test.js']) ok(script, p);
    for (const script of ['node', 'node -e "1"', 'node --eval 1', 'node -p 1', 'node -r x scripts\\build.js', 'node --require x scripts\\build.js', 'node --import x scripts\\build.js', 'node --loader x scripts\\build.js',
      'node --input-type=module scripts\\build.js', 'node ..\\outside\\x.js', `node "${join(p.outside, 'x.js')}"`, 'node scripts\\missing.js', 'node data\\config.json', 'node scripts\\build.js ..\\..\\outside\\x', 'node scripts\\build.js $x',
      'node --test ..\\outside\\*.js', 'node scripts\\build.js | node']) no(script, p);
    writeFileSync(join(p.ws, 'scripts', 'fresh.js'), 'x'); utimesSync(join(p.ws, 'scripts', 'fresh.js'), FUTURE, FUTURE);
    no('node scripts\\fresh.js', p);
  } finally { p.cleanup(); }
});

test('gate: npm runs only a script of the project\'s own package.json, and only while that file is older than Developer Mode', () => {
  const p = project();
  try {
    for (const script of ['npm run build', 'npm test', 'npm run-script build -- --watch=false', 'npm run test:unit']) ok(script, p);
    for (const script of ['npm install', 'npm i left-pad', 'npm run', 'npm run build --prefix ..\\outside', 'npm run build -- --prefix ..\\outside', 'npm -C ..\\outside run build', 'npm exec foo', 'npx foo', 'npm publish', 'npm run build --userconfig x']) no(script, p);
    utimesSync(join(p.ws, 'package.json'), FUTURE, FUTURE);
    no('npm run build', p);
  } finally { p.cleanup(); }
});

test('gate: powershell only runs a script file of the folder, never a command line', () => {
  const p = project();
  try {
    for (const script of ['powershell -NoProfile -File scripts\\build.ps1', 'powershell -NoProfile -ExecutionPolicy Bypass -File .\\scripts\\build.ps1 -Mode fast', 'pwsh -File scripts/build.ps1']) ok(script, p);
    for (const script of ['powershell -Command "dir"', 'powershell -c dir', 'powershell -EncodedCommand AAAAAAAAAAAAAAAAAAAA', 'powershell -File ..\\outside\\x.ps1', 'powershell -File scripts\\build.ps1 -Out ..\\x', 'powershell scripts\\build.ps1',
      'powershell -File scripts\\build.js', 'powershell -ExecutionPolicy Unrestricted2 -File scripts\\build.ps1', 'cmd /c echo hi', 'bash -c ls', 'wsl ls']) no(script, p);
    writeFileSync(join(p.ws, 'scripts', 'fresh.ps1'), 'x'); utimesSync(join(p.ws, 'scripts', 'fresh.ps1'), FUTURE, FUTURE);
    no('powershell -File scripts\\fresh.ps1', p);
  } finally { p.cleanup(); }
});

test('gate: only known project tools; everything else, and any mix with it, is refused', () => {
  const p = project();
  try {
    ok('npm run build\nnode scripts\\build.js; Remove-Item dist -Recurse', p);
    ok('tsc -p tsconfig.json --noEmit', p);
    ok('vitest run', p);
    for (const script of ['curl https://example.com', 'Invoke-WebRequest https://example.com', 'git push', 'python -c "1"', 'tsc --outDir ..\\outside', 'tsc -p ..\\x.json', 'vitest run ..\\outside',
      'npm run build && node scripts\\build.js', 'npm run build; curl x', '& node scripts\\build.js', '. .\\x.ps1', 'node scripts\\build.js\0', '']) no(script, p);
    assert.equal(gateScript('x'.repeat(9_000), p.ctx).ok, false);
  } finally { p.cleanup(); }
});

test('gate: python runs a project script or pytest, never inline code', () => {
  const p = project();
  try {
    writeFileSync(join(p.ws, 'scripts', 'tool.py'), ''); utimesSync(join(p.ws, 'scripts', 'tool.py'), OLD, OLD);
    p.ctx.enabledAtMs = Date.now() + 50;
    for (const script of ['python scripts\\tool.py', 'py -3 scripts\\tool.py', 'python -m pytest', 'python -m unittest']) ok(script, p);
    for (const script of ['python -c "1"', 'python -m http.server', 'python -m pip install x', 'python', 'python ..\\x.py', 'python -i scripts\\tool.py']) no(script, p);
  } finally { p.cleanup(); }
});

test('developer workspaces: a drive root, the home folder or a folder inside the agent\'s own state are never accepted', () => {
  const p = project();
  try {
    const config = { stateDir: p.state, readRoots: [p.root], writeRoots: [p.root], pollMs: 50, mcpServers: [], protectedPaths: p.protectedPaths,
      developerMode: { workspaces: [p.ws, parse(p.ws).root, homedir(), p.state, join(p.ws, 'data')] } } as Config;
    assert.deepEqual(developerWorkspaces(config), [p.ws]);
  } finally { p.cleanup(); }
});

test('developer mode: a covered script runs only when the gate agrees, and a protected folder inside the project stays out of reach', () => {
  const p = project();
  try {
    const config = { stateDir: p.state, configPath: join(p.ws, 'data', 'config.json'), readRoots: [p.root], writeRoots: [p.root], pollMs: 50, mcpServers: [], developerMode: { workspaces: [p.ws] } } as Config;
    const now = Date.now() + SETTLE_MS;
    const run = (script: string, workspace = p.ws): boolean => developerModeCovers(config, classifyScript(config, script).reasons, workspace, script, now);
    assert.equal(run('powershell -NoProfile -File scripts\\build.ps1'), false, 'off');
    setDeveloperMode(config, true, 1, now);
    assert.equal(run('powershell -NoProfile -File scripts\\build.ps1'), true);
    assert.equal(run('Remove-Item dist -Recurse -Force'), true);
    assert.equal(run('Remove-Item data -Recurse -Force'), false, 'the state folder inside the project');
    assert.equal(run('cmd /c echo hi'), false, 'no longer covered');
    assert.equal(run('powershell -Command "Get-ChildItem"'), false);
    assert.equal(run('node -e "process.exit(0)"'), false);
    assert.equal(run('Remove-Item dist -Recurse', p.outside), false, 'a folder that was not authorized');
    writeFileSync(join(p.ws, 'scripts', 'fresh.ps1'), 'x'); utimesSync(join(p.ws, 'scripts', 'fresh.ps1'), FUTURE, FUTURE);
    assert.equal(run('powershell -File scripts\\fresh.ps1'), false, 'written after the switch went on');
  } finally { p.cleanup(); }
});
