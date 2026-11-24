export type JobKind = 'verify_file' | 'copy_file' | 'agent_task' | 'browser_task';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface JobInput {
  kind: JobKind;
  source: string;
  destination?: string;
  expectedSha256?: string;
  engine?: 'codex' | 'claude';
  prompt?: string;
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
