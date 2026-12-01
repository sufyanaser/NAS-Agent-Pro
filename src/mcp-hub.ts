import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { McpServerConfig } from './types.js';
import { buildInfo } from './build-info.js';
import type { ExecutionPolicy } from './policy.js';
import { guardArguments, redactResult } from './hub-guard.js';

export interface McpHubOptions {
  /** When set, every path in a tool call is checked against this policy first and listings are stripped of credential files. */
  policy?: ExecutionPolicy;
}

export interface HubServerState { name: string; transport: 'stdio' | 'http'; allowedTools: string[]; connected: boolean; lastError?: string }

/**
 * MCP host: owns the connections to every configured downstream server, keeps them open between calls,
 * reconnects after a failure, and lets callers reach only the tools the owner listed.
 */
export class McpHub {
  private readonly servers: Map<string, McpServerConfig>;
  private readonly clients = new Map<string, Promise<Client>>();
  private readonly errors = new Map<string, string>();
  private readonly activeCalls = new Map<AbortController, string>();

  private readonly policy?: ExecutionPolicy;

  constructor(configs: McpServerConfig[], options: McpHubOptions = {}) {
    this.servers = new Map(configs.map((config) => [config.name, config]));
    this.policy = options.policy;
  }

  names(): string[] { return [...this.servers.keys()]; }

  describe(): HubServerState[] {
    return [...this.servers.values()].map((config) => ({ name: config.name, transport: config.transport, allowedTools: [...config.allowedTools],
      connected: this.clients.has(config.name) && !this.errors.has(config.name), lastError: this.errors.get(config.name) }));
  }

  private open(name: string): Promise<Client> {
    const config = this.servers.get(name);
    if (!config) throw new Error('Unknown MCP server');
    let pending = this.clients.get(name);
    if (!pending) {
      pending = (async () => {
        const client = new Client({ name: 'nas-agent-hub', version: buildInfo().version });
        let transport: StdioClientTransport | StreamableHTTPClientTransport;
        if (config.transport === 'stdio') {
          const env: Record<string, string> = {};
          for (const key of config.envAllowlist) if (process.env[key] !== undefined) env[key] = process.env[key]!;
          transport = new StdioClientTransport({ command: config.command, args: config.args, env });
        } else {
          transport = new StreamableHTTPClientTransport(new URL(config.url));
        }
        try {
          await client.connect(transport);
        } catch (error) {
          await client.close().catch(() => undefined);
          await transport.close().catch(() => undefined);
          throw error;
        }
        client.onclose = () => {
          if (this.clients.get(name) === pending) this.clients.delete(name);
        };
        this.errors.delete(name);
        return client;
      })();
      this.clients.set(name, pending);
      pending.catch((error: unknown) => {
        this.errors.set(name, error instanceof Error ? error.message : String(error));
        if (this.clients.get(name) === pending) this.clients.delete(name);
      });
    }
    return pending;
  }

  private async drop(name: string, expected?: Promise<Client>): Promise<void> {
    const pending = this.clients.get(name);
    if (!pending || (expected && pending !== expected)) return;
    this.clients.delete(name);
    await pending.then((client) => client.close()).catch(() => undefined);
  }

  /** One reconnect on failure: a downstream server that was restarted is picked up without restarting the hub. */
  private async use<T>(name: string, action: (client: Client) => Promise<T>, signal?: AbortSignal, retry = true): Promise<T> {
    signal?.throwIfAborted();
    const invoke = async (pending: Promise<Client>): Promise<T> => {
      const client = await pending;
      signal?.throwIfAborted();
      return action(client);
    };
    const first = this.open(name);
    try { return await invoke(first); }
    catch (error) {
      signal?.throwIfAborted(); // Never reconnect or retry an interrupted tool call.
      if (error instanceof Error && /not permitted|not advertised|Unknown MCP server/.test(error.message)) throw error;
      await this.drop(name, first);
      signal?.throwIfAborted();
      if (!retry) throw error;
      return invoke(this.open(name));
    }
  }

  async listTools(name: string): Promise<unknown[]> {
    const config = this.servers.get(name);
    if (!config) throw new Error('Unknown MCP server');
    return this.use(name, async (client) => {
      const { tools } = await client.listTools(undefined, { timeout: 10_000 });
      return tools.filter((tool) => config.allowedTools.includes(tool.name));
    });
  }

  /** The names of every tool the server advertises, permitted or not, for the health check (`src/hub-health.ts`). Calls still reach only the permitted ones. */
  async advertisedTools(name: string): Promise<string[]> {
    if (!this.servers.has(name)) throw new Error('Unknown MCP server');
    return this.use(name, async (client) => (await client.listTools(undefined, { timeout: 10_000 })).tools.map((tool) => tool.name));
  }

  async callTool(name: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
    const config = this.servers.get(name);
    if (!config || !config.allowedTools.includes(tool)) throw new Error('MCP tool is not permitted');
    // One path guard for every hosted server: refused before the call reaches it, whatever its own rules say.
    if (this.policy) guardArguments(this.policy, tool, args);
    const controller = new AbortController();
    const signal = controller.signal;
    this.activeCalls.set(controller, tool);
    try {
      const result = await this.use(name, async (client) => {
        const { tools } = await client.listTools(undefined, { timeout: 10_000, signal });
        signal.throwIfAborted();
        if (!tools.some((entry) => entry.name === tool)) throw new Error('MCP tool is not advertised');
        return client.callTool({ name: tool, arguments: args }, { timeout: 60_000, signal });
      }, signal, false);
      signal.throwIfAborted();
      return this.policy ? redactResult(tool, result) : result;
    } finally {
      this.activeCalls.delete(controller);
    }
  }

  /** Cancels local requests; an external server may already have performed the action. */
  cancelActive(): void {
    for (const [controller, tool] of this.activeCalls) {
      if (tool !== 'browser_close') controller.abort(new Error('Execution is stopped by the emergency stop'));
    }
  }

  async close(): Promise<void> { await Promise.all(this.names().map((name) => this.drop(name))); }
}
