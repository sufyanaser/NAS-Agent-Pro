import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { McpServerConfig } from './types.js';

export class McpHub {
  private readonly servers: Map<string, McpServerConfig>;

  constructor(configs: McpServerConfig[]) {
    this.servers = new Map(configs.map((config) => [config.name, config]));
  }

  names(): string[] { return [...this.servers.keys()]; }

  private async connect(name: string): Promise<Client> {
    const config = this.servers.get(name);
    if (!config) throw new Error('Unknown MCP server');
    const client = new Client({ name: 'nas-agent-hub', version: '0.2.0' });
    if (config.transport === 'stdio') {
      const env: Record<string, string> = {};
      for (const key of config.envAllowlist) {
        if (process.env[key] !== undefined) env[key] = process.env[key]!;
      }
      await client.connect(new StdioClientTransport({ command: config.command, args: config.args, env }));
    } else {
      await client.connect(new StreamableHTTPClientTransport(new URL(config.url)));
    }
    return client;
  }

  async listTools(name: string): Promise<unknown[]> {
    const config = this.servers.get(name);
    if (!config) throw new Error('Unknown MCP server');
    const client = await this.connect(name);
    try {
      const { tools } = await client.listTools(undefined, { timeout: 10_000 });
      return tools.filter((tool) => config.allowedTools.includes(tool.name));
    } finally { await client.close(); }
  }

  async callTool(name: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const config = this.servers.get(name);
    if (!config || !config.allowedTools.includes(tool)) throw new Error('MCP tool is not permitted');
    const client = await this.connect(name);
    try {
      const { tools } = await client.listTools(undefined, { timeout: 10_000 });
      if (!tools.some((entry) => entry.name === tool)) throw new Error('MCP tool is not advertised');
      return await client.callTool({ name: tool, arguments: args }, { timeout: 30_000 });
    } finally { await client.close(); }
  }
}
