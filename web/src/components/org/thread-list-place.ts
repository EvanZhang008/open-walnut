/**
 * Where a node's Threads list is drawn, and the one rule for whether it is grouped by state there.
 *
 * Every list of a node's threads (OrgThreads) is drawn at one of these places, and its caller names
 * the place, never "grouped or not": the rule lives here, so a new place cannot forget it.
 *
 *   org-rail      the Threads tab of a node's rail on the Org page (OrgTaskRail)
 *   chat-pane     a task's Threads pane beside its chat (SessionThreadsPane)
 *   threads-only  a task's Threads only view, the box under it (ThreadsOnlyView)
 *
 * With experiment threads_fold_by_state on, every place groups by state, the same groups in the same
 * order, heads, counts, dots and folds as the Org page (OrgThreadsByState): a task's own Threads had
 * kept one flat list, so a Waiting card sat right above the cards To review with no head between them.
 * Off, each place draws what it drew before: the Org rail and a lead's Threads only grouped while the
 * Brief is off (brief_off), the pane beside a chat never.
 */
import type { Task } from '@open-walnut/core';
import { useExperimental } from '@/hooks/useExperimental';

export const THREAD_LIST_PLACES = ['org-rail', 'chat-pane', 'threads-only'] as const;
export type ThreadListPlace = (typeof THREAD_LIST_PLACES)[number];

/** The rule, pure: whether the list at `place` draws its threads in their state's groups. */
export function groupsByState(place: ThreadListPlace, s: { foldsOn: boolean; briefOff: boolean; orgNode: boolean }): boolean {
  if (s.foldsOn) return true;
  if (!s.briefOff) return false;
  return place === 'org-rail' || (place === 'threads-only' && s.orgNode);
}

/** The rule as the list reads it, from the switches and the node's own task. */
export function useGroupsByState(place: ThreadListPlace, owner: Pick<Task, 'org_role'> | undefined): boolean {
  const foldsOn = useExperimental('threads_fold_by_state');
  const briefOff = useExperimental('brief_off');
  return groupsByState(place, { foldsOn, briefOff, orgNode: !!owner?.org_role });
}
