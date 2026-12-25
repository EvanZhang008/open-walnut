/**
 * Where a thread card's reply words wait until sent: ONE key per card (2026-12-20, the task owner: the
 * one field is the card's, never a box's), whatever the card holds (boxes, a decision of any kind), so
 * his words never split over two keys when a newer box comes or the decision changes kind.
 *
 * Earlier versions kept a box's own field per box (boxDraftKey) and a decision's own field under a key of
 * its own (decisionDraftKey, still the decision's field's with threads_box_input off). Words he left there are not lost: the card's field gathers them into its
 * key once, before its composer first reads it, when its own key holds none (gatherCardDraft).
 */
import { clearDraft, draftKey, readDraft, readDraftJson, shownDraft, writeDraft, writeDraftJson } from '@/utils/drafts';
import { lockOf, parsedLock, sameLock, type OpenDecision } from './card-field-target';
import type { CardBoxes } from './thread-card-boxes-model';
import type { OrgThread } from '@/api/org-threads';

/** The card's one reply field (thread-card-field.tsx CardField, thread-card-answer.tsx FollowUp). */
export const cardDraftKey = (threadId: string): string => draftKey('thread-follow', threadId);

/** What the card's field's words were begun for (card-field-target.ts FieldLock), beside its draft. */
export const cardTargetKey = (threadId: string): string => draftKey('thread-follow', threadId, 'to');

/**
 * The decision field whose words (begun in the Inbox) last moved into the card's (its draft key): they
 * move once per decision, never again after he empties the card's field (review r3 finding 4).
 */
export const cardMovedKey = (threadId: string): string => draftKey('thread-follow', threadId, 'moved');

/** Where a box's own reply waits until sent: never the key of an older version's box field, which the card's field gathers. */
export const boxReplyDraftKey = (threadId: string, key: string): string => draftKey('thread-follow', threadId, 'reply', key);

/** Whether his words, not sent yet, wait in the card: in its reply field (or its decision's own), or in the Reply of one of its boxes (`boxKeys`). */
export const typedInCard = (threadId: string, boxKeys: readonly string[] = []): boolean =>
  !!shownDraft(cardDraftKey(threadId)) || !!shownDraft(decisionDraftKey(threadId)) || boxKeys.some((k) => !!shownDraft(boxReplyDraftKey(threadId, k)).trim());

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
 *
 * With them goes what they were begun for (cardTargetKey; review r3 finding 3): a box's words were a
 * follow-up of that box, never the decision's answer, so a reply; the decision's key's were the answer
 * to `decision`, the decision the card's thread records (card-field-target.ts decisionOf).
 */
export function gatherCardDraft(threadId: string, boxKeys: readonly string[], decision: OpenDecision): void {
  const into = cardDraftKey(threadId);
  if (readDraft(into)) return;
  const fromDecision = decisionDraftKey(threadId);
  for (const from of [fromDecision, ...boxKeys.map((k) => boxDraftKey(threadId, k))]) {
    const words = shownDraft(from);
    if (!words) continue;
    writeDraftJson(cardTargetKey(threadId), lockOf(from === fromDecision ? decision : null));
    writeDraft(into, words);
    clearDraft(from);
    return;
  }
}

/**
 * The way back of what the card's field took from a decision's own field `into` (gatherCardDraft, and
 * thread-card-field.tsx for an ask's, a letter's or a Board choice's), where the decision is drawn with no
 * card around it: the words he began for it show here again. Not while the card's field is on the screen
 * too, nor words he began for something else. The card may take them again (cardMovedKey).
 */
export function wordsBackFrom(threadId: string, decision: OpenDecision, into: string): void {
  const from = cardDraftKey(threadId), words = shownDraft(from);
  if (!words.trim() || shownDraft(into).trim() || document.querySelector(`[data-draft-key="${CSS.escape(from)}"]`)) return;
  if (!sameLock(parsedLock(readDraftJson<unknown>(cardTargetKey(threadId))), lockOf(decision))) return;
  writeDraft(into, words);
  for (const key of [from, cardTargetKey(threadId), cardMovedKey(threadId)]) clearDraft(key);
}

/** The keys of every box a card holds, its decision's among them: where a Reply of it may keep his words (typedInCard). Pure. */
export const boxKeysOf = (boxes: Pick<CardBoxes, 'decision' | 'open' | 'earlier'> | null): readonly string[] =>
  (boxes ? [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier].map((b) => b.key) : []);

const FOLLOW = draftKey('thread-follow', '');

/** Whether a field of `key` is on the screen for him to type in: one of a card the merge took is off (stay-label.tsx replyOff), but not while he is in it. */
const takesKeys = (key: string): boolean => Array.from(document.querySelectorAll(`[data-draft-key="${CSS.escape(key)}"]`))
  .some((f) => f === document.activeElement || !f.closest('[data-ack-gone]'));

/**
 * His unsent words on a card the AI merged into another follow to that card, where he sees them and can send
 * them: a Reply under one of his messages to the Reply of that message there, one under the old card's own
 * words to the newest message there, the card's field to the card's field, after any words he has there
 * already. What they were begun for goes along, but never a decision of the other card's: alone they are a
 * reply. Not while the field he types them in is still on the screen and takes keys: sent from there they
 * reach the kept thread too.
 */
export function wordsFollowMerge(threads: readonly Pick<OrgThread, 'id' | 'mergedInto' | 'messages'>[]): void {
  const into = new Map(threads.flatMap((t) => (t.mergedInto ? [[t.id, t.mergedInto.id] as const] : [])));
  for (const from of Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '')) {
    if (!from.startsWith(FOLLOW)) continue;
    const [id, place, box = '', begun] = from.slice(FOLLOW.length).split(':');
    const kept = into.get(id!);
    if (!kept || begun || (place && place !== 'reply' && place !== 'decision') || !shownDraft(from).trim() || takesKeys(from)) continue;
    const at = /^(opener|description)$/.test(box) ? threads.find((t) => t.id === kept)?.messages.at(-1)?.id : box;
    const to = place === 'reply' && at ? boxReplyDraftKey(kept, at) : cardDraftKey(kept);
    const had = shownDraft(to).trim(), was = readDraftJson<unknown>(`${from}:for`);
    if (!had) writeDraftJson(place === 'reply' ? `${to}:for` : cardTargetKey(kept), place === 'reply' ? was : lockOf(null));
    writeDraft(to, had ? `${had}\n\n${shownDraft(from)}` : shownDraft(from));
    for (const k of [from, `${from}:for`, ...(place ? [] : [cardTargetKey(id!), cardMovedKey(id!)])]) clearDraft(k);
  }
}
