/**
 * A thread never reaches him answered with nothing to read. 2026-12-11, production: a subject a node
 * opened itself (no message of his, no request) went to For your information with no description and
 * no answer: its status line's words went to the latest line only, and nothing asked for a description
 * on a thread with no message of his (the only check, answerInReply, looks at his newest message).
 * Three older cards were opened answered by the open door with no summary at all.
 *
 * The one rule every door that leaves a thread answered goes through: a line's plan
 * (sessions/status-thread-line.ts readablePlan: the status question's line, a reply's card line, the
 * live card's closing line), updateThread (threads-model.ts: thread_update and every other write), and
 * every open by a node (threads-store.ts openNodeThreadChecks: POST threads/open, thread_create, the
 * letter turned into a thread):
 *  - a card that holds something to read (readableOn: its description, or an answer under a message
 *    of his) is let through;
 *  - else the words of the write that makes it answered become its description (`fill`): only an
 *    answered or done line lends its words, once they pass the line's word checks (lineWords), and
 *    never words that only hold the work (thread-summary-content.ts onlyHoldsWork: "on it, will
 *    reply later", in English or Chinese), which count as none, on a description as on a fill;
 *  - a write with no words of its own that would leave it answered with nothing to read is refused
 *    (`refuse`): the thread keeps its state, and its writer is told (nothing_to_read).
 * A card that was answered and empty already (written before this rule) stays as it is until words
 * come: a write that leaves it so is let through (no migration).
 * A held open a host replays once the server is back (offline-merge/held-replay-mark.ts) is no live
 * call its session can retry: refused, its card would be lost. It opens working instead, its text the
 * first post, and its session is told (openedWorkingText).
 * Guard: tests/core/org/answered-readable-guard.test.ts. Pure.
 */
import { isInterim } from './thread-answer-facts.js';
import { onlyHoldsWork } from './thread-summary-content.js';
import { descriptionOf, type Described } from './thread-reply-view.js';

/** What a thread carries that a reader of its card reads. */
export type ReadableThread = Described & { state: string; closed?: unknown; messages: ReadonlyArray<{ answer?: { text?: string; interim?: boolean } }> };

/**
 * Its card holds something to read: a description, or an answer under a message of his. Holding
 * words are no answer to read: an answer marked so (review r2, minor 2), and words that only say the
 * work goes on or its answer comes later, whatever line wrote them (onlyHoldsWork, 2026-12-12). Pure.
 */
export function readableOn(t: Pick<ReadableThread, keyof Described | 'messages'>): boolean {
  const d = descriptionOf(t)?.trim();
  if (d && !onlyHoldsWork(d)) return true;
  return t.messages.some((m) => !!m.answer?.text?.trim() && !isInterim(m) && !onlyHoldsWork(m.answer.text));
}

/** It reads answered with nothing to read. Pure. */
export const answeredEmpty = (t: ReadableThread): boolean => t.state === 'answered' && !t.closed && !readableOn(t);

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
  // Words that only hold the work fill nothing: as for no words (2026-12-12, an answered line under "on it, will reply later").
  if (w && !onlyHoldsWork(w)) return { fill: w };
  // An empty answered card from before this rule stays as it is (no migration).
  return before && answeredEmpty(before) ? OK : { refuse: true };
}

/** What a writer is told when its write would leave the thread answered with nothing to read. */
export const nothingToReadText = (id: string): string =>
  `Thread ${id} would read answered with nothing for him to read (no summary, or only words that say the work goes on, and no answer under a message of his), so it keeps its state. Give its words: in your chat reply above its card line, or thread_update {"id":"${id}","state":"answered","reply":"<what he reads on the card>"}. A wrong answer taken off (answer_off) goes with state working, or none.`;

/** An open that would read answered with nothing to read: state answered and no summary. Pure. */
export const opensAnsweredEmpty = (input: { state?: string; reply?: string }): boolean =>
  'refuse' in answeredReadable(undefined, { state: input.state ?? 'needs', messages: [], ...(input.reply ? { reply: input.reply } : {}) }, undefined);

/**
 * What the session that made a held open is told when its replay opened it working instead
 * (threads-store.ts openNodeThread, offline-merge/held-replay-mark.ts): refused, the card was lost.
 */
export const openedWorkingText = (id: string): string =>
  `nothing_to_read: thread ${id} opened working, not answered: it had nothing for him to read (state answered with no reply), so it is out of his sight. Its first post is your text. To show it to him, give its words: thread_update {"id":"${id}","state":"answered","reply":"<what he reads on the card>"}.`;

/** The open door's refusal of an answered thread with no summary (POST threads/open, thread_create). */
export const OPEN_ANSWERED_NEEDS_REPLY = 'reply is required with state answered: it is what he reads on an answered card (text is only what reached you). Give reply: what he reads on its card, readable on its own.';
