import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config, EngineSpec } from './types.js';

const ENGINE_ENV = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LANG', 'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'];

export function engineSpec(config: Config, engine: string): EngineSpec | 'builtin' {
  if (engine === 'codex' || engine === 'claude') { if (!config.agentExecutables) throw new Error('Local engines are not configured'); return 'builtin'; }
  const spec = config.engines?.[engine];
  if (!spec) throw new Error(`Engine "${engine}" is not configured`);
  return spec;
}

/** Runs a configured external agent program in one workspace. It signs in with its own stored credentials; none pass through this daemon. */
export async function runConfiguredEngine(name: string, spec: EngineSpec, workspace: string, prompt: string, signal: AbortSignal): Promise<string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && ENGINE_ENV.includes(key.toUpperCase())) env[key] = value;
  Object.assign(env, spec.env);
  // The engine's own policy file goes in first. A different file already in place means we cannot vouch for the limits: refuse.
  let wrotePolicy = false;
  if (spec.containment) {
    const policyFile = join(workspace, spec.containment.file);
    if (existsSync(policyFile)) {
      if (readFileSync(policyFile, 'utf8') !== spec.containment.content) throw new Error(`Workspace already has its own ${spec.containment.file}; the containment policy cannot be applied`);
    } else { writeFileSync(policyFile, spec.containment.content, { flag: 'wx' }); wrotePolicy = true; }
  }
  const args = spec.promptVia === 'arg' ? [...spec.fixedArgs, prompt] : spec.fixedArgs;
  const child = spawn(spec.executable, args, { cwd: workspace, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => { output = (output + chunk).slice(-200_000); });
  child.stderr.on('data', (chunk: string) => { errors = (errors + chunk).slice(-4_000); });
  child.stdin.on('error', () => undefined);
  child.stdin.end(spec.promptVia === 'stdin' ? prompt : '');
  let timedOut = false;
  const stop = (): void => { child.kill(); };
  const timer = setTimeout(() => { timedOut = true; stop(); }, spec.timeoutMs);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    if (signal.aborted) throw new Error('Agent task cancelled');
    if (timedOut) throw new Error('Agent task timed out');
    if (code !== 0) throw new Error(`${name} exited with code ${code}: ${errors.slice(-800)}`);
    return JSON.stringify({ engine: name, write: spec.write, text: output.slice(-64_000) });
  } finally {
    clearTimeout(timer); signal.removeEventListener('abort', stop);
    if (wrotePolicy && spec.containment) { try { unlinkSync(join(workspace, spec.containment.file)); } catch { /* left in place; it only restricts */ } }
  }
}

export interface EngineStatus { name: string; kind: 'builtin' | 'configured'; write: boolean; contained: boolean; available: boolean; executable: string }

/** Which engines can actually start on this machine right now. */
export function detectEngines(config: Config): EngineStatus[] {
  const list: EngineStatus[] = [];
  for (const name of ['codex', 'claude'] as const) {
    const executable = config.agentExecutables?.[name];
    if (executable) list.push({ name, kind: 'builtin', write: false, contained: true, available: existsSync(executable), executable });
  }
  for (const [name, spec] of Object.entries(config.engines ?? {})) {
    list.push({ name, kind: 'configured', write: spec.write, contained: !spec.write || spec.containment !== undefined, available: existsSync(spec.executable), executable: spec.executable });
  }
  return list;
}

/**
 * Runs an agent task on the named engine, or with `auto` on the first engine in `engineOrder` that is installed and succeeds.
 * Remote callers never get a write engine, by name or through auto.
 */
export async function runAgentTask(engine: string, workspace: string, prompt: string, config: Config, signal: AbortSignal,
  options: { remote: boolean; run?: typeof runLocalAgent } = { remote: false }): Promise<string> {
  const run = options.run ?? runLocalAgent;
  const status = detectEngines(config);
  const usable = (name: string): boolean => { const entry = status.find((item) => item.name === name); return Boolean(entry?.available) && !(options.remote && entry!.write); };
  if (engine !== 'auto') {
    const entry = status.find((item) => item.name === engine);
    if (!entry) throw new Error(`Engine "${engine}" is not configured`);
    if (options.remote && entry.write) throw new Error('Write engines cannot run for remote clients');
    if (!entry.available) throw new Error(`Engine "${engine}" is not installed at ${entry.executable}`);
    return run(engine, workspace, prompt, config, signal);
  }
  const candidates = (config.engineOrder ?? []).filter(usable);
  if (candidates.length === 0) throw new Error('No engine in engineOrder is available');
  const failures: string[] = [];
  for (const name of candidates) {
    try {
      const result = JSON.parse(await run(name, workspace, prompt, config, signal)) as Record<string, unknown>;
      return JSON.stringify({ ...result, routedTo: name, skipped: failures });
    } catch (error) {
      if (signal.aborted) throw error;
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Every available engine failed. ${failures.join(' | ')}`);
}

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
  engine: string, workspace: string, prompt: string, config: Config, signal: AbortSignal,
  /** Session flags for the built-in Claude engine (`--session-id <uuid>` or `--resume <uuid>`); the bridge uses them to keep one conversation. */
  sessionArgs: string[] = [],
): Promise<string> {
  const spec = engineSpec(config, engine);
  if (spec !== 'builtin') return runConfiguredEngine(engine, spec, workspace, prompt, signal);
  const executable = config.agentExecutables?.[engine as 'codex' | 'claude'];
  if (!executable) throw new Error(`${engine} executable is not configured`);
  const args = engine === 'codex'
    ? ['exec', '--json', '--sandbox', 'read-only', '--config', 'approval_policy="never"', '--cd', workspace, '--ephemeral', '-']
    : ['--print', '--restricted', '--tools', 'Read,Glob,Grep', '--permission-mode', 'dontAsk', '--output-format', 'json',
      ...(sessionArgs.length === 2 && /^--(session-id|resume)$/.test(sessionArgs[0]!) && /^[0-9a-f-]{36}$/i.test(sessionArgs[1]!) ? sessionArgs : [])];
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
