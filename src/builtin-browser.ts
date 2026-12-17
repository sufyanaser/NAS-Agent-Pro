import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Config, McpServerConfig } from './types.js';

/** The exact Playwright MCP tools wrapped by BrowserFacade (src/interactive.ts). No code-eval or file-upload tools. */
export const BUILTIN_BROWSER_TOOLS: readonly string[] = [
  'browser_navigate',
  'browser_snapshot',
  'browser_take_screenshot',
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_wait_for',
  'browser_navigate_back',
  'browser_tabs',
  'browser_close',
];

const WIN_ENV_ALLOWLIST = [
  'SystemRoot',
  'WINDIR',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'PATH',
];

const POSIX_ENV_ALLOWLIST = ['HOME', 'TMPDIR', 'PATH', 'DISPLAY', 'XDG_RUNTIME_DIR'];

/** Resolves the bundled @playwright/mcp CLI script when installed beside the daemon. */
export function resolvePlaywrightMcpCli(): string | undefined {
  try {
    const require = createRequire(import.meta.url);
    const pkgPath = require.resolve('@playwright/mcp/package.json');
    const cliPath = join(dirname(pkgPath), 'cli.js');
    return existsSync(cliPath) ? cliPath : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Builds the stdio configuration for the bundled Playwright MCP server, routed through the daemon's
 * public-only GuardProxy on loopback with an isolated headless profile.
 */
export function builtinPlaywrightConfig(proxyPort: number, config: Config): McpServerConfig | undefined {
  const cliPath = resolvePlaywrightMcpCli();
  if (!cliPath) return undefined;
  const args = [
    cliPath,
    '--isolated',
    '--headless',
    '--block-service-workers',
    '--proxy-server',
    `http://127.0.0.1:${proxyPort}`,
    '--proxy-bypass',
    '<-loopback>',
  ];
  if (config.browserExecutable) {
    args.push('--executable-path', config.browserExecutable);
  } else if (process.platform === 'win32') {
    args.push('--browser', 'msedge');
  }
  return {
    name: 'playwright',
    transport: 'stdio',
    command: process.execPath,
    args,
    allowedTools: [...BUILTIN_BROWSER_TOOLS],
    envAllowlist: process.platform === 'win32' ? [...WIN_ENV_ALLOWLIST] : [...POSIX_ENV_ALLOWLIST],
  };
}
