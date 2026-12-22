/**
 * What a thread still owes him: the ONE rule its read and every refusal that names his question or
 * his decision ask (2026-12-16: a node told to close what is over was refused on six old cards,
 * five with "his question has no answer yet", one with "waits on his decision", while thread_get read
 * each as state answered and 0 unanswered; tests/core/org/thread-owed-guard.test.ts lists the doors).
 *
 * Before it the read counted his messages after the node's newest reply, ANY answer included
 * (thread-reply-standing.ts messagesAwaitingReply: holding words, and an answer filed under an
 * earlier message, read as replies), while the finished close counted what the card drew (holding
 * words on an older question even after the node answered the thread past them, and a question he
 * sent while a turn ran whose answer went under the message before it), and a decision a task had
 * once asked (askOwner) on a thread no longer in needs. So each said the other was wrong.
 *
 * The rule, the record alone:
 *  - his decision waits: open, and in needs or with its choices (options), as the read's group reads
 *    it (thread-groups.ts: Needs you is state needs). A decision letter or Board choice waits on him
 *    only so (held-marks.ts holdsHeld: live and in needs); one that left needs, or ended, is its own
 *    conversation (held-thread-model.ts settleHeldThread), so a mark alone refuses nothing. A task
 *    that once asked it (askOwner) counts only while it is in needs, as the read's group reads it
 *    (thread-task-ask.ts threadAskedIn). The join's stricter rule (thread-one-matter.ts
 *    waitsOnHisDecision: any held item while threads_join_later is off) answers another question:
 *    whether his words may go into the card, never whether it may close;
 *  - his question is owed only while nothing the node wrote after it answers it: a message of his
 *    that asks an answer (asksAnswer: never a plain "ok, thanks" or a letter's message) on holding
 *    words (heldOpen) the thread's summary does not answer (summaryAnswers: written after it, not
 *    holding words itself, shown in answered or needs, past those holding words), or with no answer
 *    of its own, sent after his newest message that has one (thread-answer-facts.ts answeredUpTo: an
 *    older one is history) and outdating the node's summary (thread-reply-standing.ts
 *    outdatesSummary: a summary after it is its reply). His Acknowledge or Known mark is no answer:
 *    it read what was on the card, never an answer that was not there (threads-model.ts
 *    refuseOwedKnownClose). A message joined only for its timing counts too: a closed card must not hide it.
 * What the card DRAWS (a box that still says it waits) stays cardView's. Pure.
 */
import { answeredUpTo, asksAnswer, heldOpen, type HoldThread } from './thread-answer-facts.js';
import { pastHeld, summaryWords, type AnsweredSinceThread } from './answered-since.js';
import { outdatesSummary, reachedAt, type StandingThread } from './thread-reply-standing.js';
import { wordsOverOrigin } from './thread-words-over.js';
import { onlyHoldsWork } from './thread-summary-content.js';
import { holdsHeld, liveHeld } from './held-marks.js';
import type { OrgThread } from './threads-model.js';

/** A thread as the rule reads it (threads-model.ts OrgThread, or a read of one). */
export type OwedThread = AnsweredSinceThread & HoldThread & StandingThread & {
  closed?: unknown;
  state?: string;
  messages: ReadonlyArray<AnsweredSinceThread['messages'][number] & StandingThread['messages'][number] & { id: string; text?: string; act?: unknown }>;
};

/** Why a question of his is owed: only holding words under it, or no answer at all. */
export type OwedWhy = 'holding' | 'none';
export interface OwedQuestion { id: string; why: OwedWhy; text: string }

/** The states whose summary is the node's word to him: the result is in, or it asks him back. */
const SUMMARY_SHOWN: ReadonlySet<string> = new Set(['answered', 'needs']);

/**
 * The thread's summary answers his question `m` that has only holding words under it (2026-12-16:
 * three answered cards, each summary rewritten after his message, read 1, 6 and 2 unanswered and
 * refused their close, and the call the refusal asked for would have put a card he had read back in
 * his unread). All of these, the record alone:
 *  - the card does not mark the summary outdated by `m` (thread-reply-standing.ts outdatesSummary,
 *    its stale mark for that one message): a summary he wrote, or one with no time (written before
 *    `replyAt` existed), never answers it;
 *  - its words are not themselves holding words (onlyHoldsWork, the content test the part writer uses);
 *  - the thread shows it as the node's word: answered or needs, never working or pending, where the
 *    summary says the work goes on and his question waits with it;
 *  - past the holding words under `m` (answered-since.ts pastHeld): filed at or before the summary, a
 *    reply's part that answered other messages of his never answers this one, and a hand-off settled
 *    after the summary is owed its result.
 * A line's words above a result he has not read (a valid `wordsOver` mark: a working line on an
 * answered card stays answered, sessions/status-thread-line.ts aboveResult) are no answer: the card's
 * answer is the result under them, read by its own time and words (thread-words-over.ts
 * wordsOverOrigin; no time on the mark answers nothing). A later message of his outdates the summary
 * only for itself: it is owed on its own. Pure.
 */
export function summaryAnswers(t: OwedThread, m: OwedThread['messages'][number]): boolean {
  if (!t.state || !SUMMARY_SHOWN.has(t.state) || outdatesSummary(t, m)) return false;
  const kept = wordsOverOrigin(t);
  const s = kept ? kept.at : t.replyAt!;
  if (!s || s < reachedAt(m)) return false;
  return !onlyHoldsWork(kept ? t.wordsOver!.result : summaryWords(t)) && pastHeld(t, m, s);
}

/** His questions on `t` with no answer on record, oldest first (the rule above). Pure. */
export function owedQuestions(t: OwedThread): OwedQuestion[] {
  const upTo = answeredUpTo(t);
  const out: OwedQuestion[] = [];
  for (const m of t.messages) {
    if (!asksAnswer(m as Parameters<typeof asksAnswer>[0])) continue;
    const why: OwedWhy | null = m.answer ? (heldOpen(t, m) && !summaryAnswers(t, m) ? 'holding' : null) : m.at > upTo && outdatesSummary(t, m) ? 'none' : null;
    if (why) out.push({ id: m.id, why, text: m.text ?? '' });
  }
  return out;
}

/** A refusal the rule makes, as threads-model.ts throws it (a ThreadError). */
export interface OwedRefusal { code: 'no_answer' | 'not_reacted'; status: 409; message: string }

/** The words of the decision refusal the op's corrected call reads (ops/thread-corrected-call.ts CORRECTIONS). */
export const HIS_DECISION_WORDS = 'waits on his decision';

/** Every refusal the rule makes is at most this many bytes: the node reads each one. */
export const OWED_REFUSAL_MAX_BYTES = 300;
/** His words quoted in a refusal: at most this many characters, fewer when the bytes run out. */
const QUOTE_MAX = 40;
const QUOTE_MIN = 8;

const bytes = (s: string): number => new TextEncoder().encode(s).length;
/** `s` cut to `n` characters, never inside one (an emoji is two UTF-16 units). */
const clip = (s: string, n: number): string => {
  const chars = Array.from(s);
  return chars.length > n ? `${chars.slice(0, n - 1).join('').trimEnd()}\u2026` : s;
};

/** The call that answers an owed question of thread `id`: a summary written after it is its reply. */
export const answerCall = (id: string, reply = '<its answer>'): string => `thread_update {"id":"${id}","reply":"${reply}","state":"answered"}`;

type DecisionThread = Pick<OrgThread, 'id' | 'state' | 'options' | 'letter' | 'choice'> & Partial<Pick<OrgThread, 'askAfterAnswer'>> & { closed?: unknown };

/** His decision waits on `t` (the rule above): open, in needs or with its choices. Pure. */
export function decisionWaits(t: Omit<DecisionThread, 'id'>): boolean {
  // Set aside for his question (thread-held-ask.ts), it waits on him still: his silence is no yes.
  return !t.closed && (t.state === 'needs' || !!t.options?.length || !!t.askAfterAnswer);
}

/** What holds his decision on `t`, in the refusal's words: its live letter or Board choice, else its state. */
const heldBy = (t: DecisionThread): string =>
  holdsHeld(t, 'letter') ? 'its decision letter' : holdsHeld(t, 'choice') ? 'its Board choice' : t.state === 'needs' ? 'state needs' : t.options?.length ? 'its options' : 'he asked about it';

/** Why `what` ("closed") of thread `t` is refused for his decision, or null. Pure. */
export function decisionRefusal(t: DecisionThread, what: string): OwedRefusal | null {
  if (!decisionWaits(t)) return null;
  const held = heldBy(t);
  // A letter or Board choice is settled by its own answer; a plain decision the node may take off its card.
  const item = liveHeld(t, 'letter') || liveHeld(t, 'choice');
  const off = item ? '' : t.askAfterAnswer && t.state !== 'needs' ? `; or end it, saying why: thread_update {"id":"${t.id}","ask":"","reply":"<why>","state":"answered"}` : `; a decision no longer wanted: ${answerCall(t.id, '<what changed>')} first`;
  return { code: 'not_reacted', status: 409, message: `Not ${what}: thread ${t.id} ${HIS_DECISION_WORDS} (${held}). His answer, or his words asking to close it (user_words), settles it${off}.` };
}

/**
 * Why `what` ("closed") of thread `t` is refused for a question of his, or null: the first owed one
 * names its message, why it counts as unanswered and the call that answers it, in at most
 * OWED_REFUSAL_MAX_BYTES (his words quoted shorter when they take more bytes, CJK text). `only`: the
 * one kind a caller refuses. His words close it only without close_why (threads-model.ts updateThread:
 * a close with close_why never reads them), so the refusal says so: a node that retried with both
 * would be refused the same way again. Pure.
 */
export function questionRefusal(t: OwedThread & { id: string }, what: string, only?: OwedWhy): OwedRefusal | null {
  const q = owedQuestions(t).find((x) => !only || x.why === only);
  if (!q) return null;
  const why = q.why === 'holding' ? 'only your holding words' : 'none under it, nothing of yours since';
  const say = (n: number) => `Not ${what}: his message ${q.id} ${JSON.stringify(clip(q.text, n))} has no answer yet (${why}). Answer it: ${answerCall(t.id)}; or close on his words: user_words, no close_why.`;
  let n = QUOTE_MAX;
  while (n > QUOTE_MIN && bytes(say(n)) > OWED_REFUSAL_MAX_BYTES) n -= 2;
  return { code: 'no_answer', status: 409, message: say(n) };
}

/** His decision, then his questions: what a close that needs no reaction of his is refused for (thread-node-close.ts). Pure. */
export function owedRefusal(t: OwedThread & DecisionThread, what: string): OwedRefusal | null {
  return decisionRefusal(t, what) ?? questionRefusal(t, what);
}
