/**
 * What an answer under a message of his is, read the same everywhere (threads_reply_is_card): the
 * server's writer (thread-answer-write.ts), the view (thread-view.ts, thread-card-entries.ts), the
 * settle rule, the answered check, the ops and the web. Pure: the web bundles it.
 *
 *  - isInterim: the answer is a holding part (a line in working or waiting said "on it"), not the result.
 *  - heldOpen: such an answer, whatever the thread's state: his question still waits for its answer,
 *    and the node owes it (review round 3, M3: on a card the node called answered or done a held
 *    question kept no waiting row and no reminder, and nobody owed it).
 *  - waitsForAnswer: no answer, or a held one: what every "is his word still owed" reader asks.
 *  - mayFillHeld: the one rule for what may take a holding answer's place, read from the thread itself
 *    (review round 3, M1 and S1): never while a newer message of his there still waits for its own
 *    answer, except one held by the very same words (one part held them together, so one result fills
 *    them together). A plain reaction ("ok, thanks") is no question that waits.
 *  - answerShareable: a whole reply may be "one reply to this and another thread"; a part never.
 */
import { readsAsPlainReaction } from './plain-reaction.js';

interface WithAnswer { answer?: { interim?: boolean; part?: boolean } }
/** A message of his as the fill rule reads it. */
interface HisMessage { id: string; at: string; via?: string; text?: string; answer?: { interim?: boolean; part?: boolean; at?: string; text?: string } }

/** The answer is a holding part (ThreadAnswer.interim, written only beside `part`). Pure. */
export function isInterim(x: WithAnswer): boolean {
  return x.answer?.interim === true;
}

/**
 * `m` holds only holding words: his question still waits, and the node owes its answer, whatever the
 * state of `_t` (answered, done or a decision: the held question is still his). Kept with the thread
 * so every reader asks it the same way. Pure.
 */
export function heldOpen(_t: { state?: string }, m: WithAnswer): boolean {
  return isInterim(m);
}

/**
 * His message still waits for its answer: none under it, or only holding words (heldOpen). The one
 * reading of "it has its answer" for every reader that decides whether something of his is still
 * owed (review round 2, M3). Pure.
 */
export function waitsForAnswer(t: { state?: string }, m: WithAnswer): boolean {
  return !m.answer || heldOpen(t, m);
}

/** One part held both: the same holding words, written at the same time (one turn's line). Pure. */
function heldTogether(a: HisMessage, b: HisMessage): boolean {
  return isInterim(a) && isInterim(b) && a.answer!.at === b.answer!.at && a.answer!.text === b.answer!.text;
}

/**
 * May the result of the thread `t` take the place of the holding answer under `held`? Read from the
 * thread as it stands before the write, never from a set the caller builds: no newer message of his
 * there (not a letter's, not a plain reaction) still waits for its answer (waitsForAnswer), other
 * than one held by the same words as `held`. So a turn that answered a newer question files its words
 * under that one only, a turn whose window missed a newer question files nothing over `held`, and of
 * two questions held in different turns only the newer is filled by the next result. Pure.
 */
export function mayFillHeld(t: { state?: string; messages: ReadonlyArray<HisMessage> }, held: HisMessage): boolean {
  return !t.messages.some((m) => m.at > held.at && m.via !== 'letter' && waitsForAnswer(t, m) && !heldTogether(m, held) && !(m.text !== undefined && readsAsPlainReaction(m.text)));
}

/**
 * May this answer be "one reply to this and another thread" (thread-view.ts sharedAnswers, the
 * settle rule's shared_answer)? A whole reply filed under messages in several threads may; a reply's
 * part (ThreadAnswer.part) is its own thread's words, never shared, even where two lines shared them. Pure.
 */
export function answerShareable(a: { part?: boolean } | undefined): boolean {
  return !!a && !a.part;
}
