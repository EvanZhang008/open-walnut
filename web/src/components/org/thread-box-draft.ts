/**
 * Where a thread card's Follow up words wait until sent (threads_box_input): the card's one field
 * keeps them per thread; a box's own field per thread and box (its stable key: data-entry), so words
 * typed in one box never show in another. Words he typed in the card's one field before the switch
 * came on are not lost: they move into the card's newest live box (carryCardDraft), once, when that
 * box's field is first drawn and holds nothing of its own (else they stay where they are). A card
 * waiting on his decision keeps the decision's own field's words under a key of its own
 * (decisionDraftKey; 2026-12-08 review, C3: they went into the newest follow-up box, where a send is
 * never his answer); the card's one field's words from before go into the decision's field, once.
 * And back: a box's field that goes while its card stays hands its words to the card's key
 * (moveBoxDraftToCard), so they reach the field that remains (2026-12-18 review, finding 4).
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

/**
 * Box `key`'s words, moved into the card's one field's key when that one holds none: the way back of
 * carryCardDraft. Run once a box's field went while its card stays drawn (the thread's report flipped:
 * that box is now a part, behind Earlier, or folded), so his words reach the field that remains: the
 * card's own (it reads them when it is drawn), or the newest box's (it takes the card's words while it
 * is drawn: thread-card-boxes.tsx BoxField). Never while he still has them: a send on its way is no
 * draft (shownDraft). Idempotent.
 */
export function moveBoxDraftToCard(threadId: string, key: string): void {
  const from = boxDraftKey(threadId, key);
  // Drawn again (a remount: the card turned compact, the box drawn by another row): its words stay in it,
  // never handed to the newest box (2026-12-18 review r2, finding 4: words typed in an older box jumped).
  if ((drawnFields.get(from) ?? 0) > 0) return;
  const words = shownDraft(from);
  if (!words) return;
  const into = cardDraftKey(threadId);
  // The card's field holds words of its own: his stay in the box's key, shown again where that box's field comes back.
  if (readDraft(into)) return;
  writeDraft(into, words);
  clearDraft(from);
}

/** How many fields of each box are drawn now, by the box's draft key (boxFieldDrawn). */
const drawnFields = new Map<string, number>();

/**
 * A field of box `key` is drawn (thread-card-boxes.tsx BoxField, from its layout effect, so a field
 * drawn again in the same commit counts before the one it replaces hands its words on); the returned
 * undo is its going. moveBoxDraftToCard moves a box's words only once no field of it is drawn.
 */
export function boxFieldDrawn(threadId: string, key: string): () => void {
  const at = boxDraftKey(threadId, key);
  drawnFields.set(at, (drawnFields.get(at) ?? 0) + 1);
  return () => {
    const n = (drawnFields.get(at) ?? 1) - 1;
    if (n > 0) drawnFields.set(at, n); else drawnFields.delete(at);
  };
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
