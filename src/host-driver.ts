import type { ComputerAction, ComputerDriver } from './computer-use.js';
import type { HostLike } from './desktop-host.js';
import { assertNotStopped, deniedApps, stopFile } from './desktop-guard.js';
import { InputControl, parseKeyCombo, type KeyCombo } from './input-control.js';
import type { Config } from './types.js';

/**
 * The computer-use steps (computer_windows, computer_tree, computer_screenshot, computer_act and the computer_task job) on the persistent
 * desktop host (scripts/desktop-host.ps1) instead of a new PowerShell per step. The results keep the shapes of the old per-call driver
 * (scripts/computer-use.ps1), which clients and the verification scripts read:
 *
 * | step         | host                                   | result                                               |
 * |--------------|----------------------------------------|------------------------------------------------------|
 * | list_windows | windows                                | { windows: [{ handle, title, app, pid, bounds }] }   |
 * | tree         | window_bounds, uia_find (max 200)      | { window, elements: [{ type, name, id, enabled, bounds }] } |
 * | read_text    | uia_find (exact name), uia_act read_text | { text }                                           |
 * | set_value    | uia_find, uia_act set_value            | { done }                                             |
 * | invoke       | uia_find, uia_act invoke               | { done }                                             |
 * | type_text    | input type (Unicode)                   | { done }                                             |
 * | press_key    | input key (SendKeys notation read as an allowlisted combination) | { done }                   |
 * | click        | window_bounds, input click (screen coordinates) | { done }                                    |
 * | close_window | window_bounds, close_app (that window) | { done }                                             |
 * | screenshot   | window_bounds, capture, png, drop      | { width, height, imageWidth, imageHeight, pngBase64 } |
 *
 * Every host call names the permitted applications again and the host checks the window's process against them (Get-AllowedWindow); input
 * is sent only after the window is in the foreground, at points inside it that no other application covers, and the emergency stop is
 * checked here before every host call and by the host between the parts of a long input.
 */

/** Names inside braces, as the old driver and SendKeys write them, mapped to the host's key names. */
const LEGACY_NAMED: Record<string, string> = {
  ENTER: 'enter', TAB: 'tab', ESC: 'escape', ESCAPE: 'escape', BACKSPACE: 'backspace', BS: 'backspace', BKSP: 'backspace', DELETE: 'delete', DEL: 'delete',
  INSERT: 'insert', INS: 'insert', UP: 'up', DOWN: 'down', LEFT: 'left', RIGHT: 'right', HOME: 'home', END: 'end', PGUP: 'pageup', PGDN: 'pagedown',
};

/**
 * Reads the old SendKeys notation of press_key: ^ Ctrl, + Shift, % Alt, then one letter or digit or one name in braces ({ENTER}, {TAB},
 * {DELETE}, {F5}...). The combination then passes the same allowlist as desktop_input (parseKeyCombo): never the Windows key, never Ctrl+Alt,
 * Alt+F4, Alt+Tab, Alt+Escape, Alt+Space or Ctrl+Escape.
 */
export function legacyKeyToCombo(key: string): KeyCombo {
  const match = /^(?<mods>[\^%+]{0,3})(?:\{(?<named>[A-Za-z][A-Za-z0-9]{0,9})\}|(?<char>[A-Za-z0-9]))$/.exec(key);
  if (!match?.groups) throw new Error('Key is not in the permitted set');
  const { mods = '', named, char } = match.groups;
  let base: string;
  if (char) base = char.toLowerCase();
  else {
    const name = named!.toUpperCase();
    const fn = /^F(\d{1,2})$/.exec(name);
    if (fn) {
      const n = Number(fn[1]);
      if (n < 1 || n > 12) throw new Error('Key is not in the permitted set');
      base = `f${n}`;
    } else {
      const mapped = LEGACY_NAMED[name];
      if (!mapped) throw new Error('Key is not in the permitted set');
      base = mapped;
    }
  }
  const modifiers = [mods.includes('^') ? 'ctrl' : '', mods.includes('+') ? 'shift' : '', mods.includes('%') ? 'alt' : ''].filter(Boolean);
  return parseKeyCombo([...modifiers, base].join('+'));
}

// Windows PowerShell 5.1 writes an empty list as {} and may write a one-element list as the element itself; both are read as lists here.
const list = (value: unknown): Record<string, unknown>[] => {
  if (Array.isArray(value)) return value as Record<string, unknown>[];
  return value && typeof value === 'object' && Object.keys(value).length > 0 ? [value as Record<string, unknown>] : [];
};
const box = (value: unknown): number[] => { const [x, y, width, height] = (Array.isArray(value) ? value : []).map(Number); return [x ?? 0, y ?? 0, width ?? 0, height ?? 0]; };

/** A promise that also ends when the signal aborts (the host finishes what it started; its own time limit replaces a host that hangs). */
function untilAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) { work.catch(() => undefined); return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('The step was cancelled')); }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('The step was cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then((value) => { signal.removeEventListener('abort', onAbort); resolve(value); }, (error: unknown) => { signal.removeEventListener('abort', onAbort); reject(error as Error); });
  });
}

type Target = { name?: string; automationId?: string; controlType?: string };

/** The ComputerDriver on the persistent desktop host. One host serves this driver and the desktop tools; its queue keeps their calls apart. */
export function hostDriver(host: HostLike, configOrGetter: Config | (() => Config)): ComputerDriver {
  const getConfig = typeof configOrGetter === 'function' ? configOrGetter : () => configOrGetter;
  const input = new InputControl(host, getConfig());

  return {
    async run(step: ComputerAction, allowedApps: string[], signal: AbortSignal): Promise<Record<string, unknown>> {
      const config = getConfig();
      input.updateConfig(config);
      const stop = stopFile(config.stateDir);
      /** Every host call: the stop and the cancellation first, then the call itself. */
      const call = <T>(work: () => Promise<T>): Promise<T> => {
        signal.throwIfAborted();
        assertNotStopped(config.stateDir);
        return untilAborted(signal, work());
      };
      const request = (action: string, args: Record<string, unknown>, timeoutMs = 20_000) =>
        call(() => host.request<Record<string, unknown>>(action, { allowedApps, ...args }, timeoutMs));
      const frame = (window: number) => request('window_bounds', { window });

      /** The control a step names, matched as the old driver did: name exactly (ignoring case), automationId and controlType exactly. */
      const elementId = async (window: number, target: Target): Promise<string | undefined> => {
        if (!target.name && !target.automationId && !target.controlType) return undefined;
        const found = await request('uia_find', { window, name: target.name, automationId: target.automationId, controlType: target.controlType, max: 200 }, 30_000);
        const wanted = target.name?.toLowerCase();
        const match = list(found.elements).find((element) => wanted === undefined || String(element.name ?? '').toLowerCase() === wanted);
        if (!match) throw new Error('Element not found');
        return String(match.id);
      };
      const act = async (window: number, target: Target, op: 'read_text' | 'set_value' | 'invoke', value?: string) => {
        const id = await elementId(window, target);
        if (!id) throw new Error(`Name the control for ${op}: name, automationId or controlType`);
        return request('uia_act', { window, stopFile: stop, element: id, op, ...(value !== undefined ? { value } : {}) });
      };
      const done = (answer: Record<string, unknown>) => ({ done: answer.done === true, ...(typeof answer.pending === 'string' ? { pending: answer.pending } : {}) });

      switch (step.action) {
        case 'list_windows': {
          const answer = await request('windows', {});
          return { windows: list(answer.windows).map((item) => ({ ...item, handle: Number(item.handle), title: String(item.title ?? ''), app: String(item.app ?? ''), pid: Number(item.pid), bounds: box(item.bounds) })) };
        }
        case 'tree': {
          const window = await frame(step.window);
          const found = await request('uia_find', { window: step.window, max: 200 }, 30_000);
          const elements = list(found.elements).map((item) => ({
            type: String(item.controlType ?? ''), name: String(item.name ?? ''), id: String(item.automationId ?? ''), enabled: item.enabled === true, bounds: box(item.bounds),
            element: String(item.id), // the host's element id, for desktop_element and desktop_input
          }));
          return { window: String(window.title ?? ''), elements, ...(found.truncated === true ? { truncated: true } : {}) };
        }
        case 'read_text': {
          // Without a control the old driver read the window itself, whose text is its title.
          if (!step.name && !step.automationId && !step.controlType) return { text: String((await frame(step.window)).title ?? '') };
          const answer = await act(step.window, step, 'read_text');
          return { text: typeof answer.text === 'string' ? answer.text : '' };
        }
        case 'set_value': return done(await act(step.window, step, 'set_value', String(step.text ?? '')));
        case 'invoke': return done(await act(step.window, step, 'invoke'));
        case 'type_text': {
          const text = String(step.text ?? '');
          if (text.length === 0) throw new Error('type_text needs text');
          const answer = await call(() => input.input(step.window, { action: 'type', text }, allowedApps));
          return { done: true, typed: Number(answer.typed ?? text.length) };
        }
        case 'press_key': {
          const combo = legacyKeyToCombo(String(step.key ?? '')); // refused before anything reaches the host
          await call(() => input.input(step.window, { action: 'key', keys: [...combo.modifiers, combo.key].join('+') }, allowedApps));
          return { done: true };
        }
        case 'click': {
          // Screen coordinates, as before. Checked here before the window is focused, and again by the host after it.
          const [bx, by, bw, bh] = box((await frame(step.window)).bounds) as [number, number, number, number];
          if (step.x < bx || step.y < by || step.x >= bx + bw || step.y >= by + bh) throw new Error('Point is outside the permitted window');
          await call(() => input.input(step.window, { action: 'click', x: step.x, y: step.y, coords: 'screen' }, allowedApps));
          return { done: true };
        }
        case 'close_window': {
          // A polite close request, as the window's own close button; the application may still ask about unsaved work.
          const window = await frame(step.window);
          const answer = await request('close_app', { app: String(window.app ?? ''), window: step.window, stopFile: stop });
          return { done: true, closed: list(answer.stillOpen).length === 0 };
        }
        case 'screenshot': {
          const window = await frame(step.window);
          if (window.minimized === true) throw new Error('The window is minimised; restore it before taking a picture');
          const [x, y, width, height] = box(window.bounds) as [number, number, number, number];
          if (width <= 0 || height <= 0) throw new Error('Window has no visible area');
          // Windows of denied applications (credential stores and prompts) are painted black, as in every other desktop picture.
          const shot = await request('capture', { x, y, width, height, maskApps: deniedApps(config) }, 30_000);
          const id = String(shot.id);
          try {
            const png = await request('png', { id, maxWidth: step.maxWidth ?? 0 }, 60_000);
            return { width: Number(shot.width), height: Number(shot.height), imageWidth: Number(png.width), imageHeight: Number(png.height), pngBase64: String(png.data ?? '') };
          } finally { await host.request('drop', { id }, 10_000).catch(() => undefined); }
        }
        default: throw new Error('Unknown computer-use action');
      }
    },
  };
}
