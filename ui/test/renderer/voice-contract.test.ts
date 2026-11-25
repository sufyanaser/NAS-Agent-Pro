import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SCREEN_IDS, parseSettings } from '../../shared/contracts';
import {
  DEFAULT_VOICE, VOICE_IPC, commandFor, langOfCulture, micPermitted, parseVoiceEvent, parseVoiceRequest, parseVoiceSettings, phrasesFor, sapiRate, type MicContext,
} from '../../shared/voice';
import { parseCommand } from '../../src/companion/commands';
import { voiceAr } from '../../src/i18n/voice.ar';
import { voiceEn } from '../../src/i18n/voice.en';

describe('voice requests from the renderer', () => {
  it('accepts exactly the six fixed requests with bounded values', () => {
    expect(parseVoiceRequest({ op: 'status' })).toEqual({ op: 'status' });
    expect(parseVoiceRequest({ op: 'stop-speaking', extra: 1 })).toEqual({ op: 'stop-speaking' });
    expect(parseVoiceRequest({ op: 'stop-listening' })).toEqual({ op: 'stop-listening' });
    expect(parseVoiceRequest({ op: 'listen', lang: 'ar' })).toEqual({ op: 'listen', lang: 'ar' });
    expect(parseVoiceRequest({ op: 'speak', text: 'Hi', voice: 'Microsoft Zira Desktop', rate: 1.2 })).toEqual({ op: 'speak', text: 'Hi', voice: 'Microsoft Zira Desktop', rate: 1.2 });
    expect(parseVoiceRequest({ op: 'open-settings', page: 'speech' })).toEqual({ op: 'open-settings', page: 'speech' });
  });

  it('refuses everything else', () => {
    for (const bad of [null, 'status', {}, { op: 'run', command: 'calc' }, { op: 'listen', lang: 'fr' }, { op: 'listen' },
      { op: 'speak', text: '', voice: 'v', rate: 1 }, { op: 'speak', text: 'x'.repeat(501), voice: 'v', rate: 1 }, { op: 'speak', text: 'x', voice: 'v\n', rate: 1 },
      { op: 'speak', text: 'x', voice: 'v', rate: 9 }, { op: 'speak', text: 'x', voice: 'v', rate: Number.NaN }, { op: 'open-settings', page: 'ms-settings:privacy' },
      { op: 'open-settings', page: 'https://example.com' }]) {
      expect(parseVoiceRequest(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('validates events before the page sees them', () => {
    expect(parseVoiceEvent({ type: 'final', text: 'status', command: '/status', confidence: 0.9 })).toEqual({ type: 'final', text: 'status', command: '/status', confidence: 0.9 });
    expect(parseVoiceEvent({ type: 'end', reason: 'silence' })).toEqual({ type: 'end', reason: 'silence' });
    expect(parseVoiceEvent({ type: 'end', reason: 'boom' })).toBeNull();
    expect(parseVoiceEvent({ type: 'final', text: 'x', command: 5, confidence: 1 })).toBeNull();
  });

  it('uses channel names that the sandboxed preload repeats verbatim', () => {
    const preload = readFileSync(resolve(process.cwd(), 'electron/preload.cts'), 'utf8');
    for (const channel of Object.values(VOICE_IPC)) expect(preload).toContain(`'${channel}'`);
  });
});

describe('spoken commands', () => {
  it('turns every phrase into an existing compact command, and /open only into real screens', () => {
    const known = new Set(['status', 'tasks', 'help', 'open', 'cancel', 'halt', 'resume']);
    for (const lang of ['en', 'ar'] as const) {
      const phrases = phrasesFor(lang);
      expect(phrases.length).toBeGreaterThan(10);
      for (const phrase of phrases) {
        expect(phrase.length, phrase).toBeLessThanOrEqual(60);
        const command = commandFor(lang, phrase);
        expect(command, phrase).not.toBeNull();
        const parsed = parseCommand(command!);
        expect(known.has(parsed!.name), `${phrase} -> ${command}`).toBe(true);
        if (parsed!.name === 'open' && parsed!.args[0]) expect((SCREEN_IDS as readonly string[]).includes(parsed!.args[0]), command!).toBe(true);
      }
    }
  });

  it('matches what an engine reports regardless of case and punctuation, and nothing else', () => {
    expect(commandFor('en', 'Open Settings.')).toBe('/open settings');
    expect(commandFor('en', 'show tasks')).toBe('/tasks');
    expect(commandFor('en', 'all tasks')).toBe('/tasks all');
    expect(commandFor('en', 'cancel')).toBe('/cancel ');
    expect(commandFor('ar', 'افتح الإعدادات')).toBe('/open settings');
    expect(commandFor('ar', 'الحالة؟')).toBe('/status');
    expect(commandFor('en', 'delete everything')).toBeNull();
    expect(commandFor('en', 'status and halt')).toBeNull();
  });
});

describe('voice settings', () => {
  it('keeps valid choices and bounds the rate', () => {
    expect(parseVoiceSettings({ voice: { ar: 'browser:Microsoft Naayf', en: 'windows:Microsoft Zira Desktop' }, rate: 1.26 }))
      .toEqual({ voice: { ar: 'browser:Microsoft Naayf', en: 'windows:Microsoft Zira Desktop' }, rate: 1.3 });
    expect(parseVoiceSettings({ voice: { ar: 'no provider', en: 42 }, rate: 7 })).toEqual({ voice: { ar: null, en: null }, rate: 2 });
    expect(parseVoiceSettings({ rate: 0.1 }).rate).toBe(0.5);
    expect(parseVoiceSettings(undefined)).toEqual(DEFAULT_VOICE);
  });

  it('are part of the UI settings file and survive a save', () => {
    expect(DEFAULT_SETTINGS.voice).toEqual(DEFAULT_VOICE);
    expect(parseSettings({ voice: { rate: 1.5 } }).voice).toEqual({ ...DEFAULT_VOICE, rate: 1.5 });
    expect(parseSettings({ theme: 'dark' }).voice).toEqual(DEFAULT_VOICE);
  });

  it('maps the rate to SAPI and cultures to languages', () => {
    expect([0.5, 1, 1.5, 2].map(sapiRate)).toEqual([-6, 0, 4, 6]);
    expect([langOfCulture('ar-SA'), langOfCulture('ar-IQ'), langOfCulture('en-GB'), langOfCulture('fr-FR')]).toEqual(['ar', 'ar', 'en', null]);
  });
});

describe('microphone permission', () => {
  const base: MicContext = { permission: 'media', mediaTypes: ['audio'], ownWindow: true, ownsActiveSession: true, rendererCapture: true };
  it('is granted only for audio, to the app\'s own window, while that window listens, for a renderer-capture provider', () => {
    expect(micPermitted(base)).toBe(true);
    expect(micPermitted({ ...base, rendererCapture: false })).toBe(false); // the Windows helper: never
    expect(micPermitted({ ...base, ownsActiveSession: false })).toBe(false);
    expect(micPermitted({ ...base, ownWindow: false })).toBe(false);
    expect(micPermitted({ ...base, mediaTypes: ['audio', 'video'] })).toBe(false);
    expect(micPermitted({ ...base, mediaTypes: ['video'] })).toBe(false);
    expect(micPermitted({ ...base, mediaTypes: [] })).toBe(false);
    expect(micPermitted({ ...base, mediaTypes: undefined })).toBe(false);
    for (const permission of ['geolocation', 'notifications', 'clipboard-read', 'display-capture', 'openExternal']) expect(micPermitted({ ...base, permission })).toBe(false);
  });
});

describe('voice dictionaries', () => {
  it('have the same keys and placeholders in Arabic and English', () => {
    const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();
    expect(Object.keys(voiceAr).sort()).toEqual(Object.keys(voiceEn).sort());
    for (const key of Object.keys(voiceEn) as (keyof typeof voiceEn)[]) expect(placeholders(voiceAr[key]), key).toEqual(placeholders(voiceEn[key]));
  });
});
