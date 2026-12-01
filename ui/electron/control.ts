import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { ApiReply } from '../shared/api.js';
import { daemonCliOf } from './daemon-cli.js';

export type ControlMethod = 'halt' | 'resume';

/** `maxOutput`: how much of the answer is kept (default 300 characters, enough for a one-line result); a status report asks for more. */
export interface ControlSpec { command: string; args: string[]; timeoutMs?: number; maxOutput?: number }

/**
 * The daemon's halt switch is changed by its own command line (\`cli.js halt\` and \`cli.js resume\`), the same command an operator would type.
 * Nothing else is ever run from here: the method is one of two fixed words and the arguments are built in this file.
 */
export function controlSpec(method: ControlMethod, projectRoot: string, configPath: string, node = process.env.NAS_AGENT_NODE ?? 'node'): ControlSpec {
  return { command: node, args: [daemonCliOf(projectRoot), method, '--config', configPath], timeoutMs: 15_000 };
}

export function runControl(spec: ControlSpec): Promise<ApiReply<{ output: string }>> {
  const script = spec.args[0];
  if (script && !existsSync(script)) return Promise.resolve({ ok: false, error: `The daemon command line was not found at ${script}. Build the daemon first (npm run build in the project folder).` });
  const keep = spec.maxOutput ?? 300;
  return new Promise((resolve) => {
    execFile(spec.command, spec.args, { timeout: spec.timeoutMs ?? 15_000, windowsHide: true, maxBuffer: Math.max(64 * 1024, keep * 2) }, (error, stdout, stderr) => {
      if (error) resolve({ ok: false, error: (stderr || error.message).trim().slice(0, 300) });
      else resolve({ ok: true, value: { output: stdout.trim().slice(0, keep) } });
    });
  });
}
