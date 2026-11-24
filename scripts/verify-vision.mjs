#!/usr/bin/env node
// Live check of Screen Vision on this PC (Windows): a test window with known colours is captured through the real desktop host and fitted
// for the remote (ChatGPT) budget; the delivered picture is decoded again and its colours checked, so compression is proven not to change
// what is shown. Then every display is captured and tiled, and the refusals are exercised. Run after `npm run build`.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { DesktopHost } = await import(join(root, 'dist', 'src', 'desktop-host.js').replace(/\\/g, '/').replace(/^/, 'file:///'));
const { Vision, IMAGE_BUDGET, gridFor } = await import(join(root, 'dist', 'src', 'vision.js').replace(/\\/g, '/').replace(/^/, 'file:///'));
const powershell = join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const work = mkdtempSync(join(tmpdir(), 'nas-vision-verify-'));

/** Reads pixels of an encoded picture (PNG or JPEG) at fractional positions, with System.Drawing, so the check is independent of the host. */
function samplePixels(base64, points) {
  const file = join(work, `picture-${results.length}.bin`);
  writeFileSync(file, Buffer.from(base64, 'base64'));
  const script = `Add-Type -AssemblyName System.Drawing; $b = [System.Drawing.Bitmap]::FromFile('${file}'); ` +
    // Points travel as "x,y;x,y" and pixels come back as "r,g,b;r,g,b": Windows PowerShell 5.1 does not enumerate a JSON array piped into foreach.
    `$out = foreach ($p in '${points.map(([x, y]) => `${x},${y}`).join(';')}'.Split(';')) { $xy = $p.Split(','); ` +
    `$c = $b.GetPixel([int]([double]$xy[0] * ($b.Width - 1)), [int]([double]$xy[1] * ($b.Height - 1))); '{0},{1},{2}' -f $c.R, $c.G, $c.B }; ` +
    `$b.Dispose(); $out -join ';'`;
  const run = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true });
  return run.stdout.trim().split(';').map((pixel) => pixel.split(',').map(Number));
}
const near = (actual, expected, tolerance = 40) => actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance);

const host = new DesktopHost();
const vision = new Vision(host);
let windowProcess;
try {
  // 1. The test window, its bounds through the permitted-application check, and a refusal for an application that is not permitted.
  windowProcess = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'vision-test-window.ps1'), '-Seconds', '90'], { windowsHide: false });
  const handle = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the test window did not open')), 20_000);
    windowProcess.stdout.on('data', (chunk) => { const value = Number(String(chunk).trim()); if (value > 0) { clearTimeout(timer); resolve(value); } });
  });
  await new Promise((resolve) => setTimeout(resolve, 800)); // let it paint
  await vision.windowBounds(handle, ['notepad.exe']).then(() => check('a window of an application that is not permitted is refused', false), (error) => check('a window of an application that is not permitted is refused', /not permitted/.test(error.message), error.message));
  const bounds = await vision.windowBounds(handle, ['powershell.exe']);
  check('window bounds found through the permitted-application check', bounds.bounds.width >= 800 && bounds.bounds.height >= 500, `${bounds.app} ${JSON.stringify(bounds.bounds)}`);

  // 2. Capture and fit for ChatGPT; decode the delivered picture and check the four colours and the bar.
  const started = Date.now();
  const capture = await vision.captureRect('remote', bounds.bounds, 'window test');
  const [metaBlock, imageBlock] = await vision.view('remote', capture.id, {}, 'untrusted');
  const meta = JSON.parse(metaBlock.text);
  check('the window picture is within the remote budget', imageBlock.data.length <= IMAGE_BUDGET.remote, `${imageBlock.data.length} of ${IMAGE_BUDGET.remote} characters, ${meta.picture.format} q${meta.picture.quality} scale ${meta.picture.scale}, ${Date.now() - started} ms`);
  // The client area starts below the title bar; sample well inside each quadrant, relative to the whole window picture.
  const title = (bounds.bounds.height - 500) / bounds.bounds.height;
  const fy = (clientY) => title + (clientY / 500) * (1 - title);
  const fx = (clientX) => ((bounds.bounds.width - 800) / 2 + clientX) / bounds.bounds.width;
  const pixels = samplePixels(imageBlock.data, [[fx(200), fy(110)], [fx(600), fy(110)], [fx(200), fy(330)], [fx(600), fy(330)], [fx(780), fy(490)]]);
  const expected = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0]];
  check('the known colours survive compression', pixels.every((pixel, i) => near(pixel, expected[i])), JSON.stringify(pixels));

  // 3. Every display, fitted for ChatGPT, and every tile of the largest one.
  const { displays } = await vision.displays();
  check('displays enumerated', displays.length >= 1, displays.map((d) => `${d.index}:${d.bounds.width}x${d.bounds.height}@${d.bounds.x},${d.bounds.y}${d.primary ? ' primary' : ''}`).join(' '));
  let largest;
  for (const display of displays) {
    const t0 = Date.now();
    const shot = await vision.captureRect('remote', display.bounds, `display ${display.index}`);
    const [m, picture] = await vision.view('remote', shot.id);
    const info = JSON.parse(m.text);
    check(`display ${display.index} fits the remote budget`, picture.data.length <= IMAGE_BUDGET.remote, `${info.picture.width}x${info.picture.height} ${info.picture.format} q${info.picture.quality}, ${picture.data.length} characters, ${Date.now() - t0} ms`);
    if (!largest || shot.width * shot.height > largest.width * largest.height) largest = shot;
  }
  const grid = gridFor(largest.width, largest.height);
  let covered = 0; let worst = 0; let detail = 0;
  for (let row = 0; row < grid.rows; row += 1) {
    for (let col = 0; col < grid.cols; col += 1) {
      const [m, picture] = await vision.view('remote', largest.id, { tile: { col, row } });
      const info = JSON.parse(m.text);
      covered += info.shown.width * info.shown.height; worst = Math.max(worst, picture.data.length); detail = Math.max(detail, info.picture.scale);
    }
  }
  check(`tiles of the largest display cover it and each fits`, covered === largest.width * largest.height && worst <= IMAGE_BUDGET.remote, `${grid.cols}x${grid.rows} tiles, largest ${worst} characters, best scale ${detail}`);

  // 4. Per-connection ownership and the local budget.
  await vision.view('local', capture.id).then(() => check('another connection cannot read a capture', false), (error) => check('another connection cannot read a capture', /Unknown or expired/.test(error.message)));
  // A small window is already lossless at full size for ChatGPT; the difference shows on the largest display, which the remote budget reduces.
  const [remoteMeta] = await vision.view('remote', largest.id);
  const largestDisplay = displays.find((d) => d.bounds.width === largest.width && d.bounds.height === largest.height) ?? displays[0];
  const local = await vision.captureRect('local', largestDisplay.bounds, 'display local');
  const [localMeta, localPicture] = await vision.view('local', local.id);
  const remoteScale = JSON.parse(remoteMeta.text).picture.scale; const localInfo = JSON.parse(localMeta.text).picture;
  check('the PC gets a sharper picture under its larger budget', localPicture.data.length <= IMAGE_BUDGET.local && localInfo.scale > remoteScale,
    `local ${localInfo.width}x${localInfo.height} ${localInfo.format} q${localInfo.quality} scale ${localInfo.scale}, ${localPicture.data.length} characters; remote scale ${remoteScale}`);
  const telemetry = host.telemetry();
  console.log('host telemetry', JSON.stringify(telemetry));
  check('one host served every call', telemetry.starts === 1, `startup ${telemetry.lastStartupMs} ms`);
} catch (error) {
  check('verification ran to the end', false, error instanceof Error ? error.message : String(error));
} finally {
  host.stop(true);
  windowProcess?.kill();
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((item) => !item.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
