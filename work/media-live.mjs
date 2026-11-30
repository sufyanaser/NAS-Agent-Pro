// Live check of src/media.ts against the real web (not part of the test suite: it needs the network).
import { fetchMedia } from '../dist/src/media.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const folder = join(dirname(fileURLToPath(import.meta.url)), 'media-live');
const out = await fetchMedia([
  { url: 'https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png' },
  { url: 'https://www.youtube.com/watch?v=BaW_jenozKc' },
  { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' },
  { url: 'https://vimeo.com/76979871' },
], folder, AbortSignal.timeout(100_000), { maxHeight: 480, onProgress: (line) => console.log(line) });
console.log(JSON.stringify(out, null, 1));
