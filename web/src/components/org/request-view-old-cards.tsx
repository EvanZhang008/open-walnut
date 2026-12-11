/**
 * On the new Threads screen (experiment threads_request_view): the threads whose old card has actions
 * the new cards do not have, drawn with that same old card (OrgThreads.tsx ThreadItem, the component
 * the switch-off screen draws) in a section of their own among the request groups (OrgRequestView, oldCardsAfter), so a leader loses
 * nothing it handles in Threads today:
 *   - a thread popped up here from a task below (`owner`): its card answers that task's ask
 *     (PoppedThreadCard), which the new cards cannot;
 *   - a thread an approval waits on (ThreadApprovals): its card holds the approval's keys.
 * Such a thread is drawn here alone, never in the request groups too (OrgRequestView `oldIds`). Each
 * card's controls write as they do on the old screen, under that screen's own stay keeper (useAckStay),
 * which holds every press here (`every`: his Follow up and Snooze too) and also decides which threads
 * the section holds: a card he pressed keeps its place, greyed, for the whole stay, never moved to a
 * group because the server filed his press (useOldCards; QA recheck 2026-12-10).
 */
import { useMemo, useRef, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { sharedAnswers } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { useWaitingApprovals } from '@/components/approvals/ThreadApprovals';
import { AtWorkProvider, useWorkingTasks } from './at-work-hooks';
import { useAckStay, type AckStayList } from './useAckStay';
import { ThreadLayersContext, useThreadLayersValue } from './thread-layers-context';
import type { OrgThreadsState } from './useOrgThreads';
import { oldCardThreads } from './request-view-model';

/** What one old card is drawn with: the node's threads, their shared answers, the stay's state, the clock. */
export interface OldCardContext { all: readonly OrgThread[]; shared: ReadonlySet<string>; state: OrgThreadsState; now: number }
export type OldCard = (t: OrgThread, ctx: OldCardContext) => ReactNode;

/** The section's head: what its cards are. */
export const OLD_CARDS_LABEL = 'From tasks below and approvals';

/** No card of the section counts as seen for a node's close (useAckStay `seen`, node-close-stay.ts). */
const NONE_SEEN = (): boolean => false;

/** The section's threads, how many approvals wait on each, and the stay keeper its cards are drawn and pressed through. */
export interface OldCards { threads: OrgThread[]; waiting: ReadonlyMap<string, number>; stay: AckStayList }

/**
 * The node's threads drawn with their old card, read from the rows as the section's stay draws them
 * (each card he pressed as it stood at his press) and held there with their order while the stay
 * runs (request-view-model.ts oldCardThreads); read again when the threads, the approvals or the stay change.
 */
export function useOldCards(given: OrgThreadsState, node: string, tasks: readonly Task[], now: number): OldCards {
  // A node's close of a thread never stays here (NONE_SEEN): the stay decides which threads the section
  // holds, so any thread of the node it closed would come into it; the section's cards leave as they did.
  const stay = useAckStay(given, `${node}|old-cards`, { every: true, seen: NONE_SEEN, node });
  const rows = stay.state.threads;
  const waiting = useWaitingApprovals(rows, tasks);
  const held = stay.greyed.stays;
  // The section's order as last drawn: kept while a card he pressed stays (nothing in it moves meanwhile).
  const order = useRef<readonly string[] | null>(null);
  const threads = useMemo(() => oldCardThreads(rows ?? [], waiting, now, held, held.size ? order.current : null), [rows, waiting, now, held]);
  order.current = threads.map((t) => t.id);
  return { threads, waiting, stay };
}

export function RequestOldCards({ old, given, tasks, now, card }: {
  old: OldCards; given: OrgThreadsState; tasks: readonly Task[]; now: number; card: OldCard;
}) {
  const { threads, stay: { state, provide } } = old;
  const all = given.threads ?? [];
  const shared = useMemo(() => sharedAnswers(all), [all]);
  // From the whole store: the node backs its own threads and is in none of their words (thread-tasks.ts).
  const working = useWorkingTasks();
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
