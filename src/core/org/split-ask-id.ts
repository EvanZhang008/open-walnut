/**
 * A card whose decision id is not the id of the question that waits on it. Until a card moved away and back kept its id
 * (thread-popup-rules.ts cameBack), the move gave the card a new one while the message that asks kept the old one: the two
 * then named two decisions. Read on the card as the store holds it, whatever build wrote it (thread-one-shape.ts Raw), for
 * the step that gives cards their ids (thread-ask-ids.ts). By the records alone: the card's state and marks, and the ids
 * and acts of its messages. Pure.
 *
 * - `{ message }`: one id waits on the card, and the card names another: the card takes the message's, the one his pick names.
 * - `'several'`: questions of more than one id wait, none under the card's: counted, never chosen between.
 * - null: nothing to do (no id on the card, no live card in needs, or the card names a question that waits on it).
 */
import { storedReplies, type Raw } from './thread-one-shape.js';

export type SplitAskId = { message: string } | 'several' | null;

export function splitAskId(t: Raw): SplitAskId {
  const card = typeof t.askId === 'string' && t.askId ? t.askId : undefined;
  if (!card || t.state !== 'needs' || t.closed || t.movedTo || t.mergedInto) return null;
  const waiting = [...new Set(storedReplies(t).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.askId).filter((id): id is string => typeof id === 'string' && !!id))];
  if (!waiting.length || waiting.includes(card)) return null;
  return waiting.length === 1 ? { message: waiting[0]! } : 'several';
}
