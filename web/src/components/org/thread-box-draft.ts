/**
 * Where a thread card's reply words wait until sent: ONE key per card (2026-12-20, the task owner: the
 * one field is the card's, never a box's), whatever the card holds (boxes, a decision of any kind), so
 * his words never split over two keys when a newer box comes or the decision changes kind.
 *
 * Earlier versions kept a box's own field per box (boxDraftKey) and a decision's own field under a key of
 * its own (decisionDraftKey, still the decision's field's with threads_box_input off). Words he left there are not lost: the card's field gathers them into its
 * key once, before its composer first reads it, when its own key holds none (gatherCardDraft).
 */
import { clearDraft, draftHolds, draftKey, draftKeysWith, readDraft, readDraftJson, shownDraft, writeDraft, writeDraftJson } from '@/utils/drafts';
import { begunOn } from './words-begun';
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

/** Whether his words, not sent yet, wait in the card: in its reply field (or its decision's own), or in the Reply of one of its boxes (`boxKeys`, and what he wrote on a message of it elsewhere: messageOf). */
export const typedInCard = (t: DraftCard, boxKeys: readonly string[] = []): boolean =>
  !!shownDraft(cardDraftKey(t.id)) || !!shownDraft(decisionDraftKey(t.id)) || boxKeys.some((k) => draftHolds(boxReplyDraftKey(t.id, k)))
  || wroteAll().some((d) => d.thread !== t.id && (messageOf(t, d) || broughtTo(t, d.key)) && draftHolds(d.key));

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

/** A draft of a card's field or Reply: the thread he wrote it on, and the message (or the card's own words) it is a Reply to. */
interface Wrote { key: string; thread: string; to?: string }
/** The records kept beside a Reply's draft: what it was begun for, what he had before him. */
const BESIDE: ReadonlySet<string> = new Set(['for', 'seen']);
/** The message a box's key starts with. */
const messageIn = (key: string | undefined): string | undefined => key?.split(':')[0];
const parsed = new WeakMap<readonly string[], Wrote[]>();
/** Every draft of a thread's: its field's, a decision's own, and each Reply's. The records kept beside one, and a chat card's own, are none. */
function wroteAll(): Wrote[] {
  const keys = draftKeysWith(FOLLOW);
  if (!parsed.has(keys)) parsed.set(keys, keys.flatMap((key) => {
    const [thread = '', place, to, ...more] = key.slice(FOLLOW.length).split(':');
    // A box of one older reply is named by its message and that reply's time, colons and all (request-unread-in-view.ts).
    const beside = BESIDE.has(more.at(-1) ?? '') || (place !== 'reply' && !!to);
    return beside || (place && place !== 'decision' && !(place === 'reply' && to)) ? [] : [{ key, thread, ...(to ? { to } : {}) }];
  }));
  return parsed.get(keys)!;
}

/**
 * THE ONE RULE of where words he has not sent are drawn (2026-12-25): they belong to what he was writing on, and
 * stay under the key they were begun with; the card that holds it now draws them. So a merge moves no words, his
 * Undo of it gives none back, and a window with his caret in them loses none. This is the message of `t` the
 * draft belongs to, or null when none is: the message he replied to, wherever it is now; for words on a whole
 * thread the AI merged into this one (`was`), the message he had before him as he began, else that thread's
 * newest. With none of his there (a thread its agent opened), or the one he began on gone to another thread, no
 * other message stands in for it: they are drawn at the card's end (endsIn). Pure but for what he had before
 * him (words-begun.ts), kept beside the draft.
 */
function messageOf(t: DraftCard, d: Wrote): string | null {
  const here = (id: string | undefined) => (id && t.messages.some((m) => m.id === id) ? id : null);
  if (here(d.to)) return d.to!;
  if (d.thread === t.id || !t.was?.includes(d.thread)) return null;
  const began = messageIn(begunOn(d.key)) ?? d.to;
  // `opener`, `description`: the agent's own post there, which is no message.
  return began && /^tm-/.test(began) ? here(began) : t.messages.filter((m) => m.mergedFrom === d.thread).at(-1)?.id ?? null;
}
type DraftCard = Pick<OrgThread, 'id' | 'messages' | 'was'>;
type DraftBox = { key: string; messages: ReadonlyArray<{ id: string }> };

/** The message of `t` the words under `key` go to, and its box among `run`; none when they are not there. */
export function draftIn<B extends DraftBox>(t: DraftCard, run: readonly B[], key: string): { m: string; box: B } | null {
  const d = wroteAll().find((x) => x.key === key), m = d ? messageOf(t, d) : null;
  const box = m ? run.find((b) => b.messages.some((x) => x.id === m)) : undefined;
  return m && box ? { m, box } : null;
}

/** The drafts the Reply under `run` (a box, or the boxes of one Request) draws, his own key's first: each holds words or a picture. */
export function repliesIn(t: DraftCard, run: readonly DraftBox[]): string[] {
  const own = run.map((b) => boxReplyDraftKey(t.id, b.key)).reverse();
  return [...own, ...wroteAll().map((d) => d.key).filter((k) => !own.includes(k) && k !== cardDraftKey(t.id) && draftIn(t, run, k))].filter(draftHolds);
}

/** Whether the words under `key` were begun on a thread the AI merged into `t`. */
export const broughtTo = (t: DraftCard, key: string): boolean => !!t.was?.includes(key.slice(FOLLOW.length).split(':')[0]!);

/** The drafts of threads merged into `t` that no box of it draws (`boxes`: all it has): the card's end draws them, so none is kept and never seen. */
export const endsIn = (t: DraftCard, boxes: readonly DraftBox[]): string[] =>
  wroteAll().filter((d) => d.thread !== t.id && broughtTo(t, d.key) && !draftIn(t, boxes, d.key) && draftHolds(d.key)).map((d) => d.key);
