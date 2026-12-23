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
import { decisionReply } from './thread-answer-facts.js';
import { mayAnswerDecision } from './thread-decision-words.js';
import { decidedSince } from './thread-held-ask.js';
import { threadAskText } from './thread-view.js';

export type DecisionPointer = NonNullable<StatusReport['decision_owner']>;
/** A resolved pointer's ask; `card`: the card it is, which the stored pointer keeps, with `choices`, its options then. */
export type PointedAsk = RelativeAsk & { card?: string; choices?: string[] };

const cardWords = (t: OrgThread): string => threadAskText(t)?.trim() || t.title;
const cardDecisionIdOf = (t: OrgThread): string | undefined => { const id = shownAskId(t); return isDecisionId(id) ? id : undefined; };

/** The card asks him: now, or set aside for his question and not decided since. A pointer may be bound to it. */
export const cardStillAsks = (card: OrgThread): boolean => asksHim(card) || (!card.closed && !card.movedTo && !!card.askAfterAnswer && !decidedSince(card));

/** The cards of `owner` that wait on him (never one of its threads he does not see). */
export function openCardsOf(owner: Task, rows: readonly OrgThread[]): OrgThread[] {
  return askThreadsServed(owner, rows).filter(cardStillAsks);
}

/** The card whose question is `hint` in other words, and the open cards that name `asker`. */
export function cardsFor(cards: readonly OrgThread[], asker: string, hint: string | undefined): { words?: OrgThread; naming: OrgThread[] } {
  return {
    words: hint ? cards.find((c) => oneDecision({ ask: cardWords(c) }, { ask: hint })) : undefined,
    naming: cards.filter((c) => c.tasks?.includes(asker)),
  };
}

/** The labels of the choices the card asks with now, set aside ones too. */
const choicesOf = (card: OrgThread): string[] => {
  const options = card.options ?? (card.askAfterAnswer?.patch.options as Array<{ label: string }> | undefined);
  return options?.map((o) => o.label) ?? [];
};

/** A card as the fold reads a shown ask. */
export function cardAsk(owner: Task, card: OrgThread): PointedAsk {
  const id = cardDecisionIdOf(card);
  const choices = choicesOf(card);
  return { id: owner.id, title: owner.title, ask: cardWords(card), card: card.id, ...(id ? { decision: { id, key: id } } : {}), ...(choices.length ? { choices } : {}) };
}

/** The pointer stored for a resolved ask; `at`: when it was set, so his words since then are its answer. */
export function pointerTo(owner: PointedAsk, at: string = new Date().toISOString()): DecisionPointer {
  return {
    taskId: owner.id, ...(owner.decision?.id ? { decisionId: owner.decision.id } : {}), askKey: askKey(owner.ask),
    ...(owner.card ? { thread: owner.card, at, ...(owner.choices ? { choices: owner.choices } : {}) } : {}),
  };
}

/** Whether the card asks the very decision the pointer was set on: by id when both have one, else by the words. */
function sameAsPointed(card: OrgThread, ref: DecisionPointer): boolean {
  const id = cardDecisionIdOf(card);
  return ref.decisionId && id ? id.toLowerCase() === ref.decisionId.toLowerCase() : askKey(cardWords(card)) === ref.askKey;
}

/**
 * His words on the card since the pointer was set that answer the pointed decision, oldest first:
 * never ones that name another decision the card asked, never a question back or a "later". A
 * pointer with no decision id cannot be named by one, so a decision id counts only while the card
 * still asks the pointed words.
 */
export function hisAnswersSince(card: OrgThread, ref: DecisionPointer): string[] {
  const options = [...(ref.choices ?? []), ...choicesOf(card)].map((label) => ({ label }));
  const same = sameAsPointed(card, ref);
  const names = (id: string | undefined): boolean => !id
    || (ref.decisionId ? id.toLowerCase() === ref.decisionId.toLowerCase() : same || !isDecisionId(id));
  return card.messages
    .filter((m) => decisionReply(m) && (!ref.at || m.at >= ref.at) && names(m.answers?.ask_id) && mayAnswerDecision(m.text, options))
    .map((m) => m.text.replace(/\s+/g, ' ').trim());
}

/**
 * Where a pointer to a card stands: the card still asks that decision (also while he asked a
 * question back and it is set aside for it); else answered, when he answered it there since the
 * pointer was set (hisAnswersSince), whatever it asks now or whether it was closed; else nothing,
 * and the writer's own ask comes back.
 */
export function cardPointed(owner: Task, rows: readonly OrgThread[], ref: DecisionPointer): PointedAsk | undefined {
  const card = askThreadsServed(owner, rows).find((t) => t.id === ref.thread);
  if (!card) return undefined;
  const now = cardAsk(owner, card);
  const live = owner.phase !== 'COMPLETE' && owner.status !== 'done' && !card.closed && !card.movedTo;
  if (live && sameAsPointed(card, ref) && asksHim(card)) return now;
  const answers = hisAnswersSince(card, ref);
  if (live && !!card.askAfterAnswer && !answers.length) return now;
  if (!answers.length) return undefined;
  // The decision the pointer was set on, never the card's next one.
  const { decision: _next, ...rest } = now;
  return { ...rest, ...(ref.decisionId ? { decision: { id: ref.decisionId, key: ref.decisionId } } : {}), answered: true };
}
