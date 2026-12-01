import type { IconName } from '../components/Icon';
import type { MessageKey } from '../i18n';

export type RouteId = 'overview' | 'connect' | 'workspace' | 'tasks' | 'mcp' | 'bridge' | 'computer' | 'permissions' | 'skills' | 'memory' | 'activity' | 'settings' | 'setup';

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
  { id: 'connect', icon: 'globe', title: 'nav.connect', built: true },
  { id: 'workspace', icon: 'workspace', title: 'nav.workspace', built: true },
  { id: 'tasks', icon: 'tasks', title: 'nav.tasks', built: true },
  { id: 'mcp', icon: 'mcp', title: 'nav.mcp', built: true },
  { id: 'bridge', icon: 'bridge', title: 'nav.bridge', built: true },
  { id: 'computer', icon: 'computer', title: 'nav.computer', built: true },
  { id: 'permissions', icon: 'shield', title: 'nav.permissions', built: true },
  { id: 'skills', icon: 'skills', title: 'nav.skills', built: true },
  { id: 'memory', icon: 'memory', title: 'nav.memory', built: true },
  { id: 'activity', icon: 'activity', title: 'nav.activity', built: true },
  { id: 'settings', icon: 'settings', title: 'nav.settings', built: true },
];

/** The setup wizard: opened on the first run and from Settings, not listed in the navigation. */
export const SETUP_ROUTE: RouteSpec = { id: 'setup', icon: 'settings', title: 'nav.setup', built: true };

/** A screen may carry one plain parameter after its name (#/tasks?status=failed): the Overview links to a filtered task list this way. */
export function hashParam(hash: string, name: string): string | null {
  const query = hash.split('?')[1];
  return query ? new URLSearchParams(query).get(name) : null;
}

export function routeFromHash(hash: string): RouteSpec {
  const id = hash.replace(/^#\/?/, '').split('?')[0];
  if (id === 'setup') return SETUP_ROUTE;
  return ROUTES.find((route) => route.id === id) ?? ROUTES[0]!;
}
