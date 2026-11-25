import { describe, expect, it } from 'vitest';
import { SseParser } from '../../electron/sse';

describe('SseParser', () => {
  it('parses named events, comments and multi-line data', () => {
    const parser = new SseParser();
    const messages = parser.push(': keep-alive\n\nevent: hello\ndata: {"a":1}\n\nevent: agent\ndata: one\ndata: two\n\n');
    expect(messages).toEqual([{ event: 'hello', data: '{"a":1}' }, { event: 'agent', data: 'one\ntwo' }]);
  });

  it('waits for a message that arrives in pieces, including a split CRLF', () => {
    const parser = new SseParser();
    expect(parser.push('event: agent\r\nda')).toEqual([]);
    expect(parser.push('ta: x\r')).toEqual([]);
    expect(parser.push('\n\r\n')).toEqual([{ event: 'agent', data: 'x' }]);
  });

  it('defaults the event name to "message" and ignores unknown fields', () => {
    const parser = new SseParser();
    expect(parser.push('id: 7\nretry: 5\ndata: y\n\n')).toEqual([{ event: 'message', data: 'y' }]);
  });
});
