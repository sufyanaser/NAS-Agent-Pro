// Sandboxed preload: it can only require "electron", so the channel names are repeated here (a test checks they match shared/contracts.ts).
import { contextBridge, ipcRenderer } from 'electron';
import type { CompanionLayout, DaemonState, FeedEntry, NasBridge, UiSettings } from '../shared/contracts.js';
import type { VoiceEvent } from '../shared/voice.js';

const bridge: NasBridge = {
  getSnapshot: () => ipcRenderer.invoke('nas:snapshot'),
  onState: (listener) => {
    const handler = (_event: unknown, state: DaemonState): void => listener(state);
    ipcRenderer.on('nas:state', handler);
    return () => { ipcRenderer.off('nas:state', handler); };
  },
  onEvent: (listener) => {
    const handler = (_event: unknown, entry: FeedEntry): void => listener(entry);
    ipcRenderer.on('nas:event', handler);
    return () => { ipcRenderer.off('nas:event', handler); };
  },
  onSettings: (listener) => {
    const handler = (_event: unknown, settings: UiSettings): void => listener(settings);
    ipcRenderer.on('nas:settings', handler);
    return () => { ipcRenderer.off('nas:settings', handler); };
  },
  setSettings: (settings: UiSettings) => ipcRenderer.invoke('nas:set-settings', settings),
  request: (request) => ipcRenderer.invoke('nas:api', request),
  control: (method) => ipcRenderer.invoke('nas:control', method),
  openApp: (screen) => ipcRenderer.send('nas:open-app', screen),
  companion: {
    getLayout: () => ipcRenderer.invoke('nas:get-layout'),
    onLayout: (listener) => {
      const handler = (_event: unknown, layout: CompanionLayout): void => listener(layout);
      ipcRenderer.on('nas:layout', handler);
      return () => { ipcRenderer.off('nas:layout', handler); };
    },
    moveBy: (dx, dy) => ipcRenderer.send('nas:move', dx, dy),
    drop: () => ipcRenderer.invoke('nas:drop'),
    setMode: (mode) => ipcRenderer.invoke('nas:set-mode', mode),
    dock: () => ipcRenderer.invoke('nas:dock'),
  },
  // The approval window: how many requests wait (the main process hides the window at zero) and "bring it back" for the reminder.
  approval: {
    sync: (waiting) => ipcRenderer.send('nas:approval-sync', waiting),
    show: () => ipcRenderer.send('nas:approval-show'),
  },
  // Voice: fixed requests checked again in the main process (shared/voice.ts parseVoiceRequest); events go only to the window that listens.
  voice: {
    request: (request) => ipcRenderer.invoke('nas:voice', request),
    onEvent: (listener) => {
      const handler = (_event: unknown, event: VoiceEvent): void => listener(event);
      ipcRenderer.on('nas:voice-event', handler);
      return () => { ipcRenderer.off('nas:voice-event', handler); };
    },
  },
};

contextBridge.exposeInMainWorld('nas', bridge);
