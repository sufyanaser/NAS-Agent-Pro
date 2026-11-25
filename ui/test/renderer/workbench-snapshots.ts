// Real answers captured read-only from this PC on 2026-11-25 (daemon of branch feature/universal-desktop-control, version 0.3.0).
// Host telemetry is shortened to the fields the window reads; nothing else was changed.

/** `desktop_status` on the local connection. */
export const REAL_DESKTOP_STATUS = {
  host: { running: true, pid: 34564, elevated: false, starts: 1, restarts: 0, lastStartupMs: 731, actions: { capture: { count: 2, errors: 0, lastMs: 17, p50Ms: 51, p95Ms: 51, maxMs: 51 } } },
  imageBudget: 600000,
  stop: { stopped: false },
  tiers: { 'notepad.exe': 'manage', 'figma.exe': 'manage', 'photoshop.exe': 'manage' },
  pendingApprovals: [],
};

/** Standard output of the wizard's fixed Get-ScheduledTask script (electron/setup-probes.ts), unchanged. */
export const REAL_TASK_OUTPUT = '{"found":true,"name":"NASAgentPro-Daemon","state":"Running","enabled":true,"runLevel":"Limited","multipleInstances":"IgnoreNew","triggers":[{"kind":"MSFT_TaskLogonTrigger","enabled":true,"interval":""},{"kind":"MSFT_TaskTimeTrigger","enabled":true,"interval":"PT5M"}],"lastRunTime":"2026-11-25T00:58:50.0000000Z","lastTaskResult":2147946720,"nextRunTime":"2026-11-25T01:03:49.0000000Z"}';

/** `hub_list_servers` (names, transports and counts as configured here; tool names shortened). */
export const REAL_HUB_SERVERS = [
  { name: 'dc', transport: 'stdio', allowedTools: ['list_directory', 'read_file'], connected: false },
  { name: 'playwright', transport: 'stdio', allowedTools: ['browser_navigate'], connected: false },
];

/** `get_capabilities`, with the owner's folder roots replaced by neutral ones. */
export const REAL_CAPABILITIES = {
  name: 'nas-agent', version: '0.3.0', connection: 'local', readRoots: ['G:\\work'], writeRoots: ['G:\\work'], computerUse: ['notepad.exe', 'figma.exe', 'photoshop.exe'],
  commands: ['npm-typecheck', 'npm-test', 'npm-lint'], hubServers: ['dc', 'playwright'],
  interactive: { sessions: true, memory: true, git: true, commands: ['npm-typecheck', 'npm-test', 'npm-lint'], features: ['browser', 'computer', 'bridge'] },
  halted: false, tasks: { cancelled: 46, failed: 76, succeeded: 269 },
};

/** `remote-status` through the daemon's command line (origin replaced). */
export const REAL_REMOTE_STATUS = '{"deviceConnected":true,"grants":1,"origin":"https://relay.example"}';
