import type { ApiReply } from '../shared/api.js';

/**
 * Turning the remote link on from the window. The page only asks; the consent is the owner's answer to a native message box shown by
 * the main process, which names the relay this PC will register with. Only then is the daemon's own command line run. Until that
 * moment nothing has been sent anywhere: the identity is a local file and the daemon stays off the relay.
 * A page, a connection or a compromised renderer can ask for the box, but cannot answer it.
 */
export interface LinkDeps {
  /** Runs the daemon command line with these arguments after --config: ['remote-identity'] or ['remote-link', 'on']. */
  run(args: string[]): Promise<ApiReply<{ output: string }>>;
  /** A native confirmation naming the relay. */
  confirm(choice: { relayHost: string }): Promise<boolean>;
}

type Reply = ApiReply<{ output: string; canceled?: boolean }>;
const CANCELED: Reply = { ok: true, value: { output: '', canceled: true } };

/** What `remote-identity` says about this install, as far as this flow needs it. */
function factsOf(output: string): { mode: string; relayHost: string } | null {
  try {
    const raw = JSON.parse(output.trim().split(/\r?\n/).pop() ?? '') as { mode?: unknown; connectorUrl?: unknown };
    if (raw === null || typeof raw !== 'object' || typeof raw.mode !== 'string' || typeof raw.connectorUrl !== 'string') return null;
    return { mode: raw.mode, relayHost: new URL(raw.connectorUrl).host };
  } catch { return null; }
}

export async function enableRemoteLink(deps: LinkDeps): Promise<Reply> {
  const identity = await deps.run(['remote-identity']);
  if (!identity.ok) return { ok: false, error: identity.error };
  const facts = factsOf(identity.value.output);
  if (facts === null) return { ok: false, error: 'The daemon did not report this PC\'s identity (an older build?).' };
  if (facts.mode !== 'key') return { ok: false, error: 'This install still uses a device token from an earlier version; it has no link switch.' };
  if (!await deps.confirm({ relayHost: facts.relayHost })) return CANCELED;
  const on = await deps.run(['remote-link', 'on']);
  if (!on.ok) return { ok: false, error: on.error };
  return { ok: true, value: { output: on.value.output } };
}
