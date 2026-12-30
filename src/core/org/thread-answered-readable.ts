/**
 * A thread never reaches him answered with nothing to read. 2026-12-11, production: a subject a node
 * opened itself (no message of his, no request) went to the results group with no description and
 * no answer: its status line's words went to the latest line only, and nothing asked for a description
 * on a thread with no message of his (the only check, answerInReply, looks at his newest message).
 * Three older cards were opened answered by the open door with no summary at all.
 *
 * The one rule every line that leaves a thread answered goes through: its plan
 * (sessions/status-thread-line.ts readablePlan: the status question's line, a reply's card line, the
 * live card's closing line). A session's own write is not held to it, an open (2026-12-21) or a
 * thread_update (2026-12-26): it stands in the state it gives:
 *  - a card that holds something to read (readableOn: its description, or an answer under a message
 *    of his) is let through;
 *  - else the words of the write that makes it answered become its description (`fill`): only an
 *    answered or done line lends its words;
 *  - a write with no words of its own that would leave it answered with nothing to read is refused
 *    (`refuse`): the thread keeps its state, and its writer is told (nothing_to_read).
 * A card that was answered and empty already (written before this rule) stays as it is until words
 * come: a write that leaves it so is let through (no migration).
 * One where all he wrote asked for nothing (askedNothing) ends with nothing to read: words there would be one more message.
 * Guard: tests/core/org/answered-readable-guard.test.ts. Pure.
 */
import { isInterim } from './thread-answer-facts.js';
import { descriptionOf, type Described } from './thread-reply-view.js';

/** What a thread carries that a reader of its card reads. */
export type ReadableThread = Described & { state: string; closed?: unknown; messages: ReadonlyArray<{ answer?: { text?: string; interim?: boolean }; asksNothing?: unknown }> };

/**
 * Its card holds something to read: a description, or an answer under a message of his. An answer
 * marked as holding words (the state its line gave, isInterim) is no answer to read. Pure.
 */
export function readableOn(t: Pick<ReadableThread, keyof Described | 'messages'>): boolean {
  return !!descriptionOf(t)?.trim() || t.messages.some((m) => !!m.answer?.text?.trim() && !isInterim(m));
}

/** All he wrote there asked for nothing (ThreadMessage.asksNothing: the agent put an emoji on it, or marked it): over with nothing to read is what it is. Pure. */
const askedNothing = (t: Pick<ReadableThread, 'messages'>): boolean => t.messages.length > 0 && t.messages.every((m) => !!m.asksNothing);

/** It reads answered with nothing to read, though something was wanted there. Pure. */
export const answeredEmpty = (t: ReadableThread): boolean => t.state === 'answered' && !t.closed && !readableOn(t) && !askedNothing(t);

/** What the rule says of one write. */
export type ReadableVerdict = { ok: true } | { fill: string } | { refuse: true };
const OK: ReadableVerdict = { ok: true };

/**
 * The rule for one write: `before` the thread as it was (none for an open), `after` as the write
 * leaves it, `words` the write's own words for it (a line's latest, none for a bare state). Pure.
 */
export function answeredReadable(before: ReadableThread | undefined, after: ReadableThread, words: string | undefined): ReadableVerdict {
  if (!answeredEmpty(after)) return OK;
  const w = words?.trim();
  if (w) return { fill: w };
  // An empty answered card from before this rule stays as it is (no migration).
  return before && answeredEmpty(before) ? OK : { refuse: true };
}

/** What a writer is told when its write would leave the thread answered with nothing to read. */
export const nothingToReadText = (id: string): string =>
  `Thread ${id} would read answered with nothing for him to read (no summary, and no answer under a message of his), so it keeps its state. Give its words: in your chat reply above its card line, or thread_update {"id":"${id}","state":"answered","reply":"<what he reads on the card>"}. A wrong answer taken off (answer_off) goes with state working, or none.`;
