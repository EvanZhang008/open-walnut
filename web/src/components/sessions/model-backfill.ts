/**
 * When a status change asks a session panel to read its record again for the model the CLI's init
 * wrote (SessionPanel's model backfill: quick start seeds the record model-less and the status
 * snapshot carries no model).
 *
 * Not while a turn runs (`running`): that turn ends in `session:result` or `session:error`, each
 * of which reads the record anyway. Not for a status the last ask already named: it says nothing
 * new. 2026-12-12 (task 9bceb9f2): a model-less session's first send read its record three times,
 * once each for `running`, a `stopped` and the result with its `stopped` twice, a read apiece once
 * the runner was loaded enough to split them past the reread's coalescing; the send guard allows
 * two (tests/e2e/browser/app-responsiveness-budget.spec.ts).
 */
export interface ModelBackfill {
  sessionId: string | null;
  /** The process status the last ask named (null: none yet, or an event with no status). */
  asked: string | null;
}

export const newModelBackfill = (): ModelBackfill => ({ sessionId: null, asked: null });

/** Whether `status` (the event's process_status) asks for a reread of `sessionId`'s record; notes it if so. */
export function modelBackfillAsks(b: ModelBackfill, sessionId: string, status: string | undefined): boolean {
  if (b.sessionId !== sessionId) { b.sessionId = sessionId; b.asked = null; }
  if (status === 'running') return false;
  if (status !== undefined && status === b.asked) return false;
  b.asked = status ?? null;
  return true;
}
