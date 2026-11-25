import { parseHubServers, type HubServer } from '../shared/api.js';
import { parseDesktopStatus, parseHubHealth, readableError, type DesktopStatus, type HubHealthReport } from '../shared/desktop-api.js';

// The reads that more than one screen makes (the Computer screen, the MCP servers screen, the setup wizard and the window's approvals
// count): one call of the daemon's tool and one parser each, so every view of the hub and of desktop_status shows the same thing.

export type CallTool = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

/** The hub health check connects (or starts) every hosted server that is not connected yet: it gets more time than a plain read. */
export const HUB_HEALTH_MS = 60_000;

async function read(call: CallTool, name: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
  try { return await call(name, args, timeoutMs); } catch (error) { throw new Error(readableError(error instanceof Error ? error.message : String(error))); }
}

/** hub_list_servers */
export const readHubServers = async (call: CallTool): Promise<HubServer[]> => parseHubServers(await read(call, 'hub_list_servers'));

/** mcp_hub_status; refresh asks for a new check instead of the daemon's cached one. */
export const readHubHealth = async (call: CallTool, refresh = false): Promise<HubHealthReport> =>
  parseHubHealth(await read(call, 'mcp_hub_status', refresh ? { refresh: true } : {}, HUB_HEALTH_MS));

/** desktop_status (on the PC connection: the emergency stop, the tiers and the pending approvals). */
export const readDesktopStatus = async (call: CallTool): Promise<DesktopStatus> => parseDesktopStatus(await read(call, 'desktop_status'));
