import { resolve } from 'node:path';
import { loadConfig } from './config.js';
import { Daemon } from './daemon.js';
import { Ledger } from './ledger.js';
import type { JobInput } from './types.js';
import { runNasMcpServer } from './mcp-server.js';
import { McpHub } from './mcp-hub.js';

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
  if (command === 'daemon') { await new Daemon(config).run(); return; }
  if (command === 'mcp-server') { await runNasMcpServer(config); return; }
  if (command === 'mcp-servers') { console.log(JSON.stringify(config.mcpServers.map((server) => server.name))); return; }
  if (command === 'mcp-tools' || command === 'mcp-call') {
    const hub = new McpHub(config.mcpServers);
    if (!rest[0]) throw new Error('MCP server name required');
    if (command === 'mcp-tools') console.log(JSON.stringify(await hub.listTools(rest[0])));
    else {
      if (!rest[1]) throw new Error('MCP tool name required');
      const callArgs = rest[2] ? JSON.parse(rest[2]) as Record<string, unknown> : {};
      console.log(JSON.stringify(await hub.callTool(rest[0], rest[1], callArgs)));
    }
    return;
  }
  const ledger = new Ledger(config.stateDir);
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
      default: throw new Error('Commands: daemon, submit, status, list, events, cancel, halt, resume, mcp-server, mcp-servers, mcp-tools, mcp-call');
    }
  } finally { ledger.close(); }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
