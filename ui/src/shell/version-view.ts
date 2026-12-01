import type { DaemonDiagnostics, DiagnosticIssue } from '../../shared/diagnostics';
import type { DaemonState } from '../../shared/contracts';

/** What the footer shows, derived only from what the main process reported. No version, port or commit is written in this file. */
export interface FooterView {
  appVersion: string | null;
  daemonVersion: string | null;
  port: number | null;
  /** The footer's one line, e.g. "NAS Agent Pro v0.3.1 | Daemon v0.3.1 | Port 4405"; a part that is not known is shown as "—". */
  line: string;
  /** offline: no live connection; the issues are the mismatches found while connected. */
  offline: boolean;
  issues: DiagnosticIssue[];
  warn: boolean;
}

const known = (value: string | undefined): string | null => (value && value !== 'unknown' ? value : null);
const v = (value: string | null): string => (value ? `v${value}` : '—');

export function footerView(state: DaemonState): FooterView {
  const diagnostics: DaemonDiagnostics | undefined = state.diagnostics;
  const offline = state.link !== 'online';
  const appVersion = known(diagnostics?.app.version);
  const daemonVersion = offline ? null : known(diagnostics?.daemon?.version);
  const port = offline ? (state.port ?? null) : (diagnostics?.daemon?.port ?? state.port ?? null);
  const issues = offline ? [] : (diagnostics?.issues ?? []);
  return {
    appVersion, daemonVersion, port,
    line: `NAS Agent Pro ${v(appVersion)} | Daemon ${v(daemonVersion)} | Port ${port ?? '—'}`,
    offline, issues, warn: offline || issues.length > 0,
  };
}

export function formatUptime(startedAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  if (Number.isNaN(seconds)) return '—';
  const days = Math.floor(seconds / 86_400); const hours = Math.floor((seconds % 86_400) / 3_600); const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return minutes > 0 ? `${minutes}m` : `${seconds}s`;
}
