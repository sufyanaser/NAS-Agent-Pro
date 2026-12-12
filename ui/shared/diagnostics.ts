// What the window knows about the daemon it follows, and what is wrong with the picture. Pure functions: the main process fills the facts, the
// renderer shows them. Nothing here decides anything; a mismatch is reported, never "fixed" by the window.
import type { PermissionsInfo } from './contracts.js';

export const DIAGNOSTIC_ISSUES = ['config-differs', 'version-mismatch', 'commit-mismatch', 'event-protocol', 'no-instance', 'instance-unreachable'] as const;
export type DiagnosticIssue = (typeof DIAGNOSTIC_ISSUES)[number];

export interface DaemonIdentity {
  instanceId: string; pid: number; port: number; version: string; commit: string; startedAt: string; uptimeSec: number;
  eventVersion: number; protocolVersion: number;
  /** The central Developer Mode policy as the daemon reports it on /health; absent for a daemon that does not have it. */
  developerMode?: { available: boolean; active: boolean; expiresAt?: string };
  /** Which permissions the daemon runs with (the approved policy's digest, config.json, or lockdown); absent for a daemon that does not report it. */
  permissions?: PermissionsInfo;
}

export interface DaemonDiagnostics {
  app: { version: string; commit: string };
  /** instance: found through the daemon's own record; config: only the configuration file named a port. */
  source: 'instance' | 'config';
  daemon?: DaemonIdentity;
  configPath?: string;
  stateDir?: string;
  /** The port and state folder this window's configuration names, when they differ from the running daemon's. */
  configured?: { port: number; stateDir: string };
  issues: DiagnosticIssue[];
}

const sameCommit = (a: string, b: string): boolean => {
  if (a === 'unknown' || b === 'unknown') return true; // unknown is not a mismatch
  const left = a.toLowerCase(); const right = b.toLowerCase();
  return left.startsWith(right) || right.startsWith(left);
};

export interface DiagnoseInput {
  app: { version: string; commit: string };
  source: 'instance' | 'config';
  health?: DaemonIdentity;
  eventVersion: number;
  configDiffers: boolean;
}

export function diagnose(input: DiagnoseInput): DiagnosticIssue[] {
  const issues: DiagnosticIssue[] = [];
  if (input.configDiffers) issues.push('config-differs');
  if (input.source === 'config' && !input.health) issues.push('no-instance');
  if (input.source === 'instance' && !input.health) issues.push('instance-unreachable');
  if (input.health) {
    if (input.health.version !== input.app.version) issues.push('version-mismatch');
    else if (!sameCommit(input.health.commit, input.app.commit)) issues.push('commit-mismatch');
    if (input.health.eventVersion !== input.eventVersion) issues.push('event-protocol');
  }
  return issues;
}
