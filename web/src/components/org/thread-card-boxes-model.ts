/**
 * Which boxes a thread card draws with the experiment threads_card_boxes on (thread-card-boxes.tsx;
 * 2026-12-05, the user's pick of option 1: "every follow-up has a question I asked and its answer,
 * that is all"). Pure: the drawing reads only this.
 *
 * The data already pairs each message of his with its answer (cardView with the `reply` option:
 * thread-card-entries.ts cardEntriesOf, its `waiting`); this module only sorts those into boxes:
 *
 *   answer    an unread entry of his messages and its answer: its own Acknowledge (the entry's)
 *   holding   his messages on holding words ("still looking"): no Acknowledge, "No answer yet";
 *             words for him there are marked seen once the box was on his screen (`seen`)
 *   waiting   his messages with no answer yet: "No answer yet", no Acknowledge
 *   update    the node's own news that answers no question of his (a summary it wrote), with its own
 *             Acknowledge; the summary it replaced goes with it ("Earlier summary")
 *   opener    the node's first post on a thread it opened, with its own Acknowledge while unread
 *   decision  on a card waiting on his decision: the first box, the question and its choices
 *
 * Open boxes are oldest first. Everything else of the thread (what he acknowledged or reacted to,
 * an old message no answer was found for, one reply shared with another thread) goes behind the
 * one "Earlier · N" row, oldest first; a box with an Acknowledge is never put there.
 */
import type { CardEntry, CardView, ThreadExchange, ViewMessage, ViewThread } from '@open-walnut/thread-view';
import { cardMessages, exchangesOf, isInterim, summaryAt, summaryUnread, unreadReplyOf } from '@open-walnut/thread-view';
import { answerIsDescription, descriptionOf, splitEarlier, type Described } from '../../../../src/core/org/thread-reply-view';

export type BoxKind = 'answer' | 'holding' | 'waiting' | 'update' | 'opener' | 'decision';

export interface CardBox<M extends ViewMessage = ViewMessage> {
  /** Stable within the card (data-entry): its first message's id, `opener`, `description` or `decision`. */
  key: string;
  /** The id its Acknowledge sends (data-ack-id, the thread's ack_answers): his last message's, or the node entry's kind. */
  ackId: string;
  kind: BoxKind;
  /** His words, each drawn as the chat's own bubble; none on a box of the node's own words. */
  messages: M[];
  /** The answer (or the node's words), whole; none while no answer came. */
  text?: string;
  /** When those words were written; his message's time on a box with no answer. */
  at: string;
  /** When he asked (his first message's time); none on a node box. */
  asked?: string;
  /** What its Acknowledge reads (ack_answers' item); null: no Acknowledge on this box. */
  ack: { id: string; at: string } | null;
  /** Holding words for him he has not read: marked seen once the box was on his screen. */
  seen?: { id: string; at: string; text: string };
  /** The tasks a reply handed his request to (its chips under the answer). */
  handedTo?: string[];
  /** The summary this box's words replaced, drawn in the box as "Earlier summary". */
  earlierSummary?: { text: string; at?: string };
  /** One reply that spoke for this and another thread (an Earlier box only). */
  shared?: boolean;
  /** The entry it draws (the words' writer), when it is one. */
  entry?: CardEntry<M>;
  /** The exchange it draws, when it is one. */
  exchange?: ThreadExchange<M>;
}

export interface BoxesInput<M extends ViewMessage> {
  /** Every exchange of the card's messages (thread-view.ts exchangesOf over cardMessages), in order. */
  exchanges: readonly ThreadExchange<M>[];
  /** The card's unread entries (cardView `entries`, reply option). */
  entries: readonly CardEntry<M>[];
  /** His messages still waiting: on holding words or with no answer (cardView `waiting`, reply option). */
  waiting: readonly ThreadExchange<M>[];
  /** His messages whose answer is one reply shared with another thread (thread-view.ts sharedAnswers). */
  shared: ReadonlySet<string>;
  /** The card waits on his decision: its question is the first box, with its choices. */
  decision: boolean;
  /** The words of that question when no unread entry holds them (the stored description, else the card's), and when written. */
  decisionText?: { text: string; at?: string } | null;
  /** A description he read that no exchange answered (an update of the node's), for Earlier. */
  readUpdate?: { text: string; at: string } | null;
  closed: boolean;
}

export interface CardBoxes<M extends ViewMessage = ViewMessage> {
  /** On a card waiting on his decision: its box, drawn first. */
  decision: CardBox<M> | null;
  open: CardBox<M>[];
  earlier: CardBox<M>[];
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const keyOf = (x: ThreadExchange): string => x.messages[0]?.id ?? (x.opener ? 'opener' : `n${x.n}`);
const lastId = (x: ThreadExchange): string | undefined => x.messages[x.messages.length - 1]?.id;
const byTime = <T extends { at: string }>(xs: T[]): T[] =>
  xs.map((b, i) => ({ b, i })).sort((a, b) => (a.b.at && b.b.at && a.b.at !== b.b.at ? a.b.at.localeCompare(b.b.at) : a.i - b.i)).map(({ b }) => b);

/** The summary an entry's words replaced: the older description (`previous`) and the earlier note, in one. */
function earlierSummaryOf(e: CardEntry, skip?: string): CardBox['earlierSummary'] {
  // On a decision card the stored description is the question, drawn in its own box: never again as an earlier summary.
  const previous = e.previous && e.previous.text.trim() !== skip ? e.previous : undefined;
  const parts = [previous?.text, e.earlier].map((s) => s?.trim()).filter((s): s is string => !!s);
  if (!parts.length) return undefined;
  return { text: parts.join('\n\n'), ...(previous?.at ? { at: previous.at } : {}) };
}

/** An exchange of his messages as a box with no Acknowledge (Earlier, or a question still waiting). */
function plainBox<M extends ViewMessage>(x: ThreadExchange<M>, shared: boolean): CardBox<M> {
  const asked = x.messages[0]?.at ?? '';
  if (x.opener) return { key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: x.opener.text, at: x.opener.at, ack: null, exchange: x };
  const ans = x.answer;
  const kind: BoxKind = !ans ? 'waiting' : isInterim(x) ? 'holding' : 'answer';
  return {
    key: keyOf(x), ackId: lastId(x) ?? keyOf(x), kind, messages: x.messages, at: ans?.at ?? asked, asked, ack: null, exchange: x,
    ...(ans ? { text: ans.text.trim() } : {}),
    ...(ans?.handedTo?.length ? { handedTo: ans.handedTo } : {}),
    ...(shared ? { shared: true } : {}),
  };
}

/** The card's boxes. Pure. */
export function cardBoxesOf<M extends ViewMessage>(x: BoxesInput<M>): CardBoxes<M> {
  const open: CardBox<M>[] = [];
  const drawn = new Set<string>();
  let decision: CardBox<M> | null = null;
  const skip = x.decision ? x.decisionText?.text.trim() : undefined;
  for (const e of x.entries) {
    if (e.kind === 'exchange' && e.exchange) {
      const ex = e.exchange;
      drawn.add(keyOf(ex));
      // The node's reply that asks his decision: that box is the decision, answered by its choices.
      const asks = x.decision && (!!e.described || (!!skip && flat(e.text) === flat(skip)));
      const box: CardBox<M> = {
        key: e.key, ackId: e.ackId ?? e.key, kind: asks ? 'decision' : 'answer', messages: ex.messages, text: e.text, at: e.at,
        asked: ex.messages[0]?.at ?? e.at, entry: e, exchange: ex,
        ack: !asks && e.ackId && !x.closed ? { id: e.ackId, at: e.at } : null,
        ...(ex.answer?.handedTo?.length ? { handedTo: ex.answer.handedTo } : {}),
        ...(earlierSummaryOf(e, skip) ? { earlierSummary: earlierSummaryOf(e, skip) } : {}),
      };
      if (asks && !decision) decision = box; else open.push(box);
      continue;
    }
    if (e.kind === 'opener') {
      drawn.add('opener');
      open.push({ key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: e.text, at: e.at, entry: e, ...(e.exchange ? { exchange: e.exchange } : {}), ack: x.closed ? null : { id: 'opener', at: e.at } });
      continue;
    }
    // The node's own news, no question of his: an update with its own Acknowledge; on a decision card, the question.
    if (x.decision && !decision) {
      decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: e.text, at: e.at, ack: null, entry: e };
      continue;
    }
    open.push({
      key: 'description', ackId: 'description', kind: 'update', messages: [], text: e.text, at: e.at, entry: e,
      ack: x.closed ? null : { id: 'description', at: e.at },
      ...(earlierSummaryOf(e, skip) ? { earlierSummary: earlierSummaryOf(e, skip) } : {}),
    });
  }
  for (const w of x.waiting) {
    const k = keyOf(w);
    if (drawn.has(k)) continue;
    drawn.add(k);
    const box = plainBox(w, false);
    // Holding words with words for him he has not read: counted as seen once the box was on his screen.
    if (box.kind === 'holding' && !x.closed && unreadReplyOf(w) && w.answer) box.seen = { id: lastId(w) ?? k, at: w.answer.at, text: w.answer.text };
    open.push(box);
  }
  if (x.decision && !decision) {
    const d = x.decisionText;
    decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], at: d?.at ?? '', ack: null, ...(d?.text.trim() ? { text: d.text.trim() } : {}) };
  }
  const earlier: CardBox<M>[] = [];
  for (const ex of x.exchanges) {
    if (drawn.has(keyOf(ex))) continue;
    if (!ex.opener && !ex.messages.length) continue;
    earlier.push(plainBox(ex, ex.messages.some((m) => x.shared.has(m.id))));
  }
  if (x.readUpdate?.text.trim() && !x.decision) earlier.push({ key: 'description', ackId: 'description', kind: 'update', messages: [], text: x.readUpdate.text.trim(), at: x.readUpdate.at, ack: null });
  return { decision, open: byTime(open), earlier: byTime(earlier) };
}

/** The box whose answer slot the words being written belong in (threads_card_stream): the one of his message they answer, if drawn. Pure. */
export function liveBoxOf<M extends ViewMessage>(open: readonly CardBox<M>[], answers: string | null | undefined): CardBox<M> | null {
  if (!answers) return null;
  return open.find((b) => (b.kind === 'waiting' || b.kind === 'holding') && b.messages.some((m) => m.id === answers)) ?? null;
}

/** The model's input from the card's own view: every exchange, the entries, the waiting, and the read update. */
export function boxesOfCard<M extends ViewMessage>(t: ViewThread<M> & Described & { closed?: unknown }, card: CardView<M>, shared: ReadonlySet<string>, decision: boolean, now: number): CardBoxes<M> {
  const exchanges = exchangesOf({ ...t, messages: cardMessages(t, now) });
  // A description he read that no exchange answered: the node's update, behind Earlier.
  const stored = splitEarlier(descriptionOf(t)?.trim() ?? '').head;
  const at = summaryAt(t);
  // On a decision card its question: the stored description, else the card's own words.
  const desc = stored ? { text: stored, ...(at ? { at } : {}) } : card.summary.whole ? { text: card.summary.text, ...(card.summary.at ? { at: card.summary.at } : {}) } : null;
  const hosted = !!stored && exchanges.some((x) => !!x.answer && answerIsDescription(x.answer.text, stored, t.replyIs === 'reply'));
  const readUpdate = stored && at && !hosted && !summaryUnread(t) ? { text: stored, at } : null;
  return cardBoxesOf({ exchanges, entries: card.entries ?? [], waiting: card.waiting, shared, decision, decisionText: desc, readUpdate, closed: !!t.closed });
}
