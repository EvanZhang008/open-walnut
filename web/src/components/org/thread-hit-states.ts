/**
 * Where each thread of an agent's Threads view stands, for its search hits (ThreadsViewSearch.tsx):
 * the word and dot its card shows (thread-badge.ts threadBadge), from the same inputs its list hands
 * the card: whether his view lists it (thread-view.ts listedForHim), the tasks at work (useAtWork) and
 * the node that backs its threads (backingNode). A hit the view does not list (All agents) keeps the
 * hit's own Closed or Done (ThreadSearchRows). A map, keyed as the rows are (threadHitKey).
 */
import { useMemo } from 'react';
import { backingNode } from '@open-walnut/thread-groups';
import { listedForHim } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import type { ThreadHitState } from '@/components/tasks/thread-search-hits';
import { useTaskListSelect } from '@/contexts/TasksContext';
import { useAtWork } from './at-work-hooks';
import { threadBadge } from './thread-badge';

/** `on`: the hits are drawn; off, nothing is worked out. */
export function useThreadHitStates(node: string, threads: readonly OrgThread[] | null, on: boolean): ReadonlyMap<string, ThreadHitState> | undefined {
  const working = useAtWork();
  const owner = useTaskListSelect(({ tasks }) => tasks.find((t) => t.id === node) ?? null);
  return useMemo(() => {
    if (!on || !threads?.length) return undefined;
    const now = Date.now();
    const listed = new Set(listedForHim(threads, now).map((t) => t.id));
    const backing = backingNode(owner);
    const out = new Map<string, ThreadHitState>();
    for (const t of threads) {
      const badge = threadBadge(t, listed.has(t.id), now, working, backing);
      // A thread of a task below is found under that task (hitListedHere); the node's own, under the node.
      out.set(`${t.owner?.task_id ?? node}/${t.id}`, { label: badge.label, dot: badge.dot });
    }
    return out;
  }, [on, threads, node, owner, working]);
}
