/**
 * Whether a decision letter still waits on the user: the ONE rule every reader uses (the task's
 * status facts, the close gate, a lead's answer in the user's place, the morning report, the
 * duplicate-letter check, a lead's settle, the web inbox and the Org page's answer cards).
 *
 * A letter is answered when the user picked one of its options (`answered`) or wrote back in its
 * thread (a written reply does not set `answered`, so reading that field alone would leave the
 * task at Needs you with an ask that is already answered). A written answer goes to the task's
 * session, whose own turn-end report says whether it still asks anything. Not for a letter only a
 * pick (or the user's Acknowledge) settles:
 * a plugin's approval of a step outside Walnut, a sign-in ask (it needs the credential itself) and
 * a letter carrying inbox items. A reply whose delivery to the session failed answers nothing: the task never read it.
 * Guard: tests/core/own-park-survives-turn-end.test.ts.
 *
 * Pure, with structural types only: the web imports it too.
 */

import { isDecisionAck } from '../org/decision-ack.js';

/** The delivery reason of a turn of his that he took back before the task read it (sessions/item-taken-back.ts): it answers nothing. */
export const TAKEN_BACK = 'taken_back';

export interface DecisionLetterShape {
  type: string;
  answered?: unknown;
  archived?: boolean;
  settled?: unknown;
  sender?: { pluginId?: string } | null;
  credentialAsk?: unknown;
  items?: readonly unknown[];
  thread?: readonly { from: string; text?: string; by?: unknown; delivery?: { status?: string } }[];
}

/** The user acknowledged the letter in person and chose nothing (org/decision-ack.ts): that closes any letter, and approves nothing. */
export const letterAcknowledged = (l: Pick<DecisionLetterShape, 'thread'>): boolean =>
  !!l.thread?.some((t) => t.from === 'human' && !t.by && t.delivery?.status !== 'failed' && isDecisionAck(t.text));

/** Words written back can settle this letter: not one only a pick or a sign-in settles. */
export const wordsSettle = (l: Pick<DecisionLetterShape, 'sender' | 'credentialAsk' | 'items'>): boolean => !(l.sender?.pluginId || l.credentialAsk || l.items?.length);

/** The user wrote back in the letter's thread, and a written answer can settle this letter. */
export function userAnsweredInThread(l: DecisionLetterShape): boolean {
  if (letterAcknowledged(l)) return true;
  if (!wordsSettle(l)) return false;
  return !!l.thread?.some((t) => t.from === 'human' && t.delivery?.status !== 'failed');
}

/** The user wrote back in person, not a task in the user's place. */
export function userWroteBack(l: DecisionLetterShape): boolean {
  return userAnsweredInThread({ ...l, thread: l.thread?.filter((t) => !t.by) });
}

/** The user answered the decision: an option picked, or words written back in its thread. */
export function decisionAnswered(l: DecisionLetterShape): boolean {
  return !!l.answered || userAnsweredInThread(l);
}

/** A decision letter still waiting on the user: not answered, settled or archived. */
export function awaitsUserDecision(l: DecisionLetterShape): boolean {
  return l.type === 'action_required' && !decisionAnswered(l) && !l.settled && !l.archived;
}

/**
 * A decision letter whose buttons still show: no option picked, not settled or archived. With
 * `replyEnds` (threads_answer_before_ask) the user's own words written back take them off, as on a
 * thread's card: the reply ended that decision, and what is still open is asked anew. Words a task
 * wrote in the user's place (`by`) leave them: that answer is the user's to change. Without it they
 * stay. Either way a task that asks the user anew names the letter (org/thread-supersede.ts).
 * Whether it still waits on the user is awaitsUserDecision.
 */
export function showsDecisionButtons(l: DecisionLetterShape, replyEnds = false): boolean {
  return l.type === 'action_required' && !l.answered && !l.settled && !l.archived && !(replyEnds && userWroteBack(l));
}
