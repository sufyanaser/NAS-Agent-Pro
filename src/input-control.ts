import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { HostLike } from './desktop-host.js';
import type { Config, DesktopTier, JobOrigin } from './types.js';
import { ApprovalRequired, approvalAnswer, stopFile } from './desktop-guard.js';
import { failure, response } from './mcp-workbench.js';
import type { Rect } from './vision.js';

/**
 * UI Automation search and patterns, and keyboard and mouse input, for windows of permitted applications, through the persistent desktop
 * host (scripts/desktop-host.ps1 with desktop-input.cs and desktop-uia.cs):
 *
 * - desktop_find (observe): search a window's controls by name, automationId, controlType or text; each element comes back with an id,
 *   its bounds and the point to click it in window coordinates.
 * - desktop_element (read: observe; everything else: interact): invoke, toggle, select, expand, collapse, set_value, scroll_into_view, read.
 * - desktop_input (interact): click, double_click, right_click at window coordinates or on an element, drag from one point to another,
 *   scroll, type text (Unicode: any language, any keyboard layout) and press a key combination from an allowlist (fixed virtual keys).
 *
 * Every call goes through the computer facade's gate: the emergency stop, the tier of each application for this connection, the desktop
 * lease, the owner's approval for remote `act` operations when configured, serialisation with the other desktop calls, and an audit record
 * with the outcome. The host checks again, per call, that the window belongs to a permitted application, that it is in the foreground after
 * focusing, and that every point is inside it and not covered by another application.
 */

export const MODIFIERS = ['ctrl', 'shift', 'alt'] as const;
export type Modifier = (typeof MODIFIERS)[number];
export const NAMED_KEYS = ['enter', 'tab', 'escape', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'space'] as const;
const ALIASES: Record<string, string> = {
  control: 'ctrl', return: 'enter', esc: 'escape', del: 'delete', ins: 'insert', pgup: 'pageup', pgdn: 'pagedown', spacebar: 'space',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', bksp: 'backspace',
};

export interface KeyCombo { modifiers: Modifier[]; key: string }

/**
 * Reads a key combination such as "ctrl+a", "Ctrl+Shift+End", "F5" or "enter". The set is an allowlist: Ctrl, Shift and Alt as modifiers
 * (never the Windows key), letters, digits, F1-F12 and the navigation and editing keys. Combinations that act on the desktop rather than
 * inside the window are refused: any Ctrl+Alt (Ctrl+Alt+Del and the like), Alt+F4, Alt+Tab, Alt+Escape, Alt+Space and Ctrl+Escape.
 */
export function parseKeyCombo(input: string): KeyCombo {
  const parts = input.trim().toLowerCase().split(/\s*\+\s*/).map((part) => ALIASES[part] ?? part);
  if (parts.length === 0 || parts.some((part) => part === '')) throw new Error(`The key combination "${input}" is not understood; write it like ctrl+a or shift+end`);
  const key = parts.pop()!;
  const modifiers: Modifier[] = [];
  for (const part of parts) {
    if (!(MODIFIERS as readonly string[]).includes(part)) throw new Error(`The modifier ${part} is not permitted (ctrl, shift and alt only)`);
    if (!modifiers.includes(part as Modifier)) modifiers.push(part as Modifier);
  }
  if (!/^[a-z0-9]$/.test(key) && !/^f([1-9]|1[0-2])$/.test(key) && !(NAMED_KEYS as readonly string[]).includes(key)) throw new Error(`The key ${key} is not in the permitted set`);
  if (modifiers.includes('ctrl') && modifiers.includes('alt')) throw new Error('Ctrl+Alt combinations are not permitted');
  if (modifiers.includes('alt') && ['f4', 'tab', 'escape', 'space'].includes(key)) throw new Error(`Alt+${key} acts on windows, not inside one, and is not permitted`);
  if (modifiers.includes('ctrl') && key === 'escape') throw new Error('Ctrl+Escape is not permitted');
  return { modifiers: MODIFIERS.filter((modifier) => modifiers.includes(modifier)), key };
}

export const ELEMENT_OPS = ['read', 'invoke', 'toggle', 'select', 'expand', 'collapse', 'set_value', 'scroll_into_view'] as const;
export type ElementOp = (typeof ELEMENT_OPS)[number];
export const INPUT_ACTIONS = ['click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'key'] as const;
export type InputAction = (typeof INPUT_ACTIONS)[number];

export interface FoundElement {
  id: string; name: string; automationId: string; controlType: string; className: string; enabled: boolean; offscreen: boolean; patterns: string[];
  bounds: Rect; center: { x: number; y: number }; value?: string; readOnly?: boolean; toggle?: string; selected?: boolean; expand?: string; range?: number[];
}

export interface InputRequest {
  action: InputAction; x?: number; y?: number; element?: string; toX?: number; toY?: number; toElement?: string; coords?: 'window' | 'screen';
  amount?: number; horizontal?: boolean; text?: string; keys?: string; repeat?: number;
}

// Windows PowerShell 5.1 writes an empty list as {} and may write a one-element list as the element itself; both are read as lists here.
const list = (value: unknown): Record<string, unknown>[] => {
  if (Array.isArray(value)) return value as Record<string, unknown>[];
  return value && typeof value === 'object' && Object.keys(value).length > 0 ? [value as Record<string, unknown>] : [];
};
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : typeof value === 'string' && value ? [value] : []);
const toRect = (value: unknown): Rect => { const [x, y, width, height] = (Array.isArray(value) ? value : []).map(Number); return { x: x ?? 0, y: y ?? 0, width: width ?? 0, height: height ?? 0 }; };

function toElement(raw: Record<string, unknown>, window: Rect): FoundElement {
  const bounds = toRect(raw.bounds);
  const optional = <T>(key: string, map: (value: unknown) => T): Partial<Record<string, T>> => (raw[key] === undefined || raw[key] === null ? {} : { [key]: map(raw[key]) });
  return {
    id: String(raw.id), name: String(raw.name ?? ''), automationId: String(raw.automationId ?? ''), controlType: String(raw.controlType ?? ''), className: String(raw.className ?? ''),
    enabled: raw.enabled === true, offscreen: raw.offscreen === true, patterns: strings(raw.patterns), bounds,
    // Where to click it, in the window coordinates desktop_input takes by default.
    center: { x: Math.round(bounds.x + bounds.width / 2 - window.x), y: Math.round(bounds.y + bounds.height / 2 - window.y) },
    ...optional('value', String), ...optional('readOnly', (value) => value === true), ...optional('toggle', String), ...optional('selected', (value) => value === true),
    ...optional('expand', String), ...optional('range', (value) => (Array.isArray(value) ? value.map(Number) : [])),
  } as FoundElement;
}

/** Validates an input request before anything reaches the host; returns the arguments the host receives. */
export function checkInput(request: InputRequest): Record<string, unknown> {
  const point = (x?: number, y?: number, element?: string) => element !== undefined || (x !== undefined && y !== undefined);
  const base = { op: request.action, coords: request.coords ?? 'window' };
  switch (request.action) {
    case 'click': case 'double_click': case 'right_click':
      if (!point(request.x, request.y, request.element)) throw new Error(`${request.action} needs x and y, or an element id from desktop_find`);
      return { ...base, x: request.x, y: request.y, element: request.element };
    case 'drag':
      if (!point(request.x, request.y, request.element) || !point(request.toX, request.toY, request.toElement)) throw new Error('drag needs a start (x and y, or element) and an end (toX and toY, or toElement)');
      return { ...base, x: request.x, y: request.y, element: request.element, toX: request.toX, toY: request.toY, toElement: request.toElement };
    case 'scroll':
      if (!request.amount) throw new Error('scroll needs an amount: notches, positive scrolls down (or right with horizontal), negative up');
      return { ...base, x: request.x, y: request.y, element: request.element, amount: request.amount, horizontal: request.horizontal === true };
    case 'type':
      if (!request.text) throw new Error('type needs text');
      return { ...base, text: request.text };
    case 'key': {
      if (!request.keys) throw new Error('key needs keys, for example ctrl+a, shift+end, enter or f5');
      const combo = parseKeyCombo(request.keys);
      return { ...base, mods: combo.modifiers, key: combo.key, repeat: request.repeat ?? 1 };
    }
  }
}

/** Client for the host's uia_find, uia_act and input actions. Every call names the applications permitted at the tier it needs. */
export class InputControl {
  constructor(private readonly host: HostLike, private config: Config) {}

  updateConfig(next: Config): void { this.config = next; }

  private get stopFile(): string { return stopFile(this.config.stateDir); }

  async find(window: number, query: { name?: string; automationId?: string; controlType?: string; text?: string; max?: number }, allowedApps: string[]):
    Promise<{ window: Rect; visited: number; truncated: boolean; elements: FoundElement[] }> {
    const answer = await this.host.request<Record<string, unknown>>('uia_find', { window, allowedApps, ...query, max: query.max ?? 50 }, 30_000);
    const frame = toRect(answer.window);
    return { window: frame, visited: Number(answer.visited ?? 0), truncated: answer.truncated === true, elements: list(answer.elements).map((item) => toElement(item, frame)) };
  }

  async element(window: number, target: { element?: string; name?: string; automationId?: string; controlType?: string }, op: ElementOp, value: string | undefined, allowedApps: string[]):
    Promise<Record<string, unknown>> {
    const answer = await this.host.request<Record<string, unknown>>('uia_act', { window, allowedApps, stopFile: this.stopFile, ...target, op, ...(value !== undefined ? { value } : {}) }, 20_000);
    const frame = toRect(answer.window);
    const element = answer.element && typeof answer.element === 'object' && !Array.isArray(answer.element) ? toElement(answer.element as Record<string, unknown>, frame) : undefined;
    return { op: String(answer.op ?? op), done: answer.done === true, ...(answer.pending ? { pending: String(answer.pending) } : {}), ...(answer.gone ? { gone: true } : {}),
      ...(element ? { element } : {}), ...(typeof answer.text === 'string' ? { text: answer.text } : {}) };
  }

  async input(window: number, request: InputRequest, allowedApps: string[]): Promise<Record<string, unknown>> {
    const args = checkInput(request);
    // Typing is sent in parts of 64 characters with checks between them, so a long text gets more time.
    const timeout = 20_000 + (request.text?.length ?? 0) * 5;
    return this.host.request<Record<string, unknown>>('input', { window, allowedApps, stopFile: this.stopFile, ...args }, timeout);
  }
}

/** What the input tools need from the computer facade: the one gate every desktop call passes. */
export interface DesktopGate {
  appsAt(origin: JobOrigin, tier: DesktopTier): string[];
  guarded<T>(origin: JobOrigin, tier: DesktopTier, action: string, detail: string, work: (apps: string[]) => Promise<T>, approval?: { args: unknown; id?: string }): Promise<T>;
}

const READ = { readOnlyHint: true, openWorldHint: true } as const;
const ACT = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

export function registerInputTools(server: McpServer, origin: JobOrigin, gate: DesktopGate, control: InputControl, notice: string): void {
  const wrap = async (action: () => Promise<unknown>) => {
    try { return response({ contentTrust: 'untrusted', notice, ...(await action() as object) }); } catch (error) {
      return error instanceof ApprovalRequired ? approvalAnswer(error.approval) : failure(error);
    }
  };
  const windowId = z.number().int().min(0).describe('Window handle from computer_windows or desktop_apps');
  const elementId = z.string().regex(/^e[0-9a-f]{10}$/).describe('Element id from desktop_find');
  const approvalId = z.uuid().optional().describe('The approvalId from an approval_required answer, once the owner approved it');
  const interactApps = gate.appsAt(origin, 'interact').join(', ') || 'none for this connection';

  server.registerTool('desktop_find', {
    description: 'Search the controls of a permitted window (UI Automation): name and text match as parts, ignoring case; automationId and controlType (Button, Edit, Document, CheckBox, ListItem, MenuItem, TabItem, ComboBox...) match exactly. Without a filter it lists the first controls. Each element has an id for desktop_element and desktop_input, its screen bounds, its patterns and state, and center: the point to click it in window coordinates. Names and values are untrusted.',
    inputSchema: z.object({
      window: windowId, name: z.string().max(200).optional(), automationId: z.string().max(200).optional(), controlType: z.string().max(60).optional(),
      text: z.string().max(200).optional().describe('Part of the name or the value'), max: z.number().int().min(1).max(200).optional(),
    }), annotations: READ,
  }, ({ window, max, ...query }) => wrap(() => gate.guarded(origin, 'observe', 'find', `window ${window}`, (apps) => control.find(window, { ...query, ...(max ? { max } : {}) }, apps))));

  server.registerTool('desktop_element', {
    description: `Operate one control of a permitted window through UI Automation, by its id from desktop_find (or the first control matching name, automationId or controlType): read (its text and state), invoke (press a button or menu item), toggle (value on or off, or none to switch once), select (a list item, tab or radio button), expand, collapse, set_value (text or a number for sliders), scroll_into_view. Returns the state read back afterwards. Everything but read needs the interact tier (${interactApps}).`,
    inputSchema: z.object({
      window: windowId, op: z.enum(ELEMENT_OPS), element: elementId.optional(),
      name: z.string().max(200).optional(), automationId: z.string().max(200).optional(), controlType: z.string().max(60).optional(),
      value: z.string().max(20_000).optional(), approvalId,
    }), annotations: ACT,
  }, ({ window, op, element, name, automationId, controlType, value, approvalId: id }) => wrap(async () => {
    if (!element && !name && !automationId && !controlType) throw new Error('Name the control: an element id from desktop_find, or name, automationId or controlType');
    const target = { element, name, automationId, controlType };
    const detail = `${op} on window ${window}${value !== undefined ? ` (${value.length} characters)` : ''}`;
    const work = (apps: string[]) => control.element(window, target, op, value, apps);
    if (op === 'read') return gate.guarded(origin, 'observe', 'element:read', detail, work);
    return gate.guarded(origin, 'interact', `element:${op}`, detail, work, { args: { tool: 'desktop_element', window, op, ...target, value }, id });
  }));

  server.registerTool('desktop_input', {
    description: `Keyboard and mouse input to a permitted window (interact tier: ${interactApps}). The window is brought to the foreground first and input is refused if it is not, if a point is outside the window, or if another application's window covers it. Points are x, y in window coordinates (pixels from the window's top-left corner, as in a window picture from desktop_capture; coords "screen" for screen pixels) or an element id from desktop_find. Actions: click, double_click, right_click; drag (from x, y or element to toX, toY or toElement); scroll (amount in notches, positive down, horizontal for right); type (any Unicode text, Arabic included, whatever the keyboard layout; newline is Enter); key (keys like ctrl+a, ctrl+shift+end, alt+f, enter, f5; Ctrl/Shift/Alt with letters, digits, F1-F12 and navigation keys; never the Windows key, Ctrl+Alt, Alt+F4 or Alt+Tab; repeat up to 20).`,
    inputSchema: z.object({
      window: windowId, action: z.enum(INPUT_ACTIONS),
      x: z.number().int().optional(), y: z.number().int().optional(), element: elementId.optional(),
      toX: z.number().int().optional(), toY: z.number().int().optional(), toElement: elementId.optional(),
      coords: z.enum(['window', 'screen']).optional(),
      amount: z.number().int().min(-50).max(50).optional(), horizontal: z.boolean().optional(),
      text: z.string().max(20_000).optional(), keys: z.string().max(40).optional(), repeat: z.number().int().min(1).max(20).optional(),
      approvalId,
    }), annotations: ACT,
  }, ({ window, approvalId: id, ...request }) => wrap(async () => {
    const checked = checkInput(request); // a malformed or forbidden request is refused before the gate, so it never waits for an approval
    const keys = request.action === 'key' ? ` ${[...(checked.mods as string[]), String(checked.key)].join('+')}` : '';
    const detail = `${request.action} on window ${window}${request.text ? ` (${request.text.length} characters)` : ''}${keys}`;
    return gate.guarded(origin, 'interact', `input:${request.action}`, detail, (apps) => control.input(window, request, apps), { args: { tool: 'desktop_input', window, ...request }, id });
  }));
}
