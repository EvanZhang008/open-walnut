/**
 * Which thread a task's Needs you card shows (ThreadAskCard). Pure.
 *
 * The first of the task's own threads still waiting on him: the one its status names while that one
 * waits, else another that does (the named one was merged, closed or answered in Threads while the
 * status had not caught up). None waiting, or the list not read yet: the card is one line of the
 * status's words, never a blank row; hiding the row is the predicted status's job.
 */
import type { AskThread, HeldAskThread } from '@open-walnut/user-status';
import { orderedForHim, snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { asksDecision } from '../../../../src/core/org/undecided';

export { titleSaysQuestion } from '../../../../src/core/org/title-said';

/** The task's own open threads that wait on him now (not snoozed), in his Threads' order. */
export function waitingThreads(list: readonly OrgThread[] | null, now: number): OrgThread[] {
  return orderedForHim((list ?? []).filter((t) => !t.owner && asksDecision(t) && !snoozedNow(t, now)));
}

/** The thread the card shows, or undefined for the one line. */
export function threadShown(list: readonly OrgThread[] | null, ref: Pick<AskThread, 'id'>, now: number): OrgThread | undefined {
  const waiting = waitingThreads(list, now);
  return waiting.find((t) => t.id === ref.id) ?? waiting[0];
}

/**
 * The thread holding the task's ask item (user-status.ts heldAskThreadOf, experiment ask_threads):
 * the one its status names, read and still holding that very item (its `heldAsk`), open and not put
 * aside. Undefined while the list is not read, or once the thread is gone or holds it no more: the
 * row draws the item's own card then, as before, never nothing and never both. Pure.
 */
export function heldThreadOf(list: readonly OrgThread[] | null, ref: Pick<HeldAskThread, 'id' | 'item'>, now: number): OrgThread | undefined {
  return (list ?? []).find((t) => t.id === ref.id && !t.closed && !t.owner && t.heldAsk?.id === ref.item && !snoozedNow(t, now));
}
