/**
 * The card's own Acknowledge (OrgThreads.tsx ThreadCard), decided here so the card and the guard of
 * the results group (tests/web/results-ack-guard.test.ts) read one rule: what its press sends, and
 * whether the card draws it. A card in the results group (Done, "For your information") always offers
 * an Acknowledge, a box's or this one (2026-12-08, the user, paraphrased): `ackOffer` says which. Pure.
 */
import { isInterim, type CardEntry, type CardView, type ViewMessage } from '@open-walnut/thread-view';
import type { OrgThreadPatch } from '@/api/org-threads';
import { owesHim } from '../../../../src/core/org/thread-answer-ack';
import { showsAcknowledge } from './thread-card-actions';
import { hasBoxAck, type CardBoxes } from './thread-card-boxes-model';

/** An entry as the card's Acknowledge sends it: its key and the words' time. */
export const ackSeenOfEntry = (e: Pick<CardEntry, 'ackId' | 'kind' | 'at'>): { id: string; at: string } => ({ id: e.ackId ?? e.kind, at: e.at });

/** What the card is besides its words: each takes the card's own Acknowledge away (an ask row answers it, or the AI places it). */
export interface CardAckGates {
  /** threads_reply_is_card in force as the server reads it. */
  replyCard: boolean;
  /** Its decision is asked in a task; it holds the task's own ask; he acknowledged it already. */
  asked: boolean; held: boolean; known: boolean;
  /** It waits on his decision in its ask row; it holds a Board choice; it answers a decision letter. */
  needs: boolean; choice: boolean; letter: boolean;
}

/** The entries and the holding rows the card draws (none on a card whose body is its ask or his acknowledgement). */
export function cardDrawn<M extends ViewMessage>(card: CardView<M>, g: Pick<CardAckGates, 'replyCard' | 'asked' | 'held' | 'known'>): { entries: CardEntry<M>[]; holding: CardView<M>['waiting'] } {
  const own = g.replyCard && !g.asked && !g.held && !g.known;
  return { entries: own ? card.entries ?? [] : [], holding: own ? card.waiting.filter(isInterim) : [] };
}

/**
 * What the card's Acknowledge sends: with a question on holding words, the answers drawn (an entry of
 * his message among them), so the card stays; with a question of his that has no answer yet (the card
 * owes him one, owesHim), every entry drawn, so the card stays as the server keeps it (never drawn
 * closed and back); else every entry when there are several, or the close. Null: nothing to send.
 */
export function cardAckPatch<M extends ViewMessage>(card: CardView<M>, g: Pick<CardAckGates, 'replyCard' | 'asked' | 'held' | 'known'>): OrgThreadPatch | null {
  const { entries, holding } = cardDrawn(card, g);
  const owes = g.replyCard && !g.asked && !g.held && !g.known && owesHim(card);
  if (holding.length) return entries.some((e) => e.ackId) ? { ack_answers: entries.map(ackSeenOfEntry) } : null;
  if (owes) return entries.length ? { ack_answers: entries.map(ackSeenOfEntry) } : null;
  return entries.length > 1 ? { ack_answers: entries.map(ackSeenOfEntry) } : { close: 'acked' };
}

/** The card draws its own Acknowledge (the actions row): its result is in, nothing else answers it, and its press sends something. */
export function cardAckDrawn(t: { closed?: unknown; state: string }, g: CardAckGates, patch: OrgThreadPatch | null): boolean {
  return !g.needs && !g.choice && !t.closed && !g.letter && !g.known && showsAcknowledge(t) && !!patch;
}

/**
 * Where a card offers his Acknowledge: a box's (`box`), the card's own (`card`: without boxes always
 * where it draws one, with boxes only while no box carries one, cardAckKept), or none. Pure.
 */
export function ackOffer<M extends ViewMessage>(t: { closed?: unknown; state: string }, card: CardView<M>, boxes: CardBoxes<M> | null, g: CardAckGates): 'box' | 'card' | null {
  if (boxes && hasBoxAck(boxes)) return 'box';
  return cardAckDrawn(t, g, cardAckPatch(card, g)) ? 'card' : null;
}
