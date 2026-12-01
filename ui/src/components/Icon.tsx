import type { ReactNode } from 'react';

export type IconName = 'overview' | 'workspace' | 'tasks' | 'mcp' | 'bridge' | 'computer' | 'skills' | 'memory' | 'activity' | 'settings' | 'shield' | 'sun' | 'moon' | 'system' | 'globe' | 'dock' | 'close';

const SHAPES: Record<IconName, ReactNode> = {
  overview: <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />,
  workspace: <path d="M4 5h16v11H9l-5 4z" />,
  tasks: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  mcp: <path d="M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3" />,
  bridge: <path d="M4 8h13l-3-3M20 16H7l3 3" />,
  computer: <path d="M3 5h18v11H3zM9 20h6M12 16v4" />,
  skills: <path d="M12 3l2.2 5.3L20 9l-4.3 3.9L17 19l-5-3-5 3 1.3-6.1L4 9l5.8-.7z" />,
  memory: <path d="M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />,
  activity: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  settings: <><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>,
  shield: <><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" /><path d="M9 12l2 2 4-4" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />,
  system: <path d="M3 5h18v11H3zM8 20h8M12 16v4" />,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></>,
  dock: <><path d="M20 4v16" /><path d="M4 12h11M11 8l4 4-4 4" /></>,
  close: <path d="M6 6l12 12M18 6 6 18" />,
};

/** Decorative: every icon sits next to a text label or inside a control that has an accessible name. */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {SHAPES[name]}
    </svg>
  );
}
