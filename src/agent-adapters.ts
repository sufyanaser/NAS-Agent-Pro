import { spawn } from 'node:child_process';
import type { Config } from './types.js';

export function parseCodexOutput(output: string): string {
  let message = '';
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const event = JSON.parse(line) as { type?: string; item?: { type?: string; text?: string } };
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
      message = event.item.text;
    }
  }
  if (!message) throw new Error('Codex returned no final message');
  return message;
}

export function parseClaudeOutput(output: string): string {
  const result = JSON.parse(output) as { result?: unknown; is_error?: boolean };
  if (result.is_error || typeof result.result !== 'string') throw new Error('Claude returned no successful result');
  return result.result;
}

export async function runLocalAgent(
  engine: 'codex' | 'claude', workspace: string, prompt: string, config: Config, signal: AbortSignal,
): Promise<string> {
  const executable = config.agentExecutables?.[engine];
  if (!executable) throw new Error(`${engine} executable is not configured`);
  const args = engine === 'codex'
    ? ['exec', '--json', '--sandbox', 'read-only', '--config', 'approval_policy="never"', '--cd', workspace, '--ephemeral', '-']
    : ['--print', '--restricted', '--tools', 'Read,Glob,Grep', '--permission-mode', 'dontAsk', '--output-format', 'json'];
  const child = spawn(executable, args, { cwd: workspace, shell: false, stdio: ['pipe', 'pipe', 'pipe'], signal, windowsHide: true });
  let output = '';
  let overLimit = false;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    output += chunk;
    if (output.length > 2_000_000) { overLimit = true; child.kill(); }
  });
  child.stderr.resume();
  child.stdin.on('error', () => undefined);
  child.stdin.end(prompt);
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; child.kill(); }, 30 * 60_000);
  let exitError: unknown;
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => code === 0 ? resolve() : reject(new Error(`${engine} exited with code ${code}`)));
    });
  } catch (error) { exitError = error; }
  finally { clearTimeout(timeout); }
  if (signal.aborted) throw new Error('Agent task cancelled');
  if (timedOut) throw new Error('Agent task timed out');
  if (overLimit) throw new Error('Agent output exceeded limit');
  if (exitError) throw exitError;
  const text = engine === 'codex' ? parseCodexOutput(output) : parseClaudeOutput(output);
  return JSON.stringify({ engine, text: text.slice(0, 64_000) });
}
