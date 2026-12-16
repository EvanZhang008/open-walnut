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
 *  - his decision waits: open, in needs, or holding a live decision letter or Board choice
 *    (thread-one-matter.ts waitsOnHisDecision, the rule a join into it is refused by too). A task
 *    that once asked it (askOwner) counts only while it is in needs, as the read's group reads it
 *    (thread-groups.ts, thread-task-ask.ts threadAskedIn);
 *  - his question is owed: a message of his that asks an answer (asksAnswer: never a plain "ok,
 *    thanks" or a letter's message) on holding words the node did not answer past (answered-since.ts
 *    heldOwed), or with no answer of its own, sent after his newest message that has one
 *    (thread-answer-facts.ts answeredUpTo: an older one is history) and reaching the thread after the
 *    node's summary (thread-reply-standing.ts replyStanding summaryRepliedAt: a summary after it is
 *    its reply). A message joined only for its timing counts too: a closed card must not hide it.
 * What the card DRAWS (a box that still says it waits) stays cardView's. Pure but for the join switch.
 */
import { answeredUpTo, asksAnswer, type HoldThread } from './thread-answer-facts.js';
import { heldOwed, type AnsweredSinceThread } from './answered-since.js';
import { reachedAt, replyStanding, type StandingThread } from './thread-reply-standing.js';
import { waitsOnHisDecision } from './thread-one-matter.js';
import type { OrgThread } from './threads-model.js';

export { waitsOnHisDecision };

/** A thread as the rule reads it (threads-model.ts OrgThread, or a read of one). */
export type OwedThread = AnsweredSinceThread & HoldThread & StandingThread & {
  closed?: unknown;
  state?: string;
  messages: ReadonlyArray<AnsweredSinceThread['messages'][number] & StandingThread['messages'][number] & { id: string; text?: string; act?: unknown }>;
};

/** Why a question of his is owed: only holding words under it, or no answer at all. */
export type OwedWhy = 'holding' | 'none';
export interface OwedQuestion { id: string; why: OwedWhy; text: string }

/** His questions on `t` with no answer on record, oldest first (the rule above). Pure. */
export function owedQuestions(t: OwedThread): OwedQuestion[] {
  const upTo = answeredUpTo(t);
  const since = replyStanding(t).summaryRepliedAt;
  const out: OwedQuestion[] = [];
  for (const m of t.messages) {
    if (!asksAnswer(m as Parameters<typeof asksAnswer>[0])) continue;
    const why: OwedWhy | null = m.answer ? (heldOwed(t, m) ? 'holding' : null) : m.at > upTo && reachedAt(m) > since ? 'none' : null;
    if (why) out.push({ id: m.id, why, text: m.text ?? '' });
  }
  return out;
}

/** A refusal the rule makes, as threads-model.ts throws it (a ThreadError). */
export interface OwedRefusal { code: 'no_answer' | 'not_reacted'; status: 409; message: string }

/** The words of the decision refusal the op's corrected call reads (ops/org-threads.ts withCorrectedCall). */
export const HIS_DECISION_WORDS = 'waits on his decision';

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}\u2026` : s);

/** The call that answers an owed question of thread `id`: a summary written after it is its reply. */
export const answerCall = (id: string, reply = '<its answer>'): string => `thread_update {"id":"${id}","reply":"${reply}","state":"answered"}`;

/** What holds his decision on `t`, in the refusal's words. */
const heldBy = (t: Pick<OrgThread, 'state' | 'options' | 'letter' | 'choice'>): string =>
  t.state === 'needs' || t.options?.length ? 'state needs' : t.letter ? 'its decision letter' : 'its Board choice';

/** Why `what` ("closed") of thread `t` is refused for his decision, or null. Pure but for the switch waitsOnHisDecision reads. */
export function decisionRefusal(t: Pick<OrgThread, 'id' | 'state' | 'options' | 'letter' | 'choice'> & { closed?: unknown }, what: string): OwedRefusal | null {
  if (t.closed || !waitsOnHisDecision(t)) return null;
  const held = heldBy(t);
  const off = held === 'state needs' ? `; a decision no longer wanted: ${answerCall(t.id, '<what changed>')} first` : '';
  return { code: 'not_reacted', status: 409, message: `Not ${what}: thread ${t.id} ${HIS_DECISION_WORDS} (${held}). His answer, or his words asking to close it (user_words), settles it${off}.` };
}

/**
 * Why `what` ("closed") of thread `t` is refused for a question of his, or null: the first owed one
 * names its message, why it counts as unanswered and the call that answers it. `only`: the one kind a
 * caller refuses. Short: every byte is read by the node. Pure.
 */
export function questionRefusal(t: OwedThread & { id: string }, what: string, only?: OwedWhy): OwedRefusal | null {
  const q = owedQuestions(t).find((x) => !only || x.why === only);
  if (!q) return null;
  const why = q.why === 'holding' ? 'only your holding words' : 'none under it, nothing of yours since';
  return { code: 'no_answer', status: 409, message: `Not ${what}: his message ${q.id} ${JSON.stringify(clip(q.text, 40))} on ${t.id} has no answer yet (${why}). Answer it: ${answerCall(t.id)}, or close on his words (user_words).` };
}

/** His decision, then his questions: what a close that needs no reaction of his is refused for (thread-node-close.ts). Pure. */
export function owedRefusal(t: OwedThread & Pick<OrgThread, 'id' | 'state' | 'options' | 'letter' | 'choice'>, what: string): OwedRefusal | null {
  return decisionRefusal(t, what) ?? questionRefusal(t, what);
}
