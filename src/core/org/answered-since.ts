/**
 * A thread the node answered after his last message owes him nothing (2026-12-12: a node answered a
 * thread in full four times, its state answered, and the overdue reminder kept telling it every 30
 * minutes that an older question of his had "only your holding words", because a newer message of his
 * with no answer of its own kept those holding words from ever being replaced; the user got the same
 * answer four times). The node's own word wins: state answered, and its summary written at or after
 * his last message there, and at or after the holding words in question (the same write counts). A
 * message of his after that summary makes the thread owe him again; so do holding words a later write
 * filed after the summary, a held question under another message than the ones the summary's write
 * filed parts under (summaryScope), a hand-off whose settle was recorded after the summary
 * (finishedAfter), and a held question on a thread in any other state (review round 3, M3).
 * Only the thread's record decides it: a handed task's live status (that it stopped, when its status
 * was last written) is no record of the hand-off's result, so it never makes an answered thread owe
 * again (2026-12-13: a long-lived teammate's status, written again every hour or two, brought one
 * answered question back to the overdue note again and again). The reply clock still reads it
 * (thread-view.ts handedClock). So a hand-off with no request record (handed by starting a task, or
 * named by the node's own write) on an answered thread is the node's word: nothing reminds it again
 * when that task stops. The recorded settle is written on the overdue pass too (thread-recheck.ts),
 * never only when someone opens the card.
 *
 * The one reading for every reader that reminds the node or refuses its close (thread-view.ts
 * overdueBy, thread-recheck.ts, thread-owed.ts, the Stop hook's open asks:
 * sessions/user-asks-threads.ts threadWordsOf). What his card draws (a box that still
 * says it waits) keeps the record's reading. Pure.
 */
import { asksAnswer, heldOpen, recordedAsks, waitsForAnswer, type HoldThread } from './thread-answer-facts.js';
import { outdatesSummary, reachedAt, type StandingThread } from './thread-reply-standing.js';
import { wordsOverOrigin } from './thread-words-over.js';
import { HOST_MS, type Described } from './thread-reply-view.js';
import { markedAnswer, cardSays } from './thread-said.js';

/** The states that are the node's own word that the result is in (working, pending, needs and new are not). */
export const ANSWERED_SINCE_STATES: ReadonlySet<string> = new Set(['answered']);

/** An answer under his message as the rule reads it (ThreadAnswer's fields). */
interface SinceAnswer { interim?: boolean; part?: boolean; text?: string; at?: string; filedAt?: string; handedTo?: readonly string[]; handedAsks?: readonly string[]; handedAsksFound?: true; handedSettledAt?: string }

/** His message as the rule reads it: the message itself, or one with its id, so a scope can name it. */
interface SinceMessage { id?: string; answer?: SinceAnswer }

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
  messages: ReadonlyArray<SinceMessage & { at: string; arrivedAt?: string; via?: string; text?: string }>;
}

/** An answer's time (filed, or written) lies within HOST_MS of `at`: the record's "written with the summary" (summaryHost). */
const writtenNear = (a: SinceAnswer, at: string): boolean =>
  [a.at, a.filedAt].some((w) => !!w && Math.abs(Date.parse(w) - Date.parse(at)) <= HOST_MS);

/**
 * When the node's summary was written, '' when it is no answer of the node's at all. Decided from
 * what the record holds about the write, never by comparing it with an answer:
 *  - one he wrote is no answer;
 *  - a status line's routine summary is no result of the node's (a line wrote it, `lineReplyAt`
 *    equal to `replyAt`, and it is not the reply's own part, `replyIs`), as ownResult reads it
 *    (thread-words-over.ts; review 2026-12-12, F4).
 * Whether the result is in is the state its writer gave (ANSWERED_SINCE_STATES), never its words.
 * Which of his messages it answers is summaryScope's.
 */
function nodeSummaryAt(t: AnsweredSinceThread): string {
  const says = cardSays(t);
  if (!says?.text.trim() || !says.at || t.reply_by === 'human') return '';
  const s = says.at;
  if (t.lineReplyAt !== undefined && t.lineReplyAt === s && t.replyIs !== 'reply') return '';
  return s;
}

/**
 * The messages of his the summary written at `s` answers, or null for the whole thread. The
 * reply's own part (`replyIs`) whose write filed parts under some of his messages (ANY part,
 * interim or not, whose `at` or `filedAt` is within HOST_MS of `s`: the writer files the reply's
 * words as interim too, an unsure queue fate or a line that hands one on, reply-part-answers.ts)
 * answers THOSE messages, so a question held under another one stays owed (review round 3, M3;
 * review 2026-12-12, F2 and round 2, R2-1). A write that filed no part under any message (a turn
 * with no message of his in its window, the incident; a thread_update) is the node's word on the
 * whole thread. Pure.
 */
function summaryScope(t: AnsweredSinceThread, s: string): readonly SinceMessage[] | null {
  if (t.replyIs !== 'reply') return null;
  const under = t.messages.filter((m) => !!m.answer?.part && writtenNear(markedAnswer(m)!, s));
  return under.length ? under : null;
}

/**
 * A hand-off row whose task finished after the summary: that summary was written while the
 * teammate still worked, so it cannot hold the result (review 2026-12-12, F3 and round 2, R2-3).
 * Known by its settle alone (`handedSettledAt` after the summary, the settle that ends the row's
 * hold as thread-answer-facts.ts settleEnds and holdReplaced read it): a row with no settle is not
 * owed again on an answered thread, whatever its tasks' live state (2026-12-13). Pure.
 */
function finishedAfter(a: SinceAnswer | undefined, s: string): boolean {
  if (a?.handedTo === undefined || !a.at || !a.handedSettledAt) return false;
  return (recordedAsks(a) || a.handedSettledAt >= a.at) && a.handedSettledAt > s;
}


/**
 * The node answered `t` after his last message on it that asks an answer (by when each reached the
 * thread, so a message a merge brought in later counts from then), and, with `held` (the message
 * holding words were filed under), past those holding words: the summary answers that message
 * (summaryScope), its holding words were filed at or before the summary or by the same write, and
 * no hand-off they are a row of was settled after the summary (finishedAfter). The record alone. Pure.
 */
export function answeredSince(t: AnsweredSinceThread, held?: SinceMessage): boolean {
  if (!t.state || !ANSWERED_SINCE_STATES.has(t.state)) return false;
  const s = nodeSummaryAt(t);
  // A plain reaction ("ok, thanks") or a letter's message asks nothing (asksAnswer): his reaction to
  // the answer leaves it answered, so the close that needs it can follow (thread-owed.ts).
  if (!s || t.messages.some((m) => asksAnswer(m) && reachedAt(m) > s)) return false;
  return !held || pastHeld(t, held, s);
}

/**
 * The summary written at `s` answers past the holding words under `held`: it answers that message
 * (summaryScope), its holding words were filed at or before it or by the same write, and no hand-off
 * they are a row of was settled after it (finishedAfter). Asked by answeredSince and by summaryAnswers. Pure.
 */
export function pastHeld(t: AnsweredSinceThread, held: SinceMessage, s: string): boolean {
  const scope = summaryScope(t, s);
  if (scope && !scope.some((m) => m === held || (!!m.id && m.id === held.id))) return false;
  // A message with nothing filed under it: a summary of the whole thread answers it (the incident's
  // newest message); one whose write answered OTHER messages does not (review round 3: a message
  // queued while the turn ran read answered, and the Stop hook let the turn end).
  if (!held.answer) return true;
  const at = held.answer.at;
  return !!at && (at <= s || !!scope) && !finishedAfter(markedAnswer(held), s);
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
  return waitsForAnswer(t, m) && !answeredSince(t, m);
}

/** The states whose summary is the node's word to him: the result is in, or it asks him back. */
const SUMMARY_SHOWN: ReadonlySet<string> = new Set(['answered', 'needs']);

/**
 * The thread's summary answers his message `m` (2026-12-16: three answered cards, each summary rewritten after his
 * message, were refused their close for "no answer yet"). Asked by the status rule alone, for a summary no reply
 * records (thread-status5.ts coveredIn). All of these, the record alone:
 *  - `m` does not outdate it (thread-reply-standing.ts outdatesSummary): one he wrote, or with no time, answers nothing;
 *  - the thread shows it as the node's word: answered or needs, never working or pending;
 *  - it is past the holding words under `m` (pastHeld).
 * A line's words above a result he has not read are no answer: that result is, by its own time (wordsOverOrigin). Pure.
 */
export function summaryAnswers(t: AnsweredSinceThread & StandingThread & Parameters<typeof wordsOverOrigin>[0], m: SinceMessage & { at: string }): boolean {
  if (!t.state || !SUMMARY_SHOWN.has(t.state) || outdatesSummary(t, m)) return false;
  const kept = wordsOverOrigin(t);
  const s = kept ? kept.at : t.replyAt!;
  return !!s && s >= reachedAt(m) && pastHeld(t, m, s);
}
