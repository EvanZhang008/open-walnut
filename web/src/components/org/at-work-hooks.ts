/**
 * The lookup of the tasks he reads as Working now, handed to the groups of his Threads (experiment
 * threads_working_by_task, core/org/thread-at-work.ts). A thread moves between Waiting and Working
 * when a task's status changes, with no reload: the lookup is rebuilt from the live tasks. With the
 * switch off there is no lookup, and every thread reads as before.
 */
import { createContext, useContext, useMemo } from 'react';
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

/** The same from the task store, for a view that holds no list of tasks (the top of a chat). */
export function useWorkingTasks(): WorkingTasks | undefined {
  const on = useExperimental('threads_working_by_task');
  const key = useTaskListSelect(({ tasks }) => (on ? keyOf(tasks) : null));
  return useLookup(key, on);
}

/** The lookup the Threads list above a card hands down, so a badge reads the group its list draws it in. */
const AtWorkContext = createContext<WorkingTasks | undefined>(undefined);
export const AtWorkProvider = AtWorkContext.Provider;
export const useAtWork = (): WorkingTasks | undefined => useContext(AtWorkContext);
