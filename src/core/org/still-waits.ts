/**
 * What the user is TOLD still waits. A box must not say "Still working" once the work has come back, and
 * the card's top line must not say an answer is awaited once the node has answered on that thread.
 * Computed ONCE, on the server, over the whole thread (stillWaits), and sent per message as
 * `result_since: true` (src/web/routes/org-threads-v1.ts, docs/reference/api-v1.md) on a message of
 * the user's the record still holds waiting that the node has since answered past. Every
 * client reads the mark (toldWaits), never its own copy of the thread, which can be a window of it.
 * Absent reads as the record (waitsForAnswer), so an older server, an older page and the phone before
 * it reads the mark keep today's words. The record's reading stays for the writers, what moves a card
 * between groups, what reads as unread, the node's own read (thread_get's `interim`) and its reminder.
 * Every reader of either reading is listed in tests/core/org/still-waits-readers-guard.test.ts. Pure:
 * the web bundles it.
 */
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { hasOwnAnswer, waitsForAnswer, type HoldAnswer, type HoldThread } from './thread-answer-facts.js';
import { reachedAt, summaryReplyAt } from './thread-reply-standing.js';
import { sameEnd } from './one-reply.js';
import { ownResult } from './thread-words-over.js';
import { splitEarlier } from './thread-reply-view.js';
import { markedAnswer, answerTo, cardSays } from './thread-said.js';

interface Message { at?: string; arrivedAt?: string; answer?: HoldAnswer }
type Marked = Omit<HoldThread, 'messages'> & { messages: ReadonlyArray<Message & { id: string; readAt?: string }> };

/**
 * When the node's summary is a result of its own on `t`: a summary it wrote itself (ownResult: never a
 * status line's routine words), on a card it calls answered, as handedResultIn reads it (thread_update
 * with a reply and state answered). With threads_answer_before_ask on, the words of a decision it put
 * before the user after `since` count too: a card is handed back only by a write that answers the user's
 * message (thread-return.ts), so a question under it must not read "WIP" over its own answer. A decision
 * that waited already (the user asked in one box of its card) answers nothing by being reworded: no
 * hand-back, so `needsAt` stands. Picking an option on a decision takes back nothing it answered: at work
 * again, or with words on that work since, the thread was still handed back then. undefined for none. Pure but
 * for the switch.
 */
function summaryResultAt(t: HoldThread, since: string): string | undefined {
  const own = ownResult(t)?.at;
  if (t.state === 'answered') return own;
  if (!answerBeforeAskNow() || !t.needsAt || t.needsAt <= since) return undefined;
  return t.state !== 'needs' && !!t.replyAt && t.replyAt > t.needsAt ? t.needsAt : own;
}

/**
 * His message `m` still waits for its answer as he is told, judged on the WHOLE thread `t`: it waits as
 * the record holds it (waitsForAnswer), and nothing the node said since answered past it. That is no
 * result filed under a message of his sent at or after `m` (`m` itself or a later one: a result filed
 * for an EARLIER message, while a newer one waited behind that turn, answers nothing of the newer one)
 * and newer than `since`, and no summary result of the node's (summaryResultAt) newer than
 * `since`. `since`: the holding words' own time, or with no answer the time `m` reached the thread
 * (reachedAt: a merge's arrival). A hand-off row (`handedTo`) waits by its own fact only (its settle,
 * holdReplaced). Server only: a client reads `result_since` (toldWaits). Pure.
 */
export function stillWaits(t: HoldThread, m: Message): boolean {
  if (!waitsForAnswer(t, m)) return false;
  const a = markedAnswer(m);
  if (a?.handedTo !== undefined) return true;
  const since = a ? a.at : m.at ? reachedAt({ at: m.at, arrivedAt: m.arrivedAt }) : undefined;
  if (!since) return true;
  const sent = m.at ?? '';
  const answered = (t.messages ?? []).some((o) => hasOwnAnswer(o) && !!o.at && o.at >= sent && !!o.answer?.at && o.answer.at > since);
  const own = summaryResultAt(t, since);
  return !answered && !(own && own > since);
}

/** His messages on `t`, the whole thread, the record holds waiting that no longer wait as he is told (stillWaits). Server only. Pure. */
export function resultSinceIds(t: Marked): ReadonlySet<string> {
  return new Set(t.messages.filter((m) => waitsForAnswer(t, m) && !stillWaits(t, m)).map((m) => m.id));
}

/**
 * The node wrote on the card after his message `m`: an answer of its own under any message, or a summary.
 * Holding words are no word of the node's here, nor is the summary that is their copy, filed at the same turn's end. It says nothing
 * about whether `m` is answered (most such words are about something else): `m` keeps its own status, and
 * only the card's top line reads this (thread-view.ts toldOverdue), since "your question still waits" over
 * newer words of the node reads as a contradiction. Server only. Pure.
 */
export function nodeWroteSince(t: HoldThread, m: Message): boolean {
  if (!m.at) return false;
  const since = reachedAt({ at: m.at, arrivedAt: m.arrivedAt });
  const messages = t.messages ?? [];
  if (messages.some((o) => hasOwnAnswer(o) && !!o.answer?.at && o.answer.at > since)) return true;
  const wrote = summaryReplyAt(t);
  const says = splitEarlier(cardSays(t)?.text ?? '').head;
  return !!wrote && wrote > since && !messages.some((o) => o.answer?.interim === true && !!o.answer.at && sameEnd(o.answer.at, wrote) && answerTo(o)?.text === says);
}

/**
 * `t` with what he is told of each message of his the record holds waiting, judged on `whole`, the whole
 * thread `t` may be a cut of (the route sends it so): `result_since: true` where the node answered past it
 * (stillWaits), `node_wrote_since: true` where the node wrote anything after it (nodeWroteSince). Server only. Pure.
 */
export function withResultSince<T extends Marked>(t: T, whole: Marked = t): T {
  const past = resultSinceIds(whole);
  const wrote = new Set(whole.messages.filter((m) => waitsForAnswer(whole, m) && nodeWroteSince(whole, m)).map((m) => m.id));
  if (!past.size && !wrote.size) return t;
  return { ...t, messages: t.messages.map((m) => (past.has(m.id) || wrote.has(m.id)
    ? { ...m, ...(past.has(m.id) ? { result_since: true as const } : {}), ...(wrote.has(m.id) ? { node_wrote_since: true as const } : {}) } : m)) };
}

/**
 * His message still waits as he is told, by the server's mark: as the record holds it (waitsForAnswer),
 * unless the server marked it answered past (`result_since`). What every box, holding row and the card's
 * top line ask on a client's copy of a thread. Pure.
 */
export function toldWaits(t: HoldThread, m: { result_since?: true; answer?: HoldAnswer }): boolean {
  return m.result_since !== true && waitsForAnswer(t, m);
}
