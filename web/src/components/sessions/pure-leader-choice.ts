/**
 * The + menu's Pure leader row (experiment pure_leader; Task.pure_leader, src/core/org/pure-leader.ts):
 * Off, the task works as it does today; On, it plans, decides and hands the work the user gave it to
 * subagents and subtasks, reminded and never stopped. Offered for any task but Main, a VP or an ask,
 * whatever its Threads are. Kept apart from SessionPanel so the rule is unit-testable.
 */
import type { Task } from '@open-walnut/core';
import { apiPatch } from '@/api/client';
import type { TaskStoreActions } from '@/contexts/TasksContext';
import { ICON_ORG_CHART } from '@/components/common/Icons';
import type { PlusMenuChoice } from '@/components/chat/plus-menu-actions';
import { log } from '@/utils/log';

type PureLeaderRow = Pick<Task, 'org_role' | 'walnut_agent' | 'project' | 'pure_leader'>;

/** Does this task's + menu offer the row? Never Main or a VP (they always lead) nor an ask (its persona routes). */
export function pureLeaderOffered(task: PureLeaderRow | null | undefined): boolean {
  return !!task && !task.org_role && !task.walnut_agent && !/^Ask /.test(task.project ?? '');
}

/** The row (PlusMenuChoiceRow): its value now and the two, each with what it does. */
export function pureLeaderChoice(on: boolean, onPick: (on: boolean) => void): PlusMenuChoice {
  return {
    id: 'pure-leader', label: 'Pure leader', icon: ICON_ORG_CHART,
    valueLabel: on ? 'On' : 'Off',
    options: [
      { id: 'off', label: 'Off', hint: 'Does most work itself, as today.', picked: !on },
      { id: 'on', label: 'On', hint: 'Plans, decides and hands the work you gave it to subagents and subtasks. Walnut reminds it, never stops it.', picked: on },
    ],
    onPick: (id) => onPick(id === 'on'),
  };
}

/** Turn a task's Pure leader on or off: through the task list when it holds the row (it shows at once), else PATCH /api/tasks/:id. True when it saved. */
export async function setTaskPureLeader(taskId: string, on: boolean, store?: TaskStoreActions | null): Promise<boolean> {
  const patch = { pure_leader: on ? true : null };
  try {
    const ok = store?.has(taskId)
      ? await store.update(taskId, patch)
      : await apiPatch(`/api/tasks/${encodeURIComponent(taskId)}`, patch).then(() => true);
    if (ok) log.info('pure-leader', 'pure leader set', { taskId, on });
    return ok;
  } catch (err) {
    log.warn('pure-leader', 'pure leader did not save', { taskId, on, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}
