export type JobKind = 'verify_file' | 'copy_file' | 'agent_task' | 'browser_task' | 'command_task' | 'code_task' | 'computer_task' | 'git_task' | 'bridge_task';
export type JobOrigin = 'local' | 'remote';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface JobInput {
  kind: JobKind;
  source: string;
  destination?: string;
  expectedSha256?: string;
  /** `codex` and `claude` are built in and read-only; any other name refers to an entry in `engines`. */
  engine?: string;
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

/** Where the permission surface of a loaded configuration comes from (src/permissions.ts). */
export interface PermissionsInfo {
  source: 'config' | 'approved' | 'lockdown';
  digest?: string;
  approvedAt?: string;
  error?: string;
  lockdown?: boolean;
}

export interface Config {
  stateDir: string;
  /** Set by loadConfig: 'approved' when owner-approved permissions are in force, 'config' when none exists, or 'lockdown' when an existing policy failed verification. */
  permissions?: PermissionsInfo;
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
  /** PowerShell for sessions (`shell_run`). Off unless enabled; risky scripts wait for the owner's approval on the PC (see src/shell.ts). */
  shell?: { enabled: boolean; timeoutMs: number; approvalMode?: 'ask' | 'smart' | 'project' };
  /** Developer Mode (src/developer-mode.ts): present means the owner may switch it on, for scripts in `workspaces` (default: the write roots). */
  developerMode?: { workspaces?: string[]; maxHours?: number };
  /** Named programs that command tasks and the coding harness may run. Nothing outside this map is executable. */
  commands?: Record<string, CommandSpec>;
  /** OpenAI-compatible chat endpoint for the native coding harness; local or cloud. */
  model?: ModelConfig;
  /** Ordered list of model endpoints. The first reachable one is used; the next is tried when a request fails. */
  models?: ModelConfig[];
  /** External agent programs (OpenCode, Goose, OpenHands, ...) run as engines for `agent_task`. */
  engines?: Record<string, EngineSpec>;
  /** Fixed loopback port of a long-lived guard proxy for hosted browser servers such as Playwright MCP. */
  guardProxyPort?: number;
  /** Order in which `engine: "auto"` tries engines. Unlisted engines are not used by auto. */
  engineOrder?: string[];
  /** Desktop control. Off unless enabled, and limited to the listed process names (for example `notepad.exe`). */
  /**
   * screenCapture also allows pictures of whole displays and screen regions, which can show any application; manage allows launching the
   * permitted applications, asking them to close, and moving, sizing, focusing, minimising and maximising their windows. Both are off unless set.
   * launchPaths names the executable of a permitted application that is not registered in App Paths or the Windows folders.
   */
  computerUse?: {
    enabled: boolean; allowedApps: string[]; screenCapture?: boolean; manage?: boolean; launchPaths?: Record<string, string>;
    /** Tier per permitted application on the PC; without an entry an application has interact, or manage when manage is set. */
    apps?: Record<string, DesktopTier>;
    /** Applications that can never be permitted, added to the built-in list of credential stores and prompts; their windows are blacked out of pictures. */
    deniedApps?: string[];
    /** Operations that need the owner's approval when a remote client asks for them (default: launch and close). */
    approve?: ('launch' | 'close' | 'window' | 'act')[];
    /** Allow the desktop host to run elevated (as Administrator). Off: an elevated host refuses to start. */
    allowElevated?: boolean;
  };
  /** Extra files or folders that no job, session or hosted tool may read or write, on top of the state directory and this config file. */
  protectedPaths?: string[];
  /** Absolute path of git.exe for the Git tools and `git_task`. Without it Git tools are unavailable. */
  gitExecutable?: string;
  /** Cross-chat navigator and context bridge. Off unless enabled. */
  bridge?: BridgeConfig;
  /** Skills Manager (SKILL.md folders). Off when absent; PC connections only. */
  skills?: SkillsConfig;
}

export interface SkillsConfig {
  /** Folders whose subfolders hold skills. Only writable roots can be edited or imported into. */
  roots: { path: string; writable: boolean; label: string }[];
  /** Where skills_import puts new skills; one of the writable roots. */
  importDir?: string;
}

export interface BridgeConfig {
  enabled: boolean;
  /** Official channel: resumable Claude Code CLI sessions through `agentExecutables.claude`. */
  claudeCode: boolean;
  /** Authorized-browser channel for ordinary chat sites. Needs a profile the owner signed in to once (`bridge-login`). */
  web: { platforms: Array<'chatgpt' | 'claude'>; headless: boolean; minActionDelayMs: number; responseTimeoutMs: number };
}

export interface EngineSpec {
  executable: string;
  fixedArgs: string[];
  /** How the task text reaches the program: appended as the last argument, or written to standard input. */
  promptVia: 'arg' | 'stdin';
  /** A write engine may change files in its workspace. It needs a workspace inside a write root and is never offered remotely. */
  write: boolean;
  /** Extra non-secret environment values, for example a permission profile for the engine. */
  env: Record<string, string>;
  timeoutMs: number;
  /**
   * A policy file the engine reads from its workspace (for OpenCode: `opencode.json` with deny rules for its shell).
   * It is written before the run and removed after. If the workspace already holds a different file of that name the run is refused.
   */
  containment?: { file: string; content: string };
}

export interface CommandSpec {
  /** Absolute path to an executable file. Batch files and script hosts are rejected unless `shell` is true. */
  executable: string;
  /** Arguments always placed first; callers may only append. */
  fixedArgs: string[];
  /** Whether callers may append their own arguments. */
  allowExtraArgs: boolean;
  /** Marks a command interpreter (PowerShell, cmd, bash). Refused for the coding harness and for remote tasks. */
  shell: boolean;
  timeoutMs: number;
}

export interface ModelConfig {
  /** Short label used in logs, discovery output and per-task selection. */
  name: string;
  baseUrl: string;
  model: string;
  /** Name of the environment variable that holds the API key. The key itself never goes in the config. */
  apiKeyEnv?: string;
  maxSteps: number;
  contextChars: number;
}

export interface RemoteConfig {
  relayUrl: string;
  /** Set by the installer: lets this copy register itself as a device on the shared relay (see src/enroll.ts). Absent for the owner's own relay. */
  enrollKey?: string;
  readRoots: string[];
  writeRoots: string[];
  allowedKinds: JobKind[];
  /** Interactive tools offered through the relay, always inside the remote roots. Every switch is off unless the owner sets it. */
  interactive: RemoteInteractive;
}

/** Desktop permission tiers, lowest first; a tier never implies the one above it. */
export type DesktopTier = 'observe' | 'interact' | 'manage';

export interface RemoteInteractive {
  /** Step-by-step file tools, patching, checkpoints, rollback and verification. */
  sessions: boolean;
  /** Names from `commands` that remote sessions may run (never a command interpreter). */
  commands: string[];
  git: boolean;
  memory: boolean;
  /** Interactive public-web browsing through the guarded browser. */
  browser: boolean;
  /** Interactive desktop control on permitted applications. */
  computer: boolean;
  /** Tier per application for a remote client, never above the PC's; an application not named here is observe only. */
  desktop?: Record<string, DesktopTier>;
  /** Cross-chat navigator and context bridge. */
  bridge: boolean;
  /** PowerShell in a session, behind the owner's approval for risky scripts (needs the top-level `shell.enabled` too). */
  shell?: boolean;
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
