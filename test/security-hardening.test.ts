import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BridgeService } from '../src/bridge.js';
import { PLATFORMS, WebChat, profileDirFor } from '../src/bridge-web.js';
import { guardArguments, pathsInArguments, redactListing, redactResult } from '../src/hub-guard.js';
import { isPrivateAddress } from '../src/netguard.js';
import { assertNotSensitive, sensitiveReason } from '../src/path-guard.js';
import { ExecutionPolicy } from '../src/policy.js';
import { SkillsService } from '../src/skills.js';
import { openStore } from '../src/store.js';
import type { Config, Job } from '../src/types.js';

function makeTemp(prefix: string): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }) };
}

test('policy: blocks dangling symlink escapes in writable/writePath and enforces case-insensitive config protection', () => {
  const fx = makeTemp('nas-sec-policy-');
  try {
    const writeRoot = join(fx.root, 'write');
    const outside = join(fx.root, 'outside');
    const state = join(fx.root, 'state');
    mkdirSync(writeRoot, { recursive: true });
    mkdirSync(outside, { recursive: true });
    mkdirSync(state, { recursive: true });
    const cfgFile = join(fx.root, 'config.json');
    writeFileSync(cfgFile, '{}');

    const config: Config = { stateDir: state, configPath: cfgFile, readRoots: [fx.root], writeRoots: [writeRoot], pollMs: 50, mcpServers: [] };
    const policy = new ExecutionPolicy(config);

    // Dangling directory junctions (work on Windows without elevation) escaping writeRoots or pointing to protected/sensitive paths.
    const danglingOutDir = join(writeRoot, 'escape-dir');
    symlinkSync(join(outside, 'missing-dir'), danglingOutDir, 'junction');
    assert.throws(() => policy.writable(join(danglingOutDir, 'created-via-link.txt')), /outside permitted roots/);
    assert.throws(() => policy.writePath(join(danglingOutDir, 'sub', 'file.txt')), /outside permitted roots/);

    const danglingStateDir = join(writeRoot, 'state-dir');
    symlinkSync(join(state, 'missing-sub'), danglingStateDir, 'junction');
    assert.throws(() => policy.writable(join(danglingStateDir, 'new-secret.token')), /protected/i);
    assert.throws(() => policy.writePath(join(danglingStateDir, 'new-secret.token')), /protected/i);

    const danglingSecretsDir = join(writeRoot, 'innocent-dir');
    symlinkSync(join(writeRoot, 'secrets'), danglingSecretsDir, 'junction');
    assert.throws(() => policy.writable(join(danglingSecretsDir, 'note.txt')), /Protected/);
    assert.throws(() => policy.writePath(join(danglingSecretsDir, 'note.txt')), /Protected/);

    // File symlink test when OS allows unprivileged file symlinks.
    const danglingFile = join(writeRoot, 'escape-link.txt');
    let fileSymlinkOk = false;
    try { symlinkSync(join(outside, 'created-via-link.txt'), danglingFile, 'file'); fileSymlinkOk = true; } catch { /* unprivileged Windows */ }
    if (fileSymlinkOk) {
      assert.throws(() => policy.writable(danglingFile), /outside permitted roots/);
      assert.throws(() => policy.writePath(danglingFile), /outside permitted roots/);
    }

    // Case-insensitive configPath protection on Windows.
    const upperCfg = join(fx.root, 'CONFIG.JSON');
    assert.throws(() => policy.readPath(upperCfg), /protected/i);
    assert.throws(() => policy.writePath(upperCfg), /protected/i);
  } finally { fx.cleanup(); }
});

test('path-guard: detects secret names in intermediate path segments', () => {
  assert.ok(sensitiveReason('G:\\proj\\secrets\\db.txt'));
  assert.ok(sensitiveReason('G:\\proj\\tokens\\github.json'));
  assert.ok(sensitiveReason('G:\\proj\\.env.production\\settings.yaml'));
  assert.throws(() => assertNotSensitive('G:\\proj\\credentials\\notes.txt'), /Protected/);
  assert.equal(sensitiveReason('G:\\proj\\src\\auth\\handler.ts'), undefined);
});

test('hub-guard: expanded path keys, write verbs, space-containing secret redaction, and structuredContent/resources', () => {
  const fx = makeTemp('nas-sec-hub-');
  try {
    const readOnly = join(fx.root, 'ro');
    const work = join(fx.root, 'work');
    const state = join(fx.root, 'state');
    mkdirSync(readOnly, { recursive: true });
    mkdirSync(work, { recursive: true });
    mkdirSync(state, { recursive: true });
    writeFileSync(join(readOnly, 'file.txt'), 'ok');
    const policy = new ExecutionPolicy({ stateDir: state, readRoots: [readOnly, work], writeRoots: [work], pollMs: 50, mcpServers: [] });

    // Expanded PATH_KEYS catch relative, drive-relative, and outside paths while preserving browser selector `target`.
    for (const args of [
      { target: '../state/mcp-local.token' },
      { dest: join(readOnly, 'out.txt') },
      { src: 'C:relative.txt' },
      { old_path: join(work, 'a.txt'), new_path: '\\Windows\\System32\\evil.txt' },
      { workingDirectory: '/etc/passwd' },
    ]) {
      assert.throws(() => guardArguments(policy, 'custom_tool', args), /Path guard|outside permitted|ENOENT|exist/);
    }
    guardArguments(policy, 'browser_click', { target: 'e12', element: 'Send' });
    assert.ok(pathsInArguments('copy_file', { src: join(work, 'a'), dest: join(work, 'b') }).every((u) => u.mode === 'write'));

    // Expanded WRITE_TOOL verbs enforce writePath (refusing read-only roots).
    for (const tool of ['put_file', 'set_file', 'extract_archive', 'unzip_archive', 'touch_file', 'symlink_path', 'truncate_file']) {
      assert.throws(() => guardArguments(policy, tool, { path: join(readOnly, 'file.txt') }), /outside permitted roots/, tool);
    }

    // Space-containing secret names and directories are redacted.
    const listing = [
      '[FILE] readme.md',
      '[FILE] Login Data',
      '[FILE] Local State',
      'C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Preferences',
    ].join('\n');
    assert.equal(redactListing(listing), ['[FILE] readme.md', '[hidden by path guard]', '[hidden by path guard]', '[hidden by path guard]'].join('\n'));

    // structuredContent and resource blocks are redacted in listing tools.
    const res = redactResult('search_files', {
      content: [
        { type: 'text', text: 'Login Data' },
        { type: 'resource', resource: { uri: 'file:///C:/proj/.env', text: 'KEY=1' } },
        { type: 'resource_link', uri: 'file:///C:/proj/src/a.ts', name: 'secrets.json' },
      ],
      structuredContent: { items: [{ name: '.env', path: 'C:\\proj\\.env' }, { name: 'ok.ts', path: 'C:\\proj\\ok.ts' }] },
    }) as { content: Record<string, unknown>[]; structuredContent: { items: unknown[] } };
    assert.equal(res.content[0]!.text, '[hidden by path guard]');
    assert.equal((res.content[1]!.resource as { uri: string }).uri, '[hidden by path guard]');
    assert.equal(res.content[2]!.name, '[hidden by path guard]');
    assert.equal(res.structuredContent.items[0], '[hidden by path guard]');
    assert.deepEqual(res.structuredContent.items[1], { name: 'ok.ts', path: 'C:\\proj\\ok.ts' });
  } finally { fx.cleanup(); }
});

test('netguard: blocks IPv4-compatible IPv6, 6to4, Teredo, and site-local addresses', () => {
  for (const addr of ['::127.0.0.1', '::7f00:1', '::10.0.0.1', '2002:7f00:1::', '2002:c0a8:101::1', '2001::1', '2001:0:4136:e378::1', 'fec0::1']) {
    assert.equal(isPrivateAddress(addr), true, addr);
  }
  for (const addr of ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:808:808']) {
    assert.equal(isPrivateAddress(addr), false, addr);
  }
});

test('skills: enforces protectedPaths on realpath roots, sensitiveReason on intra-root symlinks, and atomic import overwrite', () => {
  const fx = makeTemp('nas-sec-skills-');
  try {
    const guarded = join(fx.root, 'guarded');
    const rootLink = join(fx.root, 'skills-via-link');
    const normalRoot = join(fx.root, 'skills');
    const incoming = join(fx.root, 'incoming');
    const state = join(fx.root, 'state');
    mkdirSync(guarded, { recursive: true });
    mkdirSync(normalRoot, { recursive: true });
    mkdirSync(incoming, { recursive: true });
    symlinkSync(guarded, rootLink, 'junction');

    // Protected path accessed via symlink root is refused by roots().
    const config: Config = {
      stateDir: state, readRoots: [fx.root], writeRoots: [fx.root], pollMs: 50, mcpServers: [],
      protectedPaths: [guarded],
      skills: { roots: [{ path: rootLink, writable: false, label: 'linked' }, { path: normalRoot, writable: true, label: 'main' }], importDir: normalRoot },
    };
    const db = openStore(state);
    try {
      const svc = new SkillsService({ config, db, policy: new ExecutionPolicy(config) });
      const roots = svc.roots();
      assert.equal(roots[0]!.exists, false);
      assert.match(roots[0]!.problem ?? '', /protected path/);

      // Intra-root symlink pointing to a sensitive folder name is refused.
      const creds = join(normalRoot, 'credentials');
      mkdirSync(creds, { recursive: true });
      writeFileSync(join(creds, 'SKILL.md'), '---\nname: creds\ndescription: hidden\n---\n');
      symlinkSync(creds, join(normalRoot, 'alias'), 'junction');
      const scanned = svc.scan();
      assert.equal(scanned.skills.some((s) => s.summary.name === 'creds'), false);
      assert.ok(scanned.problems.some((p) => p.path.endsWith('alias') && /credential or private/.test(p.reason)));

      // Atomic overwrite replaces cleanly and leaves no staging/displaced folders behind.
      const src = join(incoming, 'demo');
      mkdirSync(src, { recursive: true });
      writeFileSync(join(src, 'SKILL.md'), '---\nname: demo\ndescription: v1\n---\n');
      svc.import({ source: src });
      writeFileSync(join(src, 'SKILL.md'), '---\nname: demo\ndescription: v2\n---\n');
      const res = svc.import({ source: src, overwrite: true });
      assert.equal(res.replaced, true);
      assert.match(readFileSync(join(normalRoot, 'demo', 'SKILL.md'), 'utf8'), /v2/);
      assert.equal(readdirSync(normalRoot).some((n) => n.startsWith('.nas-')), false);
      assert.equal(existsSync(join(normalRoot, 'demo', 'SKILL.md')), true);
    } finally { db.close(); }
  } finally { fx.cleanup(); }
});

test('bridge: redacts secret-looking replies from send/extract and blocks loopback subresources in non-testMode WebChat', async () => {
  const fx = makeTemp('nas-sec-bridge-');
  const work = join(fx.root, 'work');
  const state = join(fx.root, 'state');
  mkdirSync(work, { recursive: true });
  const config: Config = {
    stateDir: state, readRoots: [fx.root], writeRoots: [fx.root], pollMs: 50, mcpServers: [],
    bridge: { enabled: true, claudeCode: true, web: { platforms: ['chatgpt'], headless: true, minActionDelayMs: 50, responseTimeoutMs: 10_000 } },
    agentExecutables: { codex: 'C:\\nope\\codex.exe', claude: 'C:\\nope\\claude.exe' },
  };
  const db = openStore(state);
  try {
    const fakeWeb = () => ({
      open: async () => undefined,
      close: async () => undefined,
      discover: async () => [],
      extract: async () => [{ role: 'assistant' as const, text: 'Here is a key: sk-abcdefghijklmnopqrstuvwx' }],
      send: async () => ({ externalId: 'aaaaaaaa-1111-4222-8333-444444444444', url: 'https://chatgpt.com/c/aaaaaaaa-1111-4222-8333-444444444444', response: 'Bearer secret_token_1234567890abcdef', complete: true, messages: [] }),
    });
    const bridge = new BridgeService({
      db, config, policy: new ExecutionPolicy(config), origin: 'local',
      agent: async () => JSON.stringify({ engine: 'claude', text: 'API key sk-abcdefghijklmnopqrstuvwx found' }),
      webFactory: fakeWeb as unknown as (p: 'chatgpt' | 'claude') => WebChat,
    });
    const job = (body: Record<string, unknown>): Job => ({
      id: '00000000-0000-4000-8000-000000000002', kind: 'bridge_task', source: 'bridge', origin: 'local',
      prompt: JSON.stringify(body), status: 'running', createdAt: '', updatedAt: '', result: null, error: null, cancelRequested: false, attempts: 1,
    });

    const claudeOut = JSON.parse(await bridge.runTask(job({ op: 'send', platform: 'claude', channel: 'claude-code', workspace: work, message: 'check' }), new AbortController().signal)) as { response: { text: string }; conversation: { id: string } };
    assert.match(claudeOut.response.text, /\[withheld/);
    assert.equal(bridge.messages(claudeOut.conversation.id).some((m) => m.text.includes('sk-abcdef')), false);

    const webOut = JSON.parse(await bridge.runTask(job({ op: 'send', platform: 'chatgpt', channel: 'web', message: 'hi' }), new AbortController().signal)) as { response: { text: string }; conversation: { id: string } };
    assert.match(webOut.response.text, /\[withheld/);
    assert.equal(bridge.messages(webOut.conversation.id).some((m) => m.text.includes('secret_token')), false);

    const extracted = JSON.parse(await bridge.runTask(job({ op: 'extract', conversationId: webOut.conversation.id }), new AbortController().signal)) as { messages: { text: string }[] };
    assert.match(extracted.messages[0]!.text, /\[withheld/);

    // Non-testMode WebChat blocks loopback requests even if spec lists 127.0.0.1.
    let hitLoopback = false;
    const srv = createServer((_req, res) => { hitLoopback = true; res.writeHead(200).end('loopback-secret'); });
    await new Promise<void>((done) => srv.listen(0, '127.0.0.1', done));
    const port = (srv.address() as { port: number }).port;
    const chat = new WebChat({
      stateDir: state, headless: true, minActionDelayMs: 50, responseTimeoutMs: 5_000, testMode: false,
      spec: { ...PLATFORMS.chatgpt, hosts: ['127.0.0.1'], conversationUrl: (cid) => `http://127.0.0.1:${port}/c/${cid}` },
    });
    mkdirSync(profileDirFor(state, 'chatgpt'), { recursive: true });
    try {
      await chat.open();
      await assert.rejects(chat.extract('aaaaaaaa-1111-4222-8333-444444444444'));
      assert.equal(hitLoopback, false);
    } finally {
      await chat.close();
      await new Promise<void>((done) => srv.close(() => done()));
    }
  } finally { db.close(); fx.cleanup(); }
});
