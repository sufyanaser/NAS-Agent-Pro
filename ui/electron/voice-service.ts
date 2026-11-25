import {
  commandFor, langOfCulture, micPermitted, phrasesFor, sapiRate,
  type VoiceEvent, type VoiceLang, type VoiceReply, type VoiceRequest, type WindowsVoiceStatus,
} from '../shared/voice.js';
import type { EventEmitter } from 'node:events';
import { parseInventory, type HelperInventory, type HelperMessage } from './voice-host.js';

// Main-process voice logic, without Electron (tested with fakes). electron/voice.ts connects it to IPC and the windows.

/** The parts of VoiceHost this service uses. */
export interface HelperLike {
  call(op: 'hello' | 'speak' | 'stop-speaking' | 'listen' | 'stop-listening', payload?: Record<string, unknown>, timeoutMs?: number, onId?: (id: number) => void):
    Promise<{ ok: true; value: unknown; id: number } | { ok: false; error: string; id: number }>;
  on: EventEmitter['on'];
  stop(): void;
}

/** A window that may use voice: the app's main window or the companion. */
export interface VoiceOwner { id: number; send(event: VoiceEvent): void; alive(): boolean }

/** Hard limit on one push-to-talk session, enforced here as well as in the helper. */
export const SESSION_LIMIT_MS = 16_000;
/** Below this confidence a recognised phrase is reported as not understood rather than put in the command box. */
export const MIN_CONFIDENCE = 0.5;

export interface VoiceServiceOptions {
  helper: HelperLike | null;
  /** Why there is no helper (not Windows, script missing). */
  unavailable?: string;
  openSettings(page: 'speech' | 'language'): Promise<void>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface Session { id: number | null; owner: VoiceOwner; lang: VoiceLang; timer: unknown }

export class VoiceService {
  private inventory?: HelperInventory;
  private session?: Session;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly options: VoiceServiceOptions) {
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
    const helper = options.helper;
    if (!helper) return;
    helper.on('partial', (message: Extract<HelperMessage, { type: 'partial' }>) => { if (this.isCurrent(message.session)) this.session?.owner.send({ type: 'partial', text: message.text }); });
    helper.on('final', (message: Extract<HelperMessage, { type: 'final' }>) => {
      const session = this.session;
      if (!session || !this.isCurrent(message.session)) return;
      const command = message.confidence >= MIN_CONFIDENCE ? commandFor(session.lang, message.text) : null;
      session.owner.send({ type: 'final', text: message.text, command, confidence: message.confidence });
    });
    helper.on('end', (message: Extract<HelperMessage, { type: 'end' }>) => { if (this.isCurrent(message.session)) this.finish(message.reason, message.detail); });
    helper.on('exit', () => { this.inventory = undefined; if (this.session) this.finish('error', 'The Windows speech helper stopped.'); });
  }

  private isCurrent(session: number): boolean { return this.session !== undefined && this.session.id === session; }

  private finish(reason: Extract<VoiceEvent, { type: 'end' }>['reason'], detail?: string): void {
    const session = this.session;
    if (!session) return;
    this.session = undefined;
    this.clearTimer(session.timer);
    if (session.owner.alive()) session.owner.send({ type: 'end', reason, ...(detail ? { detail } : {}) });
  }

  /** Whether a renderer may have the microphone now (see micPermitted). The Windows helper records in its own process, so never. */
  permitMicrophone(ownerId: number | null, permission: string, mediaTypes: readonly string[] | undefined): boolean {
    return micPermitted({ permission, mediaTypes, ownWindow: ownerId !== null, ownsActiveSession: ownerId !== null && this.session?.owner.id === ownerId, rendererCapture: false });
  }

  get listeningOwner(): number | undefined { return this.session?.owner.id; }

  async status(): Promise<WindowsVoiceStatus> {
    const helper = this.options.helper;
    if (!helper) return { available: false, detail: this.options.unavailable ?? 'Windows speech is not available.', voices: [], recognizers: [] };
    if (!this.inventory) {
      const reply = await helper.call('hello', {}, 45_000);
      if (!reply.ok) return { available: false, detail: reply.error, voices: [], recognizers: [] };
      const inventory = parseInventory(reply.value);
      if (!inventory) return { available: false, detail: 'The Windows speech helper sent an unexpected answer.', voices: [], recognizers: [] };
      this.inventory = inventory;
    }
    return { available: true, voices: this.inventory.voices, recognizers: this.inventory.recognizers };
  }

  private recognizerFor(lang: VoiceLang): { name: string; culture: string } | undefined {
    const candidates = this.inventory?.recognizers.filter((entry) => langOfCulture(entry.culture) === lang) ?? [];
    const preferred = lang === 'ar' ? 'ar-sa' : 'en-us';
    return candidates.find((entry) => entry.culture.toLowerCase() === preferred) ?? candidates[0];
  }

  async handle(request: VoiceRequest, owner: VoiceOwner): Promise<VoiceReply<unknown>> {
    const helper = this.options.helper;
    switch (request.op) {
      case 'status': return { ok: true, value: await this.status() };
      case 'open-settings': await this.options.openSettings(request.page); return { ok: true, value: null };
      case 'stop-speaking': if (helper) await helper.call('stop-speaking'); return { ok: true, value: null };
      case 'speak': {
        if (!helper) return { ok: false, error: this.options.unavailable ?? 'Windows speech is not available.' };
        const status = await this.status();
        if (!status.voices.some((voice) => voice.name === request.voice)) return { ok: false, error: 'That voice is not installed.' };
        const reply = await helper.call('speak', { text: request.text, voice: request.voice, rate: sapiRate(request.rate) });
        return reply.ok ? { ok: true, value: null } : { ok: false, error: reply.error };
      }
      case 'stop-listening': {
        if (!this.session || this.session.owner.id !== owner.id) return { ok: true, value: null };
        if (helper) await helper.call('stop-listening');
        return { ok: true, value: null };
      }
      case 'listen': {
        if (!helper) return { ok: false, error: 'unavailable' };
        if (this.session) return { ok: false, error: 'busy' };
        const status = await this.status();
        if (!status.available) return { ok: false, error: 'unavailable' };
        const recognizer = this.recognizerFor(request.lang);
        if (!recognizer) return { ok: false, error: 'unavailable' };
        if (this.session) return { ok: false, error: 'busy' };
        const session: Session = { id: null, owner, lang: request.lang, timer: undefined };
        this.session = session;
        session.timer = this.setTimer(() => { if (this.session === session) { void helper.call('stop-listening'); this.finish('timeout'); } }, SESSION_LIMIT_MS);
        const reply = await helper.call('listen', { culture: recognizer.culture, phrases: phrasesFor(request.lang), maxSeconds: 15 }, 10_000, (id) => { session.id = id; });
        if (!reply.ok) {
          if (this.session === session) { this.session = undefined; this.clearTimer(session.timer); }
          return { ok: false, error: reply.error.startsWith('no-microphone') ? 'no-microphone' : reply.error };
        }
        return { ok: true, value: { culture: recognizer.culture } };
      }
    }
  }

  /** A window closed or navigated: its session ends and the microphone is released. */
  ownerGone(ownerId: number): void {
    if (this.session?.owner.id !== ownerId) return;
    void this.options.helper?.call('stop-listening');
    this.finish('stopped');
  }

  dispose(): void { if (this.session) this.ownerGone(this.session.owner.id); this.options.helper?.stop(); }
}
