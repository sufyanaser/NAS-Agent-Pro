import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DesktopHost } from '../src/desktop-host.js';
import { IMAGE_BUDGET, Vision, clipRegion, gridFor, tileRect } from '../src/vision.js';

// A stand-in for scripts/desktop-host.ps1 that speaks the same JSON-lines protocol ({rid, action, args} in, {rid, ok, result|error} out).
const FAKE_HOST = `
const readline = require('node:readline');
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { rid, action, args } = JSON.parse(line);
  if (action === 'ping') return out({ rid, ok: true, result: { pong: true, pid: process.pid } });
  if (action === 'echo') return out({ rid, ok: true, result: args });
  if (action === 'noise') { process.stdout.write('WARNING: not a protocol line\\n{"half":'); process.stdout.write('\\n'); return out({ rid, ok: true, result: { after: 'noise' } }); }
  if (action === 'fail') return out({ rid, ok: false, error: 'The window does not exist' });
  if (action === 'hang') return;
  if (action === 'die') process.exit(3);
  out({ rid, ok: false, error: 'Unknown action ' + action });
});
`;

function fakeHost(options: { defaultTimeoutMs?: number } = {}): { host: DesktopHost; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'nas-host-test-'));
  const script = join(dir, 'host.cjs');
  writeFileSync(script, FAKE_HOST);
  const host = new DesktopHost({ command: process.execPath, args: [script] }, { startTimeoutMs: 10_000, ...options });
  return { host, cleanup: () => { host.stop(true); rmSync(dir, { recursive: true, force: true }); } };
}

test('the tile grid covers a capture exactly once, and regions are clipped to it', () => {
  for (const [width, height] of [[3840, 1080], [2560, 1080], [1920, 1080], [1280, 720], [1, 1], [5000, 3001]] as const) {
    const grid = gridFor(width, height);
    const covered = new Uint8Array(width * height);
    for (let row = 0; row < grid.rows; row += 1) {
      for (let col = 0; col < grid.cols; col += 1) {
        const tile = tileRect(grid, width, height, col, row);
        assert.ok(tile.width > 0 && tile.height > 0, `tile ${col},${row} of ${width}x${height} is not empty`);
        assert.ok(tile.width <= 1280 && tile.height <= 720, 'no tile is larger than the target');
        for (let y = tile.y; y < tile.y + tile.height; y += 1) for (let x = tile.x; x < tile.x + tile.width; x += 1) covered[y * width + x] = (covered[y * width + x] ?? 0) + 1;
      }
    }
    assert.ok(covered.every((count) => count === 1), `every pixel of ${width}x${height} is in exactly one tile`);
  }
  const grid = gridFor(3840, 1080);
  assert.deepEqual([grid.cols, grid.rows], [3, 2]);
  assert.throws(() => tileRect(grid, 3840, 1080, 3, 0), /no tile 3,0; the grid is 3 columns by 2 rows/);
  assert.throws(() => tileRect(grid, 3840, 1080, -1, 0), /no tile/);
  assert.deepEqual(clipRegion({ x: -50, y: 900, width: 300, height: 500 }, 3840, 1080), { x: 0, y: 900, width: 250, height: 180 });
  assert.throws(() => clipRegion({ x: 4000, y: 0, width: 10, height: 10 }, 3840, 1080), /does not overlap/);
});

test('the desktop host client answers in order, survives noise, and reports failures as errors', async () => {
  const { host, cleanup } = fakeHost();
  try {
    const [a, b, c] = await Promise.all([host.request('echo', { n: 1 }), host.request('echo', { n: 2 }), host.request('noise')]);
    assert.deepEqual([a, b, c], [{ n: 1 }, { n: 2 }, { after: 'noise' }]);
    await assert.rejects(host.request('fail'), /The window does not exist/);
    const stats = host.telemetry();
    assert.equal(stats.running, true);
    assert.equal(stats.starts, 1, 'one host serves every call');
    assert.equal(stats.actions.echo?.count, 2);
    assert.equal(stats.actions.fail?.errors, 1);
    assert.ok(stats.lastStartupMs !== undefined && stats.lastStartupMs >= 0);
  } finally { cleanup(); }
});

test('a host that hangs or dies is replaced on the next call, and a permanent stop is final', async () => {
  const { host, cleanup } = fakeHost({ defaultTimeoutMs: 400 });
  try {
    await assert.rejects(host.request('hang'), /did not answer hang within 400 ms/);
    assert.deepEqual(await host.request('echo', { after: 'hang' }), { after: 'hang' });
    await assert.rejects(host.request('die'), /stopped \(exit code 3\)/);
    assert.deepEqual(await host.request('echo', { after: 'die' }), { after: 'die' });
    assert.equal(host.telemetry().restarts, 2, 'each failure cost exactly one restart');
    host.stop(true);
    await assert.rejects(host.request('echo'), /has been stopped/);
  } finally { cleanup(); }
});

test('Screen Vision keeps captures per connection and never returns a picture above the connection budget', async () => {
  const calls: { action: string; args: Record<string, unknown> }[] = [];
  let fitChars = 1_000;
  const host = {
    request: async (action: string, args: Record<string, unknown> = {}) => {
      calls.push({ action, args });
      if (action === 'capture') return { id: 'abcdef012345', width: 3840, height: 1080 };
      if (action === 'fit') return { mime: 'image/jpeg', data: 'A'.repeat(10), width: 1344, height: 378, scale: 0.35, quality: 40, chars: fitChars, overBudget: false, region: [] };
      throw new Error(`unexpected ${action}`);
    },
  } as unknown as DesktopHost;
  const vision = new Vision(host);
  const record = await vision.captureRect('remote', { x: 0, y: 0, width: 3840, height: 1080 }, 'display 0');

  await assert.rejects(vision.view('local', record.id), /Unknown or expired capture/, 'the other connection cannot see it');
  const [meta, image] = await vision.view('remote', record.id, { budget: 500_000 }, 'untrusted');
  assert.equal(image?.type, 'image');
  const fit = calls.find((call) => call.action === 'fit')!;
  assert.equal(fit.args.budget, IMAGE_BUDGET.remote, 'a caller cannot raise the remote budget');
  const info = JSON.parse((meta as { text: string }).text) as { captureId: string; tiles: unknown; screenOrigin: unknown; next: string };
  assert.equal(info.captureId, record.id);
  assert.deepEqual(info.tiles, { cols: 3, rows: 2, tileWidth: 1280, tileHeight: 540 });
  assert.deepEqual(info.screenOrigin, { x: 0, y: 0 });
  assert.match(info.next, /vision_view/);

  await vision.view('remote', record.id, { tile: { col: 2, row: 1 } });
  assert.deepEqual(calls.at(-1)!.args.region, { x: 2560, y: 540, width: 1280, height: 540 });
  await assert.rejects(vision.view('remote', record.id, { tile: { col: 3, row: 0 } }), /no tile 3,0/);

  fitChars = IMAGE_BUDGET.remote + 1;
  await assert.rejects(vision.view('remote', record.id), /could not be made small enough/);
});
