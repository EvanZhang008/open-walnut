/**
 * A thread read as a formal thing, like a task (experiment threads_conversation_status; 2026-12-18,
 * the user: "a thread has a title, a TLDR and a description, the description may be hidden by
 * default, and under them the cards are the conversations"). The head draws the title and the TLDR
 * (thread-tldr.ts headTldrOf); this module decides the Description row under them, folded by default
 * (thread-description-row.tsx), and which box it takes out of the conversations. Pure.
 *
 * The Description's words, in order:
 *   1. the thread's own `description` field (OrgThread.description, written by thread_create and
 *      thread_update: src/core/org/thread-latest-write.ts applyDescription), when it has words and no
 *      box draws those same words (an explicit open writes them as its opener too: the opener box
 *      keeps them, as a conversation);
 *   2. else the summary, but only where the conversations would draw it as a box of its own that he
 *      already read: the node's update behind Earlier (`description` key, `update` kind, never an
 *      earlier update a newer one replaced). That box is then not drawn (nothing read twice).
 * A summary he has not read stays its own open box with its Acknowledge (it is news: a conversation
 * entry); a summary that is the answer to one of his messages stays in that answer's box; a summary
 * the decision box took as its words stays there. None of those draw a Description row (no words).
 */
import type { CardBox, CardBoxes } from '../../../../src/core/org/thread-card-boxes';

/** The thread's own description field, trimmed, when it is a string with words; else null. */
export function ownDescriptionOf(t: object): string | null {
  const d = (t as { description?: unknown }).description;
  return typeof d === 'string' && d.trim() ? d.trim() : null;
}

/** Words as compared for the same text: spaces folded. */
const flat = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/** Where the Description's words came from: the thread's own field, or the summary it read. */
export type DescriptionFrom = 'description' | 'summary';

export interface ThreadDescription { text: string; from: DescriptionFrom }

/** The node's own summary as a box (an update, not an earlier one a newer summary replaced). */
export const isSummaryBox = (b: Pick<CardBox, 'key' | 'kind' | 'history'>): boolean => b.key === 'description' && b.kind === 'update' && !b.history;

/**
 * The card's Description, decided ONCE per card (review r1 of 2026-12-18, P3: the head's TLDR fallback
 * read the boxes before the summary moved into the Description, and drew its first sentence twice): the
 * card hands it to its head (thread-tldr.ts drawnOnNodeCard / drawnOnPoppedCard `description`, so the
 * TLDR is never one of its sentences) and to its boxes (ThreadCardBoxes `description`: withDescription).
 * `boxes`: the card's boxes. Null with no words. Pure.
 */
export function cardDescriptionOf(t: object, boxes: CardBoxes): ThreadDescription | null {
  const own = ownDescriptionOf(t);
  if (own) {
    const said = [boxes.decision, ...boxes.open, ...boxes.earlier].some((b) => !!b?.text && flat(b.text) === flat(own));
    return said ? null : { text: own, from: 'description' };
  }
  const read = boxes.earlier.find((b) => isSummaryBox(b) && !!b.text?.trim() && !b.live);
  return read ? { text: read.text!.trim(), from: 'summary' } : null;
}

/**
 * The card's Description (cardDescriptionOf) taken out of the boxes the conversations draw: the
 * summary's box leaves Earlier (nothing read twice). A summary the decision box took as its words since
 * (decisionTakesSummary) is no box behind Earlier any more: no row then, those words are in that box.
 * With no Description the boxes are the same object. Pure.
 */
export function withDescription<B extends CardBoxes>(boxes: B, d: ThreadDescription | null): { description: ThreadDescription | null; boxes: B } {
  if (!d) return { description: null, boxes };
  if (d.from === 'description') return { description: d, boxes };
  const read = boxes.earlier.find((b) => isSummaryBox(b) && flat(b.text) === flat(d.text));
  if (!read) return { description: null, boxes };
  return { description: d, boxes: { ...boxes, earlier: boxes.earlier.filter((b) => b !== read) } };
}

/** The Description row's words and the boxes the conversations then draw, in one step (cardDescriptionOf, then withDescription). Pure. */
export function describedBoxes<B extends CardBoxes>(t: object, boxes: B): { description: ThreadDescription | null; boxes: B } {
  return withDescription(boxes, cardDescriptionOf(t, boxes));
}

/**
 * The chat card's Description: the thread's own field, else its summary, when the card's own words
 * are not those words already (a chat card often IS the summary). Pure.
 */
export function chatDescriptionOf(t: object, summary: string | null | undefined, words: string | null | undefined): ThreadDescription | null {
  const own = ownDescriptionOf(t);
  const pick: ThreadDescription | null = own ? { text: own, from: 'description' } : flat(summary) ? { text: summary!.trim(), from: 'summary' } : null;
  if (!pick) return null;
  const card = flat(words);
  return card && (card === flat(pick.text) || card.includes(flat(pick.text))) ? null : pick;
}
