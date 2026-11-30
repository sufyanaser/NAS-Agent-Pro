import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fetchMedia, safeFileName } from '../src/media.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('file names from the web are made safe for Windows and keep Arabic', () => {
  assert.equal(safeFileName('a/b\\c:d*e?"f<g>h|i.png'), 'a_b_c_d_e__f_g_h_i.png');
  assert.equal(safeFileName('  ..hidden.  '), 'hidden');
  assert.equal(safeFileName('صورة الحقل.jpg'), 'صورة الحقل.jpg');
  assert.equal(safeFileName('CON.png'), '_CON.png');
  assert.equal(safeFileName(''), 'media');
  assert.ok(safeFileName('x'.repeat(300) + '.jpg').length <= 120);
});

test('media fetch: one failed item never stops the others, every file is hashed and listed, and unsafe content is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nas-media-test-'));
  const server = createServer((request, response) => {
    if (request.url === '/pic') { response.writeHead(200, { 'content-type': 'image/png' }); response.end(PNG); return; }
    if (request.url === '/moved') { response.writeHead(302, { location: '/pic' }); response.end(); return; }
    if (request.url === '/big.png') { response.writeHead(200, { 'content-type': 'image/png' }); response.end(Buffer.alloc(5_000, 1)); return; }
    if (request.url === '/tool.exe') { response.writeHead(200, { 'content-type': 'application/octet-stream' }); response.end('MZ'); return; }
    response.writeHead(404, { 'content-type': 'text/plain' }); response.end('no');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const dest = join(root, 'media');
    const progress: string[] = [];
    const out = await fetchMedia([{ url: `${base}/pic` }, { url: `${base}/missing.jpg` }, { url: `${base}/moved`, name: 'second shot' }, { url: `${base}/tool.exe` }, { url: `${base}/big.png` }, { url: 'ftp://example.com/a.png' }],
      dest, new AbortController().signal, { allowPrivate: true, maxBytes: 1_000, onProgress: (line) => progress.push(line) });

    assert.equal(out.items.length, 6);
    assert.deepEqual(out.items.map((item) => item.status), ['COMPLETED', 'FAILED', 'COMPLETED', 'FAILED', 'FAILED', 'FAILED']);
    assert.equal(out.completed, 2);
    assert.equal(out.failed, 4);
    assert.equal(out.state, 'PARTIAL');

    const first = out.items[0]!;
    assert.equal(first.kind, 'image');
    assert.equal(first.via, 'direct');
    assert.equal(first.bytes, PNG.length);
    assert.equal(first.sha256, createHash('sha256').update(PNG).digest('hex'));
    assert.deepEqual(readFileSync(join(dest, first.file!)), PNG);
    assert.ok(first.file!.endsWith('.png'));
    if (first.probe) assert.equal(first.probe.width, 1); // only when ffprobe is installed on this PC

    assert.match(out.items[1]!.error!, /HTTP 404/);
    assert.equal(out.items[2]!.file, 'second shot.png', 'a redirect is followed and the given name is used');
    assert.match(out.items[3]!.error!, /not a media type/);
    assert.match(out.items[4]!.error!, /larger than/);
    assert.match(out.items[5]!.error!, /http/i);

    assert.ok(existsSync(join(dest, out.manifest)), 'the manifest is written beside the files');
    const manifest = JSON.parse(readFileSync(join(dest, out.manifest), 'utf8')) as { items: unknown[] };
    assert.equal(manifest.items.length, 6);
    assert.ok(!readdirSync(dest).some((name) => name.endsWith('.part')), 'no partial file is left behind');
    assert.ok(progress.length >= 6, 'progress is reported per item');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});
