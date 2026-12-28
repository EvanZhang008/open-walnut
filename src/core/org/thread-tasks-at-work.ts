/** Which tasks work now, by their records: a status, a line of their own work, an armed trigger. */
import { userStateOf } from './org-tree.js';
import type { WorkingTasks } from './thread-at-work.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';

type WorkTask = Pick<Task, 'id' | 'parent_task_id' | 'phase' | 'user_status'>;
type WatchedTask = WorkTask & Pick<Task, 'recheck_watch' | 'phase_changed_at' | 'status_report'>;

/**
 * Something of the task runs or wakes it by itself: its status is Working, or beside another status (it asks him) one of
 * its lines (task-lines.ts) is a turn or its own work (a background command, a subagent, a build it watches), or it has
 * an armed trigger that will wake it (`woken`). Pure.
 */
const goesOn = (t: WorkTask, woken: ReadonlySet<string>): boolean => {
  const state = userStateOf(t);
  return state !== 'done' && (state === 'working' || !!t.user_status?.lines?.some((l) => l.state === 'working') || woken.has(t.id));
};

/** The tasks at work now, and every task above one: a lead whose worker works has its threads worked on. `woken`: the tasks a trigger will wake. Pure. */
export function atWorkOrAbove(tasks: readonly WorkTask[], woken: ReadonlySet<string>): WorkingTasks {
  const byId = tasksByIdOf(tasks);
  const out = new Set<string>();
  for (const t of tasks) {
    if (!goesOn(t, woken)) continue;
    for (let id: string | undefined = t.id; id && !out.has(id); id = byId.get(id)?.parent_task_id) out.add(id);
  }
  return out;
}

/** atWorkOrAbove now, by the one rule for a trigger that will wake its task (user-status-sync.ts wakingTriggers). */
export async function tasksAtWork(tasks: readonly WatchedTask[]): Promise<WorkingTasks> {
  const { tasksTriggersWake } = await import('../user-status-sync.js');
  return atWorkOrAbove(tasks, await tasksTriggersWake(tasks));
}
