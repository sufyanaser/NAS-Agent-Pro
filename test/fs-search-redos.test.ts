import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ExecutionPolicy } from '../src/policy.js';
import { createWorkbenches } from '../src/workbench.js';
import type { Config } from '../src/types.js';

function fixture(): { root: string; work: string; config: Config; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'nas-redos-test-'));
  const work = join(root, 'work');
  const state = join(root, 'state');
  mkdirSync(work);
  mkdirSync(state, { recursive: true });
  return {
    root,
    work,
    config: { stateDir: state, readRoots: [root], writeRoots: [root], pollMs: 50, mcpServers: [] },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('fs_search rejects ReDoS regexes immediately while preserving valid regex and literal search', async () => {
  const fx = fixture();
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config));
  const sessions = benches.local.sessions!;
  try {
    mkdirSync(join(fx.work, 'src'), { recursive: true });
    writeFileSync(join(fx.work, 'src', 'sample.ts'), [
      'export function runSearch() { return true; }',
      'const choice = "foo or bar";',
      '2026-11-25',
      'prefix foo middle bar suffix',
      'literal patterns: (a+)+ and ((a|aa))+ here',
      `${'a'.repeat(40)}!`,
    ].join('\n'));

    const session = sessions.open({ workspace: fx.work });

    // 1. Exponential and polynomial ReDoS patterns are rejected fast (< 50 ms) with clear error.
    for (const unsafe of ['((a|aa))+', '(a+)+b', 'a*a*a*a*a*b', '(foo)\\1', 'a{1,500}']) {
      const start = Date.now();
      assert.throws(
        () => sessions.search(session.id, { text: unsafe, regex: true }),
        /Unsafe regular expression/,
        `expected rejection for ${unsafe}`,
      );
      assert.ok(Date.now() - start < 50, `rejection of ${unsafe} took >= 50ms`);
    }

    // 2. Valid developer regex patterns succeed cleanly.
    const validPatterns: [string, number][] = [
      ['export\\s+function', 1],
      ['(?:foo|bar)', 2],
      ['^\\d{1,4}-\\d{2}-\\d{2}$', 1],
      ['foo.*bar', 2],
    ];
    for (const [pat, minHits] of validPatterns) {
      const res = sessions.search(session.id, { text: pat, regex: true }) as { matches: { path: string; line: number }[] };
      assert.ok(res.matches.length >= minHits, `expected matches for ${pat}, got ${res.matches.length}`);
    }

    // 3. Literal search (regex: false and omitted) still matches literal '(a+)+' and '((a|aa))+' without throwing.
    const litOmitted = sessions.search(session.id, { text: '(a+)+' }) as { matches: { line: number }[] };
    assert.equal(litOmitted.matches.length, 1);
    assert.equal(litOmitted.matches[0]?.line, 5);

    const litFalse = sessions.search(session.id, { text: '((a|aa))+', regex: false }) as { matches: { line: number }[] };
    assert.equal(litFalse.matches.length, 1);
    assert.equal(litFalse.matches[0]?.line, 5);
  } finally {
    await benches.close();
    fx.cleanup();
  }
});

test('fs_search bounds long-line regex evaluation, guards unsafe include globs, and skips sensitive paths', async () => {
  const fx = fixture();
  const benches = createWorkbenches(fx.config, new ExecutionPolicy(fx.config));
  const sessions = benches.local.sessions!;
  try {
    mkdirSync(join(fx.work, 'src'), { recursive: true });
    mkdirSync(join(fx.work, 'tokens'), { recursive: true });
    mkdirSync(join(fx.work, 'secrets'), { recursive: true });

    // > 20,000 char single-line file bounded by MAX_REGEX_LINE_CHARS during regex evaluation.
    writeFileSync(join(fx.work, 'src', 'minified.ts'), `const x = "${'foo '.repeat(6_000)}";`);
    writeFileSync(join(fx.work, 'src', 'keep.ts'), 'FIND_ME_TARGET_TOKEN_SAFE\n');
    writeFileSync(join(fx.work, 'tokens', 'a.txt'), 'FIND_ME_TARGET_TOKEN_SAFE\n');
    writeFileSync(join(fx.work, 'secrets', 'k.txt'), 'FIND_ME_TARGET_TOKEN_SAFE\n');
    writeFileSync(join(fx.work, '.env'), 'FIND_ME_TARGET_TOKEN_SAFE=1\n');

    const session = sessions.open({ workspace: fx.work });

    // 4. Regex search over > 20,000-char single-line file completes fast (< 100 ms).
    const start = Date.now();
    const longRes = sessions.search(session.id, { text: 'foo.*bar.*baz', regex: true, path: 'src/minified.ts' }) as { matches: unknown[] };
    const elapsed = Date.now() - start;
    assert.equal(longRes.matches.length, 0);
    assert.ok(elapsed < 100, `long-line regex search took ${elapsed}ms (expected < 100ms)`);

    // 5. Unsafe include glob with > 6 wildcards is rejected; standard globs work.
    assert.throws(
      () => sessions.search(session.id, { text: 'FIND_ME', include: '*/*/*/*/*/*/*.ts' }),
      /Unsafe include glob pattern/,
    );
    assert.throws(
      () => sessions.search(session.id, { text: 'FIND_ME', include: '*a*b*c*d*e*f*g*' }),
      /Unsafe include glob pattern/,
    );
    const globNested = sessions.search(session.id, { text: 'FIND_ME_TARGET_TOKEN_SAFE', include: '**/*.ts' }) as { matches: { path: string }[] };
    assert.deepEqual(globNested.matches.map((m) => m.path), ['src/keep.ts']);

    const globCollapsed = sessions.search(session.id, { text: 'FIND_ME_TARGET_TOKEN_SAFE', include: '****/*.ts' }) as { matches: { path: string }[] };
    assert.deepEqual(globCollapsed.matches.map((m) => m.path), ['src/keep.ts']);

    const globDir = sessions.search(session.id, { text: 'FIND_ME_TARGET_TOKEN_SAFE', include: 'src/*.ts' }) as { matches: { path: string }[] };
    assert.deepEqual(globDir.matches.map((m) => m.path), ['src/keep.ts']);

    // 6. Sensitive paths/folders (tokens/a.txt, secrets/k.txt, .env) are excluded from search results.
    const allHits = sessions.search(session.id, { text: 'FIND_ME_TARGET_TOKEN_SAFE' }) as { matches: { path: string }[] };
    assert.deepEqual(allHits.matches.map((m) => m.path), ['src/keep.ts']);
  } finally {
    await benches.close();
    fx.cleanup();
  }
});
