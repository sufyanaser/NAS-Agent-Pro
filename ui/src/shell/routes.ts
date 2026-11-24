import type { IconName } from '../components/Icon';
import type { MessageKey } from '../i18n';

export type RouteId = 'overview' | 'workspace' | 'tasks' | 'mcp' | 'bridge' | 'computer' | 'skills' | 'memory' | 'activity' | 'settings';

export interface RouteSpec {
  id: RouteId;
  icon: IconName;
  title: MessageKey;
  /** false: the screen is not built yet and says so instead of showing anything made up. */
  built: boolean;
  /** For screens not built yet: what they are for and which real daemon tools they will call (names from the daemon's local tool list). */
  planned?: { about: MessageKey; tools: string[] };
}

export const ROUTES: RouteSpec[] = [
  { id: 'overview', icon: 'overview', title: 'nav.overview', built: true },
  { id: 'workspace', icon: 'workspace', title: 'nav.workspace', built: false, planned: { about: 'planned.workspace', tools: ['session_open', 'fs_list', 'fs_read', 'fs_edit', 'run_command', 'verify'] } },
  { id: 'tasks', icon: 'tasks', title: 'nav.tasks', built: true },
  { id: 'mcp', icon: 'mcp', title: 'nav.mcp', built: true },
  { id: 'bridge', icon: 'bridge', title: 'nav.bridge', built: false, planned: { about: 'planned.bridge', tools: ['bridge_status', 'bridge_conversations', 'bridge_messages', 'bridge_handoff'] } },
  { id: 'computer', icon: 'computer', title: 'nav.computer', built: false, planned: { about: 'planned.computer', tools: ['computer_windows', 'computer_tree', 'computer_screenshot'] } },
  { id: 'skills', icon: 'skills', title: 'nav.skills', built: false, planned: { about: 'planned.skills', tools: [] } },
  { id: 'memory', icon: 'memory', title: 'nav.memory', built: true },
  { id: 'activity', icon: 'activity', title: 'nav.activity', built: true },
  { id: 'settings', icon: 'settings', title: 'nav.settings', built: true },
];

export function routeFromHash(hash: string): RouteSpec {
  const id = hash.replace(/^#\/?/, '');
  return ROUTES.find((route) => route.id === id) ?? ROUTES[0]!;
}
