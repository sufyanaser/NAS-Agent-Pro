// Standing approval rules: one rule can be withdrawn, a rule can carry a time limit, an expired rule asks again, a new approval renews it,
// and rules saved before time limits existed keep standing.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { hasGrants, listGrants, recordGrants, revokeGrant, revokeGrants, setGrantExpiry } from '../src/shell.js';

const DELETE = 'deletes recursively, by force or by wildcard';
const REGISTRY = 'changes the registry';

test('a rule saved before time limits existed still stands, and gains the column', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE shell_grants (origin TEXT NOT NULL, reason TEXT NOT NULL, granted_at TEXT NOT NULL, approval_id TEXT NOT NULL, PRIMARY KEY (origin, reason))');
  db.prepare('INSERT INTO shell_grants VALUES (?, ?, ?, ?)').run('remote', DELETE, '2026-12-02T02:55:34.224Z', 'a');
  assert.equal(hasGrants(db, 'remote', [DELETE]), true);
  assert.deepEqual(listGrants(db).map((rule) => [rule.reason, rule.expiresAt, rule.expired]), [[DELETE, null, false]]);
});

test('one rule is withdrawn without touching the others or the other connection', () => {
  const db = new DatabaseSync(':memory:');
  recordGrants(db, 'remote', [DELETE, REGISTRY], 'a');
  recordGrants(db, 'local', [DELETE], 'b');
  assert.equal(revokeGrant(db, 'remote', DELETE), 1);
  assert.equal(hasGrants(db, 'remote', [DELETE]), false);
  assert.equal(hasGrants(db, 'remote', [REGISTRY]), true);
  assert.equal(hasGrants(db, 'local', [DELETE]), true);
  assert.equal(revokeGrant(db, 'remote', 'no such rule'), 0);
  assert.equal(revokeGrants(db), 2);
});

test('a time limit ends the rule; the next script asks again, and a new approval renews it', () => {
  const db = new DatabaseSync(':memory:');
  const start = new Date('2026-12-12T10:00:00Z');
  recordGrants(db, 'remote', [DELETE], 'a');
  assert.equal(setGrantExpiry(db, 'remote', DELETE, 24, start), 1);
  assert.equal(hasGrants(db, 'remote', [DELETE], new Date('2026-12-13T09:59:00Z')), true, 'inside the limit');
  assert.equal(hasGrants(db, 'remote', [DELETE], new Date('2026-12-13T10:00:01Z')), false, 'after the limit');
  assert.equal(listGrants(db, new Date('2026-12-13T10:00:01Z'))[0]!.expired, true);
  recordGrants(db, 'remote', [DELETE], 'renewed');
  assert.equal(hasGrants(db, 'remote', [DELETE], new Date('2026-12-14T00:00:00Z')), true, 'renewed by a new approval');
  assert.equal(listGrants(db)[0]!.approvalId, 'renewed');
  assert.equal(setGrantExpiry(db, 'remote', DELETE, null), 1, 'the limit can be removed');
  assert.equal(listGrants(db)[0]!.expiresAt, null);
});

test('only a sensible time limit is accepted', () => {
  const db = new DatabaseSync(':memory:');
  recordGrants(db, 'remote', [DELETE], 'a');
  for (const hours of [0, -1, 1.5, 24 * 365 + 1]) assert.throws(() => setGrantExpiry(db, 'remote', DELETE, hours), /time limit/);
  assert.equal(setGrantExpiry(db, 'remote', 'no such rule', 24), 0);
});
