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
 *  - the node's first post (the opener), while unread;
 *  - the stored description, while unread, when it is no exchange's answer (a summary a
 *    thread_update wrote): a node entry at the time it was written.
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
import { answerIsDescription } from './thread-reply-view.js';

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
  /** The words are the stored description (written by the summary's writer), not the answer as filed. */
  described?: true;
  /** The result the description replaced while he had not seen it (thread-reply-view.ts earlierNoteOf), when no entry holds it. */
  earlier?: string;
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
  /** It is a reply's part (OrgThread.replyIs). */
  isReply: boolean;
  /** He has not read it (thread-view.ts summaryUnread). */
  descriptionUnread: boolean;
  /** The earlier note the description keeps, while unread (cardView's summary.earlier). */
  earlier?: string;
}

/**
 * The exchange's answer is a holding part (`interim`): the node is still on his message, so it is no
 * answer for him to read. Never news by itself (unreactedAnswers, hasThreadNews, a snooze), never an
 * entry nor acknowledged (thread-answer-ack.ts); with the `reply` option the card draws it with his
 * words as still waiting (thread-view.ts cardView `waiting`). Pure.
 */
export function isInterim(x: { answer?: { at: string; interim?: boolean } }): boolean {
  return x.answer?.interim === true;
}


const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The card's unread entries, oldest first. Pure. */
export function cardEntriesOf<M extends ViewMessage>(x: EntriesInput<M>): CardEntry<M>[] {
  const { exchanges, shared, description, isReply } = x;
  // The exchange whose answer the description is: the newest one.
  const host = description ? [...exchanges].reverse().find((e) => !!e.answer && answerIsDescription(e.answer.text, description, isReply)) : undefined;
  const out: CardEntry<M>[] = [];
  for (const e of exchanges) {
    if (e.known || !(e.answer || e.opener) || isInterim(e)) continue;
    if (e.opener) { out.push({ key: 'opener', kind: 'opener', exchange: e, text: e.opener.text, at: e.opener.at }); continue; }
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
  // A description no exchange answered (a thread_update's summary): its own entry, while unread.
  if (description && !host && x.descriptionUnread) {
    out.push({ key: 'description', kind: 'description', text: description, at: x.describedAt ?? '', described: true });
  }
  // The earlier note goes with the description's entry, unless an entry already says it.
  const earlier = x.earlier?.trim();
  if (earlier && !out.some((e) => answerIsDescription(e.text, earlier, true))) {
    const owner = out.find((e) => e.kind === 'description' || (e.exchange && e.exchange === host));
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
