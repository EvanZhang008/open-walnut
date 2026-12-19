/**
 * A thread read as a formal thing, like a task (experiment threads_conversation_status; 2026-12-18,
 * the user: "a thread has a title, a TLDR and a description, the description may be hidden by
 * default, and under them the cards are the conversations"). The head draws the title and the TLDR
 * (thread-tldr.ts headTldrOf); this module decides the Description row under them, folded by default
 * (thread-description-row.tsx), and which box it takes out of the conversations. Pure.
 *
 * The Description's words are the thread's own `description` field (OrgThread.description, written by
 * thread_create and thread_update: src/core/org/thread-latest-write.ts applyDescription), and only
 * those: it says what the request is and why, never what a reply said (2026-12-19, the user's 12-18
 * correction; QA measured two closed threads with no description whose row opened to 1390 and 833
 * characters of the summary). A thread with its own description always has its row (2026-12-18, the
 * user: his explicitly opened threads showed none, as their opener box said the same words). An
 * explicit open writes those words as its opener too: an opener he read (behind Earlier) then leaves
 * the conversations (nothing read twice, saidByReadBox); one he has not read stays with its
 * Acknowledge, and the folded row says nothing twice. With no description there is no row: the
 * summary stays where the conversations draw it (its box, behind Earlier once read, or the answer's
 * box, or the decision box's words).
 */
import type { CardBox, CardBoxes } from '../../../../src/core/org/thread-card-boxes';

/** The thread's own description field, trimmed, when it is a string with words; else null. */
export function ownDescriptionOf(t: object): string | null {
  const d = (t as { description?: unknown }).description;
  return typeof d === 'string' && d.trim() ? d.trim() : null;
}

/** Words as compared for the same text: spaces folded. */
const flat = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/** Where the Description's words came from: the thread's own field, the only source (never the summary). */
export type DescriptionFrom = 'description';

export interface ThreadDescription { text: string; from: DescriptionFrom }

/** The node's own summary as a box (an update, not an earlier one a newer summary replaced). */
export const isSummaryBox = (b: Pick<CardBox, 'key' | 'kind' | 'history'>): boolean => b.key === 'description' && b.kind === 'update' && !b.history;

/**
 * The card's Description, decided ONCE per card (review r1 of 2026-12-18, P3): the card hands it to its
 * head (thread-tldr.ts drawnOnNodeCard / drawnOnPoppedCard `description`, so the TLDR is never one of
 * its sentences) and to its boxes (ThreadCardBoxes `description`: withDescription). The thread's own
 * field alone (ownDescriptionOf), never its summary; `_boxes`, the card's boxes, decide nothing (its
 * callers memo on them). Null with no words. Pure.
 */
export function cardDescriptionOf(t: object, _boxes?: CardBoxes): ThreadDescription | null {
  const own = ownDescriptionOf(t);
  return own ? { text: own, from: 'description' } : null;
}

/**
 * A box behind Earlier that says the thread's own description word for word and that he read: the
 * node's own words alone (an opener, an update: never a box with his messages, whose bubbles would go
 * too), no "new" mark, not being written. An open box (unread news, its own Acknowledge) and the
 * decision box are never this.
 */
const saidByReadBox = (b: CardBox, own: string): boolean => !b.messages.length && !b.unread && !b.live && !b.part && !!b.text && flat(b.text) === flat(own);

/**
 * The card's Description (cardDescriptionOf) taken out of the boxes the conversations draw (nothing
 * read twice): it takes a read box behind Earlier that says those words (saidByReadBox), and always
 * keeps its row. With nothing taken out the boxes are the same object. Pure.
 */
export function withDescription<B extends CardBoxes>(boxes: B, d: ThreadDescription | null): { description: ThreadDescription | null; boxes: B } {
  if (!d) return { description: null, boxes };
  const read = boxes.earlier.filter((b) => saidByReadBox(b, d.text));
  return { description: d, boxes: read.length ? { ...boxes, earlier: boxes.earlier.filter((b) => !read.includes(b)) } : boxes };
}

/** The Description row's words and the boxes the conversations then draw, in one step (cardDescriptionOf, then withDescription). Pure. */
export function describedBoxes<B extends CardBoxes>(t: object, boxes: B): { description: ThreadDescription | null; boxes: B } {
  return withDescription(boxes, cardDescriptionOf(t, boxes));
}

/**
 * The chat card's Description: the thread's own field, never its summary, when the card's own words
 * are not those words already (an explicit open's card says its description as its opener). Unlike the
 * Threads cards (withDescription), the chat card has no box to take out, so a row there would read its
 * words twice on opening (review of 2026-12-18). Pure.
 */
export function chatDescriptionOf(t: object, words: string | null | undefined): ThreadDescription | null {
  const own = ownDescriptionOf(t);
  if (!own) return null;
  const card = flat(words);
  return card && (card === flat(own) || card.includes(flat(own))) ? null : { text: own, from: 'description' };
}
