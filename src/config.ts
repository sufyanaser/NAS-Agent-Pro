import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { CommandSpec, Config, DesktopTier, EngineSpec, JobKind, McpServerConfig, ModelConfig, RemoteConfig } from './types.js';
import { BUILT_IN_DENIED, TIERS } from './desktop-guard.js';
import { parseSkillsConfig } from './skills-config.js';
import { applyApproved } from './permissions.js';

/** A map of process names to desktop tiers (observe, interact, manage). */
function parseTiers(raw: unknown, key: string): Record<string, DesktopTier> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${key} must map process names to observe, interact or manage`);
  const out: Record<string, DesktopTier> = {};
  for (const [app, tier] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-z0-9][a-z0-9 ._-]{0,59}\.exe$/i.test(app) || !TIERS.includes(tier as DesktopTier)) throw new Error(`${key}.${app} must be observe, interact or manage`);
    out[app.toLowerCase()] = tier as DesktopTier;
  }
  return out;
}

/**
 * config.json, with the owner-approved permission policy (src/permissions.ts) merged over its permission surface when one exists and is
 * intact. config.json itself is never edited. `config.permissions` reports which of the two is in force and why.
 */
export function loadConfig(path: string): Config {
  const configPath = resolve(path);
  const base: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
  if (!base || typeof base !== 'object') throw new Error('Invalid configuration');
  const applied = applyApproved(base, configPath);
  return { ...parseConfig(applied.raw, configPath, { allowEmptyRoots: applied.info.lockdown === true }), permissions: applied.info };
}

/** Validates a raw configuration object. Exported so the permission policy is checked by the very parser that will load it. */
export function parseConfig(raw: unknown, configPath: string, options: { allowEmptyRoots?: boolean } = {}): Config {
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
  if (readRoots.length === 0 && !options.allowEmptyRoots) throw new Error('At least one read root is required');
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
    if (!Array.isArray(kinds) || !kinds.every((kind) => ['verify_file', 'copy_file', 'browser_task', 'agent_task', 'code_task', 'git_task', 'bridge_task'].includes(kind as string))) {
      throw new Error('remote.allowedKinds contains an unsupported kind');
    }
    const interactiveRaw = (item.interactive ?? {}) as Record<string, unknown>;
    if (!interactiveRaw || typeof interactiveRaw !== 'object' || Array.isArray(interactiveRaw)) throw new Error('remote.interactive must be an object');
    const flag = (key: string): boolean => {
      const raw = interactiveRaw[key];
      if (raw !== undefined && typeof raw !== 'boolean') throw new Error(`remote.interactive.${key} must be true or false`);
      return raw === true;
    };
    const remoteCommands = interactiveRaw.commands ?? [];
    if (!Array.isArray(remoteCommands) || !remoteCommands.every((name) => typeof name === 'string' && /^[a-z0-9_-]{1,40}$/.test(name))) {
      throw new Error('remote.interactive.commands must list command names');
    }
    if (item.enrollKey !== undefined && !(typeof item.enrollKey === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(item.enrollKey))) {
      throw new Error('remote.enrollKey must be 8 to 128 letters, digits, - or _');
    }
    remote = { relayUrl: relay.origin, ...(typeof item.enrollKey === 'string' ? { enrollKey: item.enrollKey } : {}), readRoots: remoteRoots('readRoots'), writeRoots: remoteRoots('writeRoots'), allowedKinds: kinds as JobKind[],
      interactive: { sessions: flag('sessions'), commands: remoteCommands as string[], git: flag('git'), memory: flag('memory'),
        browser: flag('browser'), computer: flag('computer'), bridge: flag('bridge'), ...(flag('shell') ? { shell: true } : {}), ...(interactiveRaw.desktop !== undefined ? { desktop: parseTiers(interactiveRaw.desktop, 'remote.interactive.desktop') } : {}) } };
  }
  const commands: Record<string, CommandSpec> = {};
  if (value.commands !== undefined) {
    if (!value.commands || typeof value.commands !== 'object' || Array.isArray(value.commands)) throw new Error('commands must be an object');
    for (const [name, entry] of Object.entries(value.commands as Record<string, unknown>)) {
      if (!/^[a-z0-9_-]{1,40}$/.test(name)) throw new Error('Invalid command name');
      if (!entry || typeof entry !== 'object') throw new Error(`Invalid command ${name}`);
      const item = entry as Record<string, unknown>;
      if (typeof item.executable !== 'string' || !isAbsolute(item.executable)) throw new Error(`Command ${name} needs an absolute executable path`);
      const fixedArgs = item.fixedArgs ?? [];
      if (!Array.isArray(fixedArgs) || !fixedArgs.every((arg) => typeof arg === 'string')) throw new Error(`Command ${name} has invalid fixedArgs`);
      const shell = item.shell === true;
      const executable = resolve(item.executable);
      const interpreter = /\\(cmd|powershell|pwsh|wscript|cscript|mshta|bash|sh|wsl)(\.exe)?$/i.test(executable) || /\.(cmd|bat|ps1|vbs|js)$/i.test(executable);
      if (interpreter && !shell) throw new Error(`Command ${name} is a command interpreter or script; set "shell": true to accept that`);
      const timeoutMs = item.timeoutMs === undefined ? 600_000 : item.timeoutMs;
      if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 3_600_000) throw new Error(`Command ${name} has an invalid timeoutMs`);
      commands[name] = { executable, fixedArgs: fixedArgs as string[], allowExtraArgs: item.allowExtraArgs === true, shell, timeoutMs };
    }
  }
  const parseModel = (raw: unknown, fallbackName: string): ModelConfig => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid model configuration');
    const item = raw as Record<string, unknown>;
    if (typeof item.baseUrl !== 'string' || typeof item.model !== 'string' || !item.model) throw new Error('model.baseUrl and model.model are required');
    const base = new URL(item.baseUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if (base.username || base.password || (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback))) {
      throw new Error('model.baseUrl must be HTTPS, or HTTP on loopback, without credentials');
    }
    if (item.apiKeyEnv !== undefined && (typeof item.apiKeyEnv !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(item.apiKeyEnv))) throw new Error('model.apiKeyEnv must name an environment variable');
    const name = item.name === undefined ? fallbackName : item.name;
    if (typeof name !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(name)) throw new Error('model.name must be a short lowercase label');
    const maxSteps = item.maxSteps === undefined ? 40 : item.maxSteps;
    const contextChars = item.contextChars === undefined ? 120_000 : item.contextChars;
    if (typeof maxSteps !== 'number' || !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 200) throw new Error('model.maxSteps must be 1 to 200');
    if (typeof contextChars !== 'number' || !Number.isInteger(contextChars) || contextChars < 8_000) throw new Error('model.contextChars must be at least 8000');
    return { name, baseUrl: base.href.replace(/\/$/, ''), model: item.model, apiKeyEnv: item.apiKeyEnv as string | undefined, maxSteps, contextChars };
  };
  const model = value.model === undefined ? undefined : parseModel(value.model, 'default');
  if (value.models !== undefined && !Array.isArray(value.models)) throw new Error('models must be an array');
  const models = [...(model ? [model] : []), ...((value.models as unknown[] | undefined) ?? []).map((entry, index) => parseModel(entry, `model-${index + 1}`))];
  if (new Set(models.map((entry) => entry.name)).size !== models.length) throw new Error('Duplicate model name');
  const engines: Record<string, EngineSpec> = {};
  if (value.engines !== undefined) {
    if (!value.engines || typeof value.engines !== 'object' || Array.isArray(value.engines)) throw new Error('engines must be an object');
    for (const [name, entry] of Object.entries(value.engines as Record<string, unknown>)) {
      if (!/^[a-z0-9_-]{1,40}$/.test(name) || name === 'codex' || name === 'claude') throw new Error(`Invalid engine name ${name}`);
      if (!entry || typeof entry !== 'object') throw new Error(`Invalid engine ${name}`);
      const item = entry as Record<string, unknown>;
      if (typeof item.executable !== 'string' || !isAbsolute(item.executable)) throw new Error(`Engine ${name} needs an absolute executable path`);
      const fixedArgs = item.fixedArgs ?? [];
      if (!Array.isArray(fixedArgs) || !fixedArgs.every((arg) => typeof arg === 'string')) throw new Error(`Engine ${name} has invalid fixedArgs`);
      const env = item.env ?? {};
      if (!env || typeof env !== 'object' || !Object.entries(env as Record<string, unknown>).every(([key, val]) => /^[A-Z_][A-Z0-9_]*$/.test(key) && typeof val === 'string')) throw new Error(`Engine ${name} has invalid env`);
      if (Object.keys(env as object).some((key) => /KEY|TOKEN|SECRET|PASSWORD/.test(key))) throw new Error(`Engine ${name}: secrets do not belong in the config`);
      const timeoutMs = item.timeoutMs === undefined ? 1_800_000 : item.timeoutMs;
      if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 7_200_000) throw new Error(`Engine ${name} has an invalid timeoutMs`);
      let containment: EngineSpec['containment'];
      if (item.containment !== undefined) {
        const rule = item.containment as Record<string, unknown>;
        if (!rule || typeof rule.file !== 'string' || !/^[A-Za-z0-9._-]{1,60}$/.test(rule.file) || rule.content === undefined) throw new Error(`Engine ${name} has an invalid containment entry`);
        containment = { file: rule.file, content: typeof rule.content === 'string' ? rule.content : JSON.stringify(rule.content, null, 2) };
      }
      if (item.write === true && !containment && item.acceptUncontained !== true) {
        throw new Error(`Engine ${name} can write files but has no containment policy; add "containment" or set "acceptUncontained": true`);
      }
      engines[name] = { executable: resolve(item.executable), fixedArgs: fixedArgs as string[], promptVia: item.promptVia === 'stdin' ? 'stdin' : 'arg',
        write: item.write === true, env: env as Record<string, string>, timeoutMs, containment };
    }
  }
  const engineOrder = value.engineOrder ?? [];
  if (!Array.isArray(engineOrder) || !engineOrder.every((name) => typeof name === 'string' && (name === 'codex' || name === 'claude' || engines[name] !== undefined))) {
    throw new Error('engineOrder must list configured engine names');
  }
  let computerUse: Config['computerUse'];
  if (value.computerUse !== undefined) {
    const item = value.computerUse as Record<string, unknown>;
    const apps = item?.allowedApps ?? [];
    if (!item || typeof item !== 'object' || !Array.isArray(apps) || !apps.every((app) => typeof app === 'string' && /^[a-z0-9][a-z0-9 ._-]{0,59}\.exe$/i.test(app))) {
      throw new Error('computerUse.allowedApps must list process names such as notepad.exe');
    }
    if (item.screenCapture !== undefined && typeof item.screenCapture !== 'boolean') throw new Error('computerUse.screenCapture must be true or false');
    if (item.manage !== undefined && typeof item.manage !== 'boolean') throw new Error('computerUse.manage must be true or false');
    const allowed = (apps as string[]).map((app) => app.toLowerCase());
    let launchPaths: Record<string, string> | undefined;
    if (item.launchPaths !== undefined) {
      const raw = item.launchPaths as Record<string, unknown>;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('computerUse.launchPaths must map permitted process names to executable paths');
      launchPaths = {};
      for (const [app, path] of Object.entries(raw)) {
        // Only a permitted application can be given a path, and only an absolute path to an .exe whose file name is that application.
        if (!allowed.includes(app.toLowerCase()) || typeof path !== 'string' || !isAbsolute(path) || !path.toLowerCase().endsWith(`\\${app.toLowerCase()}`)) {
          throw new Error(`computerUse.launchPaths.${app} must be the absolute path of ${app}, and ${app} must be in allowedApps`);
        }
        launchPaths[app.toLowerCase()] = path;
      }
    }
    const processName = /^[a-z0-9][a-z0-9 ._-]{0,59}\.exe$/i;
    const denied = item.deniedApps ?? [];
    if (!Array.isArray(denied) || !denied.every((app) => typeof app === 'string' && processName.test(app))) throw new Error('computerUse.deniedApps must list process names');
    const deniedAll = [...BUILT_IN_DENIED, ...(denied as string[]).map((app) => app.toLowerCase())];
    const clash = allowed.find((app) => deniedAll.includes(app));
    if (clash) throw new Error(`computerUse.allowedApps contains ${clash}, which is a denied application (credential store or prompt)`);
    const tiers = parseTiers(item.apps, 'computerUse.apps');
    for (const app of Object.keys(tiers ?? {})) if (!allowed.includes(app)) throw new Error(`computerUse.apps.${app} names an application that is not in allowedApps`);
    const approve = item.approve ?? undefined;
    if (approve !== undefined && (!Array.isArray(approve) || !approve.every((action) => ['launch', 'close', 'window', 'act'].includes(action as string)))) {
      throw new Error('computerUse.approve may list launch, close, window and act');
    }
    if (item.allowElevated !== undefined && typeof item.allowElevated !== 'boolean') throw new Error('computerUse.allowElevated must be true or false');
    computerUse = { enabled: item.enabled === true, allowedApps: allowed, ...(item.screenCapture === true ? { screenCapture: true } : {}),
      ...(item.manage === true ? { manage: true } : {}), ...(launchPaths ? { launchPaths } : {}), ...(tiers ? { apps: tiers } : {}),
      ...(denied.length ? { deniedApps: (denied as string[]).map((app) => app.toLowerCase()) } : {}),
      ...(approve ? { approve: approve as ('launch' | 'close' | 'window' | 'act')[] } : {}), ...(item.allowElevated === true ? { allowElevated: true } : {}) };
  }
  const protectedPathsRaw = value.protectedPaths ?? [];
  if (!Array.isArray(protectedPathsRaw) || !protectedPathsRaw.every((path) => typeof path === 'string' && isAbsolute(path))) throw new Error('protectedPaths must contain absolute paths');
  // Installers up to 0.4.2 wrote the bare name "git" when Git was not at its default path, so the engine refused to start on PCs without
  // Git. That exact legacy value means "Git not configured": it is never looked up on PATH. Every other value keeps the strict rule.
  const gitExecutable = value.gitExecutable === 'git' ? undefined : value.gitExecutable;
  if (gitExecutable !== undefined && (typeof gitExecutable !== 'string' || !isAbsolute(gitExecutable) || !/git(\.exe)?$/i.test(gitExecutable))) {
    throw new Error('gitExecutable must be the absolute path of git.exe');
  }
  let bridge: Config['bridge'];
  if (value.bridge !== undefined) {
    const item = value.bridge as Record<string, unknown>;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('bridge must be an object');
    const web = (item.web ?? {}) as Record<string, unknown>;
    const platforms = web.platforms ?? [];
    if (!Array.isArray(platforms) || !platforms.every((name) => name === 'chatgpt' || name === 'claude')) throw new Error('bridge.web.platforms may list chatgpt and claude');
    const minActionDelayMs = web.minActionDelayMs === undefined ? 1_500 : web.minActionDelayMs;
    const responseTimeoutMs = web.responseTimeoutMs === undefined ? 180_000 : web.responseTimeoutMs;
    if (typeof minActionDelayMs !== 'number' || !Number.isInteger(minActionDelayMs) || minActionDelayMs < 500 || minActionDelayMs > 60_000) throw new Error('bridge.web.minActionDelayMs must be 500 to 60000');
    if (typeof responseTimeoutMs !== 'number' || !Number.isInteger(responseTimeoutMs) || responseTimeoutMs < 10_000 || responseTimeoutMs > 900_000) throw new Error('bridge.web.responseTimeoutMs must be 10000 to 900000');
    bridge = { enabled: item.enabled === true, claudeCode: item.claudeCode === true,
      web: { platforms: platforms as Array<'chatgpt' | 'claude'>, headless: web.headless === true, minActionDelayMs, responseTimeoutMs } };
  }
  let shell: Config['shell'];
  if (value.shell !== undefined) {
    const item = value.shell as Record<string, unknown>;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('shell must be an object');
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') throw new Error('shell.enabled must be true or false');
    const timeoutMs = item.timeoutMs === undefined ? 120_000 : item.timeoutMs;
    if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 3_600_000) throw new Error('shell.timeoutMs must be 1000 to 3600000');
    const approvalMode = item.approvalMode;
    if (approvalMode !== undefined && approvalMode !== 'ask' && approvalMode !== 'smart' && approvalMode !== 'project') throw new Error('shell.approvalMode must be ask, smart or project');
    shell = { enabled: item.enabled === true, timeoutMs, ...(approvalMode !== undefined ? { approvalMode } : {}) };
  }
  let developerMode: Config['developerMode'];
  if (value.developerMode !== undefined) {
    const item = value.developerMode as Record<string, unknown>;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('developerMode must be an object');
    const folders = item.workspaces;
    if (folders !== undefined && (!Array.isArray(folders) || folders.length === 0 || !folders.every((entry) => typeof entry === 'string' && isAbsolute(entry)))) throw new Error('developerMode.workspaces must be a non-empty list of absolute paths');
    const maxHours = item.maxHours;
    if (maxHours !== undefined && (typeof maxHours !== 'number' || !Number.isFinite(maxHours) || maxHours <= 0 || maxHours > 24)) throw new Error('developerMode.maxHours must be above 0 and at most 24');
    developerMode = { ...(folders ? { workspaces: (folders as string[]).map((path) => resolve(path)) } : {}), ...(maxHours !== undefined ? { maxHours: maxHours as number } : {}) };
  }
  const guardProxyPort = value.guardProxyPort;
  if (guardProxyPort !== undefined && (!Number.isInteger(guardProxyPort) || (guardProxyPort as number) < 1024 || (guardProxyPort as number) > 65535)) {
    throw new Error('guardProxyPort must be an integer from 1024 to 65535');
  }
  const skills = parseSkillsConfig(value.skills, { stateDir, configPath, protectedPaths: protectedPathsRaw as string[] });
  return { stateDir, readRoots, writeRoots, pollMs, mcpServers, configPath, ...(skills ? { skills } : {}), agentExecutables, commands, model: models[0], models, engines,
    guardProxyPort: guardProxyPort as number | undefined, engineOrder: engineOrder as string[], computerUse,
    protectedPaths: (protectedPathsRaw as string[]).map((path) => resolve(path)),
    gitExecutable: gitExecutable === undefined ? undefined : resolve(gitExecutable as string), bridge,
    mcpHttpPort: mcpHttpPort as number | undefined, browserExecutable: browserExecutable ? resolve(browserExecutable) : undefined,
    browserAllowPrivateNetwork, browserAllowedHosts: (browserAllowedHosts as string[]).map((host) => host.toLowerCase()), maxAttempts, remote, ...(shell ? { shell } : {}), ...(developerMode ? { developerMode } : {}) };
}
