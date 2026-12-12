/**
 * A thread the node answered after his last message owes him nothing (2026-12-12: a node answered a
 * thread in full four times, its state answered, and the overdue reminder kept telling it every 30
 * minutes that an older question of his had "only your holding words", because a newer message of his
 * with no answer of its own kept those holding words from ever being replaced; the user got the same
 * answer four times). The node's own word wins: state answered, and its summary written at or after
 * his last message there, and at or after the holding words in question (the same write counts). A
 * message of his after that summary makes the thread owe him again; so do holding words a later write
 * filed after the summary, a summary that is the result filed under another message of his, a hand-off
 * that settled after the summary, and a held question on a thread in any other state (review round 3,
 * M3). Only a summary that is the node's word on the whole thread counts (nodeSummaryAt).
 *
 * The one reading for every reader that reminds the node or refuses its close (thread-view.ts
 * overdueBy, thread-recheck.ts, threads-model.ts checkClose, the Stop hook's open asks:
 * sessions/user-asks-threads.ts threadWordsOf). What his card draws (a box that still
 * says it waits) keeps the record's reading. Pure.
 */
import { asksAnswer, heldOpen, isInterim, recordedAsks, waitsForAnswer, type HoldThread } from './thread-answer-facts.js';
import { reachedAt } from './thread-reply-standing.js';
import { carriedNote, descriptionOf, HOST_MS, type Described } from './thread-reply-view.js';
import { onlyHoldsWork } from './thread-summary-content.js';

/** The states that are the node's own word that the result is in (working, pending, needs and new are not). */
export const ANSWERED_SINCE_STATES: ReadonlySet<string> = new Set(['answered']);

/** An answer under his message as the rule reads it (ThreadAnswer's fields). */
interface SinceAnswer { interim?: boolean; part?: boolean; text?: string; at?: string; filedAt?: string; handedTo?: readonly string[]; handedAsks?: readonly string[]; handedAsksFound?: true; handedSettledAt?: string }

/** A thread as the rule reads it: its state, its summary (and what is kept beside it), who and what wrote it, his messages. */
export interface AnsweredSinceThread extends Described {
  state?: string;
  reply?: string;
  replyAt?: string;
  reply_by?: string;
  /** The summary is the reply's own part (threads-model.ts `reply_is`): only a reply's card line writes it. */
  replyIs?: string;
  /** When a line last wrote the summary (equal to `replyAt` while a line's words are the summary). */
  lineReplyAt?: string;
  messages: ReadonlyArray<{ at: string; arrivedAt?: string; via?: string; text?: string; answer?: SinceAnswer }>;
}

/** The summary's own words: the part kept whole beside it, else `reply` less the earlier note a write carried in. */
function summaryWords(t: AnsweredSinceThread): string {
  const whole = descriptionOf(t);
  return whole !== t.reply ? whole ?? '' : carriedNote(t).head;
}

/** An answer's time (filed, or written) lies within HOST_MS of `at`: the record's "written with the summary" (summaryHost). */
const writtenNear = (a: SinceAnswer, at: string): boolean =>
  [a.at, a.filedAt].some((w) => !!w && Math.abs(Date.parse(w) - Date.parse(at)) <= HOST_MS);

/**
 * When the node's summary was written, '' when it is not the node's word that the whole thread is
 * answered. Decided from what the record holds about the write, never by comparing it with an answer:
 *  - one he wrote is no answer;
 *  - a status line's routine summary is no result of the node's (a line wrote it, `lineReplyAt`
 *    equal to `replyAt`, and it is not the reply's own part, `replyIs`), as ownResult reads it
 *    (thread-words-over.ts; review 2026-12-12, F4);
 *  - words that only hold the work (onlyHoldsWork, the content test the part writer uses,
 *    reply-part-answers.ts) say the result is not in (review 2026-12-12, F1);
 *  - the reply's own part whose turn filed a result under a message of his (a non-interim part
 *    written with it) is that message's answer, so a question held beside it stays owed (review
 *    round 3, M3; review 2026-12-12, F2: a part over THREAD_REPLY_MAX or one with an earlier note
 *    is never the same words as that answer). A summary whose write filed no part under any
 *    message, or one thread_update wrote, is the node's word on the whole thread.
 */
function nodeSummaryAt(t: AnsweredSinceThread): string {
  if (!t.reply?.trim() || !t.replyAt || t.reply_by === 'human') return '';
  const s = t.replyAt;
  if (t.lineReplyAt !== undefined && t.lineReplyAt === s && t.replyIs !== 'reply') return '';
  if (onlyHoldsWork(summaryWords(t))) return '';
  if (t.replyIs === 'reply' && t.messages.some((m) => !!m.answer?.part && !isInterim(m) && writtenNear(m.answer, s))) return '';
  return s;
}

/**
 * A hand-off row whose requests all settled after the summary: that summary was written while the
 * teammate still worked, so it cannot hold the result (review 2026-12-12, F3; the settle that ends
 * the row's hold as thread-answer-facts.ts settleEnds and holdReplaced read it). Pure.
 */
function settledAfter(a: SinceAnswer | undefined, s: string): boolean {
  if (a?.handedTo === undefined || !a.handedSettledAt || !a.at) return false;
  const ends = recordedAsks(a) || a.handedSettledAt >= a.at;
  return ends && a.handedSettledAt > s;
}

/**
 * The node answered `t` after his last message on it that asks an answer (by when each reached the
 * thread, so a message a merge brought in later counts from then), and, with `held`, at or after the
 * holding words filed under that message, and after the settle of the hand-off they are a row of. Pure.
 */
export function answeredSince(t: AnsweredSinceThread, held?: { answer?: SinceAnswer }): boolean {
  if (!t.state || !ANSWERED_SINCE_STATES.has(t.state)) return false;
  const s = nodeSummaryAt(t);
  // A plain reaction ("ok, thanks") or a letter's message asks nothing (asksAnswer): his reaction to
  // the answer leaves it answered, so the close that needs it can follow (threads-model.ts checkClose).
  if (!s || t.messages.some((m) => asksAnswer(m) && reachedAt(m) > s)) return false;
  if (!held) return true;
  const at = held.answer?.at;
  return !!at && at <= s && !settledAfter(held.answer, s);
}

/**
 * A question of his on holding words the node still owes: held in the record (heldOpen) and not
 * answered since by the node's own word (answeredSince). Pure.
 */
export function heldOwed(t: AnsweredSinceThread & HoldThread, m: AnsweredSinceThread['messages'][number] & { answer?: { interim?: boolean; at?: string } }): boolean {
  return heldOpen(t, m) && !answeredSince(t, m);
}

/** The thread owes him nothing: answered after his last message, and no holding words filed after that answer. Pure. */
export function owesNothingSince(t: AnsweredSinceThread & HoldThread & { messages: ReadonlyArray<AnsweredSinceThread['messages'][number] & { answer?: { interim?: boolean; at?: string } }> }): boolean {
  return answeredSince(t) && !t.messages.some((m) => heldOwed(t, m));
}

/**
 * His message still waits for its answer as the record holds it (waitsForAnswer: none, or holding
 * words), unless the node answered the thread after his last message and after those holding words:
 * a message with no answer of its own is answered by that summary, as replyStanding reads it. Pure.
 */
export function owedAnswer(t: AnsweredSinceThread & HoldThread, m: AnsweredSinceThread['messages'][number] & { answer?: { interim?: boolean; part?: boolean; at?: string } }): boolean {
  return waitsForAnswer(t, m) && !answeredSince(t, m.answer ? m : undefined);
}
