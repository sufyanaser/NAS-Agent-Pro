import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

export async function sha256(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(path, { signal });
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}
