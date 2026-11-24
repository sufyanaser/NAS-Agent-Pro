import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocksFrom, imageLimit } from '../src/interactive.js';

// ChatGPT silently drops an image item above roughly 70,000 base64 characters (measured through the connector), so remote results above it
// become a text note that tells the model what to do; the PC's own clients keep the larger limit.
const image = (length: number) => ({ content: [{ type: 'image', data: 'A'.repeat(length), mimeType: 'image/jpeg' }] });

test('a remote image above the ChatGPT-safe size is replaced by an explanatory note', () => {
  assert.ok(imageLimit('remote') < imageLimit('local'));
  const small = blocksFrom(image(69_224), 1_000, imageLimit('remote'));
  assert.ok(small.content.some((block) => block.type === 'image'));
  const large = blocksFrom(image(97_440), 1_000, imageLimit('remote'));
  assert.ok(!large.content.some((block) => block.type === 'image'));
  assert.match(JSON.stringify(large.content), /smaller target/);
  assert.ok(blocksFrom(image(97_440), 1_000, imageLimit('local')).content.some((block) => block.type === 'image'));
});
