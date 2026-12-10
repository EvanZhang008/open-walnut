/**
 * What he is TOLD still waits (2026-12-08, the user, paraphrased: a box said "Still working" though the
 * work had come back, and the card's top line said an answer was awaited though the node had answered
 * on that thread minutes before). Computed ONCE, on the server, over the whole thread (stillWaits), and
 * sent per message as `result_since: true` (src/web/routes/org-threads-v1.ts, docs/reference/api-v1.md)
 * on a message of his the record still holds waiting that the node has since answered past. Every
 * client reads the mark (toldWaits), never its own copy of the thread, which can be a window of it.
 * Absent reads as the record (waitsForAnswer), so an older server, an older page and the phone before
 * it reads the mark keep today's words. The record's reading stays for the writers, what moves a card
 * between groups, what reads as unread, the node's own read (thread_get's `interim`) and its reminder.
 * Every reader of either reading is listed in tests/core/org/still-waits-readers-guard.test.ts. Pure:
 * the web bundles it.
 */
import { hasOwnAnswer, waitsForAnswer, type HoldAnswer, type HoldThread } from './thread-answer-facts.js';
import { reachedAt } from './thread-reply-standing.js';
import { ownResult } from './thread-words-over.js';

interface Message { at?: string; arrivedAt?: string; answer?: HoldAnswer }
type Marked = Omit<HoldThread, 'messages'> & { messages: ReadonlyArray<Message & { id: string; readAt?: string }> };

/**
 * When the node's summary is a result of its own on `t`: a summary it wrote itself (ownResult: never a
 * status line's routine words), on a card it calls answered, as handedResultIn reads it (thread_update
 * with a reply and state answered). undefined for none. Pure.
 */
function summaryResultAt(t: HoldThread): string | undefined {
  return t.state === 'answered' ? ownResult(t)?.at : undefined;
}

/**
 * His message `m` still waits for its answer as he is told, judged on the WHOLE thread `t`: it waits as
 * the record holds it (waitsForAnswer), and nothing the node said since answered past it. That is no
 * result filed under a message of his sent at or after `m` (`m` itself or a later one: a result filed
 * for an EARLIER message, while his newer one waited behind that turn, answers nothing of it; review
 * r1, M2) and newer than `since`, and no summary result of the node's (summaryResultAt) newer than
 * `since`. `since`: the holding words' own time, or with no answer the time `m` reached the thread
 * (reachedAt: a merge's arrival). A hand-off row (`handedTo`) waits by its own fact only (its settle,
 * holdReplaced). Server only: a client reads `result_since` (toldWaits). Pure.
 */
export function stillWaits(t: HoldThread, m: Message): boolean {
  if (!waitsForAnswer(t, m)) return false;
  const a = m.answer;
  if (a?.handedTo !== undefined) return true;
  const since = a ? a.at : m.at ? reachedAt({ at: m.at, arrivedAt: m.arrivedAt }) : undefined;
  if (!since) return true;
  const sent = m.at ?? '';
  const answered = (t.messages ?? []).some((o) => hasOwnAnswer(o) && !!o.at && o.at >= sent && !!o.answer?.at && o.answer.at > since);
  const own = summaryResultAt(t);
  return !answered && !(own && own > since);
}

/** His messages on `t`, the whole thread, the record holds waiting that no longer wait as he is told (stillWaits). Server only. Pure. */
export function resultSinceIds(t: Marked): ReadonlySet<string> {
  return new Set(t.messages.filter((m) => waitsForAnswer(t, m) && !stillWaits(t, m)).map((m) => m.id));
}

/**
 * `t` with each of those messages marked `result_since: true`, judged on `whole`, the whole thread `t`
 * may be a cut of (the route sends it so). Server only. Pure.
 */
export function withResultSince<T extends Marked>(t: T, whole: Marked = t): T {
  const ids = resultSinceIds(whole);
  if (!ids.size) return t;
  return { ...t, messages: t.messages.map((m) => (ids.has(m.id) ? { ...m, result_since: true as const } : m)) };
}

/**
 * His message still waits as he is told, by the server's mark: as the record holds it (waitsForAnswer),
 * unless the server marked it answered past (`result_since`). What every box, holding row and the card's
 * top line ask on a client's copy of a thread. Pure.
 */
export function toldWaits(t: HoldThread, m: { result_since?: true; answer?: HoldAnswer }): boolean {
  return m.result_since !== true && waitsForAnswer(t, m);
}
