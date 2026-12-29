/**
 * When a Threads list may keep what it drew: when no card of it would draw anything else, by the cards' own rules
 * (thread-item-same.ts ITEM_PROPS). The node's own task is written with every turn of its agent and after each
 * press of his (its status counts its threads), and each such write drew the whole list for cards that all
 * stayed as they were (2026-12-28: one of the 4 to 6 draws of a press).
 */
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { approvalsSnapshot } from '@/components/approvals/approvals-store';
import { ITEM_PROPS } from './thread-item-same';

interface ListReads { owner?: Task | undefined; tasks: readonly Task[]; state: { threads: readonly OrgThread[] | null } }
type CardProps = Parameters<typeof ITEM_PROPS.owner>[3];

/** Every card would keep what it drew of the node's task and of the tasks its threads name. */
function sameForCards(a: ListReads, b: ListReads): boolean {
  if (Object.is(a.owner, b.owner) && Object.is(a.tasks, b.tasks)) return true;
  // What an approval waits under is found by the tasks above its asker, which no thread names (thread-tasks.ts tasksNamed).
  const { items, done } = approvalsSnapshot();
  if (!Object.is(a.tasks, b.tasks) && (items.size || Object.keys(done).length)) return false;
  return !!b.state.threads?.length && b.state.threads.every((t) => {
    // The two rules read of a card its thread and the node.
    const was = { t, owner: a.owner } as CardProps, is = { t, owner: b.owner } as CardProps;
    return ITEM_PROPS.owner(a.owner, b.owner, was, is) && ITEM_PROPS.tasks(a.tasks, b.tasks, was, is);
  });
}

/** The list's memo comparator: true when it would draw the same. Pure but for the approvals. */
export function sameListProps<P extends ListReads>(prev: Readonly<P>, next: Readonly<P>): boolean {
  for (const k of new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof P>) {
    if (k !== 'owner' && k !== 'tasks' && !Object.is(prev[k], next[k])) return false;
  }
  return sameForCards(prev, next);
}
