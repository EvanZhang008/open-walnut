/**
 * The answer to a person's Edit or Delete on a queued message (the web's
 * `session:edit-queued` / `session:delete-queued`).
 *
 * A bubble can still read Queued after its row has gone to the session (or left
 * the queue), so a change can arrive too late. That is a state, not an error: a
 * thrown RPC handler error would show as a red toast, so the answer says which
 * state it is and the bubble says it in place. Only a queue that could not be read
 * or written at all is `unavailable`, and that is logged as a warning, never as
 * the error that a toast shows.
 *
 *   taken        the row is still in the queue but on its way to the CLI (or read
 *                by it): too late to change.
 *   held         the row is marked processing but was never written: it waits
 *                behind an earlier line still being confirmed (line-consumption.ts
 *                heldRows). Not sent; it can be changed once the hold lifts.
 *   gone         the queue no longer has the row (answered and cleared, or removed
 *                elsewhere).
 *   unavailable  the queue did not answer (its file lock timed out, a read failed).
 *   kept         the row is words a person typed and the caller is not that person: it stays as
 *                written and goes as that person's message (person-row-guard.ts); `error` says so.
 */
import type { RowCaller } from './person-row-guard.js';

export type QueuedChangeOutcome =
  | { ok: true }
  | { ok: false; outcome: 'taken' | 'held' | 'gone' | 'unavailable' | 'kept'; error?: string };

export interface QueuedChangeDeps {
  /** The queue's own change (deleteMessage / editMessage): false when it refused. */
  change: () => Promise<boolean>;
  /** The session's rows, to say why a refused change was refused. */
  readQueue: () => Promise<ReadonlyArray<{ id: string; status?: string }>>;
  /** Whether the runner holds this row back unwritten (heldRows). */
  isHeld?: (messageId: string) => boolean;
}

/** The reader the queue routes hand queuedChange: a session's own rows, only to tell taken from gone. */
export function queueOf(sessionId: string): () => Promise<ReadonlyArray<{ id: string; status?: string }>> {
  return async () => {
    const { getQueue } = await import('../session-message-queue.js');
    return getQueue(sessionId);
  };
}

/**
 * An Edit of a queued row on `caller`'s word: any caller's, but a person's row only the person's
 * (person-row-guard.ts keptFor: PersonWordsKeptError). False when the queue refused (taken, gone).
 */
export async function editQueued(sessionId: string, messageId: string, text: string, caller: RowCaller): Promise<boolean> {
  const { editMessage, getQueue } = await import('../session-message-queue.js');
  const { endEditHold, queueOfEdited } = await import('./edit-hold.js');
  sessionId = await queueOfEdited(sessionId, messageId);
  const { callerIsPerson, callerOn, keptFor, PersonWordsKeptError, rowEditorOf } = await import('./person-row-guard.js');
  const row = (await getQueue(sessionId)).find((m) => m.id === messageId);
  caller = callerOn(row, caller);
  const kept = keptFor(row, caller, 'edit');
  if (kept) throw new PersonWordsKeptError(kept);
  const ok = await editMessage(sessionId, messageId, text, { by: rowEditorOf(caller) });
  // Said again after an answer that never came (the page's connection broke on it): it goes in these words already.
  if (!ok && callerIsPerson(caller)) {
    const row = (await getQueue(sessionId)).find((m) => m.id === messageId);
    return !!row && (await import('./queue-edit-frame.js')).rewordedRow(row.message, text, { typed: row.sentBy === 'person' }) === row.message;
  }
  // The edit its editor was open for: the message goes now, in the new words. An agent's edit ends no person's.
  if (ok && callerIsPerson(caller)) await endEditHold(messageId);
  return ok;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Run the change; on a refusal, read the queue once to say whether the row is taken or gone. */
export async function queuedChange(messageId: string, deps: QueuedChangeDeps): Promise<QueuedChangeOutcome> {
  let changed: boolean;
  try {
    changed = await deps.change();
  } catch (err) {
    const { PersonWordsKeptError } = await import('./person-row-guard.js');
    return { ok: false, outcome: err instanceof PersonWordsKeptError ? 'kept' : 'unavailable', error: messageOf(err) };
  }
  if (changed) return { ok: true };
  try {
    const rows = await deps.readQueue();
    if (!rows.some((r) => r.id === messageId)) return { ok: false, outcome: 'gone' };
    return deps.isHeld?.(messageId) ? { ok: false, outcome: 'held' } : { ok: false, outcome: 'taken' };
  } catch (err) {
    return { ok: false, outcome: 'unavailable', error: messageOf(err) };
  }
}
