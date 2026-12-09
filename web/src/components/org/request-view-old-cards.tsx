/**
 * On the new Threads screen (experiment threads_request_view): the threads whose old card has actions
 * the new cards do not have, drawn with that same old card (OrgThreads.tsx ThreadItem, the component
 * the switch-off screen draws) in a section of their own above the request groups, so a leader loses
 * nothing it handles in Threads today:
 *   - a thread popped up here from a task below (`owner`): its card answers that task's ask
 *     (PoppedThreadCard), which the new cards cannot;
 *   - a thread an approval waits on (ThreadApprovals): its card holds the approval's keys.
 * Such a thread is drawn here alone, never in the request groups too (OrgRequestView `oldIds`). Each
 * card's controls write as they do on the old screen, under that screen's own stay (useAckStay).
 */
import { useMemo, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { sharedAnswers } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { useWaitingApprovals } from '@/components/approvals/ThreadApprovals';
import { AtWorkProvider, useWorkingTasksOf } from './at-work-hooks';
import { useAckStay } from './useAckStay';
import { ThreadLayersContext, useThreadLayersValue } from './thread-layers-context';
import type { OrgThreadsState } from './useOrgThreads';
import { snoozedNow } from './request-view-model';

/** What one old card is drawn with: the node's threads, their shared answers, the stay's state, the clock. */
export interface OldCardContext { all: readonly OrgThread[]; shared: ReadonlySet<string>; state: OrgThreadsState; now: number }
export type OldCard = (t: OrgThread, ctx: OldCardContext) => ReactNode;

/** The section's head: what its cards are. */
export const OLD_CARDS_LABEL = 'From tasks below and approvals';

/**
 * The threads drawn with their old card: open, not snoozed, popped up from a task below or waited on
 * by an approval; the ones waiting on him first, then the newest. Pure.
 */
export function oldCardThreads(all: readonly OrgThread[], waiting: ReadonlyMap<string, number>, now: number): OrgThread[] {
  return all
    .filter((t) => !t.closed && !t.mergedInto && !t.movedTo && !snoozedNow(t, now) && (!!t.owner || waiting.has(t.id)))
    .sort((a, b) => Number(b.state === 'needs') - Number(a.state === 'needs') || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

/** The node's threads drawn with their old card, and how many approvals wait on each, read again when the threads or the approvals change. */
export function useOldCardThreads(all: readonly OrgThread[] | null, tasks: readonly Task[], now: number): { threads: OrgThread[]; waiting: ReadonlyMap<string, number> } {
  const waiting = useWaitingApprovals(all, tasks);
  const threads = useMemo(() => oldCardThreads(all ?? [], waiting, now), [all, waiting, now]);
  return { threads, waiting };
}

export function RequestOldCards({ threads, node, state: given, tasks, now, card }: {
  threads: readonly OrgThread[]; node: string; state: OrgThreadsState; tasks: readonly Task[]; now: number; card: OldCard;
}) {
  // The old screen's own stay for these cards: an Acknowledge greys a card in place there as it does today.
  const { state, provide } = useAckStay(given, `${node}|old-cards`);
  const all = given.threads ?? [];
  const shared = useMemo(() => sharedAnswers(all), [all]);
  const working = useWorkingTasksOf(tasks);
  const layers = useThreadLayersValue(given.threads, state);
  if (!threads.length) return null;
  return provide(
    <ThreadLayersContext.Provider value={layers}>
      <AtWorkProvider value={working}>
        <section className="org-request-group is-old" data-testid="org-request-old" data-group="old">
          <h4 className="org-request-group-head">{OLD_CARDS_LABEL} <span className="org-request-count" data-testid="org-request-old-count">{threads.length} {threads.length === 1 ? 'thread' : 'threads'}</span></h4>
          <ul className="org-thread-list">{threads.map((t) => card(t, { all, shared, state, now }))}</ul>
        </section>
      </AtWorkProvider>
    </ThreadLayersContext.Provider>,
  );
}
