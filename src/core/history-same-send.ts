/**
 * One mid-turn send, seen from both sides of a seam between two reads of a transcript.
 *
 * A send that ran mid-turn is logged as an enqueue and, a few dozen lines later, as the
 * `queued_command` attachment where the CLI took it. Its row is `queue-<time>`, the time
 * being the enqueue's; a read holding only the take (a window starting between the two)
 * names it by the attachment's own time, which the CLI often writes 1 to 3 ms earlier
 * (history-parse.ts emitCutAwayTake). The older read on the other side holds only the
 * enqueue, as a send not yet taken. Keys (msgId, time, role) then differ, and joining the
 * two reads would show the message twice: these say they are one.
 */

/** The widest gap seen between a send's enqueue and its take's own timestamp, with margin. */
export const SAME_SEND_SKEW_MS = 5;

interface SendRow { msgId?: string; role?: string; timestamp?: string; text?: string }

/** Two `queue-` user rows of the same text within SAME_SEND_SKEW_MS: one send. */
export function isSameSend(a: SendRow, b: SendRow): boolean {
  if (a.role !== 'user' || b.role !== 'user') return false;
  if (!a.msgId?.startsWith('queue-') || !b.msgId?.startsWith('queue-')) return false;
  if (!a.text || a.text.trim() !== b.text?.trim() || !a.timestamp || !b.timestamp) return false;
  return Math.abs(Date.parse(a.timestamp) - Date.parse(b.timestamp)) <= SAME_SEND_SKEW_MS;
}

/** `older` without the rows that are a send `newer` already holds (newer's row is where it was taken). */
export function withoutHeldSends<T extends SendRow>(older: readonly T[], newer: readonly SendRow[]): T[] {
  const sends = newer.filter((m) => m.role === 'user' && m.msgId?.startsWith('queue-'));
  if (sends.length === 0) return older as T[];
  return older.filter((m) => !sends.some((h) => isSameSend(m, h)));
}

/**
 * One parsed row's identity across two reads of a transcript: its id, time and role. A message a
 * read's start cuts through shares its id with the half the read before holds, but not its time
 * (it is parsed from its later lines only), so the two halves stay two rows. Undefined: no id.
 */
export function rowIdentity(m: { msgId?: string; timestamp?: string; role?: string }): string | undefined {
  return m.msgId ? `${m.msgId}|${m.timestamp ?? ''}|${m.role ?? ''}` : undefined;
}

/**
 * `older` without what `newer` already holds: a row under the same identity, and a send `newer`
 * holds where it was taken (withoutHeldSends). Every place that lays an older read of a transcript
 * above a newer one takes the older rows through here (the windows of one older page, a tail and
 * the page before it, the page a reader adds above what it holds), so no row stands twice.
 *
 * A row is in two reads when both took it, and when the CLI wrote its line again further down the
 * file: 2026-12-25, a 133 MB transcript held 1,055 lines twice (the conversation from a compaction
 * on, written again five hours later, before the next compaction), two windows apart, and the page
 * that spanned both showed those 250 rows twice. The newer read's place stands, as it does for a
 * send: a reader that already holds the newer rows never sees them move.
 */
export function olderNotHeld<T extends SendRow>(older: readonly T[], newer: readonly SendRow[]): T[] {
  if (older.length === 0 || newer.length === 0) return older as T[];
  const held = new Set<string>();
  for (const m of newer) { const k = rowIdentity(m); if (k) held.add(k); }
  const fresh = older.filter((m) => { const k = rowIdentity(m); return !k || !held.has(k); });
  return withoutHeldSends(fresh.length === older.length ? older : fresh, newer);
}
