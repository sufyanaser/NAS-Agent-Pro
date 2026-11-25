import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge } from '../../shared/contracts';
import { ErrorNotice, isNotSetUp } from '../../src/components/ErrorNotice';
import { AppStateProvider } from '../../src/state/app-state';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };

function renderNotice(error: string, language: 'en' | 'ar' = 'en') {
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: ONLINE, feed: [], settings: { ...DEFAULT_SETTINGS, language }, systemLanguage: 'en-US' }),
    onState: () => () => undefined,
    onEvent: () => () => undefined,
    onSettings: () => () => undefined,
    setSettings: async (next) => next,
    openApp: () => undefined,
    control: async () => ({ ok: true, value: { output: '{}' } }),
    companion: {
      getLayout: async () => ({ mode: 'compact', edge: null }),
      onLayout: () => () => undefined,
      moveBy: () => undefined,
      drop: async () => ({ mode: 'compact', edge: null }),
      setMode: async () => ({ mode: 'compact', edge: null }),
      dock: async () => ({ mode: 'docked', edge: 'right' }),
    },
    request: (async () => ({ ok: false, error: 'unused' })) as NasBridge['request'],
  };
  return render(
    <AppStateProvider bridge={bridge}>
      <ErrorNotice error={error} />
    </AppStateProvider>,
  );
}

describe('ErrorNotice', () => {
  it('treats missing MCP tools as not-set-up notes and keeps real not-found errors as alerts', async () => {
    expect(isNotSetUp('MCP error -32602: Tool desktop_status not found')).toBe(true);
    expect(isNotSetUp('Tool bridge_status not found')).toBe(true);
    for (const real of ['Element not found', 'Window not found or its application is not permitted', 'Session not found', 'The daemon configuration was not found at C:\\data\\config.json']) {
      expect(isNotSetUp(real), real).toBe(false);
    }

    const first = renderNotice('MCP error -32602: Tool desktop_status not found');
    expect(await screen.findByRole('note')).toHaveTextContent(/not set up in its configuration/i);
    first.unmount();

    const second = renderNotice('Window not found or its application is not permitted');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Window not found or its application is not permitted/);
    second.unmount();

    renderNotice('Element not found', 'ar');
    const arAlert = await screen.findByRole('alert');
    expect(arAlert).toHaveTextContent(/Element not found/);
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
  });
});
