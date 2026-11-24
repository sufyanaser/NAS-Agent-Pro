// PROPOSAL, not deployed and not part of the Worker build (relay/tsconfig.json only includes src/**).
// A strongly consistent replacement for the KV namespace that @cloudflare/workers-oauth-provider reads and writes.
//
// Why: the library keeps clients, grants, authorization codes and access tokens in `env.OAUTH_KV`. Workers KV is eventually
// consistent across Cloudflare locations (stale values and "not found" answers can live in a location for the cacheTtl,
// default 60 s) and allows one write per second per key. A Durable Object serialises every operation and is read-your-writes
// consistent from anywhere. This file holds both halves:
//   - OAuthStore: runs inside the existing DeviceTunnel Durable Object over its SQLite storage.
//   - DurableKv: the object that is handed to the library as `env.OAUTH_KV`; it forwards each call to that Durable Object.
// Only the KV methods the library calls are implemented (checked against @cloudflare/workers-oauth-provider 1.3.0):
//   get(key[, 'text' | { type: 'text' | 'json' }]), put(key, string, { expirationTtl | expiration, metadata }),
//   delete(key), list({ prefix, limit, cursor }) returning keys with name, expiration and metadata.
// Everything is erasable TypeScript so Node 24 can run it unchanged for the offline test in e2e-node.mjs.

/** The slice of the Durable Object SQL API the store uses (`ctx.storage.sql` satisfies it). */
export interface SqlLike { exec(query: string, ...bindings: unknown[]): { toArray(): unknown[] } }

export interface PutOptions { expirationTtl?: number; expiration?: number; metadata?: unknown }
export interface ListOptions { prefix?: string; limit?: number; cursor?: string | null }
export interface ListKey { name: string; expiration?: number; metadata?: unknown }
export interface ListResult { keys: ListKey[]; list_complete: boolean; cursor?: string }

export type StoreRequest =
  | { op: 'get'; key: string }
  | { op: 'put'; key: string; value: string; options?: PutOptions }
  | { op: 'delete'; key: string }
  | { op: 'list'; options?: ListOptions };
export type StoreResponse = { value: string | null } | { ok: true } | ListResult | { error: string };

const MAX_VALUE_BYTES = 1_000_000; // a Durable Object row may hold 2 MB; grants and tokens are a few KB
const MAX_LIST_LIMIT = 1000;
const PREFIX_END = '\u{10FFFF}';

interface Row { value?: string; key?: string; metadata?: string | null; expires_at?: number | null }

/** Runs inside the Durable Object. Every method is synchronous SQL, so each operation is atomic and ordered. */
export class OAuthStore {
  readonly sql: SqlLike;
  readonly clock: () => number;

  constructor(sql: SqlLike, clock: () => number = () => Date.now()) {
    this.sql = sql;
    this.clock = clock;
    this.sql.exec('CREATE TABLE IF NOT EXISTS oauth_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, metadata TEXT, expires_at INTEGER)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS oauth_kv_expiry ON oauth_kv (expires_at)');
  }

  get(key: string): string | null {
    const rows = this.sql.exec('SELECT value FROM oauth_kv WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)', key, this.clock()).toArray() as Row[];
    return rows[0]?.value ?? null;
  }

  put(key: string, value: string, options: PutOptions = {}): void {
    if (typeof value !== 'string') throw new TypeError('the store only accepts string values');
    if (value.length > MAX_VALUE_BYTES) throw new RangeError('value too large');
    const now = this.clock();
    let expiresAt: number | null = null;
    if (options.expiration !== undefined) expiresAt = options.expiration * 1000;
    else if (options.expirationTtl !== undefined) expiresAt = now + options.expirationTtl * 1000;
    const metadata = options.metadata === undefined ? null : JSON.stringify(options.metadata);
    this.sql.exec('DELETE FROM oauth_kv WHERE expires_at IS NOT NULL AND expires_at <= ?', now); // keeps the table small without an alarm
    this.sql.exec('INSERT OR REPLACE INTO oauth_kv (key, value, metadata, expires_at) VALUES (?, ?, ?, ?)', key, value, metadata, expiresAt);
  }

  delete(key: string): void { this.sql.exec('DELETE FROM oauth_kv WHERE key = ?', key); }

  list(options: ListOptions = {}): ListResult {
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? MAX_LIST_LIMIT) || MAX_LIST_LIMIT, 1), MAX_LIST_LIMIT);
    const conditions = ['(expires_at IS NULL OR expires_at > ?)'];
    const bindings: unknown[] = [this.clock()];
    if (options.prefix) { conditions.push('key >= ?', 'key < ?'); bindings.push(options.prefix, options.prefix + PREFIX_END); }
    if (options.cursor) { conditions.push('key > ?'); bindings.push(options.cursor); }
    const rows = this.sql.exec(`SELECT key, metadata, expires_at FROM oauth_kv WHERE ${conditions.join(' AND ')} ORDER BY key LIMIT ?`, ...bindings, limit + 1).toArray() as Row[];
    const page = rows.slice(0, limit);
    const keys: ListKey[] = page.map((row) => {
      const entry: ListKey = { name: row.key as string };
      if (row.expires_at != null) entry.expiration = Math.floor(row.expires_at / 1000);
      if (row.metadata != null) entry.metadata = JSON.parse(row.metadata);
      return entry;
    });
    const complete = rows.length <= limit;
    return complete ? { keys, list_complete: true } : { keys, list_complete: false, cursor: keys[keys.length - 1]!.name };
  }

  /** Entry point for the Durable Object's fetch handler (`POST /kv`). Never throws: errors become `{ error }` with status 400. */
  handle(request: StoreRequest): { status: number; body: StoreResponse } {
    try {
      switch (request.op) {
        case 'get': return { status: 200, body: { value: this.get(request.key) } };
        case 'put': this.put(request.key, request.value, request.options); return { status: 200, body: { ok: true } };
        case 'delete': this.delete(request.key); return { status: 200, body: { ok: true } };
        case 'list': return { status: 200, body: this.list(request.options) };
        default: return { status: 400, body: { error: 'unknown op' } };
      }
    } catch (error) {
      return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
    }
  }
}

type GetOptions = 'text' | 'json' | { type?: 'text' | 'json' | 'arrayBuffer' | 'stream'; cacheTtl?: number };

/** Passed to the library as `env.OAUTH_KV`. `call` performs one round trip to the Durable Object. */
export class DurableKv {
  readonly call: (request: StoreRequest) => Promise<StoreResponse>;

  constructor(call: (request: StoreRequest) => Promise<StoreResponse>) { this.call = call; }

  private async send<T extends StoreResponse>(request: StoreRequest): Promise<T> {
    const reply = await this.call(request);
    if ('error' in reply) throw new Error(`OAuth store: ${reply.error}`);
    return reply as T;
  }

  async get(key: string, options?: GetOptions): Promise<unknown> {
    const type = typeof options === 'string' ? options : options?.type ?? 'text';
    if (type !== 'text' && type !== 'json') throw new TypeError(`get type "${type}" is not supported by the OAuth store`);
    const { value } = await this.send<{ value: string | null }>({ op: 'get', key });
    if (value === null) return null;
    return type === 'json' ? JSON.parse(value) : value;
  }

  async put(key: string, value: string, options?: PutOptions): Promise<void> { await this.send({ op: 'put', key, value, options }); }

  async delete(key: string): Promise<void> { await this.send({ op: 'delete', key }); }

  async list(options?: ListOptions): Promise<ListResult & { cacheStatus: null }> {
    return { ...(await this.send<ListResult>({ op: 'list', options })), cacheStatus: null };
  }
}

/** Typing aid: `ctx.storage.sql` must be assignable to SqlLike, so this is where a mismatch would surface. */
export const createOAuthStore = (sql: SqlStorage): OAuthStore => new OAuthStore(sql);
