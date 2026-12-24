/**
 * The card is the conversation (experiment threads_reply_is_card, phase 2): every question of his
 * whose answer he has not reacted to is drawn with its own answer whole, oldest first, each to
 * acknowledge on its own, and nothing is drawn twice (2026-12-03, the user, on a card that showed a
 * two-sentence description over a conversation holding much more: the description must be the
 * answer itself, and each of q1, q2, q3 asked apart shows its own a1, a2, a3).
 *
 * An entry is
 *  - an exchange (his message, or a few in a row the node answered at once, and its answer) he has
 *    not reacted to. When the thread's stored description is that answer (the same words, or the
 *    part of a reply the answer holds whole: the reply as filed before parts were filed under his
 *    messages) the entry is that exchange, with the description's words: never a block of its own;
 *  - the node's first post (the opener), while unread. When the description is that post (the same
 *    words, written with it: summaryHost) the entry is the post, `described`: never a block of its own;
 *  - the stored description, while unread, when it is none of the node's words there (a summary a
 *    thread_update wrote) and is newer than every answer drawn: a node entry at the time it was
 *    written, the node's news. One OLDER than the newest answer drawn is what the card said before
 *    that answer: it goes with the newest answer as its previous summary (`previous`), folded under
 *    the answer's footer, never a second current reply (UI fixes after the proof, U3).
 * The earlier note a description keeps (`replyEarlier`, or written into its end by the older
 * writers: thread-reply-view.ts splitEarlier) goes with its entry as `earlier`, drawn folded under
 * the entry's footer too, never between an answer and its footer.
 * No entry hides another: no summary supersedes an earlier unread answer. A whole reply that spoke for
 * this and another thread (`shared`) stays off the card, as before, unless the description is its part.
 * His messages still waiting for an answer are the card view's `waiting`, as before, and so is one
 * whose answer is a holding part (thread-view.ts isInterim): no entry, and when the description is
 * those holding words, no description entry either.
 *
 * Pure. thread-view.ts cardView calls it with the `reply` option and returns the entries beside its
 * summary, unread and waiting, whose meaning is unchanged.
 */
import type { ThreadExchange, ViewMessage } from './thread-view.js';
import { answerIsDescription, flat, splitEarlier } from './thread-reply-view.js';
import { isInterim } from './thread-answer-facts.js';

export interface CardEntry<M extends ViewMessage = ViewMessage> {
  /** Stable within the card: its first message's id, `opener`, or `description`. */
  key: string;
  kind: 'exchange' | 'opener' | 'description';
  /** The exchange (his words and its answer), or the opener's. */
  exchange?: ThreadExchange<M>;
  /** The words drawn whole in the entry's box. */
  text: string;
  /** When those words were written. */
  at: string;
  /** The words are the stored description (written by the summary's writer), not the answer as filed; on the opener, the post the description is. */
  described?: true;
  /** The result the description replaced while he had not seen it (thread-reply-view.ts earlierNoteOf), when no entry holds it. */
  earlier?: string;
  /** The words are a result a merge brought under the summary (thread-view.ts joinedNoteUnread), not the summary's own: never the decision, nor the summary's box. Its Acknowledge is the summary's. */
  joined?: true;
  /** The stored description older than this answer, the newest drawn: what the card said before it (U3). */
  previous?: { text: string; at: string };
  /** The message to acknowledge this entry by (the thread's `ack_answer`); none on a node entry. */
  ackId?: string;
}

export interface EntriesInput<M extends ViewMessage> {
  exchanges: readonly ThreadExchange<M>[];
  /** His messages whose answer is one reply shared with another thread (thread-view.ts sharedAnswers). */
  shared: ReadonlySet<string>;
  /** The stored description (thread-reply-view.ts descriptionOf), trimmed; '' with none. */
  description: string;
  /** When it was written (thread-reply-standing.ts summaryAt). */
  describedAt?: string;
  /** He has not read it (thread-view.ts summaryUnread). */
  descriptionUnread: boolean;
  /** The earlier note the description keeps, while unread (cardView's summary.earlier). */
  earlier?: string;
  /** A result a merge brought under the summary, unread (joinedNoteUnread), where the summary's own words are an answer's or the decision's box: neither reads it, so it is an entry of its own. */
  joined?: string;
  /** The exchange whose words the description is, an answer or the first post (thread-reply-view.ts summaryHost, the one rule); null when none. */
  host: ThreadExchange<M> | null;
}

/**
 * The exchange's answer is a holding part (thread-answer-facts.ts isInterim, the one fact): no answer
 * for him to read. Never news by itself (unreactedAnswers, hasThreadNews, a snooze), never an entry
 * nor acknowledged (thread-answer-ack.ts); with the `reply` option the card draws it as still waiting
 * while the node works on the thread (heldOpen, cardView `waiting`), else as an earlier exchange.
 */
export { heldOpen, isInterim } from './thread-answer-facts.js';


/** The card's unread entries, oldest first. Pure. */
export function cardEntriesOf<M extends ViewMessage>(x: EntriesInput<M>): CardEntry<M>[] {
  const { exchanges, shared } = x;
  // A note the older writers left inside the description is its earlier note, never its words.
  const { head: description, note: inlineNote } = splitEarlier(x.description);
  // The exchange whose words the description is, as the caller's summaryHost found it.
  const host = x.host ?? undefined;
  const out: CardEntry<M>[] = [];
  for (const e of exchanges) {
    if (e.known || !(e.answer || e.opener) || isInterim(e)) continue;
    // A first post the description is (summaryHost): its words are the description's, drawn once, here.
    if (e.opener) { out.push({ key: 'opener', kind: 'opener', exchange: e, text: e.opener.text, at: e.opener.at, ...(e === host ? { described: true as const } : {}) }); continue; }
    const answer = e.answer!;
    const isHost = e === host;
    // A whole reply that spoke for another thread too: never this card's words, unless the description is its part.
    if (!isHost && e.messages.some((m) => shared.has(m.id))) continue;
    // The answer holds more than the description (the whole reply the part is of): the part is this thread's words.
    const part = isHost && flat(answer.text) !== flat(description);
    const ackId = e.messages[e.messages.length - 1]?.id;
    out.push({
      key: e.messages[0]?.id ?? `n${e.n}`, kind: 'exchange', exchange: e,
      text: part ? description : answer.text.trim(), at: answer.at,
      ...(part ? { described: true as const } : {}), ...(ackId ? { ackId } : {}),
    });
  }
  // A description no exchange answered (a thread_update's summary), while unread: its own entry when
  // it is newer than every answer drawn; older, the newest answer's previous summary.
  if (x.joined) {
    out.push({ key: 'description', kind: 'description', text: x.joined, at: x.describedAt ?? '', joined: true });
  } else if (description && !host && x.descriptionUnread) {
    const newest = out.filter((e) => e.kind === 'exchange').reduce<CardEntry<M> | undefined>((a, e) => (!a || e.at > a.at ? e : a), undefined);
    if (newest && x.describedAt && x.describedAt < newest.at) newest.previous = { text: description, at: x.describedAt };
    else out.push({ key: 'description', kind: 'description', text: description, at: x.describedAt ?? '', described: true });
  }
  // The earlier note goes with the description's entry, unless an entry already says it.
  const earlier = (x.earlier ?? inlineNote)?.trim();
  if (earlier && !x.joined && !out.some((e) => answerIsDescription(e.text, earlier, true))) {
    const owner = out.find((e) => e.kind === 'description' || (e.exchange && e.exchange === host)) ?? out.find((e) => e.previous);
    if (owner) owner.earlier = earlier;
  }
  // Oldest first; an entry with no time keeps its place.
  return out
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.at && b.e.at && a.e.at !== b.e.at ? a.e.at.localeCompare(b.e.at) : a.i - b.i))
    .map(({ e }) => e);
}

/** The messages of his an entry draws (so the conversation's Earlier fold leaves them out). Pure. */
export function messagesOnEntries<M extends ViewMessage>(entries: readonly CardEntry<M>[]): Set<string> {
  return new Set(entries.flatMap((e) => (e.exchange?.messages ?? []).map((m) => m.id)));
}
