/**
 * A full answer on a thread covers every earlier message of his there that has no answer at all and
 * came after the thread's last full reply (2026-12-12: a node answered a thread in full after his
 * last message, but the answer went under none of his messages, so the overdue recheck kept saying
 * the thread held no answer and the node sent the same answer again and again).
 *
 *  - fullAnswer: words that read on their own: not holding words (ThreadAnswer.interim), not a
 *    hand-off's row (handedTo), not words that only say someone is on it (thread-summary-content.ts
 *    onlyHoldsWork).
 *  - owedPlain: his message is owed what such words give: it has no answer at all, and reached the
 *    thread (or had its wrong answer taken off) after the thread's last full reply before this write
 *    (lastFullAt), so a message a description already answered never takes an answer meant for
 *    another (review round 2, M2 repro C). A message holding holding words is NOT owed here: it keeps
 *    the old rule (thread-answer-facts.ts mayFillHeld; review round 3, M1/S1: answering q2 does not
 *    fill q1's promise). A letter keeps its letter's answer, and neither a plain reaction nor his
 *    choice on a decision asks for an answer (only a choice or a close answers a decision).
 *
 * The doors that write a full answer for a thread ask here (tests/core/org/answer-earlier-guard.test.ts):
 * a turn's part at its end (reply-part.ts owedBefore, reply-part-answers.ts), the live card while it
 * streams (web card-live-thread.ts liveAnswers, the same rule) and the node's own summary
 * (threads-model.ts updateThread). A whole reply read from the chat may be "one reply to this and
 * another thread" (thread-answer-facts.ts answerShareable): it covers only the messages it was read
 * for. Every write still goes through fileAnswer (thread-answer-write.ts), so an answer taken off
 * never comes back and a reply written before his message never answers it. Pure: the web bundles it.
 */
import { asksAnswer } from './thread-answer-facts.js';
import { onlyHoldsWork } from './thread-summary-content.js';
import { reachedAt } from './thread-reply-standing.js';

/** An answer as the rule reads it. */
interface OwedAnswer { text?: string; at?: string; interim?: boolean; handedTo?: readonly string[] }
/** A message of his as the rule reads it. */
interface OwedMessage { at: string; arrivedAt?: string; via?: string; text?: string; answers?: unknown; reactsTo?: unknown; delivery?: { state?: string }; answer?: OwedAnswer; answerOff?: { at: string } }
/** A thread as the rule reads it: its description and his messages. */
export interface OwedThread { reply?: string; replyAt?: string; reply_by?: string; messages: ReadonlyArray<OwedMessage> }

/** Words that read on their own (see the header). Pure. */
export function fullAnswer(a: OwedAnswer | undefined): boolean {
  return !!a && a.interim !== true && a.handedTo === undefined && !!a.text?.trim() && !onlyHoldsWork(a.text);
}

/** When the thread last held a full reply: its description (the node's, not his) or a full answer under a message of his; '' when never. Pure. */
export function lastFullAt(t: OwedThread): string {
  let at = t.replyAt && t.reply_by !== 'human' && fullAnswer({ text: t.reply }) ? t.replyAt : '';
  for (const m of t.messages) if (m.answer?.at && m.answer.at > at && fullAnswer(m.answer)) at = m.answer.at;
  return at;
}

/** His message is owed a full answer written now (see the header). `full`: lastFullAt(t), when the caller has it. Pure. */
export function owedPlain(t: OwedThread, m: OwedMessage, full = lastFullAt(t)): boolean {
  if (m.answer || m.via === 'letter' || !asksAnswer(m) || m.answers !== undefined || m.reactsTo !== undefined || m.delivery?.state === 'dropped') return false;
  // Taken off, it asks again from then (thread-answer-off.ts): a reply before that never answered it.
  const since = m.answerOff?.at && m.answerOff.at > reachedAt(m) ? m.answerOff.at : reachedAt(m);
  return since > full;
}
