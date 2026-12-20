/**
 * Where a thread card's reply words wait until sent: ONE key per card (2026-12-20, the task owner: the
 * one field is the card's, never a box's), whatever the card holds (boxes, a decision of any kind), so
 * his words never split over two keys when a newer box comes or the decision changes kind.
 *
 * Earlier versions kept a box's own field per box (boxDraftKey) and a decision's own field under a key of
 * its own (decisionDraftKey, still the decision's field's with threads_box_input off). Words he left there are not lost: the card's field gathers them into its
 * key once, before its composer first reads it, when its own key holds none (gatherCardDraft).
 */
import { clearDraft, draftKey, readDraft, shownDraft, writeDraft } from '@/utils/drafts';

/** The card's one reply field (thread-card-field.tsx CardField, thread-card-answer.tsx FollowUp). */
export const cardDraftKey = (threadId: string): string => draftKey('thread-follow', threadId);

/** What the card's field's words were begun for (card-field-target.ts FieldLock), beside its draft. */
export const cardTargetKey = (threadId: string): string => draftKey('thread-follow', threadId, 'to');

/** A box's own field of an earlier version: the thread and the box's stable key (read only to gather it). */
export const boxDraftKey = (threadId: string, key: string): string => draftKey('thread-follow', threadId, 'box', key);

/** A decision's own field where the card draws no field of its own (threads_box_input off), and of an earlier version (gathered). */
export const decisionDraftKey = (threadId: string): string => draftKey('thread-follow', threadId, 'decision');

/** A chat thread card's Reply field (sessions/chat-card-reply.tsx): the thread, and the reply row the card is of. */
export const chatCardDraftKey = (threadId: string, rowAt: string): string => draftKey('thread-follow', threadId, 'chat', rowAt);

/**
 * Words left under an earlier version's keys of this card (the decision's, then each box's in `boxKeys`
 * order), moved into the card's key when that one holds none: the first that holds words, written there
 * through the draft door and gone from where it was, so they show once. The others stay where they are
 * (never two drafts joined into one text he did not write). Words of a send still on its way are no
 * draft (shownDraft). Idempotent.
 */
export function gatherCardDraft(threadId: string, boxKeys: readonly string[]): void {
  const into = cardDraftKey(threadId);
  if (readDraft(into)) return;
  for (const from of [decisionDraftKey(threadId), ...boxKeys.map((k) => boxDraftKey(threadId, k))]) {
    const words = shownDraft(from);
    if (!words) continue;
    writeDraft(into, words);
    clearDraft(from);
    return;
  }
}
