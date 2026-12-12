import { describe, expect, it, vi } from 'vitest';
import { ApprovalRecovery, mayShowApproval } from '../../electron/approval-recovery';

function harness(waiting = 5) {
  let online = true;
  let popup = true;
  const deps = {
    online: () => online,
    popupEnabled: () => popup,
    readPending: vi.fn(async () => waiting),
    showApproval: vi.fn(),
    showMonitor: vi.fn(),
    warn: vi.fn(),
  };
  return { deps, recovery: new ApprovalRecovery(deps), setOnline: (value: boolean) => { online = value; }, setPopup: (value: boolean) => { popup = value; } };
}

describe('pending approval window recovery', () => {
  it('opens the window for requests already pending on startup', async () => {
    const { deps, recovery } = harness();
    recovery.onConnection(true);
    await vi.waitFor(() => expect(deps.showApproval).toHaveBeenCalledTimes(1));
    recovery.onConnection(true);
    expect(deps.readPending).toHaveBeenCalledTimes(1);
  });

  it('does not open a window for an empty queue', async () => {
    const { deps, recovery } = harness(0);
    await recovery.reconcile();
    expect(deps.showApproval).not.toHaveBeenCalled();
    expect(deps.showMonitor).not.toHaveBeenCalled();
  });

  it('shows the monitor rather than an automatic popup when disabled', async () => {
    const { deps, recovery, setPopup } = harness();
    setPopup(false);
    await recovery.reconcile();
    expect(deps.showApproval).not.toHaveBeenCalled();
    expect(deps.showMonitor).toHaveBeenCalledOnce();
  });

  it('ignores a stale pending-list response after disconnect', async () => {
    const { deps, recovery, setOnline } = harness();
    let finish!: (count: number) => void;
    deps.readPending.mockImplementationOnce(() => new Promise<number>((resolve) => { finish = resolve; }));
    recovery.onConnection(true);
    setOnline(false);
    recovery.onConnection(false);
    finish(5);
    await Promise.resolve();
    expect(deps.showApproval).not.toHaveBeenCalled();
    setOnline(true);
    recovery.onConnection(true);
    await vi.waitFor(() => expect(deps.showApproval).toHaveBeenCalledOnce());
  });

  it('reports a read failure without creating a popup', async () => {
    const { deps, recovery } = harness();
    deps.readPending.mockRejectedValueOnce(new Error('offline'));
    await recovery.reconcile();
    expect(deps.warn).toHaveBeenCalledOnce();
    expect(deps.showApproval).not.toHaveBeenCalled();
  });

  it('allows the manual monitor button, honors reminders, and rejects unrelated senders', () => {
    expect(mayShowApproval('monitor', false)).toBe(true);
    expect(mayShowApproval('monitor', true)).toBe(true);
    expect(mayShowApproval('approval', true)).toBe(true);
    expect(mayShowApproval('approval', false)).toBe(false);
    for (const sender of ['main', 'companion', null]) expect(mayShowApproval(sender, true)).toBe(false);
  });
});
