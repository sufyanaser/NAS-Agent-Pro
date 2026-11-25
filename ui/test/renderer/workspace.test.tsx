import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiReply, ApiRequest } from '../../shared/api';
import type { FileText, RunRecord, SessionInfo, SessionRecord } from '../../shared/api-workbench';
import { DEFAULT_SETTINGS, type DaemonState, type NasBridge } from '../../shared/contracts';
import { AppShell } from '../../src/shell/AppShell';
import { AppStateProvider } from '../../src/state/app-state';
import { argsFromText, contentFor, crumbs, joinPath, parentOf, wholeFileShape, workspaceRoots } from '../../src/workspace/file-edit';
import { REAL_CAPABILITIES } from './workbench-snapshots';

const ONLINE: DaemonState = { link: 'online', halted: false, relay: 'connected', counts: {} };
const S = '2f1c1a9e-5b7d-4c1e-9a3b-0d6e8f1a2b3c';
const R = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const SHA = 'b'.repeat(64);
const file = (over: Partial<FileText> = {}): FileText => ({ path: 'notes.txt', sha256: SHA, bytes: 12, lineCount: 2, startLine: 1, endLine: 2, lineEnding: 'crlf', truncated: false, text: 'one\ntwo', ...over });

describe('file editing helpers', () => {
  it('a whole file read back with its own line endings and final newline', () => {
    // "one\r\ntwo\r\n" is 10 bytes; "one\r\ntwo" is 8.
    expect(wholeFileShape(file({ bytes: 10 }))).toEqual({ eol: '\r\n', trailing: true });
    expect(wholeFileShape(file({ bytes: 8 }))).toEqual({ eol: '\r\n', trailing: false });
    expect(wholeFileShape(file({ bytes: 8, lineEnding: 'lf' }))).toEqual({ eol: '\n', trailing: true });
    expect(wholeFileShape(file({ bytes: 11 }))).toBeNull(); // mixed line endings or a BOM the text does not account for
    expect(wholeFileShape(file({ bytes: 10, truncated: true }))).toBeNull();
    expect(wholeFileShape(file({ bytes: 10, startLine: 2 }))).toBeNull();
    expect(wholeFileShape(file({ bytes: 10, endLine: 1 }))).toBeNull();
    expect(wholeFileShape(file({ text: 'é', lineCount: 1, endLine: 1, bytes: 2, lineEnding: 'lf' }))).toEqual({ eol: '\n', trailing: false });
    expect(contentFor('one\ntwo\nthree', { eol: '\r\n', trailing: true })).toBe('one\r\ntwo\r\nthree\r\n');
    expect(contentFor('a\r\nb', { eol: '\n', trailing: false })).toBe('a\nb');
    expect(contentFor('', { eol: '\n', trailing: true })).toBe('');
  });

  it('paths, breadcrumbs, arguments and permitted roots', () => {
    expect(joinPath('.', 'src')).toBe('src');
    expect(joinPath('src\\ui', 'a.ts')).toBe('src\\ui/a.ts');
    expect(crumbs('src\\ui/x')).toEqual([{ name: 'src', path: 'src' }, { name: 'ui', path: 'src/ui' }, { name: 'x', path: 'src/ui/x' }]);
    expect(crumbs('.')).toEqual([]);
    expect(parentOf('src/ui')).toBe('src');
    expect(parentOf('src')).toBe('.');
    expect(argsFromText('--watch\n\n  -t  x \n')).toEqual(['--watch', '-t  x']);
    expect(workspaceRoots(['G:\\PROJECTS', 'D:\\read-only'], ['G:\\PROJECTS\\Agent', 'E:\\out', 'g:\\projects'])).toEqual(['G:\\PROJECTS\\Agent', 'g:\\projects']);
  });
});

const session = (over: Partial<SessionRecord> = {}): SessionRecord => ({ id: S, origin: 'local', workspace: 'G:\\work\\demo', label: 'Demo', workId: null, status: 'open', createdAt: '2026-11-25T01:00:00.000Z', updatedAt: '2026-11-25T01:05:00.000Z', ...over });
const info = (over: Partial<SessionInfo> = {}): SessionInfo => ({ session: session(), changeCount: 1, recentChanges: [{ seq: 1, path: 'notes.txt', op: 'create', at: '2026-11-25T01:02:00.000Z', undone: false }],
  checkpoints: [{ id: 4, name: 'before edit', seq: 1, at: '2026-11-25T01:03:00.000Z' }], recentRuns: [], lastVerification: null, verified: false, ...over });
const runRecord = (over: Partial<RunRecord> = {}): RunRecord => ({ id: R, sessionId: S, command: 'npm-test', args: [], status: 'running', exitCode: null, startedAt: '2026-11-25T01:06:00.000Z', finishedAt: null, output: '', changeSeq: 1, ...over });

function harness(handler: (request: ApiRequest) => ApiReply<unknown> | undefined) {
  const requests: ApiRequest[] = [];
  const bridge: NasBridge = {
    getSnapshot: async () => ({ state: ONLINE, feed: [], settings: DEFAULT_SETTINGS, systemLanguage: 'en-US' }),
    onState: () => () => undefined, onEvent: () => () => undefined, onSettings: () => () => undefined,
    control: async () => ({ ok: false as const, error: 'unused' }), openApp: () => undefined, setSettings: async (next) => next,
    companion: { getLayout: async () => ({ mode: 'compact' as const, edge: null }), onLayout: () => () => undefined, moveBy: () => undefined, drop: async () => ({ mode: 'compact' as const, edge: null }), setMode: async () => ({ mode: 'compact' as const, edge: null }), dock: async () => ({ mode: 'docked' as const, edge: 'right' as const }) },
    request: (async (request: ApiRequest) => {
      requests.push(request);
      const custom = handler(request);
      if (custom) return custom;
      switch (request.method) {
        case 'ws.sessions': return { ok: true, value: { sessions: [session()], commands: ['npm-test', 'npm-lint'], git: true } };
        case 'ws.session': return { ok: true, value: info() };
        case 'setup.local': return { ok: true, value: { ...REAL_CAPABILITIES, latencyMs: 4, halted: false } };
        case 'ws.list': return { ok: true, value: { path: request.path ?? '.', entries: [{ name: 'src', type: 'dir', bytes: null }, { name: 'notes.txt', type: 'file', bytes: 10 }] } };
        case 'ws.read': return { ok: true, value: file({ bytes: 10 }) };
        default: return { ok: false, error: `unexpected ${request.method}` };
      }
    }) as NasBridge['request'],
  };
  return { bridge, requests };
}

async function open(h: ReturnType<typeof harness>): Promise<void> {
  window.location.hash = '#/workspace';
  render(<AppStateProvider bridge={h.bridge}><AppShell /></AppStateProvider>);
  await screen.findByRole('heading', { level: 2, name: 'Sessions' });
  await act(async () => { await Promise.resolve(); });
}

const chooseSession = async (): Promise<void> => {
  fireEvent.click(await screen.findByRole('button', { name: 'Demo' }));
  await screen.findByRole('heading', { level: 2, name: 'G:\\work\\demo' });
};

describe('agent workspace screen', () => {
  beforeEach(() => { window.location.hash = ''; });

  it('lists the daemon\'s sessions, offers only permitted roots, and shows the daemon\'s refusal word for word', async () => {
    const h = harness((request) => (request.method === 'ws.open' ? { ok: false, error: 'Workspace is outside permitted roots' } : undefined));
    await open(h);
    expect(screen.getByText(/Sessions opened from ChatGPT through the relay are not shown/)).toBeInTheDocument();
    const use = await screen.findByRole('button', { name: 'Use this folder: G:\\work' });
    fireEvent.click(use);
    expect(screen.getByLabelText('Workspace folder (full path)')).toHaveValue('G:\\work');
    fireEvent.change(screen.getByLabelText('Workspace folder (full path)'), { target: { value: 'C:\\Windows' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }));
    expect(await screen.findByText('Workspace is outside permitted roots')).toBeInTheDocument();
    expect(h.requests).toContainEqual({ method: 'ws.open', workspace: 'C:\\Windows' });
  });

  it('edits a whole file with the checksum from the read and the file\'s own CRLF line endings', async () => {
    const h = harness((request) => (request.method === 'ws.write' ? { ok: true, value: { answer: { path: 'notes.txt', seq: 2, sha256: 'c'.repeat(64), created: false } } } : undefined));
    await open(h);
    await chooseSession();
    fireEvent.click(await screen.findByRole('button', { name: 'File: notes.txt' }));
    expect((await screen.findByLabelText('notes.txt')).textContent).toBe('one\ntwo');
    expect(screen.getByText(/It is shown as plain text and nothing in it is acted on/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit the whole file' }));
    fireEvent.change(screen.getByLabelText('File content'), { target: { value: 'one\ntwo\nthree' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.requests.find((request) => request.method === 'ws.write')).toEqual({ method: 'ws.write', sessionId: S, path: 'notes.txt', content: 'one\r\ntwo\r\nthree\r\n', expectedSha256: SHA }));
    expect(await screen.findByText(/"seq": 2/)).toBeInTheDocument();
  });

  it('deletes only after a confirmation, and a new file never replaces an existing one', async () => {
    const h = harness((request) => (request.method === 'ws.delete' ? { ok: true, value: { answer: { path: 'notes.txt', seq: 3 } } } : undefined));
    await open(h);
    await chooseSession();
    fireEvent.click(await screen.findByRole('button', { name: 'File: notes.txt' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete file' }));
    expect(h.requests.some((request) => request.method === 'ws.delete')).toBe(false);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete notes.txt?');
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    expect(await screen.findByText('notes.txt was deleted.')).toBeInTheDocument();
    expect(h.requests).toContainEqual({ method: 'ws.delete', sessionId: S, path: 'notes.txt' });

    fireEvent.click(screen.getByRole('button', { name: 'Close file' }));
    fireEvent.click(screen.getByRole('button', { name: 'New file' }));
    fireEvent.change(screen.getByLabelText('File name in Workspace'), { target: { value: 'notes.txt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create file' }));
    expect(await screen.findByText(/notes.txt already exists/)).toBeInTheDocument();
    expect(h.requests.some((request) => request.method === 'ws.write')).toBe(false);
  });

  it('runs a configured command and follows it through run_status until it ends', async () => {
    let polls = 0;
    const h = harness((request) => {
      if (request.method === 'ws.run') return { ok: true, value: runRecord() };
      if (request.method === 'ws.runStatus') { polls += 1; return { ok: true, value: polls < 2 ? runRecord({ output: 'running tests' }) : runRecord({ status: 'succeeded', exitCode: 0, finishedAt: '2026-11-25T01:07:00.000Z', output: '\u001b[32m12 passed\u001b[0m' }) }; }
      return undefined;
    });
    await open(h);
    await chooseSession();
    fireEvent.click(screen.getByRole('radio', { name: 'Commands and checks' }));
    expect(screen.getByRole('option', { name: 'npm-lint' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Arguments (one per line)'), { target: { value: '--reporter\ndot' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('12 passed')).toBeInTheDocument();
    expect(h.requests).toContainEqual({ method: 'ws.run', sessionId: S, command: 'npm-test', args: ['--reporter', 'dot'], waitSeconds: 10 });
    expect(h.requests.filter((request) => request.method === 'ws.runStatus')).toEqual([{ method: 'ws.runStatus', runId: R, waitSeconds: 5 }, { method: 'ws.runStatus', runId: R, waitSeconds: 5 }]);
    expect(screen.getAllByText('Succeeded').length).toBeGreaterThan(0);
  });

  it('a run the daemon refuses shows its answer', async () => {
    const h = harness((request) => (request.method === 'ws.run' ? { ok: false, error: 'Command "npm-test" does not accept extra arguments' } : undefined));
    await open(h);
    await chooseSession();
    fireEvent.click(screen.getByRole('radio', { name: 'Commands and checks' }));
    fireEvent.change(screen.getByLabelText('Arguments (one per line)'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('Command "npm-test" does not accept extra arguments')).toBeInTheDocument();
  });

  it('rolls back after a confirmation; conflicts stop it, and overwriting needs a second confirmation', async () => {
    const h = harness((request) => {
      if (request.method !== 'ws.rollback') return undefined;
      return request.force ? { ok: true, value: { answer: { rolledBack: 1, restoredTo: 'checkpoint "before edit"', files: ['notes.txt'], conflicts: ['notes.txt'] } } }
        : { ok: true, value: { answer: { rolledBack: 0, conflicts: ['notes.txt'], note: 'Files were changed outside this session after the checkpoint.' } } };
    });
    await open(h);
    await chooseSession();
    fireEvent.click(screen.getByRole('radio', { name: 'Checkpoints' }));
    fireEvent.click(screen.getByRole('button', { name: 'Roll back to here' }));
    expect(h.requests.some((request) => request.method === 'ws.rollback')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, roll back' }));
    expect(await screen.findByText(/Nothing was changed: these files were changed outside the session/)).toBeInTheDocument();
    expect(h.requests).toContainEqual({ method: 'ws.rollback', sessionId: S, checkpointId: 4, force: false });
    fireEvent.click(screen.getByRole('button', { name: 'Restore anyway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, overwrite them' }));
    await waitFor(() => expect(h.requests).toContainEqual({ method: 'ws.rollback', sessionId: S, checkpointId: 4, force: true }));
  });

  it('runs only the Git operations the daemon offers and shows their output as untrusted text', async () => {
    const h = harness((request) => (request.method === 'ws.git' ? { ok: true, value: { op: 'status', ok: true, exitCode: 0, output: '## main\n M notes.txt', refused: [] } } : undefined));
    await open(h);
    await chooseSession();
    fireEvent.click(screen.getByRole('radio', { name: 'Git' }));
    const select = screen.getByLabelText('Operation');
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Status', 'Diff', 'Log', 'Show a commit', 'List branches', 'Create or switch branch', 'Stage files', 'Commit', 'Create a repository']);
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText(/M notes\.txt/)).toBeInTheDocument();
    expect(h.requests).toContainEqual({ method: 'ws.git', sessionId: S, operation: { op: 'status' } });
  });

  it('a closed session shows its history but no file, command or Git controls', async () => {
    const h = harness((request) => {
      if (request.method === 'ws.sessions') return { ok: true, value: { sessions: [session({ status: 'closed' })], commands: ['npm-test'], git: true } };
      if (request.method === 'ws.session') return { ok: true, value: info({ session: session({ status: 'closed' }) }) };
      return undefined;
    });
    await open(h);
    await chooseSession();
    expect(screen.queryByRole('radio', { name: 'Files' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Git' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close session' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Checkpoints' }));
    expect(screen.getByText('before edit')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Roll back to here' })).toBeNull();
  });

  it('every button in a session has an accessible name', async () => {
    const h = harness(() => undefined);
    await open(h);
    await chooseSession();
    for (const button of screen.getAllByRole('button')) expect(button).toHaveAccessibleName();
  });
});
