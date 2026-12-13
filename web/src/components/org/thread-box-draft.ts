/**
 * Where a thread card's Follow up words wait until sent (threads_box_input): the card's one field
 * keeps them per thread; a box's own field per thread and box (its stable key: data-entry), so words
 * typed in one box never show in another. Words he typed in the card's one field before the switch
 * came on are not lost: they move into the card's newest live box (carryCardDraft), once, when that
 * box's field is first drawn and holds nothing of its own (else they stay where they are). A card
 * waiting on his decision keeps the decision's own field's words under a key of its own
 * (decisionDraftKey; 2026-12-08 review, C3: they went into the newest follow-up box, where a send is
 * never his answer); the card's one field's words from before go into the decision's field, once.
 */
import { clearDraft, draftKey, readDraft, shownDraft, writeDraft } from '@/utils/drafts';

/** The card's one Follow up field (thread-card-answer.tsx FollowUp). */
export const cardDraftKey = (threadId: string): string => draftKey('thread-follow', threadId);

/** One box's field: the thread and the box's stable key. */
export const boxDraftKey = (threadId: string, key: string): string => draftKey('thread-follow', threadId, 'box', key);

/** A chat thread card's Reply field (sessions/chat-card-reply.tsx): the thread, and the reply row the card is of. */
export const chatCardDraftKey = (threadId: string, rowAt: string): string => draftKey('thread-follow', threadId, 'chat', rowAt);

/**
 * The card's one field's words, moved into box `key`'s field when that one holds none: written there
 * through the draft door (writeDraft) and gone from the card's key, so they show once. Run before the
 * box's composer reads its draft (it reads it when it is first drawn). Idempotent.
 */
export function carryCardDraft(threadId: string, key: string): void {
  moveCardDraft(threadId, boxDraftKey(threadId, key));
}

/** The decision's own field on a card waiting on his decision (thread-card-answer.tsx DecisionChoices). */
export const decisionDraftKey = (threadId: string): string => draftKey('thread-follow', threadId, 'decision');

/** The card's one field's words, moved into the decision's own field when that one holds none (as carryCardDraft). Idempotent. */
export function carryCardDraftToDecision(threadId: string): void {
  moveCardDraft(threadId, decisionDraftKey(threadId));
}

function moveCardDraft(threadId: string, into: string): void {
  const from = cardDraftKey(threadId);
  // As the card's field would show them: words of a send still on its way are no draft to carry.
  const words = shownDraft(from);
  if (!words) return;
  // The field holds words of its own: the card's stay where they are, never written over nor dropped.
  if (readDraft(into)) return;
  writeDraft(into, words);
  clearDraft(from);
}
