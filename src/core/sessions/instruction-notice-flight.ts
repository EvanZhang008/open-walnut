/**
 * Instruction notices on their way into a session (instruction-notice.ts). Sync and
 * import-free, so the queue can mark one inside its own lock.
 *
 * 2026-10-30: Main got the same notice twice 4 s apart. Its first line carried the
 * notice frozen at 07:27; the CLI was dead, so that line waited 9 minutes for a
 * resume, the 60 s claim that stood for "already attached" lapsed, and the next
 * batch got the notice again. What counts now is the queue itself (a live row
 * carries the notice) and, for the moment between a delivery and its told record,
 * this mark.
 */

const delivering = new Map<string, number>();
/** A mark outlives a lost record write by this much at most. */
const DELIVERING_MS = 30_000;

export const NOTICE_OUTCOME_ATTR = 'outcome="task-routing-policy"';
export const NOTICE_OPENING = `<walnut-message kind="notification" from="Walnut" ${NOTICE_OUTCOME_ATTR}`;

const NOTICE_CLOSE = '</walnut-message>';

/**
 * Where the notice sits in a row's text: leading it (an agent's message), or ending it, after a
 * person's words and their notes (sessions/person-words-first.ts: his words lead his line), as a
 * block of its own. One quoted inside his words is neither. Null when the row carries none.
 */
export function noticeSpan(text: string): { notice: string; start: number; end: number } | null {
  const lead = text.length - text.trimStart().length;
  if (text.startsWith(NOTICE_OPENING, lead)) {
    const close = text.indexOf(NOTICE_CLOSE, lead);
    return close < 0 ? null : { notice: text.slice(lead, close + NOTICE_CLOSE.length), start: lead, end: close + NOTICE_CLOSE.length };
  }
  const at = text.lastIndexOf(`\n\n${NOTICE_OPENING}`);
  if (at < 0) return null;
  const start = at + 2;
  const close = text.indexOf(NOTICE_CLOSE, start);
  const end = close + NOTICE_CLOSE.length;
  if (close < 0 || text.slice(end).trim()) return null;
  return { notice: text.slice(start, end), start, end };
}

/**
 * `next` (an edit of the row `prior`) with the notice `prior` carried after its words back at its very
 * end. An edit puts the words and the notes back before the row's hint blocks, and every reader of a
 * trailing notice (noticeSpan, the daemon's once-only check) finds it only at the end. Pure.
 */
export function noticeKeptLast(prior: string, next: string): string {
  const was = noticeSpan(prior);
  if (!was || !prior.slice(0, was.start).trim() || noticeSpan(next)) return next;
  const at = next.lastIndexOf(`\n\n${was.notice}`);
  if (at < 0) return next;
  const before = next.slice(0, at).replace(/\s+$/, '');
  const after = next.slice(at + 2 + was.notice.length).replace(/^\s+/, '');
  return `${before}${after ? `\n\n${after}` : ''}\n\n${was.notice}`;
}

/** The row carries the instruction notice, in front of its words or after them. */
export function carriesNotice(text: string): boolean {
  return noticeSpan(text) !== null;
}

/** Moves on every mark, clear and told record here: a reader that keeps what it found (host-slice.ts) keys on it. */
let flightGen = 0;
export function noticeFlightGeneration(): number { return flightGen; }

/** A line led by a notice left the queue for the CLI: told, as soon as the record is written. */
export function markNoticeDelivering(sessionId: string): void {
  delivering.set(sessionId, Date.now());
  flightGen += 1;
}

export function clearNoticeDelivering(sessionId: string): void {
  if (delivering.delete(sessionId)) flightGen += 1;
}

/** When a session's delivering mark lapses by the clock (null: none). */
export function noticeDeliveringUntil(sessionId: string): number | null {
  const at = delivering.get(sessionId);
  return at === undefined ? null : at + DELIVERING_MS;
}

export function noticeDelivering(sessionId: string): boolean {
  const at = delivering.get(sessionId);
  if (at === undefined) return false;
  if (Date.now() - at < DELIVERING_MS) return true;
  delivering.delete(sessionId);
  return false;
}

const toldGen = new Map<string, number>();

/** Bumped whenever a session is recorded as told: a notice looked up before that is stale. */
export function noticeToldGeneration(sessionId: string): number {
  return toldGen.get(sessionId) ?? 0;
}

export function bumpNoticeTold(sessionId: string): void {
  flightGen += 1;
  toldGen.set(sessionId, noticeToldGeneration(sessionId) + 1);
  if (toldGen.size > 5_000) toldGen.delete(toldGen.keys().next().value as string);
}

/** A row still on its way (pending or written, not parked) already carries a notice. */
export function noticeInFlight(rows: ReadonlyArray<{ status: string; message: string }>): boolean {
  return rows.some((m) => (m.status === 'pending' || m.status === 'processing') && carriesNotice(m.message));
}
