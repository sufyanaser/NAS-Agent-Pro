import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useRef, useState, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { ApiReply } from '../../shared/api';
import { STATUS_TONE, toneOf } from '../../src/components/Badge';
import { Confirm, ConfirmButton } from '../../src/components/Confirm';
import { Empty } from '../../src/components/Empty';
import { AppStateProvider } from '../../src/state/app-state';
import { useRemote } from '../../src/state/remote';

const wrap = (node: ReactNode): ReactNode => <AppStateProvider>{node}</AppStateProvider>;

describe('one tone map', () => {
  it('green is healthy or finished, active is in progress, amber needs the owner, red failed, grey nothing to do', () => {
    for (const word of ['succeeded', 'done', 'VERIFIED', 'available', 'enabled']) expect(toneOf(word), word).toBe('ok');
    for (const word of ['running', 'open', 'sending']) expect(toneOf(word), word).toBe('active');
    for (const word of ['waiting_approval', 'blocked', 'halted', 'interrupted', 'PARTLY VERIFIED', 'needs_human']) expect(toneOf(word), word).toBe('warn');
    for (const word of ['failed', 'FAILED', 'timeout', 'stopped', 'unavailable', 'invalid']) expect(toneOf(word), word).toBe('bad');
    for (const word of ['queued', 'cancelled', 'skipped', 'NOT VERIFIED', 'disabled']) expect(toneOf(word), word).toBe('idle');
    expect(toneOf('a-word-the-daemon-adds-later')).toBe('idle');
    // Running never reads as finished or as needing the owner any more.
    expect(STATUS_TONE.running).not.toBe('ok');
    expect(STATUS_TONE.running).not.toBe('warn');
  });
});

describe('one confirmation', () => {
  it('is an alertdialog described by its question, with the focus on the safe answer, and Escape keeps things as they are', () => {
    const answers: string[] = [];
    function Host(): ReactNode {
      const [open, setOpen] = useState(true);
      return open ? <Confirm label="Delete" text="Delete the file? This cannot be undone." yes="Yes, delete" onYes={() => { answers.push('yes'); setOpen(false); }} onNo={() => { answers.push('no'); setOpen(false); }} /> : <p>closed</p>;
    }
    render(wrap(<Host />));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete' });
    expect(dialog).toHaveAccessibleDescription('Delete the file? This cannot be undone.');
    expect(screen.getByRole('button', { name: 'Keep as it is' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(answers).toEqual(['no']);
    expect(screen.getByText('closed')).toBeInTheDocument();
  });

  it('returns the focus to the button that opened it, and asks before doing anything', () => {
    const done: number[] = [];
    render(wrap(<ConfirmButton label="Roll back" question="Roll back all changes?" yes="Yes, roll back" onConfirm={() => done.push(1)} />));
    const trigger = screen.getByRole('button', { name: 'Roll back' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('button', { name: 'Keep as it is' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Keep as it is' }));
    expect(done).toEqual([]);
    expect(screen.getByRole('button', { name: 'Roll back' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Roll back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, roll back' }));
    expect(done).toEqual([1]);
    expect(screen.getByRole('button', { name: 'Roll back' })).toHaveFocus();
  });

  it('with three answers, the one marked safe gets the focus; Escape is ignored while busy', () => {
    const answers: string[] = [];
    function Host(): ReactNode {
      const restore = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={restore}>Editor</button>
          <Confirm label="Conflict" text="The file changed on disk." busy onNo={() => answers.push('escape')} restoreFocus={restore}
            actions={<><button type="button" data-safe>Keep mine</button><button type="button">Load disk version</button></>} />
        </>
      );
    }
    render(wrap(<Host />));
    expect(screen.getByRole('button', { name: 'Keep mine' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(answers).toEqual([]);
  });
});

describe('one empty state', () => {
  it('compact inside a list: no character; full for a whole page: the character still, never floating', () => {
    const { container, rerender } = render(<Empty compact title="No tasks" text="The daemon has not run any task yet." />);
    expect(container.querySelector('.mascot')).toBeNull();
    expect(screen.getByRole('heading', { level: 3, name: 'No tasks' })).toBeInTheDocument();
    rerender(<Empty compact title="Nothing matches." />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('Nothing matches.')).toHaveClass('empty-compact');
    rerender(<Empty level={2} title="No events yet" text="Events appear here." />);
    expect(container.querySelector('.mascot')).toHaveAttribute('data-loop', 'none');
    expect(screen.getByRole('heading', { level: 2, name: 'No events yet' })).toBeInTheDocument();
  });
});

describe('useRemote keepPrevious', () => {
  it('keeps the last good answer when a refresh fails, and reports the failure next to it', async () => {
    const replies: ApiReply<string>[] = [{ ok: true, value: 'first' }, { ok: false, error: 'timed out' }, { ok: true, value: 'third' }];
    let call = 0;
    const load = async (): Promise<ApiReply<string>> => replies[Math.min(call++, replies.length - 1)]!;
    const hook = renderHook(({ key }: { key: string }) => useRemote(key, load, true, true), { initialProps: { key: 'a' } });
    await act(async () => { await Promise.resolve(); });
    expect(hook.result.current).toMatchObject({ data: 'first', error: undefined });
    hook.rerender({ key: 'b' });
    await act(async () => { await Promise.resolve(); });
    expect(hook.result.current).toMatchObject({ data: 'first', error: 'timed out' });
    hook.rerender({ key: 'c' });
    await act(async () => { await Promise.resolve(); });
    expect(hook.result.current).toMatchObject({ data: 'third', error: undefined });
  });

  it('without keepPrevious a failure shows no stale data', async () => {
    let call = 0;
    const load = async (): Promise<ApiReply<string>> => (call++ === 0 ? { ok: true, value: 'first' } : { ok: false, error: 'refused' });
    const hook = renderHook(({ key }: { key: string }) => useRemote(key, load, true), { initialProps: { key: 'a' } });
    await act(async () => { await Promise.resolve(); });
    hook.rerender({ key: 'b' });
    await act(async () => { await Promise.resolve(); });
    expect(hook.result.current).toMatchObject({ data: undefined, error: 'refused' });
  });
});

describe('layout rules in the stylesheet', () => {
  const css = readFileSync(join(__dirname, '..', '..', 'src', 'design', 'components.css'), 'utf8');
  it('list and detail stack by the page\'s own width (a container query), not by the window\'s', () => {
    expect(css).toMatch(/\.page \{[^}]*container: page \/ inline-size;/);
    expect(css).toMatch(/@container page \(max-width: 760px\) \{\s*\.split \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    expect(css).toMatch(/\.split > \.detail-pane \{ min-height: calc\(100vh - 120px\); \}/);
    expect(css).not.toMatch(/@media \(max-width: 1180px\) \{ \.split/);
  });
  it('the scroll area is the positioned ancestor, so visually hidden captions never lengthen the window', () => {
    expect(css).toMatch(/\.content \{ position: relative;/);
  });
  it('a failure notice is drawn as danger and a note stays neutral', () => {
    expect(css).toMatch(/\.notice\[role="alert"\] \{ border-inline-start-color: var\(--color-danger\);/);
    expect(css).toMatch(/\.notice \{ border-inline-start: 3px solid var\(--color-border-strong\);/);
  });
});
