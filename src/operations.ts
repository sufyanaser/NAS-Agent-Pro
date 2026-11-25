import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { Job } from './types.js';
import { ExecutionPolicy } from './policy.js';
import { runAgentTask } from './agent-adapters.js';
import { runBrowserTask } from './browser.js';
import { sha256 } from './hash.js';
import { runCodeTask } from './harness.js';
import { runComputerTask, type ComputerDriver } from './computer-use.js';
import { runCommand } from './terminal.js';
import { runGitTask } from './git.js';
import type { BridgeService } from './bridge.js';
import type { Config } from './types.js';

/** Services a job may need beyond the policy: the bridge instance that matches the job's origin, and the desktop driver on the shared host. */
export interface JobServices { bridge?: BridgeService; computer?: ComputerDriver }

export async function execute(job: Job, policy: ExecutionPolicy, signal: AbortSignal, config?: Config, services: JobServices = {}): Promise<string> {
  if (job.kind === 'bridge_task') {
    if (!services.bridge) throw new Error('The conversation bridge is not enabled for this connection');
    return services.bridge.runTask(job, signal);
  }
  if (job.kind === 'agent_task') {
    if (!config || !job.engine || !job.prompt) throw new Error('Agent task is incomplete');
    const workspace = job.origin === 'remote' ? policy.readWorkspace(job.source) : policy.workspace(job.source);
    return runAgentTask(job.engine, workspace, job.prompt, config, signal, { remote: job.origin === 'remote' });
  }
  if (job.kind === 'command_task') {
    if (!config) throw new Error('Command config is missing');
    if (job.origin === 'remote') throw new Error('Command tasks cannot run for remote clients');
    const request = JSON.parse(job.prompt ?? '{}') as { command?: unknown; args?: unknown };
    if (typeof request.command !== 'string') throw new Error('Command task needs a command name');
    const args = Array.isArray(request.args) ? request.args.map(String) : [];
    const result = await runCommand(config, request.command, args, policy.workspace(job.source), signal, { allowShell: true });
    if (result.exitCode !== 0 || result.timedOut) throw new Error(`Command ${request.command} failed (exit ${result.exitCode}${result.timedOut ? ', timed out' : ''}): ${result.output.slice(-1_500)}`);
    return JSON.stringify({ ...result, verified: true });
  }
  if (job.kind === 'git_task') {
    if (!config) throw new Error('Git config is missing');
    return runGitTask(job, policy, config, signal);
  }
  if (job.kind === 'computer_task') {
    if (!config) throw new Error('Computer-use config is missing');
    return runComputerTask(job, policy, config, signal, services.computer);
  }
  if (job.kind === 'code_task') {
    if (!config) throw new Error('Coding config is missing');
    return runCodeTask(job, policy, config, signal);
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
