// Standing approval rules: one rule can be withdrawn, a rule can carry a time limit, an expired rule asks again, a new approval renews it,
// and rules saved before time limits existed keep standing.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ApprovalRequired, decideApproval, listApprovals, takeApproval } from '../src/desktop-guard.js';
import { hasGrants, listGrants, recordGrants, revokeGrant, revokeGrants, setGrantExpiry } from '../src/shell.js';
import { openStore } from '../src/store.js';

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

test('takeApproval deduplicates pending requests for the same operation and consumes an existing approved request once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nas-approval-dedup-'));
  const db = openStore(dir);
  try {
    let firstId = '';
    try {
      takeApproval(db, 'remote', 'shell', 'delete dist', { workspace: 'G:\\proj\\a', script: 'rm -rf dist' }, undefined, 200, [DELETE]);
      assert.fail('expected ApprovalRequired');
    } catch (error) {
      assert.ok(error instanceof ApprovalRequired);
      assert.equal(error.reused, false);
      firstId = error.approval.id;
    }
    // Retrying the exact same request while pending reuses the same approval ID and never inserts a duplicate row.
    try {
      takeApproval(db, 'remote', 'shell', 'delete dist', { workspace: 'G:\\proj\\a', script: 'rm -rf dist' }, undefined, 200, [DELETE]);
      assert.fail('expected ApprovalRequired');
    } catch (error) {
      assert.ok(error instanceof ApprovalRequired);
      assert.equal(error.reused, true);
      assert.equal(error.approval.id, firstId);
    }
    assert.equal(listApprovals(db, true).length, 1);

    // Approving immediately records the standing rule and lets a retry without approvalId consume the approved row once.
    decideApproval(db, firstId, true);
    assert.equal(hasGrants(db, 'remote', [DELETE]), true, 'standing rule saved immediately on approval');
    const consumed = takeApproval(db, 'remote', 'shell', 'delete dist', { workspace: 'G:\\proj\\a', script: 'rm -rf dist' });
    assert.equal(consumed, firstId);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('standing rules persist across database reopen (restart) while sensitive approvals never become standing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nas-approval-persist-'));
  try {
    const db1 = openStore(dir);
    let standingId = '';
    let sensitiveId = '';
    try {
      takeApproval(db1, 'remote', 'shell', 'delete dist', { script: 'rm -rf dist' }, undefined, 200, [DELETE]);
    } catch (error) {
      assert.ok(error instanceof ApprovalRequired);
      standingId = error.approval.id;
    }
    try {
      takeApproval(db1, 'remote', 'shell', 'read .env', { script: 'Get-Content .env' }, undefined, 200, undefined);
    } catch (error) {
      assert.ok(error instanceof ApprovalRequired);
      sensitiveId = error.approval.id;
    }
    decideApproval(db1, standingId, true);
    decideApproval(db1, sensitiveId, true);
    db1.close();

    // Simulate daemon restart by reopening the SQLite store from disk.
    const db2 = openStore(dir);
    try {
      assert.equal(hasGrants(db2, 'remote', [DELETE]), true, 'standing rule restored after restart');
      assert.equal(hasGrants(db2, 'local', [DELETE]), false, 'origin scope respected');
      assert.equal(listGrants(db2).length, 1, 'sensitive approval never became a standing rule');
    } finally { db2.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
