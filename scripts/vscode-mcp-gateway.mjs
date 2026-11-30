#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const tools = [
  'get_active_file', 'get_selection', 'get_open_tabs', 'get_workspace_info', 'get_diagnostics',
  'show_diff', 'read_file', 'write_file', 'create_file', 'delete_file', 'open_file', 'close_file',
  'find_references', 'go_to_definition', 'get_hover', 'get_document_symbols',
  'search_workspace_symbols', 'get_code_actions', 'apply_code_action', 'rename_symbol',
  'run_terminal_command', 'spawn_terminal', 'list_terminals', 'read_terminal',
  'write_terminal', 'kill_terminal', 'execute_vscode_command',
];

const settingsFile = process.env.NAS_VSCODE_SETTINGS_FILE ?? join(process.env.APPDATA ?? '', 'Code', 'User', 'settings.json');
const settings = existsSync(settingsFile) ? readFileSync(settingsFile, 'utf8') : '';
const tokenSetting = settings.match(/"mcpServer\.authToken"\s*:\s*("(?:\\.|[^"\\])*")/);
const token = process.env.NAS_VSCODE_MCP_TOKEN ?? (tokenSetting ? JSON.parse(tokenSetting[1]) : '');
if (!token) throw new Error('VS Code MCP authentication is not configured');

const health = async (port) => {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(750) });
    if (!reply.ok) return false;
    const value = await reply.json();
    return value.status === 'ok' && typeof value.version === 'string';
  } catch { return false; }
};

const ports = process.env.NAS_VSCODE_MCP_PORT
  ? [Number(process.env.NAS_VSCODE_MCP_PORT)]
  : [3333, 3334, 3335, 3336, 3337];
if (ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid VS Code MCP port');

const findPort = async () => {
  for (const port of ports) if (await health(port)) return port;
  return undefined;
};

let port = await findPort();
if (!port && process.env.NAS_VSCODE_MCP_NO_LAUNCH !== '1') {
  const code = process.env.NAS_VSCODE_EXE ?? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe');
  const workspace = process.env.NAS_VSCODE_WORKSPACE ?? 'G:\\PROJECTS\\NAS Agent Pro';
  if (!isAbsolute(code) || !existsSync(code) || !isAbsolute(workspace)) throw new Error('VS Code executable or workspace is unavailable');
  const editor = spawn(code, [workspace], { detached: true, stdio: 'ignore', windowsHide: true });
  editor.on('error', () => undefined);
  editor.unref();
  for (let attempt = 0; attempt < 60 && !port; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    port = await findPort();
  }
}
if (!port) throw new Error('VS Code MCP endpoint did not start');

const executable = process.env.NAS_SUPERGATEWAY_EXE ?? 'G:\\PROJECTS\\supergateway\\supergateway.exe';
if (!isAbsolute(executable) || !existsSync(executable)) throw new Error('Supergateway executable is unavailable');
const temporary = mkdtempSync(join(tmpdir(), 'nas-vscode-gateway-'));
const configFile = join(temporary, 'gateway.json');
writeFileSync(configFile, JSON.stringify({
  logLevel: 'none',
  mcpServers: { vscode: {
    url: `http://127.0.0.1:${port}/sse`, type: 'sse', outputTransport: 'stdio',
    oauth2Bearer: '${NAS_VSCODE_MCP_TOKEN}', tools,
  } },
}), { mode: 0o600 });

const child = spawn(executable, ['--config', configFile], {
  env: { ...process.env, NAS_VSCODE_MCP_TOKEN: token },
  stdio: 'inherit', windowsHide: true,
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
const result = await new Promise((resolve) => {
  child.once('error', (error) => resolve({ error }));
  child.once('exit', (code, signal) => resolve({ code, signal }));
});
rmSync(configFile, { force: true });
rmdirSync(temporary);
if (result.error) throw result.error;
process.exitCode = result.code ?? 1;
