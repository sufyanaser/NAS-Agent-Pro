import { app, ipcMain, shell, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { VOICE_IPC, parseVoiceRequest, type VoiceEvent } from '../shared/voice.js';
import { VoiceHost, helperSpec } from './voice-host.js';
import { VoiceService, type VoiceOwner } from './voice-service.js';

// Voice in the main process: one IPC handler (fixed, validated requests), the Windows speech helper, and the microphone permission rule.

/** Fixed Windows settings pages; nothing else can be opened from here. */
const SETTINGS_PAGES = { speech: 'ms-settings:speech', language: 'ms-settings:regionlanguage' } as const;

export interface VoiceGlue {
  /** For session.setPermissionRequestHandler: true only for the microphone under the rule in shared/voice.ts (never, with the Windows helper). */
  permit(contents: WebContents | null, permission: string, details: unknown): boolean;
}

export function registerVoice(options: { root: string; isOwnWindow: (event: IpcMainInvokeEvent) => boolean; isOwnContents: (contents: WebContents) => boolean }): VoiceGlue {
  const script = join(options.root, 'electron', 'voice-helper.ps1');
  const unavailable = process.platform !== 'win32' ? 'Windows speech exists only on Windows.' : !existsSync(script) ? `The speech helper script is missing (${script}).` : undefined;
  const service = new VoiceService({
    helper: unavailable ? null : new VoiceHost(helperSpec(script)),
    unavailable,
    openSettings: async (page) => { await shell.openExternal(SETTINGS_PAGES[page]); },
  });

  const owners = new Map<number, VoiceOwner>();
  const ownerOf = (contents: WebContents): VoiceOwner => {
    const known = owners.get(contents.id);
    if (known) return known;
    const owner: VoiceOwner = {
      id: contents.id,
      alive: () => !contents.isDestroyed(),
      send: (event: VoiceEvent) => { if (!contents.isDestroyed()) contents.send(VOICE_IPC.event, event); },
    };
    owners.set(contents.id, owner);
    // Closing, reloading or navigating the window ends its session, so the microphone is never left open behind it.
    const gone = (): void => { service.ownerGone(contents.id); };
    contents.once('destroyed', () => { gone(); owners.delete(contents.id); });
    contents.on('did-start-navigation', (details) => { if (details.isMainFrame && !details.isSameDocument) gone(); });
    contents.on('render-process-gone', gone);
    return owner;
  };

  ipcMain.handle(VOICE_IPC.request, async (event, value: unknown) => {
    if (!options.isOwnWindow(event)) throw new Error('Refused');
    const request = parseVoiceRequest(value);
    if (!request) return { ok: false, error: 'Not a valid voice request.' };
    return service.handle(request, ownerOf(event.sender));
  });

  app.on('before-quit', () => service.dispose());

  return {
    permit: (contents, permission, details) => {
      const ownerId = contents && !contents.isDestroyed() && options.isOwnContents(contents) ? contents.id : null;
      const raw = details !== null && typeof details === 'object' ? (details as { mediaTypes?: unknown }).mediaTypes : undefined;
      const mediaTypes = Array.isArray(raw) ? raw.filter((type): type is string => typeof type === 'string') : undefined;
      return service.permitMicrophone(ownerId, permission, mediaTypes);
    },
  };
}
