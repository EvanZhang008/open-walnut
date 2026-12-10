/**
 * The lookup of the tasks he reads as Working now, handed to the groups of his Threads (experiment
 * threads_working_by_task, core/org/thread-at-work.ts). A thread moves between Waiting and Working
 * when a task's status changes, with no reload: the lookup is rebuilt from the live tasks. With the
 * switch off there is no lookup, and every thread reads as before.
 */
import { createContext, useContext, useMemo, type Provider } from 'react';
import { workingTaskIds, type WorkingTasks } from '@open-walnut/thread-groups';
import type { Task } from '@open-walnut/core';
import { useExperimental } from '@/hooks/useExperimental';
import { useTaskListSelect } from '@/contexts/TasksContext';
import './at-work-switch';

/** A stable lookup from the ids of the working tasks, rebuilt only when the set changes. */
function useLookup(key: string | null, on: boolean): WorkingTasks | undefined {
  return useMemo(() => (on ? new Set(key ? key.split(',') : []) : undefined), [key, on]);
}

const keyOf = (tasks: Iterable<Task>): string => [...workingTaskIds(tasks)].sort().join(',');

/** The tasks he reads as Working now, from the tasks a list already holds. */
export function useWorkingTasksOf(tasks: readonly Task[]): WorkingTasks | undefined {
  const on = useExperimental('threads_working_by_task');
  const key = useMemo(() => (on ? keyOf(tasks) : null), [on, tasks]);
  return useLookup(key, on);
}

/** The same from the task store, for a view that holds no list of tasks (the top of a chat). `skip`: a lookup is given above, so the tasks are not scanned. */
export function useWorkingTasks(skip = false): WorkingTasks | undefined {
  const on = useExperimental('threads_working_by_task');
  const key = useTaskListSelect(({ tasks }) => (on && !skip ? keyOf(tasks) : null), [on, skip]);
  return useLookup(key, on && !skip);
}

/** No list above a card hands it a lookup (nothing was provided, which is not the same as the switch being off). */
const NO_LIST = Symbol('no list above');
const AtWorkContext = createContext<WorkingTasks | undefined | typeof NO_LIST>(NO_LIST);
/** The Threads list hands its lookup down, so a badge reads the group its list draws it in. */
export const AtWorkProvider = AtWorkContext.Provider as Provider<WorkingTasks | undefined>;

/**
 * The lookup a card's badge reads: its list's, or, for a card drawn outside a list (the top of a
 * chat, an ask card), the live tasks' own, so a badge and the group it names always agree.
 */
export function useAtWork(): WorkingTasks | undefined {
  const above = useContext(AtWorkContext);
  const own = useWorkingTasks(above !== NO_LIST);
  return above === NO_LIST ? own : above;
}
