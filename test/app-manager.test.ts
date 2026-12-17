import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverInstalledApps, type SystemProbe } from '../src/app-probe.js';

function fakeProbe(): SystemProbe {
  return {
    snapshot: async () => ({
      uninstall: [
        { name: 'Visual Studio Code', version: '1.96.0', location: 'C:\\Apps\\VSCode', icon: '"C:\\Apps\\VSCode\\Code.exe",0' },
        { name: '1Password', version: '8.10', location: 'C:\\Apps\\1Password', icon: 'C:\\Apps\\1Password\\1Password.exe,0' },
        { name: 'Uninstaller Only', version: '1.0', location: 'C:\\Apps\\Skip', icon: 'C:\\Apps\\Skip\\unins000.exe' },
        { name: 'Custom Studio', version: '2.4', location: 'C:\\Apps\\CustomStudio' },
      ],
      appx: [],
      processes: [
        { name: 'Code.exe', path: 'C:\\Apps\\VSCode\\Code.exe' },
        { name: 'powershell.exe', path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' },
        { name: 'notepad.exe', path: 'C:\\Windows\\System32\\notepad.exe' },
      ],
      appPaths: {},
    }),
    isFile: () => true,
    list: (dir) => (dir === 'C:\\Apps\\CustomStudio' ? ['CustomStudio.exe', 'unins000.exe'] : []),
    env: () => undefined,
  };
}

test('discoverInstalledApps reuses SystemProbe, resolves exes/icons, marks running and restricted apps, and skips uninstallers', async () => {
  const result = await discoverInstalledApps(fakeProbe(), ['customstudio.exe']);
  assert.equal(result.error, undefined);
  const byExe = new Map(result.apps.map((app) => [app.exe, app]));
  assert.equal(byExe.has('unins000.exe'), false, 'skips uninstaller executables');

  const vscode = byExe.get('code.exe');
  assert.ok(vscode);
  assert.equal(vscode.displayName, 'Visual Studio Code');
  assert.equal(vscode.running, true);
  assert.equal(vscode.denied, false);
  assert.equal(vscode.notRequestable, false);
  assert.equal(vscode.iconPath, 'C:\\Apps\\VSCode\\Code.exe');

  const onepass = byExe.get('1password.exe');
  assert.ok(onepass);
  assert.equal(onepass.denied, true, 'built-in denied app flagged');

  const custom = byExe.get('customstudio.exe');
  assert.ok(custom);
  assert.equal(custom.denied, true, 'extra denied app flagged');
  assert.equal(custom.exePath, 'C:\\Apps\\CustomStudio\\CustomStudio.exe');

  const notepad = byExe.get('notepad.exe');
  assert.ok(notepad);
  assert.equal(notepad.running, true);
});

test('discoverInstalledApps skips suffixed uninstallers and resolves real Adobe Creative Cloud executable', async () => {
  const probe: SystemProbe = {
    snapshot: async () => ({
      uninstall: [
        {
          name: 'Adobe Creative Cloud',
          version: '6.11.1.1.9',
          icon: 'C:\\Program Files (x86)\\Adobe\\Adobe Creative Cloud\\ACC\\Creative Cloud Uninstaller.exe',
        },
      ],
      appx: [],
      processes: [],
      appPaths: {},
    }),
    isFile: () => true,
    list: (dir) => {
      if (dir.toLowerCase() === 'c:\\program files (x86)\\adobe\\adobe creative cloud\\acc') {
        return ['Creative Cloud Uninstaller.exe'];
      }
      if (dir.toLowerCase() === 'c:\\program files\\adobe\\adobe creative cloud\\acc') {
        return ['Adobe Crash Processor.exe', 'Creative Cloud CustomHook.exe', 'Creative Cloud UI Helper.exe', 'Creative Cloud.exe', 'CRLogTransport.exe', 'CRWindowsClientService.exe'];
      }
      return [];
    },
    env: () => undefined,
  };
  const result = await discoverInstalledApps(probe);
  const byExe = new Map(result.apps.map((app) => [app.exe, app]));
  assert.equal(byExe.has('creative cloud uninstaller.exe'), false, 'must never expose uninstaller as app exe');
  const acc = byExe.get('creative cloud.exe');
  assert.ok(acc, 'must resolve real Creative Cloud.exe from 64-bit Program Files sibling');
  assert.equal(acc.displayName, 'Adobe Creative Cloud');
  assert.equal(acc.exePath, 'C:\\Program Files\\Adobe\\Adobe Creative Cloud\\ACC\\Creative Cloud.exe');
  assert.equal(acc.iconPath, 'C:\\Program Files\\Adobe\\Adobe Creative Cloud\\ACC\\Creative Cloud.exe');
});
