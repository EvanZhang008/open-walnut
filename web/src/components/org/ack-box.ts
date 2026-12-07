/**
 * The look of a thread card on its way out (experiment threads_close_motion; the user's pick of
 * 2026-12-05, no. 5 of ten): the card's place becomes a solid grey box with still diagonal stripes,
 * nothing of the card showing through, and a short muted label at its top left saying what he did,
 * "Acknowledged · <its title>" ("Acknowledged" alone for one answer or box inside a card, which keeps
 * its title above it). The one place that draws it: leave-motion-run.ts fade() calls ackBox; its look
 * is thread-close-motion.css (.thread-leaving-fill, .thread-leaving-label). Only his own Acknowledge
 * gets the label: a card he snoozed, dropped or answered, or one that left by itself, is the box alone.
 * A box his words from its own field read (threads_box_input) says "Followed up": his words are no
 * Acknowledge, wherever the box leaves (the card above a chat, a list that keeps no greyed cards).
 * The label is for the eye only: a card's copy is aria-hidden (markLeaving), and one answer's box is
 * drawn in the live row a screen reader may be reading, so the label hides itself too (2026-12-05 review).
 */
import { entryLeftByHimAt, leftByHimAt } from './leave-motion-parts';

/** The box drawn over a leaving card (its grey keyframes fade it in: close-motion.ts closeFrames). */
export const ACK_BOX_CLASS = 'thread-leaving-fill';
/** Its label, one line, cut with an ellipsis. */
export const ACK_LABEL_CLASS = 'thread-leaving-label';
/** The words of the label: English UI text; the title is the thread's own. */
export const ACK_WORD = 'Acknowledged';
/** A box his Follow up from its own field read (threads_box_input): English UI text. */
export const FOLLOWED_WORD = 'Followed up';

/** The title of each thread he just acknowledged, by thread id (kept as long as his own leave is). */
const acked = new Map<string, string>();

/**
 * His own leave of this thread's card (useLeaveCard, after noteOwnLeave): `title` when it was his
 * Acknowledge, its box then says so; null for any other (a snooze, a drop, his words). Off: nothing.
 */
export function noteAcked(threadId: string, title: string | null, on: boolean): void {
  if (!on) return;
  if (title === null) acked.delete(threadId); else acked.set(threadId, title);
  pruneAcked();
}

/** What is kept goes with his own leave of it (leave-motion-parts.ts leftByHimAt, OWN_LEAVE_MS). */
function pruneAcked(): void {
  for (const id of [...acked.keys()]) if (leftByHimAt([id]) === null) acked.delete(id);
}

/** The title of the one of `ids` he acknowledged lately, '' with no title, or null: none of them was his Acknowledge. */
export function ackedTitleOf(ids: readonly string[]): string | null {
  pruneAcked();
  for (const id of ids) { const t = acked.get(id); if (t !== undefined) return t; }
  return null;
}

/** How many are kept now (tests/web/leave-motion-costs.test.ts). */
export const ackedCount = (): number => acked.size + followed.size;

/** The boxes his words from their own field read lately, by thread and ack id (kept as long as his own leave of each is). */
const followed = new Set<string>();
const boxKey = (threadId: string, ackId: string): string => `${threadId}\n${ackId}`;

/** His words from these boxes' own field read them (useLeaveCard boxWords, after noteOwnEntryAcks): their box says so. Off: nothing. */
export function noteFollowed(threadId: string, ackIds: readonly string[], on: boolean): void {
  if (!on) return;
  for (const id of ackIds) followed.add(boxKey(threadId, id));
  for (const k of [...followed]) { const at = k.indexOf('\n'); if (entryLeftByHimAt(k.slice(0, at), k.slice(at + 1)) === null) followed.delete(k); }
}

/** That box of the card left lately because his words from its own field read it. */
export function followedBox(threadId: string, ackId: string): boolean {
  return followed.has(boxKey(threadId, ackId)) && entryLeftByHimAt(threadId, ackId) !== null;
}

/**
 * The label of a leave: null when it was not his Acknowledge (the box alone); for one answer or box
 * inside a card, the word alone ("Followed up" for one his words read: `followed`); else the word
 * and the card's title. Pure.
 */
export function ackLabel(his: boolean, inner: boolean, title: string | null, followed = false): string | null {
  if (!his) return null;
  if (inner && followed) return FOLLOWED_WORD;
  const t = title?.replace(/\s+/g, ' ').trim() ?? '';
  return inner || !t ? ACK_WORD : `${ACK_WORD} · ${t}`;
}

/** The box itself, with its label when it has one (drawn by thread-close-motion.css). */
export function ackBox(doc: Document, label: string | null): HTMLElement {
  const box = doc.createElement('div');
  box.className = ACK_BOX_CLASS;
  if (label) {
    const words = doc.createElement('span');
    words.className = ACK_LABEL_CLASS;
    words.setAttribute('aria-hidden', 'true');
    words.textContent = label;
    box.appendChild(words);
  }
  return box;
}
