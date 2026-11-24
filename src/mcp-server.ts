import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { Ledger } from './ledger.js';
import { ExecutionPolicy } from './policy.js';
import type { Config, JobInput } from './types.js';

const response = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const publicJob = (job: ReturnType<Ledger['get']>) => job ? { ...job, prompt: undefined } : null;

export function createNasMcpServer(ledger: Ledger, policy: ExecutionPolicy): McpServer {
  const server = new McpServer({ name: 'nas-agent', version: '0.2.0' });
  server.registerTool('submit_task', {
    description: 'Queue a scoped file verification or copy job for the local NAS Agent daemon.',
    inputSchema: z.object({
      kind: z.enum(['verify_file', 'copy_file']),
      source: z.string().min(1),
      destination: z.string().optional(),
      expectedSha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
    }),
  }, async (input) => {
    try {
      policy.read(input.source);
      if (input.kind === 'copy_file') {
        if (!input.destination) throw new Error('Copy requires destination');
        policy.write(input.destination);
      }
      const id = ledger.submit(input as JobInput);
      return response({ id, status: 'queued' });
    } catch (error) {
      return { ...response({ error: error instanceof Error ? error.message : String(error) }), isError: true };
    }
  });
  server.registerTool('get_status', {
    description: 'Get the stored status of one task.',
    inputSchema: z.object({ id: z.uuid() }),
  }, async ({ id }) => response(publicJob(ledger.get(id))));
  server.registerTool('get_result', {
    description: 'Get the verification result or failure for a completed task.',
    inputSchema: z.object({ id: z.uuid() }),
  }, async ({ id }) => {
    const job = ledger.get(id);
    return response(job ? { id, status: job.status, result: job.result ? JSON.parse(job.result) : null, error: job.error } : null);
  });
  server.registerTool('list_tasks', {
    description: 'List the 100 most recent tasks.',
    inputSchema: z.object({}),
  }, async () => response(ledger.list().map((job) => publicJob(job))));
  server.registerTool('cancel_task', {
    description: 'Cancel a queued or running task.',
    inputSchema: z.object({ id: z.uuid() }),
  }, async ({ id }) => response({ cancelled: ledger.cancel(id) }));
  return server;
}

export async function runNasMcpServer(config: Config): Promise<void> {
  const ledger = new Ledger(config.stateDir);
  const policy = new ExecutionPolicy(config);
  process.once('exit', () => ledger.close());
  await serveStdio(() => createNasMcpServer(ledger, policy));
}
