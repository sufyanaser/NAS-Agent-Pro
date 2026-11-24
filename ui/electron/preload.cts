// Sandboxed preload: it can only require "electron", so the channel names are repeated here (a test checks they match shared/contracts.ts).
import { contextBridge, ipcRenderer } from 'electron';
import type { DaemonState, FeedEntry, NasBridge, UiSettings } from '../shared/contracts.js';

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
  setSettings: (settings: UiSettings) => ipcRenderer.invoke('nas:set-settings', settings),
  request: (request) => ipcRenderer.invoke('nas:api', request),
};

contextBridge.exposeInMainWorld('nas', bridge);
