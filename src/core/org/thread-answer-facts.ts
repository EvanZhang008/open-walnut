/**
 * What an answer under a message of his is, read the same everywhere (threads_reply_is_card): the
 * server's writer (thread-answer-write.ts), the view (thread-view.ts, thread-card-entries.ts), the
 * settle rule, the answered check, the ops and the web. No imports: the web bundles it.
 *
 *  - isInterim: the answer is a holding part (a line in working or waiting said "on it"), not the result.
 *  - heldOpen: such an answer on a thread the node still works on: his question still waits for its
 *    answer, and the node owes it. On a thread the node calls answered or done (or that asks him a
 *    decision) the holding words are an earlier exchange: shown muted, never waiting, never news.
 *  - waitsForAnswer: no answer, or a held-open one: what every "is his word still owed" reader asks.
 *  - mayFillHeld: the one rule for what may take a holding answer's place (review round 2, M1): words
 *    from a turn that answered no newer message of his in that thread (the node delivers what it
 *    promised), or a turn that answered that very message. A turn that answered a newer question
 *    files its words under that one only.
 *  - answerShareable: a whole reply may be "one reply to this and another thread"; a part never.
 */

interface WithAnswer { answer?: { interim?: boolean; part?: boolean } }

/** The answer is a holding part (ThreadAnswer.interim, written only beside `part`). Pure. */
export function isInterim(x: WithAnswer): boolean {
  return x.answer?.interim === true;
}

/** The thread states in which the node is still on his message (new, working, pending; a card line's waiting is pending). */
const OWES: ReadonlySet<string> = new Set(['new', 'working', 'pending', 'waiting']);

/** `m` holds only holding words on a thread the node still works on: his question still waits. Pure. */
export function heldOpen(t: { state?: string }, m: WithAnswer): boolean {
  return isInterim(m) && OWES.has(t.state ?? 'working');
}

/**
 * His message still waits for its answer: none under it, or only holding words on a thread the node
 * still works on (heldOpen). The one reading of "it has its answer" for every reader that decides
 * whether something of his is still owed (review round 2, M3). Pure.
 */
export function waitsForAnswer(t: { state?: string }, m: WithAnswer): boolean {
  return !m.answer || heldOpen(t, m);
}

/**
 * May words of a turn (or a write) that answered the messages `answered` take the place of the
 * holding answer under `held`? Yes when `held` is one of them, or when none of them is newer than
 * `held`. Pure.
 */
export function mayFillHeld(t: { messages: ReadonlyArray<{ id: string; at: string }> }, held: { id: string; at: string }, answered: ReadonlySet<string>): boolean {
  if (answered.has(held.id)) return true;
  return !t.messages.some((m) => answered.has(m.id) && m.at > held.at);
}

/**
 * May this answer be "one reply to this and another thread" (thread-view.ts sharedAnswers, the
 * settle rule's shared_answer)? A whole reply filed under messages in several threads may; a reply's
 * part (ThreadAnswer.part) is its own thread's words, never shared, even where two lines shared them. Pure.
 */
export function answerShareable(a: { part?: boolean } | undefined): boolean {
  return !!a && !a.part;
}
