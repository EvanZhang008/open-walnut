/**
 * Where each thread of an agent's Threads view stands, for its search hits drawn as rows (the new
 * Threads screen, ThreadsViewSearch.tsx; the cards list draws a hit as its thread's own card):
 * the word and dot its card shows (thread-badge.ts threadBadge), from the same inputs its list hands
 * the card: whether his view lists it (thread-view.ts listedForHim), the tasks at work (useAtWork) and
 * the node that backs its threads (backingNode). A hit the view does not list (All agents) keeps the
 * hit's own Closed or Done (ThreadSearchRows). A map, keyed as the rows are (threadHitKey).
 */
import { useMemo } from 'react';
import { backingNode } from '@open-walnut/thread-groups';
import { listedForHim } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { useTaskListSelect } from '@/contexts/TasksContext';
import { useMinuteNow } from '@/utils/minute-clock';
import { useAtWork } from './at-work-hooks';
import { threadBadge, type ThreadBadge } from './thread-badge';

/** `on`: the hits are drawn; off, nothing is worked out. */
export function useThreadHitStates(node: string, threads: readonly OrgThread[] | null, on: boolean): ReadonlyMap<string, ThreadBadge> | undefined {
  const working = useAtWork();
  // The page's minute clock, as the list's own (a snooze or an archive ends on the next minute).
  const now = useMinuteNow(on);
  const owner = useTaskListSelect(({ tasks }) => tasks.find((t) => t.id === node) ?? null, [node]);
  return useMemo(() => {
    if (!on || !threads?.length) return undefined;
    const listed = new Set(listedForHim(threads, now).map((t) => t.id));
    const backing = backingNode(owner);
    const out = new Map<string, ThreadBadge>();
    for (const t of threads) {
      // A thread of a task below is found under that task (hitListedHere); the node's own, under the node.
      out.set(`${t.owner?.task_id ?? node}/${t.id}`, threadBadge(t, listed.has(t.id), now, working, backing));
    }
    return out;
  }, [on, threads, node, owner, working, now]);
}
