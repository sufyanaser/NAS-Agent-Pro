export type JobKind = 'verify_file' | 'copy_file' | 'agent_task' | 'browser_task';
export type JobOrigin = 'local' | 'remote';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface JobInput {
  kind: JobKind;
  source: string;
  destination?: string;
  expectedSha256?: string;
  engine?: 'codex' | 'claude';
  prompt?: string;
  origin?: JobOrigin;
}

export interface Job extends JobInput {
  id: string;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
  result: string | null;
  error: string | null;
  cancelRequested: boolean;
  attempts: number;
}

export interface Config {
  stateDir: string;
  readRoots: string[];
  writeRoots: string[];
  pollMs: number;
  mcpServers: McpServerConfig[];
  configPath?: string;
  agentExecutables?: { codex: string; claude: string };
  mcpHttpPort?: number;
  browserExecutable?: string;
  /** Local-origin browser tasks may reach loopback, LAN and other non-public addresses. Never applies to remote tasks. */
  browserAllowPrivateNetwork?: boolean;
  /** Host names exempt from the private-network block for local-origin browser tasks. */
  browserAllowedHosts?: string[];
  /** Times a job may be started before an interruption marks it failed. Default 5. */
  maxAttempts?: number;
  remote?: RemoteConfig;
}

export interface RemoteConfig {
  relayUrl: string;
  readRoots: string[];
  writeRoots: string[];
  allowedKinds: JobKind[];
}

export type McpServerConfig = {
  name: string;
  transport: 'stdio';
  command: string;
  args: string[];
  allowedTools: string[];
  envAllowlist: string[];
} | {
  name: string;
  transport: 'http';
  url: string;
  allowedTools: string[];
};
