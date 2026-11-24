import { resolve } from 'node:path';
import { loadConfig } from './config.js';
import { Daemon } from './daemon.js';
import { Ledger } from './ledger.js';
import type { JobInput } from './types.js';
import { runNasMcpServer } from './mcp-server.js';
import { McpHub } from './mcp-hub.js';
import { ExecutionPolicy } from './policy.js';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEVICE_TOKEN_FILE, readDeviceToken, tokenFingerprint } from './relay-client.js';
import type { Config } from './types.js';

async function remoteCommand(command: string, rest: string[], config: Config): Promise<void> {
  if (command === 'remote-init') {
    const path = join(config.stateDir, DEVICE_TOKEN_FILE);
    if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
    // Only the SHA-256 fingerprint is printed; the relay stores it and never sees the token at rest.
    console.log(JSON.stringify({ deviceTokenSha256: tokenFingerprint(readDeviceToken(config.stateDir)) }));
    return;
  }
  if (!config.remote) throw new Error('Remote control is not configured');
  const call = async (path: string, body?: unknown): Promise<unknown> => {
    const reply = await fetch(new URL(path, config.remote!.relayUrl), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${readDeviceToken(config.stateDir)}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error(`Relay answered ${reply.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text) as unknown;
  };
  if (command === 'remote-status') console.log(JSON.stringify(await call('/device/status')));
  else if (command === 'remote-approve') {
    if (!rest[0]) throw new Error('remote-approve requires the code shown on the authorization page');
    console.log(JSON.stringify(await call('/device/approve', { code: rest[0] })));
  } else if (command === 'remote-revoke') console.log(JSON.stringify(await call('/device/revoke', {})));
  else throw new Error('Unknown remote command');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const configIndex = args.indexOf('--config');
  if (configIndex < 0 || !args[configIndex + 1]) {
    throw new Error('Usage: nas-agent <command> [arguments] --config <absolute-config.json>');
  }
  const configPath = args[configIndex + 1];
  if (!configPath) throw new Error('Missing config path');
  const config = loadConfig(resolve(configPath));
  args.splice(configIndex, 2);
  const [command, ...rest] = args;
  if (command === 'daemon') { await new Daemon(config, { log: (message) => console.error(`[nas-agent] ${message}`) }).run(); return; }
  if (command === 'mcp-server') { await runNasMcpServer(config); return; }
  if (command?.startsWith('remote-')) { await remoteCommand(command, rest, config); return; }
  if (command === 'engines') {
    const { detectEngines } = await import('./agent-adapters.js');
    console.log(JSON.stringify(detectEngines(config), null, 2));
    return;
  }
  if (command === 'models') {
    const { discoverModels } = await import('./model.js');
    console.log(JSON.stringify(await discoverModels(config.models ?? []), null, 2));
    return;
  }
  if (command === 'bridge-login') {
    // The owner signs in to chatgpt.com or claude.ai by hand in a visible browser; nothing is typed or read by this program.
    if (rest[0] !== 'chatgpt' && rest[0] !== 'claude') throw new Error('Usage: bridge-login chatgpt|claude');
    const { bridgeLogin } = await import('./bridge-web.js');
    await bridgeLogin(config, rest[0]);
    return;
  }
  if (command === 'mcp-servers') { console.log(JSON.stringify(config.mcpServers.map((server) => server.name))); return; }
  if (command === 'mcp-tools' || command === 'mcp-call') {
    const hub = new McpHub(config.mcpServers, { policy: new ExecutionPolicy(config) });
    if (!rest[0]) throw new Error('MCP server name required');
    try {
      if (command === 'mcp-tools') console.log(JSON.stringify(await hub.listTools(rest[0])));
      else {
        if (!rest[1]) throw new Error('MCP tool name required');
        const callArgs = rest[2] ? JSON.parse(rest[2]) as Record<string, unknown> : {};
        console.log(JSON.stringify(await hub.callTool(rest[0], rest[1], callArgs)));
      }
    } finally { await hub.close(); }
    return;
  }
  const ledger = new Ledger(config.stateDir, { maxAttempts: config.maxAttempts });
  try {
    switch (command) {
      case 'submit': {
        if (!rest[0]) throw new Error('submit requires a JSON job');
        const input = JSON.parse(rest[0]) as JobInput;
        console.log(JSON.stringify({ id: ledger.submit(input) }));
        break;
      }
      case 'status': console.log(JSON.stringify(rest[0] ? ledger.get(rest[0]) : { halted: ledger.halted() })); break;
      case 'list': console.log(JSON.stringify(ledger.list())); break;
      case 'events': console.log(JSON.stringify(ledger.events(rest[0]))); break;
      case 'cancel': if (!rest[0] || !ledger.cancel(rest[0])) throw new Error('Job not found or terminal'); break;
      case 'halt': ledger.setHalted(true); break;
      case 'resume': ledger.setHalted(false); break;
      default: throw new Error('Commands: daemon, submit, status, list, events, cancel, halt, resume, mcp-server, mcp-servers, mcp-tools, mcp-call, remote-init, remote-status, remote-approve, remote-revoke, models, engines, bridge-login');
    }
  } finally { ledger.close(); }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
