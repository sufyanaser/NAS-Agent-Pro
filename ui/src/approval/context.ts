import type { Approval } from '../../shared/desktop-api';

/** What the daemon announced about a request in its approval.requested event (more than the request list carries). */
export interface ApprovalMeta { project?: string; label?: string; work?: string; reasons?: string[]; standing?: boolean; detail: string }

/** One waiting request as the approval window shows it. */
export interface ApprovalView {
  id: string; action: string; origin: Approval['origin']; createdAt: string;
  script: string; reasons: string[]; standing: boolean | null;
  project?: string; label?: string; work?: string;
}

const STANDING_NOTE = '; approving also allows later scripts of this kind';
const lastSegment = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;

/**
 * The shell request text the daemon stores is `[reason; reason] in <folder>: <script>` (src/sessions.ts). When the event that carried the
 * structured fields is no longer in the feed (the window opened later, or the app restarted) this puts the same facts back together.
 */
export function parseShellDetail(detail: string): { reasons: string[]; standing: boolean; workspace: string; script: string } | null {
  const match = /^\[([^\]]*)\] in (.+?): ([\s\S]*)$/.exec(detail);
  if (!match) return null;
  const header = match[1] ?? '';
  const standing = header.endsWith(STANDING_NOTE);
  const reasons = (standing ? header.slice(0, -STANDING_NOTE.length) : header).split('; ').map((reason) => reason.trim()).filter(Boolean);
  return { reasons, standing, workspace: match[2] ?? '', script: match[3] ?? '' };
}

export function viewOf(approval: Approval, meta?: ApprovalMeta): ApprovalView {
  const parsed = approval.action === 'shell' ? parseShellDetail(approval.detail || meta?.detail || '') : null;
  const project = meta?.project ?? (parsed ? lastSegment(parsed.workspace) : undefined);
  return {
    id: approval.id, action: approval.action, origin: approval.origin, createdAt: approval.createdAt,
    script: parsed?.script ?? (approval.detail || meta?.detail || approval.id),
    reasons: meta?.reasons ?? parsed?.reasons ?? [],
    standing: meta?.standing ?? (parsed ? parsed.standing : null),
    ...(project ? { project } : {}),
    ...(meta?.label ? { label: meta.label } : {}),
    ...(meta?.work ? { work: meta.work } : {}),
  };
}
