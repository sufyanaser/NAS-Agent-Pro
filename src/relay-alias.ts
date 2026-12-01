/** What `remote-alias` was asked to do. Checked before any request: a typo must never reach the relay. */
export type AliasRequest = { action: 'status' } | { action: 'set'; deviceId: string | null };

const USAGE = 'remote-alias needs one argument: a 32-hex device id, "clear" (back to this PC) or "status"';

export function parseAliasArgument(argument: string | undefined): AliasRequest {
  if (argument === 'status') return { action: 'status' };
  if (argument === 'clear') return { action: 'set', deviceId: null };
  const id = (argument ?? '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error(USAGE);
  return { action: 'set', deviceId: id };
}
