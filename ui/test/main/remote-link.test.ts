import { describe, expect, it } from 'vitest';
import { ownerControlSpec, remoteLinkSpec } from '../../electron/desktop-api';
import { enableRemoteLink, type LinkDeps } from '../../electron/remote-link';
import { validateControl } from '../../shared/desktop-api';

const ROOT = 'C:\\app';
const CONFIG = 'C:\\app\\data\\config.json';
const identity = (mode: string): string => JSON.stringify({ mode, identity: { deviceId: 'a'.repeat(32) }, link: { enabled: false }, connectorUrl: 'https://relay.example/mcp' });

function deps(over: { identity?: string; identityFails?: string; confirm?: boolean; onFails?: string } = {}): LinkDeps & { ran: string[][]; asked: { relayHost: string }[] } {
  const ran: string[][] = [];
  const asked: { relayHost: string }[] = [];
  return {
    ran, asked,
    run: async (args) => {
      ran.push(args);
      if (args[0] === 'remote-identity') return over.identityFails ? { ok: false, error: over.identityFails } : { ok: true, value: { output: over.identity ?? identity('key') } };
      return over.onFails ? { ok: false, error: over.onFails } : { ok: true, value: { output: '{"enabled":true}' } };
    },
    confirm: async (choice) => { asked.push(choice); return over.confirm ?? true; },
  };
}

describe('linking this PC from the window', () => {
  it('reads the identity, asks the owner naming the relay, and only then switches the link on', async () => {
    const d = deps();
    expect(await enableRemoteLink(d)).toEqual({ ok: true, value: { output: '{"enabled":true}' } });
    expect(d.asked).toEqual([{ relayHost: 'relay.example' }]);
    expect(d.ran).toEqual([['remote-identity'], ['remote-link', 'on']]);
  });

  it('does nothing when the owner cancels', async () => {
    const d = deps({ confirm: false });
    expect(await enableRemoteLink(d)).toEqual({ ok: true, value: { output: '', canceled: true } });
    expect(d.ran).toEqual([['remote-identity']]);
  });

  it('does not ask at all when the identity cannot be read or the install has no switch', async () => {
    const broken = deps({ identityFails: 'The daemon command line was not found' });
    expect(await enableRemoteLink(broken)).toEqual({ ok: false, error: 'The daemon command line was not found' });
    const garbled = deps({ identity: 'not json' });
    expect(await enableRemoteLink(garbled)).toMatchObject({ ok: false });
    const legacy = deps({ identity: identity('legacy') });
    expect(await enableRemoteLink(legacy)).toMatchObject({ ok: false, error: expect.stringContaining('no link switch') });
    for (const d of [broken, garbled, legacy]) { expect(d.asked).toEqual([]); expect(d.ran).toEqual([['remote-identity']]); }
  });

  it('reports the daemon\'s refusal when the switch could not be set', async () => {
    expect(await enableRemoteLink(deps({ onFails: 'Access is denied.' }))).toEqual({ ok: false, error: 'Access is denied.' });
  });
});

describe('the remote link commands', () => {
  it('accepts the two requests and nothing shaped like them', () => {
    expect(validateControl({ method: 'remote-link-on' })).toEqual({ method: 'remote-link-on' });
    expect(validateControl({ method: 'remote-link-off', extra: 'ignored' })).toEqual({ method: 'remote-link-off' });
    for (const bad of [{ method: 'remote-link' }, { method: 'remote-enroll' }, { method: 'remote-reset-identity' }, { method: 'remote-rotate-key' }, 'remote-link-on']) expect(validateControl(bad)).toBeNull();
  });

  it('builds only the identity read and the three link words, with --config first', () => {
    expect(remoteLinkSpec(['remote-identity'], ROOT, CONFIG, 'node')?.args.slice(1)).toEqual(['--config', CONFIG, 'remote-identity']);
    expect(remoteLinkSpec(['remote-link', 'on'], ROOT, CONFIG, 'node')?.args.slice(1)).toEqual(['--config', CONFIG, 'remote-link', 'on']);
    expect(remoteLinkSpec(['remote-link', 'off'], ROOT, CONFIG, 'node')).not.toBeNull();
    expect(remoteLinkSpec(['remote-link', 'status'], ROOT, CONFIG, 'node')).not.toBeNull();
    for (const bad of [['remote-link'], ['remote-link', 'on', 'extra'], ['remote-link', 'toggle'], ['remote-enroll'], ['remote-reset-identity', 'yes'], ['remote-rotate-key'], ['remote-identity', '--config', 'x'], []]) {
      expect(remoteLinkSpec(bad, ROOT, CONFIG, 'node')).toBeNull();
    }
  });

  it('switching off is a plain owner command; switching on never is', () => {
    expect(ownerControlSpec({ method: 'remote-link-off' }, ROOT, CONFIG, 'node')?.args.slice(1)).toEqual(['--config', CONFIG, 'remote-link', 'off']);
    expect(ownerControlSpec({ method: 'remote-link-on' }, ROOT, CONFIG, 'node')).toBeNull();
  });
});
