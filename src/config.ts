import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { Config, JobKind, McpServerConfig, RemoteConfig } from './types.js';

export function loadConfig(path: string): Config {
  const configPath = resolve(path);
  const raw: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
  if (!raw || typeof raw !== 'object') throw new Error('Invalid configuration');
  const value = raw as Record<string, unknown>;
  const roots = (key: string): string[] => {
    const list = value[key];
    if (!Array.isArray(list) || !list.every((item) => typeof item === 'string' && isAbsolute(item))) {
      throw new Error(`${key} must contain absolute paths`);
    }
    return list.map((item) => resolve(item));
  };
  if (typeof value.stateDir !== 'string' || !isAbsolute(value.stateDir)) {
    throw new Error('stateDir must be an absolute path');
  }
  const pollMs = value.pollMs === undefined ? 250 : value.pollMs;
  if (typeof pollMs !== 'number' || !Number.isInteger(pollMs) || pollMs < 50 || pollMs > 60_000) {
    throw new Error('pollMs must be an integer from 50 to 60000');
  }
  const stateDir = resolve(value.stateDir);
  const readRoots = roots('readRoots');
  const writeRoots = roots('writeRoots');
  if (readRoots.length === 0) throw new Error('At least one read root is required');
  const rawServers = value.mcpServers ?? [];
  if (!Array.isArray(rawServers)) throw new Error('mcpServers must be an array');
  const mcpServers: McpServerConfig[] = rawServers.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid MCP server');
    const item = entry as Record<string, unknown>;
    if (typeof item.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.name)) throw new Error('Invalid MCP server name');
    if (!Array.isArray(item.allowedTools) || !item.allowedTools.every((tool) => typeof tool === 'string' && tool.length > 0)) {
      throw new Error('MCP allowedTools must be an array of names');
    }
    if (item.transport === 'stdio') {
      if (typeof item.command !== 'string' || !isAbsolute(item.command)) throw new Error('MCP command must be absolute');
      if (!Array.isArray(item.args) || !item.args.every((arg) => typeof arg === 'string')) throw new Error('Invalid MCP args');
      const envAllowlist = item.envAllowlist ?? [];
      if (!Array.isArray(envAllowlist) || !envAllowlist.every((name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) {
        throw new Error('Invalid MCP environment allowlist');
      }
      return { name: item.name, transport: 'stdio', command: resolve(item.command), args: item.args, allowedTools: item.allowedTools, envAllowlist };
    }
    if (item.transport === 'http') {
      if (typeof item.url !== 'string') throw new Error('Invalid MCP URL');
      const url = new URL(item.url);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
        throw new Error('MCP HTTP must use HTTPS or loopback');
      }
      if (url.username || url.password) throw new Error('Credentials in MCP URL are forbidden');
      return { name: item.name, transport: 'http', url: url.href, allowedTools: item.allowedTools };
    }
    throw new Error('Unsupported MCP transport');
  });
  if (new Set(mcpServers.map((server) => server.name)).size !== mcpServers.length) throw new Error('Duplicate MCP server name');
  let agentExecutables: Config['agentExecutables'];
  if (value.agentExecutables !== undefined) {
    if (!value.agentExecutables || typeof value.agentExecutables !== 'object') throw new Error('Invalid agentExecutables');
    const executables = value.agentExecutables as Record<string, unknown>;
    if (typeof executables.codex !== 'string' || !isAbsolute(executables.codex) ||
        typeof executables.claude !== 'string' || !isAbsolute(executables.claude)) {
      throw new Error('Agent executables must be absolute paths');
    }
    agentExecutables = { codex: resolve(executables.codex), claude: resolve(executables.claude) };
  }
  const mcpHttpPort = value.mcpHttpPort;
  if (mcpHttpPort !== undefined && (!Number.isInteger(mcpHttpPort) || (mcpHttpPort as number) < 1024 || (mcpHttpPort as number) > 65535)) {
    throw new Error('mcpHttpPort must be an integer from 1024 to 65535');
  }
  const browserExecutable = value.browserExecutable;
  if (browserExecutable !== undefined && (typeof browserExecutable !== 'string' || !isAbsolute(browserExecutable))) {
    throw new Error('browserExecutable must be an absolute path');
  }
  const maxAttempts = value.maxAttempts === undefined ? 5 : value.maxAttempts;
  if (typeof maxAttempts !== 'number' || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
    throw new Error('maxAttempts must be an integer from 1 to 20');
  }
  const browserAllowPrivateNetwork = value.browserAllowPrivateNetwork ?? false;
  if (typeof browserAllowPrivateNetwork !== 'boolean') throw new Error('browserAllowPrivateNetwork must be true or false');
  const browserAllowedHosts = value.browserAllowedHosts ?? [];
  if (!Array.isArray(browserAllowedHosts) || !browserAllowedHosts.every((host) => typeof host === 'string' && /^[a-z0-9.-]{1,253}$/i.test(host))) {
    throw new Error('browserAllowedHosts must be an array of host names');
  }
  let remote: RemoteConfig | undefined;
  if (value.remote !== undefined) {
    if (!value.remote || typeof value.remote !== 'object') throw new Error('Invalid remote configuration');
    const item = value.remote as Record<string, unknown>;
    if (typeof item.relayUrl !== 'string') throw new Error('remote.relayUrl is required');
    const relay = new URL(item.relayUrl);
    if (relay.protocol !== 'https:' || relay.username || relay.password || relay.pathname !== '/' || relay.search) {
      throw new Error('remote.relayUrl must be a bare HTTPS origin');
    }
    const remoteRoots = (key: string): string[] => {
      const list = item[key] ?? [];
      if (!Array.isArray(list) || !list.every((entry) => typeof entry === 'string' && isAbsolute(entry))) {
        throw new Error(`remote.${key} must contain absolute paths`);
      }
      return list.map((entry) => resolve(entry as string));
    };
    const kinds = item.allowedKinds ?? ['verify_file', 'copy_file', 'browser_task', 'agent_task'];
    if (!Array.isArray(kinds) || !kinds.every((kind) => ['verify_file', 'copy_file', 'browser_task', 'agent_task'].includes(kind as string))) {
      throw new Error('remote.allowedKinds contains an unsupported kind');
    }
    remote = { relayUrl: relay.origin, readRoots: remoteRoots('readRoots'), writeRoots: remoteRoots('writeRoots'), allowedKinds: kinds as JobKind[] };
  }
  return { stateDir, readRoots, writeRoots, pollMs, mcpServers, configPath, agentExecutables,
    mcpHttpPort: mcpHttpPort as number | undefined, browserExecutable: browserExecutable ? resolve(browserExecutable) : undefined,
    browserAllowPrivateNetwork, browserAllowedHosts: (browserAllowedHosts as string[]).map((host) => host.toLowerCase()), maxAttempts, remote };
}
