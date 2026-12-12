import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import { parseRemoteStatus, type ConfigFlags } from '../../shared/api-workbench';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge } from '../../shared/contracts';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', eventVersion: 1, port: 4405, configPath: 'C:\\app\\data\\config.json', counts: {} };
const flags = (remote: Partial<ConfigFlags['remote']> = {}): ConfigFlags => ({
  configPath: 'C:\\app\\data\\config.json', projectRoot: 'C:\\app', cliPath: 'C:\\app\\daemon\\dist\\src\\cli.js', cliBuilt: true,
  remote: { configured: true, enrolled: true, relayHost: 'relay.example', interactive: { sessions: false, git: false, memory: false, browser: false, computer: false, bridge: false }, commands: [], desktop: {}, ...remote },
  computerUse: { enabled: false, allowedApps: [], screenCapture: false, manage: false, apps: {} },
});

function bridgeFor(handler: (request: ApiRequest) => ApiReply<unknown>, options: { firstRun?: boolean; control?: (method: unknown) => ApiReply<{ output: string }> } = {}) {
  const requests: ApiRequest[] = [];
  const controls: unknown[] = [];
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: ONLINE, feed: [], settings: { ...DEFAULT_SETTINGS, language: 'en' }, systemLanguage: 'en-US', firstRun: options.firstRun }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control: (async (method: unknown) => { controls.push(method); return options.control ? options.control(method) : { ok: true as const, value: { output: '' } }; }) as NasBridge['control'], openApp: () => undefined,
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    setSettings: async (next) => next,
    request: (async (request: ApiRequest) => { requests.push(request); return handler(request); }) as NasBridge['request'],
  };
  return { bridge, requests, controls };
}

/** What `connector.identity` answers for an install with its own key pair. */
const keyIdentity = (over: Record<string, unknown> = {}): ApiReply<unknown> => ({ ok: true, value: {
  mode: 'key', deviceId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', fingerprint: 'a1b2c3d4e5f60718', protection: 'dpapi-current-user', createdAt: '2026-12-08T10:00:00.000Z', rotationPending: false, linked: false, ...over } });

const handler = (over: Record<string, ApiReply<unknown>> = {}) => (request: ApiRequest): ApiReply<unknown> => {
  const answers: Record<string, ApiReply<unknown>> = {
    'setup.config': { ok: true, value: flags() },
    'setup.remote': { ok: true, value: parseRemoteStatus('{"deviceConnected":true,"grants":0,"origin":"https://relay.example"}') },
    'connector.approve': { ok: true, value: { approved: true, client: 'ChatGPT' } }, ...over,
  };
  return answers[request.method] ?? { ok: false, error: 'unexpected' };
};

async function mount(f: ReturnType<typeof bridgeFor>, hash: string): Promise<void> {
  window.location.hash = hash;
  render(<AppStateProvider bridge={f.bridge}><AppShell /></AppStateProvider>);
  await screen.findByRole('navigation', { name: 'Main navigation' });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

describe('Connect ChatGPT screen', () => {
  beforeEach(() => { window.location.hash = ''; });

  it('shows the connector link built from the relay in the configuration, and the relay status', async () => {
    await mount(bridgeFor(handler()), '#/connect');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Connect ChatGPT');
    expect(await screen.findByText('https://relay.example/mcp')).toBeInTheDocument();
    expect(await screen.findByText('This PC is connected to the relay.')).toBeInTheDocument();
  });

  it('approves the code typed from the ChatGPT page, through the one fixed request', async () => {
    const f = bridgeFor(handler());
    await mount(f, '#/connect');
    fireEvent.change(await screen.findByLabelText('Approval code from the ChatGPT page'), { target: { value: 'abcd-2345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/Approved: ChatGPT/)).toBeInTheDocument();
    expect(f.requests.filter((request) => request.method === 'connector.approve')).toEqual([{ method: 'connector.approve', code: 'abcd-2345' }]);
  });

  it('refuses a code that cannot be one without asking the relay, and shows the relay\'s refusal in words', async () => {
    const f = bridgeFor(handler({ 'connector.approve': { ok: false, error: 'Relay answered 404: code not found or expired' } }));
    await mount(f, '#/connect');
    const field = await screen.findByLabelText('Approval code from the ChatGPT page');
    fireEvent.change(field, { target: { value: 'ABC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/eight letters and digits/)).toBeInTheDocument();
    expect(f.requests.some((request) => request.method === 'connector.approve')).toBe(false);
    fireEvent.change(field, { target: { value: 'ABCD-2345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/Not approved: Relay answered 404/)).toBeInTheDocument();
  });

  it('says so when the relay has not accepted this PC yet', async () => {
    await mount(bridgeFor(handler({ 'setup.remote': { ok: false, error: 'Relay answered 401: unauthorized' } })), '#/connect');
    expect(await screen.findByText(/has not accepted this PC yet/)).toBeInTheDocument();
  });

  it('with no remote section it shows no link and no approval form', async () => {
    await mount(bridgeFor(handler({ 'setup.config': { ok: true, value: flags({ configured: false, enrolled: false, relayHost: null }) } })), '#/connect');
    expect(await screen.findByText(/no remote section/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('an install that is not linked shows its own state and asks the relay nothing', async () => {
    const f = bridgeFor(handler({ 'connector.identity': keyIdentity() }));
    await mount(f, '#/connect');
    expect(await screen.findByRole('heading', { name: 'This PC' })).toBeInTheDocument();
    // The introduction does not point at a link that is not on the page yet.
    expect(screen.getByText(/This PC is not linked yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Add the link below/)).toBeNull();
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('a1b2c3d4')).toBeInTheDocument();
    expect(screen.queryByText('a1b2c3d4e5f60718293a4b5c6d7e8f90')).toBeNull();
    expect(screen.getByText(/protected by Windows for your user account/)).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
    expect(screen.getByText(/nothing about this PC is sent to the relay/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link this PC' })).toBeEnabled();
    // No link to paste, no approval form and no status question while the owner has not agreed.
    expect(screen.queryByText('https://relay.example/mcp')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(f.requests.some((request) => request.method === 'setup.remote')).toBe(false);
    expect(f.controls).toEqual([]);
  });

  it('linking goes through the owner control, and the steps appear once the link is on', async () => {
    let linked = false;
    const f = bridgeFor((request) => (request.method === 'connector.identity' ? keyIdentity({ linked }) : handler()(request)),
      { control: () => { linked = true; return { ok: true, value: { output: '{"enabled":true}' } }; } });
    await mount(f, '#/connect');
    fireEvent.click(await screen.findByRole('button', { name: 'Link this PC' }));
    expect(await screen.findByText('https://relay.example/mcp')).toBeInTheDocument();
    expect(f.controls).toEqual([{ method: 'remote-link-on' }]);
    expect(screen.getByText('On')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlink this PC' })).toBeEnabled();
    expect(await screen.findByText('This PC is connected to the relay.')).toBeInTheDocument();
  });

  it('when the owner cancels the confirmation nothing changes', async () => {
    const f = bridgeFor(handler({ 'connector.identity': keyIdentity() }), { control: () => ({ ok: true, value: { output: '', canceled: true } as { output: string } }) });
    await mount(f, '#/connect');
    fireEvent.click(await screen.findByRole('button', { name: 'Link this PC' }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText('Off')).toBeInTheDocument();
    expect(screen.queryByText('https://relay.example/mcp')).toBeNull();
    expect(screen.queryByText(/The link was not changed/)).toBeNull();
  });

  it('a linked install can be unlinked at once, and a refusal is shown in words', async () => {
    let linked = true;
    const f = bridgeFor((request) => (request.method === 'connector.identity' ? keyIdentity({ linked }) : handler()(request)),
      { control: (method) => ((method as { method: string }).method === 'remote-link-off' ? (linked = false, { ok: true, value: { output: '{"enabled":false}' } }) : { ok: false, error: 'Refused' }) });
    await mount(f, '#/connect');
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink this PC' }));
    expect(await screen.findByRole('button', { name: 'Link this PC' })).toBeInTheDocument();
    expect(f.controls).toEqual([{ method: 'remote-link-off' }]);
    expect(screen.queryByText('https://relay.example/mcp')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Link this PC' }));
    expect(await screen.findByText('The link was not changed: Refused')).toBeInTheDocument();
  });

  it('before the engine has made the identity, linking is not offered yet', async () => {
    await mount(bridgeFor(handler({ 'connector.identity': keyIdentity({ deviceId: null, fingerprint: null, protection: null, createdAt: null }) })), '#/connect');
    expect(await screen.findByText(/The engine makes it the first time it starts/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link this PC' })).toBeDisabled();
  });

  it('an install from an earlier version (device token) keeps the screen it had: no switch, the steps as before', async () => {
    const f = bridgeFor(handler({ 'connector.identity': { ok: true, value: { mode: 'legacy', deviceId: null, fingerprint: null, protection: null, createdAt: null, rotationPending: false, linked: null } } }));
    await mount(f, '#/connect');
    expect(await screen.findByText('https://relay.example/mcp')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'This PC' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Link this PC' })).toBeNull();
  });

  it('on the first run an enrolled install opens the permissions-aware setup wizard before connecting', async () => {
    const f = bridgeFor(handler(), { firstRun: true });
    await mount(f, '');
    expect(await screen.findByText(/Private by default: nothing is sent to the relay/)).toBeInTheDocument();
    expect(window.location.hash).toBe('#/setup');
    expect(f.requests.some((request) => request.method === 'connector.approve')).toBe(false);
    expect(f.controls.some((request) => typeof request === 'object' && request !== null && (request as { method?: string }).method === 'remote-link-on')).toBe(false);
  });
});
