import type { RunRecord, SessionService } from '../src/sessions.js';

export async function finishedShell(sessions: SessionService, run: RunRecord): Promise<RunRecord> {
  if (run.status !== 'running') return run;
  await sessions.idle();
  return sessions.runStatus(run.id);
}
