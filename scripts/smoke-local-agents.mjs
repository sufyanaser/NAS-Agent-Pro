import { loadConfig } from '../dist/src/config.js';
import { runLocalAgent } from '../dist/src/agent-adapters.js';
import process from 'node:process';

const config = loadConfig(process.argv[2]);
const workspace = process.argv[3];
if (!workspace) throw new Error('Workspace path required');
for (const engine of ['codex', 'claude']) {
  const result = JSON.parse(await runLocalAgent(engine, workspace,
    'Reply with exactly READY. Do not call tools or change files.', config, new globalThis.AbortController().signal));
  globalThis.console.log(JSON.stringify({ engine, result: result.text }));
}
