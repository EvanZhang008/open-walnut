/**
 * A thread read as a formal thing, like a task (experiment threads_conversation_status):
 * its head comes first, and the cards under it are its conversations. The head draws the title and the TLDR
 * (thread-tldr.ts headTldrOf); this module decides the Description row under them, folded by default
 * (thread-description-row.tsx). Pure.
 *
 * The Description's words are the thread's own `description` field (OrgThread.description, written by
 * thread_create and thread_update: src/core/org/thread-latest-write.ts applyDescription), and only
 * those: it says what the request is and why, never what a reply said (a summary used as a fallback
 * would open the row to a long text that is no description). A thread with its own description always
 * has its row. An explicit open writes those words as its opener too, which its card then draws no row of
 * (thread-message-rows.ts). With no description there is no row: the
 * summary stays where the conversations draw it (its box, behind Earlier once read, or the answer's
 * box, or the decision box's words).
 */
import type { CardBox } from '../../../../src/core/org/thread-card-boxes';

/** The thread's own description field, trimmed, when it is a string with words; else null. */
export function ownDescriptionOf(t: object): string | null {
  const d = (t as { description?: unknown }).description;
  return typeof d === 'string' && d.trim() ? d.trim() : null;
}

/** Where the Description's words came from: the thread's own field, the only source (never the summary). */
export type DescriptionFrom = 'description';

export interface ThreadDescription { text: string; from: DescriptionFrom }

/** The node's own summary as a box (an update, not an earlier one a newer summary replaced). */
export const isSummaryBox = (b: Pick<CardBox, 'key' | 'kind' | 'history'>): boolean => b.key === 'description' && b.kind === 'update' && !b.history;

/**
 * The card's Description, decided ONCE per card: the card hands it to its
 * head (thread-tldr.ts drawnOnNodeCard / drawnOnPoppedCard `description`, so the TLDR is never one of
 * its sentences) and to its boxes (ThreadCardBoxes `description`). The thread's own
 * field alone (ownDescriptionOf), never its summary. Null with no words. Pure.
 */
export function cardDescriptionOf(t: object): ThreadDescription | null {
  const own = ownDescriptionOf(t);
  return own ? { text: own, from: 'description' } : null;
}
