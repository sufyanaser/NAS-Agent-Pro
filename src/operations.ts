import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { Job } from './types.js';
import { ExecutionPolicy } from './policy.js';

export async function sha256(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(path, { signal });
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

export async function execute(job: Job, policy: ExecutionPolicy, signal: AbortSignal): Promise<string> {
  const source = policy.read(job.source);
  const destination = job.kind === 'copy_file' ? policy.write(job.destination!) : undefined;
  const sourceHash = await sha256(source, signal);
  if (job.expectedSha256 && sourceHash !== job.expectedSha256.toLowerCase()) {
    throw new Error('Source SHA-256 mismatch');
  }
  if (!destination) return JSON.stringify({ sha256: sourceHash, verified: true });
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await pipeline(createReadStream(source, { signal }), createWriteStream(temporary, { flags: 'wx', mode: 0o600 }), { signal });
    const copiedHash = await sha256(temporary, signal);
    if (sourceHash !== copiedHash) throw new Error('Copy verification failed');
    signal.throwIfAborted();
    policy.write(destination);
    await link(temporary, destination);
    return JSON.stringify({ sha256: copiedHash, verified: true, destination });
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}
