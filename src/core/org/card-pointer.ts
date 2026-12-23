/**
 * A decision pointer that names a card: `same_as: th-...`, or a task id whose card asks the writer's
 * words or names the writer. The card may be on any node's Threads (an Org node's too, which
 * thread-held-decision.ts never reads). The pointer keeps the card's id, so whether it still asks,
 * whether he answered, and what the writer is told are all read from that one card. Pure.
 */
import { isDecisionId, oneDecision } from '../ask-decision.js';
import { askKey, type RelativeAsk } from '../same-ask.js';
import type { StatusReport } from '../user-status.js';
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import { asksHim } from './ask-alike.js';
import { shownAskId } from './ask-id-words.js';
import { askThreadsServed } from './ask-threads.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { threadAskText } from './thread-view.js';

export type DecisionPointer = NonNullable<StatusReport['decision_owner']>;
/** A resolved pointer's ask; `card`: the card it is, which the stored pointer keeps. */
export type PointedAsk = RelativeAsk & { card?: string };

const cardWords = (t: OrgThread): string => threadAskText(t)?.trim() || t.title;
const cardDecisionIdOf = (t: OrgThread): string | undefined => { const id = shownAskId(t); return isDecisionId(id) ? id : undefined; };

/** The cards of `owner` that wait on him now (never one of its threads he does not see). */
export function openCardsOf(owner: Task, rows: readonly OrgThread[]): OrgThread[] {
  return askThreadsServed(owner, rows).filter(asksHim);
}

/** The card whose question is `hint` in other words, and the open cards that name `asker`. */
export function cardsFor(cards: readonly OrgThread[], asker: string, hint: string | undefined): { words?: OrgThread; naming: OrgThread[] } {
  return {
    words: hint ? cards.find((c) => oneDecision({ ask: cardWords(c) }, { ask: hint })) : undefined,
    naming: cards.filter((c) => c.tasks?.includes(asker)),
  };
}

/** A card as the fold reads a shown ask. */
export function cardAsk(owner: Task, card: OrgThread): PointedAsk {
  const id = cardDecisionIdOf(card);
  return { id: owner.id, title: owner.title, ask: cardWords(card), card: card.id, ...(id ? { decision: { id, key: id } } : {}) };
}

/** The pointer stored for a resolved ask; `at`: when it was set, so his words since then are its answer. */
export function pointerTo(owner: PointedAsk, at: string = new Date().toISOString()): DecisionPointer {
  return {
    taskId: owner.id, ...(owner.decision?.id ? { decisionId: owner.decision.id } : {}), askKey: askKey(owner.ask),
    ...(owner.card ? { thread: owner.card, at } : {}),
  };
}

/** His own words on the card since `since`, oldest first. */
export function hisWordsSince(card: OrgThread, since: string | undefined): string[] {
  return card.messages.filter((m) => hisOwnMessage(m) && (!since || m.at >= since)).map((m) => m.text.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * Where a pointer to a card stands: the card still asks that decision (also while he asked a
 * question back and it is set aside for it); else answered, when he wrote on it since the pointer
 * was set, whatever it asks now or whether it was closed; else nothing, and the writer's own ask
 * comes back.
 */
export function cardPointed(owner: Task, rows: readonly OrgThread[], ref: DecisionPointer): PointedAsk | undefined {
  const card = askThreadsServed(owner, rows).find((t) => t.id === ref.thread);
  if (!card) return undefined;
  const now = cardAsk(owner, card);
  const id = cardDecisionIdOf(card);
  const same = ref.decisionId && id ? id.toLowerCase() === ref.decisionId.toLowerCase() : askKey(now.ask) === ref.askKey;
  const live = owner.phase !== 'COMPLETE' && owner.status !== 'done' && !card.closed && !card.movedTo;
  if (live && ((same && asksHim(card)) || !!card.askAfterAnswer)) return now;
  if (!hisWordsSince(card, ref.at).length) return undefined;
  // The decision the pointer was set on, never the card's next one.
  const { decision: _next, ...rest } = now;
  return { ...rest, ...(ref.decisionId ? { decision: { id: ref.decisionId, key: ref.decisionId } } : {}), answered: true };
}
