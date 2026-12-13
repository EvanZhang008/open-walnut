/**
 * The model a session panel shows for a record it holds without one. Quick start seeds the record
 * model-less (Auto) and returns before the CLI's init writes the real model; an idle launch (an
 * empty first message) has no turn whose result would bring it.
 *
 * Every session:status-changed of this build carries the record's `model` (null while it has none:
 * session-tracker.ts emitSessionStatusChanged), and the CLI's init emits one right after its model
 * write (claude-code-session.ts), so the panel takes it from the event and reads nothing. An event
 * with no `model` field at all comes from a host on an older version (forwarded as that host sent
 * it, session-channel/leader-boot.ts): only then the record is read again, bounded (backfillAsks).
 *
 * 2026-12-12 (task 9bceb9f2): the panel read its record again on status changes for the model,
 * three times on a first send under load (the send guard allows two:
 * tests/e2e/browser/app-responsiveness-budget.spec.ts); skipping `running` to save those made the
 * header wait for the turn's end, and an idle launch's `idle` after init went unread.
 */
export interface ModelBackfill {
  sessionId: string | null;
  /** The process status the last reread named (null: none yet, or an event with no status). */
  asked: string | null;
}

export const newModelBackfill = (): ModelBackfill => ({ sessionId: null, asked: null });

/**
 * Whether an older host's event of status `status` asks for a reread of `sessionId`'s record; notes
 * it if so. Not while a turn runs (`running`): that turn ends in `session:result` or
 * `session:error`, each of which reads the record anyway. Not for a status the last reread named.
 */
function backfillAsks(b: ModelBackfill, sessionId: string, status: string | undefined): boolean {
  if (b.sessionId !== sessionId) { b.sessionId = sessionId; b.asked = null; }
  if (status === 'running') return false;
  if (status !== undefined && status === b.asked) return false;
  b.asked = status ?? null;
  return true;
}

/** What a status event of `sessionId` does for the model of the record the panel holds. */
export function modelFromStatusEvent<T extends { model?: string }>(
  b: ModelBackfill, sessionId: string, record: T | null, event: unknown,
): { record: T | null; reread: boolean } {
  if (!record || record.model) return { record, reread: false };
  const e = (event ?? {}) as { model?: unknown; process_status?: string };
  if (typeof e.model === 'string' && e.model) return { record: { ...record, model: e.model }, reread: false };
  // This build's event says the record has no model yet (null); only an older host's has no field.
  if ('model' in e) return { record, reread: false };
  return { record, reread: backfillAsks(b, sessionId, e.process_status) };
}
