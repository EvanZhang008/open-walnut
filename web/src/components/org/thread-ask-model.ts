/**
 * Which thread a task's Needs you card shows (ThreadAskCard). Pure.
 *
 * The first of the task's own threads still waiting on him: the one its status names while that one
 * waits, else another that does (the named one was merged, closed or answered in Threads while the
 * status had not caught up). None waiting, or the list not read yet: the card is one line of the
 * status's words, never a blank row; hiding the row is the predicted status's job.
 */
import type { AskThread } from '@open-walnut/user-status';
import { orderedForHim, snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';

/** The task's own open threads that wait on him now (not snoozed), in his Threads' order. */
export function waitingThreads(list: readonly OrgThread[] | null, now: number): OrgThread[] {
  return orderedForHim((list ?? []).filter((t) => !t.closed && !t.owner && t.state === 'needs' && !snoozedNow(t, now)));
}

/** The thread the card shows, or undefined for the one line. */
export function threadShown(list: readonly OrgThread[] | null, ref: Pick<AskThread, 'id'>, now: number): OrgThread | undefined {
  const waiting = waitingThreads(list, now);
  return waiting.find((t) => t.id === ref.id) ?? waiting[0];
}
