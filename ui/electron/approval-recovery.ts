/** Recover pending approval notifications when a live event was missed. Never decides requests. */
export interface ApprovalRecoveryDeps {
  online: () => boolean;
  popupEnabled: () => boolean;
  readPending: () => Promise<number>;
  showApproval: () => void;
  showMonitor: () => void;
  warn: (error: unknown) => void;
}

export class ApprovalRecovery {
  private generation = 0;
  private connected = false;

  constructor(private readonly deps: ApprovalRecoveryDeps) {}

  onConnection(online: boolean): void {
    if (this.connected === online) return;
    this.connected = online;
    this.generation += 1;
    if (online) void this.reconcile();
  }

  async reconcile(): Promise<void> {
    const generation = ++this.generation;
    if (!this.deps.online()) return;
    try {
      const waiting = await this.deps.readPending();
      if (generation !== this.generation || !this.deps.online() || waiting <= 0) return;
      if (this.deps.popupEnabled()) this.deps.showApproval();
      else this.deps.showMonitor();
    } catch (error) {
      if (generation === this.generation && this.deps.online()) this.deps.warn(error);
    }
  }
}

/** A manual click in the trusted local monitor may open the approval window even when automatic popups are off.
 * An automatic reminder from the approval window still follows the owner's preference. */
export function mayShowApproval(sender: string | null, popupEnabled: boolean): boolean {
  return sender === 'monitor' || (sender === 'approval' && popupEnabled);
}
