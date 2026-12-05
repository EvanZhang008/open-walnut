/**
 * His message filed as reading nothing before it (ThreadMessage.readsNothing, threads-model.ts
 * readsNothingNow), read only while threads_reply_is_card is in force (review round 3, S3): every
 * place that skips such a message as a receipt, or honours it, asks here, so data written while the
 * switch was on reads as today once it is off. Each side hands its reader of the switch in
 * (setReadsNothingRead): the server's (reply-is-card-switch.ts replyIsCardNow), the web's experiment
 * flags (web/src/components/org/reads-nothing-switch.ts).
 *
 * Two questions, one place (tests/core/org/thread-reaction-readers-guard.test.ts lists every reader):
 *  - readsNothingOnItsThread: on its own thread. A Follow up he typed on that thread's card
 *    (typedOnItsCard) is his receipt for the answers the card showed when he sent it, whatever its
 *    words (2026-12-04, the user replied under an answer and the card came back with that answer
 *    still to acknowledge): he typed in the box right under them. A message typed in the chat that
 *    Walnut filed into the thread keeps the mark: it reads nothing there. The time rule stays the
 *    caller's (thread-view.ts readAfter): an answer filed after, or seconds before, his message is
 *    still unread, so three questions typed before any answer came leave three answers to read.
 *  - readsNothing: on the node's other threads. A Follow up on one card is no receipt for another.
 * The stored mark is never rewritten: a follow-up filed with it before 2026-12-04 reads by this rule
 * at every read (thread-view.ts readsWhatCameBefore), so an older leader or a replica reading the same
 * file keeps working, as it did with the mark. Pure but for that reader; the web bundles it through
 * thread-view.ts.
 */
import { personsReply } from './thread-answer-facts.js';

let inForce: () => boolean = () => false;

/** Where the switch is read: the server and the web each hand theirs in. */
export function setReadsNothingRead(fn: () => boolean): void {
  inForce = fn;
}

/**
 * threads_reply_is_card is in force, as the side reading it handed in: also what a reply he has not
 * read asks before it keeps its card in his sight (thread-view.ts hasUnreadReply), so both read the
 * switch the same way on the server and on the web.
 */
export function replyCardRead(): boolean {
  return inForce();
}

/** `m` was filed as reading nothing before it, and the switch that wrote the mark is in force now: no receipt on the node's other threads. */
export function readsNothing(m: { readsNothing?: boolean }): boolean {
  return m.readsNothing === true && inForce();
}

/** What a message says of where he typed it. */
export interface TypedWhere { via?: string; delivery?: { by?: string }; mergedFrom?: string }

/**
 * He typed `m` himself in the Follow up box of the thread it is on: `via: 'follow-up'` (only a send
 * that names its thread from a card gets it, thread-capture.ts; typed or spoken, on the node's card or
 * on a card of a task below, thread-reply.ts), not a reply an agent sent in his place (personsReply),
 * and not brought here from another thread by a merge (`mergedFrom`: the card he typed on was that
 * one's). Pure.
 */
export function typedOnItsCard(m: TypedWhere): boolean {
  return m.via === 'follow-up' && personsReply(m) && !m.mergedFrom;
}

/** `m` reads nothing before it on its own thread: filed so (readsNothing), and not typed on that thread's card (typedOnItsCard). */
export function readsNothingOnItsThread(m: { readsNothing?: boolean } & TypedWhere): boolean {
  return readsNothing(m) && !typedOnItsCard(m);
}
