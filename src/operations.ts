import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { Job } from './types.js';
import { ExecutionPolicy } from './policy.js';
import { runLocalAgent } from './agent-adapters.js';
import { runBrowserTask } from './browser.js';
import { sha256 } from './hash.js';
import type { Config } from './types.js';

export async function execute(job: Job, policy: ExecutionPolicy, signal: AbortSignal, config?: Config): Promise<string> {
  if (job.kind === 'agent_task') {
    if (!config || !job.engine || !job.prompt) throw new Error('Agent task is incomplete');
    const workspace = job.origin === 'remote' ? policy.readWorkspace(job.source) : policy.workspace(job.source);
    return runLocalAgent(job.engine, workspace, job.prompt, config, signal);
  }
  if (job.kind === 'browser_task') {
    if (!config) throw new Error('Browser config is missing');
    return runBrowserTask(job, policy, config, signal);
  }
  const source = policy.read(job.source);
  const sourceHash = await sha256(source, signal);
  if (job.expectedSha256 && sourceHash !== job.expectedSha256.toLowerCase()) {
    throw new Error('Source SHA-256 mismatch');
  }
  if (job.kind !== 'copy_file') return JSON.stringify({ sha256: sourceHash, verified: true });
  let destination: string;
  try { destination = policy.write(job.destination!); }
  catch (error) {
    if (job.attempts <= 1 || !(error instanceof Error) || error.message !== 'Destination already exists') throw error;
    const existing = policy.existingWrite(job.destination!);
    if (await sha256(existing, signal) !== sourceHash) throw new Error('Destination exists with different content');
    return JSON.stringify({ sha256: sourceHash, verified: true, destination: existing, recovered: true });
  }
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
