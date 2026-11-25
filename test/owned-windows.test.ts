import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toWindowState } from '../src/window-manager.js';

// Photoshop's New Document and save dialogs are windows owned by its main window. They are listed with their owner so the tools can reach
// them (found live on 2026-11-25); the host still checks each one against the permitted applications by its process.
test('an owned dialog of a permitted application keeps its owner handle, and an ordinary window has none', () => {
  const dialog = toWindowState({ handle: 7474842, title: 'New Document', app: 'photoshop.exe', pid: 49220, minimized: false, maximized: false, foreground: true,
    display: 0, bounds: [1007, 151, 1082, 722], owner: 397538 });
  assert.equal(dialog.owner, 397538);
  assert.deepEqual(dialog.bounds, { x: 1007, y: 151, width: 1082, height: 722 });
  const main = toWindowState({ handle: 397538, title: 'Adobe Photoshop 2027', app: 'photoshop.exe', pid: 49220, bounds: [3840, 0, 2560, 1032] });
  assert.equal('owner' in main, false);
});
