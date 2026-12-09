/**
 * His choice on a decision reads the decision's own box, never the card's other boxes (experiment
 * threads_choice_reads_box; the user's standing rule, paraphrased: every box is read by his own
 * Acknowledge of it, and acknowledging one box never acknowledges the others). Before, his choice was
 * a message of his that read everything before it (thread-view.ts readsWhatCameBefore): a card with
 * an opening post, earlier answers and an update he had not read lost every one of those boxes the
 * moment the greyed stay ended.
 *
 * The ONE rule for "an act of his on one box reads that box only" is reads-nothing.ts readsOneBox:
 * a Follow up typed in one box (thread-box-follow-up.ts) is its first member, his choice the second.
 * Each reads its box when it is filed, through that box's own Acknowledge rule (thread-answer-ack.ts
 * ackAnswersOn), and is no receipt for anything else afterwards. This module says which box a
 * decision is drawn from, the same pick the web's card draws it by (web/src/components/org/
 * thread-card-boxes-model.ts cardBoxesOf and boxesOfCard ask decisionEntryOf, decisionWordsOf and
 * askedAfterSummary here), and reads it. Pure: the web bundles it.
 */
import { ackAnswersOn, type AckSeen } from './thread-answer-ack.js';
import { cardView, summaryAt, type CardEntry, type CardView, type ViewMessage, type ViewThread } from './thread-view.js';
import { descriptionOf, flat, splitEarlier, type Described } from './thread-reply-view.js';

/**
 * The thread asked his decision after its summary was written (`needsAt` after `replyAt`): the
 * summary is the update it was while the card was in To review, never the decision's words, so the
 * decision is a box of its own drawn from none of the card's entries. Pure.
 */
export function askedAfterSummary(t: { needsAt?: string; replyAt?: string }): boolean {
  const asked = t.needsAt ? Date.parse(t.needsAt) : NaN;
  const wrote = t.replyAt ? Date.parse(t.replyAt) : NaN;
  return Number.isFinite(asked) && Number.isFinite(wrote) && wrote < asked;
}

/** The decision's own words when no unread entry holds them: the stored description, else the card's whole summary, and when written. Pure. */
export function decisionWordsOf<M extends ViewMessage>(t: ViewThread<M> & Described, card: Pick<CardView<M>, 'summary'>): { text: string; at?: string } | null {
  const stored = splitEarlier(descriptionOf(t)?.trim() ?? '').head;
  const at = summaryAt(t);
  if (stored) return { text: stored, ...(at ? { at } : {}) };
  return card.summary.whole ? { text: card.summary.text, ...(card.summary.at ? { at: card.summary.at } : {}) } : null;
}

/**
 * The unread entry of a card waiting on his decision that its decision box is drawn from, oldest
 * first: an exchange whose answer is the description (or the decision's words), a first post that is
 * the description, or the node's own news; none when no entry is it. Pure.
 */
export function decisionEntryOf<M extends ViewMessage>(entries: readonly CardEntry<M>[], words: string | undefined): CardEntry<M> | null {
  const skip = words?.trim();
  for (const e of entries) {
    if (e.kind === 'exchange' && e.exchange) {
      if (e.described || (!!skip && flat(e.text) === flat(skip))) return e;
      continue;
    }
    if (e.kind === 'opener') {
      if (e.described) return e;
      continue;
    }
    return e;
  }
  return null;
}

/**
 * What the decision box of `t`, a thread waiting on his decision, reads as its Acknowledge would: the
 * entry it is drawn from, by its ack id and the time the card draws it; null when it is drawn from
 * nothing he has to read (asked after its summary, or no entry is it). Pure.
 */
export function decisionBoxSeen<M extends ViewMessage>(t: ViewThread<M> & Described & { needsAt?: string }, shared: ReadonlySet<string>): AckSeen | null {
  if (askedAfterSummary(t)) return null;
  const card = cardView(t, shared, { reply: true });
  const e = decisionEntryOf(card.entries ?? [], decisionWordsOf(t, card)?.text);
  if (!e) return null;
  if (e.kind === 'exchange') return e.ackId ? { id: e.ackId, at: e.at } : null;
  return { id: e.kind, at: e.at };
}

/**
 * `t` with the decision's own box read (`seen`, decisionBoxSeen of the thread as his card drew it):
 * exactly that box, through its Acknowledge rule; refused (filed anew since, read already), nothing.
 * Every other box stays as it was. Pure.
 */
export function choiceReadOn<M extends ViewMessage, T extends ViewThread<M> & { id?: string }>(t: T, seen: AckSeen | null, at: string, shared: ReadonlySet<string>): T {
  if (!seen) return t;
  const read = ackAnswersOn(t, [seen], at, shared);
  return read.ok ? { ...t, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) } : t;
}
