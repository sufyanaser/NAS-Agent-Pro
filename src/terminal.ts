import { spawn } from 'node:child_process';
import type { CommandSpec, Config } from './types.js';

export interface CommandResult { command: string; exitCode: number | null; timedOut: boolean; output: string; durationMs: number }

export const SAFE_ENV = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LANG', 'HOME'];

export function commandSpec(config: Config, name: string, options: { allowShell: boolean }): CommandSpec {
  const spec = config.commands?.[name];
  if (!spec) throw new Error(`Command "${name}" is not in the configured command list`);
  if (spec.shell && !options.allowShell) throw new Error(`Command "${name}" is a command interpreter and is not available here`);
  return spec;
}

/**
 * Runs one configured program without a shell: no globbing, pipes, redirection or chaining can be smuggled in through arguments.
 * The environment is reduced to a fixed list, so API keys and tokens in the daemon's environment do not reach the child.
 */
export async function runCommand(config: Config, name: string, extraArgs: string[], cwd: string, signal: AbortSignal,
  options: { allowShell: boolean; outputChars?: number; onOutput?: (output: string) => void } = { allowShell: false }): Promise<CommandResult> {
  const spec = commandSpec(config, name, options);
  if (extraArgs.length > 0 && !spec.allowExtraArgs) throw new Error(`Command "${name}" does not accept extra arguments`);
  if (extraArgs.length > 64 || extraArgs.some((arg) => typeof arg !== 'string' || arg.length > 8_000 || arg.includes('\0'))) throw new Error('Invalid command arguments');
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && SAFE_ENV.includes(key.toUpperCase())) env[key] = value;
  const limit = options.outputChars ?? 20_000;
  const started = Date.now();
  const child = spawn(spec.executable, [...spec.fixedArgs, ...extraArgs], { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const collect = (chunk: string): void => { output = (output + chunk).slice(-limit); options.onOutput?.(output); };
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  let timedOut = false;
  const stop = (): void => { child.kill(); };
  const timer = setTimeout(() => { timedOut = true; stop(); }, spec.timeoutMs);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    });
    if (signal.aborted) throw new Error('Command cancelled');
    return { command: name, exitCode, timedOut, output, durationMs: Date.now() - started };
  } finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
}
