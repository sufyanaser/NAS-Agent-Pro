// @vitest-environment node
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { VoiceHost, encodeRequest, helperSpec, parseHelperLine, parseInventory, type HelperSpec } from '../../electron/voice-host';

describe('helper protocol parsing', () => {
  it('accepts the documented messages and nothing else', () => {
    expect(parseHelperLine('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(parseHelperLine('{"type":"reply","id":3,"ok":true,"value":{"a":1}}')).toEqual({ type: 'reply', id: 3, ok: true, value: { a: 1 } });
    expect(parseHelperLine('{"type":"reply","id":3,"ok":true}')).toEqual({ type: 'reply', id: 3, ok: true, value: null });
    expect(parseHelperLine('{"type":"reply","id":4,"ok":false,"error":"busy"}')).toEqual({ type: 'reply', id: 4, ok: false, error: 'busy' });
    expect(parseHelperLine('{"type":"partial","session":7,"text":"open"}')).toEqual({ type: 'partial', session: 7, text: 'open' });
    expect(parseHelperLine('{"type":"final","session":7,"text":"open settings","confidence":0.87}')).toEqual({ type: 'final', session: 7, text: 'open settings', confidence: 0.87 });
    expect(parseHelperLine('{"type":"end","session":7,"reason":"silence"}')).toEqual({ type: 'end', session: 7, reason: 'silence' });
    expect(parseHelperLine('{"type":"end","session":7,"reason":"error","detail":"x"}')).toEqual({ type: 'end', session: 7, reason: 'error', detail: 'x' });
    expect(parseHelperLine('{"type":"speak-end","id":null}')).toEqual({ type: 'speak-end', id: null });
  });

  it('ignores PowerShell noise, malformed and unknown lines', () => {
    for (const line of ['WARNING: something', '', '[]', 'null', '{"type":"reply","id":"3","ok":true}', '{"type":"reply","id":1,"ok":false}', '{"type":"end","session":1,"reason":"exploded"}',
      '{"type":"final","session":1,"text":"x","confidence":"high"}', '{"type":"partial","session":1.5,"text":"x"}', '{"type":"run","command":"calc"}']) {
      expect(parseHelperLine(line), line).toBeNull();
    }
  });

  it('validates the inventory and drops odd entries', () => {
    expect(parseInventory({ voices: [{ name: 'Microsoft Zira Desktop', culture: 'en-US' }, { name: '', culture: 'en-US' }, { name: 'x', culture: 'not a culture' }], recognizers: [{ name: 'MS-1033-80-DESK', culture: 'en-US' }] }))
      .toEqual({ voices: [{ name: 'Microsoft Zira Desktop', culture: 'en-US' }], recognizers: [{ name: 'MS-1033-80-DESK', culture: 'en-US' }] });
    expect(parseInventory({ voices: [] })).toBeNull();
    expect(parseInventory('x')).toBeNull();
  });

  it('writes one line per request with every non-ASCII character escaped', () => {
    const line = encodeRequest({ id: 1, op: 'speak', text: 'انتهت المهمة', voice: 'v', rate: 0 });
    expect(line.endsWith('\n')).toBe(true);
    expect(line.split('\n')).toHaveLength(2);
    expect(/[^\x20-\x7e\n]/.test(line)).toBe(false);
    expect(JSON.parse(line).text).toBe('انتهت المهمة');
  });

  it('runs Windows PowerShell 5.1 with the fixed script and a reduced environment', () => {
    const spec = helperSpec('C:\\app\\electron\\voice-helper.ps1', { SystemRoot: 'C:\\Windows', TEMP: 'C:\\t', PATH: 'C:\\x', NAS_SECRET: 'no', OPENAI_API_KEY: 'no' });
    expect(spec.command).toMatch(/WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
    expect(spec.args).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\app\\electron\\voice-helper.ps1']);
    expect(spec.env).toEqual({ SystemRoot: 'C:\\Windows', TEMP: 'C:\\t', PATH: 'C:\\x' });
  });
});

/** A child process stand-in that answers like the helper. */
function fakeChild(onLine: (message: Record<string, unknown>, write: (line: string) => void) => void) {
  const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const write = (line: string): void => { child.stdout.write(`${line}\n`); };
  child.kill = () => { child.emit('exit', 1); return true; };
  let pending = '';
  child.stdin.on('data', (chunk: Buffer) => {
    pending += chunk.toString('utf8');
    let index: number;
    while ((index = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, index); pending = pending.slice(index + 1); onLine(JSON.parse(line) as Record<string, unknown>, write); }
  });
  setTimeout(() => write('{"type":"ready"}'), 0);
  return child;
}

const SPEC: HelperSpec = { command: 'powershell.exe', args: [], env: {} };

describe('VoiceHost', () => {
  it('starts the helper once, routes replies by id, and forwards session events', async () => {
    let spawned = 0; const seen: Record<string, unknown>[] = [];
    const host = new VoiceHost(SPEC, () => {
      spawned += 1;
      return fakeChild((message, write) => {
        seen.push(message);
        if (message.op === 'hello') write(JSON.stringify({ type: 'reply', id: message.id, ok: true, value: { voices: [], recognizers: [] } }));
        if (message.op === 'listen') {
          write(JSON.stringify({ type: 'reply', id: message.id, ok: true }));
          write(JSON.stringify({ type: 'partial', session: message.id, text: 'open' }));
          write(JSON.stringify({ type: 'final', session: message.id, text: 'open settings', confidence: 0.9 }));
          write(JSON.stringify({ type: 'end', session: message.id, reason: 'done' }));
        }
      }) as unknown as ChildProcessWithoutNullStreams;
    });
    const events: unknown[] = [];
    host.on('partial', (m) => events.push(m)); host.on('final', (m) => events.push(m)); host.on('end', (m) => events.push(m));
    expect(await host.call('hello')).toMatchObject({ ok: true, value: { voices: [], recognizers: [] } });
    let session = 0;
    const reply = await host.call('listen', { culture: 'en-US', phrases: ['status'] }, 1000, (id) => { session = id; });
    expect(reply.ok).toBe(true);
    expect(session).toBe(reply.id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual([
      { type: 'partial', session, text: 'open' }, { type: 'final', session, text: 'open settings', confidence: 0.9 }, { type: 'end', session, reason: 'done' },
    ]);
    expect(spawned).toBe(1);
    expect(seen.map((m) => m.op)).toEqual(['hello', 'listen']);
    host.stop();
    expect(await host.call('hello')).toMatchObject({ ok: false });
  });

  it('fails pending requests when the helper dies, then starts it again on the next request', async () => {
    let spawned = 0;
    const host = new VoiceHost(SPEC, () => {
      spawned += 1;
      const child = fakeChild((message, write) => {
        if (spawned === 1) { child.stderr.write('Add-Type failed\n'); setTimeout(() => child.emit('exit', 1), 0); return; }
        write(JSON.stringify({ type: 'reply', id: message.id, ok: true, value: 'second' }));
      });
      return child as unknown as ChildProcessWithoutNullStreams;
    });
    const exits: string[] = [];
    host.on('exit', (reason: string) => exits.push(reason));
    const first = await host.call('hello');
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.error).toContain('Add-Type failed');
    expect(exits).toHaveLength(1);
    expect(await host.call('hello')).toMatchObject({ ok: true, value: 'second' });
    expect(spawned).toBe(2);
    host.stop();
  });

  it('times out a request the helper never answers, and a helper that never gets ready', async () => {
    const quiet = new VoiceHost(SPEC, () => fakeChild(() => undefined) as unknown as ChildProcessWithoutNullStreams);
    expect(await quiet.call('hello', {}, 30)).toMatchObject({ ok: false, error: 'The Windows speech helper did not answer.' });
    quiet.stop();
    const mute = new VoiceHost(SPEC, () => {
      const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
      child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => true;
      return child as unknown as ChildProcessWithoutNullStreams;
    }, 30);
    expect(await mute.call('hello')).toMatchObject({ ok: false, error: 'The Windows speech helper did not start in time.' });
  });
});
