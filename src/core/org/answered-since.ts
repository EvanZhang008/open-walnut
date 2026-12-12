/**
 * A thread the node answered after his last message owes him nothing (2026-12-12: a node answered a
 * thread in full four times, its state answered, and the overdue reminder kept telling it every 30
 * minutes that an older question of his had "only your holding words", because a newer message of his
 * with no answer of its own kept those holding words from ever being replaced; the user got the same
 * answer four times). The node's own word wins: state answered, and its summary written at or after
 * his last message there, and at or after the holding words in question (the same write counts). A
 * message of his after that summary makes the thread owe him again; so do holding words a later write
 * filed after the summary, a summary that only repeats the result filed under another message of his,
 * and a held question on a thread in any other state (review round 3, M3).
 *
 * The one reading for every reader that reminds the node or refuses its close (thread-view.ts
 * overdueBy, thread-recheck.ts, threads-model.ts checkClose, the Stop hook's open asks:
 * sessions/user-asks-threads.ts threadWordsOf). What his card draws (a box that still
 * says it waits) keeps the record's reading. Pure.
 */
import { asksAnswer, heldOpen, waitsForAnswer, type HoldThread } from './thread-answer-facts.js';
import { reachedAt } from './thread-reply-standing.js';

/** The states that are the node's own word that the result is in (working, pending, needs and new are not). */
export const ANSWERED_SINCE_STATES: ReadonlySet<string> = new Set(['answered']);

/** A thread as the rule reads it: its state, its summary and who wrote it, his messages. */
export interface AnsweredSinceThread {
  state?: string;
  reply?: string;
  replyAt?: string;
  reply_by?: string;
  messages: ReadonlyArray<{ at: string; arrivedAt?: string; via?: string; text?: string; answer?: { interim?: boolean; text?: string } }>;
}

const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** When the node's summary was written, '' when there is none of the node's (one he wrote is no answer). */
function nodeSummaryAt(t: AnsweredSinceThread): string {
  if (!t.reply?.trim() || !t.replyAt || t.reply_by === 'human') return '';
  // The summary that only repeats the result filed under one message of his is that message's
  // answer, not the node's word on the whole thread: a question held beside it stays owed (review
  // round 3, M3: "a question held while another one was answered too").
  const words = flat(t.reply);
  return t.messages.some((m) => !!m.answer && m.answer.interim !== true && flat(m.answer.text) === words) ? '' : t.replyAt;
}

/**
 * The node answered `t` after his last message on it that asks an answer (by when each reached the
 * thread, so a message a merge brought in later counts from then), and, with `held`, at or after the
 * holding words filed under that message. Pure.
 */
export function answeredSince(t: AnsweredSinceThread, held?: { answer?: { at?: string } }): boolean {
  if (!t.state || !ANSWERED_SINCE_STATES.has(t.state)) return false;
  const s = nodeSummaryAt(t);
  // A plain reaction ("ok, thanks") or a letter's message asks nothing (asksAnswer): his reaction to
  // the answer leaves it answered, so the close that needs it can follow (threads-model.ts checkClose).
  if (!s || t.messages.some((m) => asksAnswer(m) && reachedAt(m) > s)) return false;
  if (!held) return true;
  const at = held.answer?.at;
  return !!at && at <= s;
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
