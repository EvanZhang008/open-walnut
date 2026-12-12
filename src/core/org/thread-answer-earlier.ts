/**
 * A full answer on a thread covers every earlier message of his there that is still owed one
 * (2026-12-12: a node answered a thread in full after his last message, but the answer went under
 * none of his messages, so the holding words under an older one were never filled, the overdue
 * recheck kept saying the thread held only holding words, and the node sent the same answer again
 * and again).
 *
 *  - fullAnswer: words that read on their own: not holding words (ThreadAnswer.interim), not a
 *    hand-off's row (handedTo), not words that only say someone is on it (thread-summary-content.ts
 *    onlyHoldsWork).
 *  - owedPlain: his message still owed an answer that such words give: none, or plain holding words.
 *    A hand-off's row stays as it is (its task's result fills it: thread-answer-facts.ts
 *    resultOfHandOff), a letter keeps its letter's answer, and neither a plain reaction nor his
 *    choice on a decision asks for an answer (only a choice or a close answers a decision).
 *
 * The doors that write a full answer for a thread ask here (tests/core/org/answer-earlier-guard.test.ts):
 * a turn's part at its end (reply-part.ts owedBefore, reply-part-answers.ts) and the node's own
 * summary (threads-model.ts updateThread). A whole reply read from the chat may be "one reply to this
 * and another thread" (thread-answer-facts.ts answerShareable): it covers only the messages it was
 * read for. Every write still goes through fileAnswer (thread-answer-write.ts), so an answer taken off
 * never comes back and a reply written before his message never answers it. Pure: the web bundles it.
 */
import { asksAnswer, waitsForAnswer, type HoldThread } from './thread-answer-facts.js';
import { onlyHoldsWork } from './thread-summary-content.js';

/** A message of his as the rule reads it. */
interface OwedMessage { via?: string; text?: string; answers?: unknown; reactsTo?: unknown; delivery?: { state?: string }; answer?: { interim?: boolean; part?: boolean; handedTo?: readonly string[]; at?: string; text?: string } }

/** Words that read on their own (see the header). Pure. */
export function fullAnswer(a: { text?: string; interim?: boolean; handedTo?: readonly string[] } | undefined): boolean {
  return !!a && a.interim !== true && a.handedTo === undefined && !!a.text?.trim() && !onlyHoldsWork(a.text);
}

/** His message is owed what a full answer gives (see the header): none, or plain holding words. Pure. */
export function owedPlain(t: HoldThread, m: OwedMessage): boolean {
  if (m.via === 'letter' || !asksAnswer(m) || m.answers !== undefined || m.reactsTo !== undefined || m.delivery?.state === 'dropped') return false;
  return waitsForAnswer(t, m) && m.answer?.handedTo === undefined;
}
