/**
 * The lookup of the tasks he reads as Working now, handed to the groups of his Threads (experiment
 * threads_working_by_task, core/org/thread-at-work.ts). A thread moves between Waiting and Working
 * when a task's status changes, with no reload: the lookup is rebuilt from the live tasks. With the
 * switch off there is no lookup, and every thread reads as before.
 */
import { createContext, useContext, useMemo, type Provider } from 'react';
import { threadTaskIds, withTasks, workingTaskIds, type WorkingTasks } from '@open-walnut/thread-groups';
import type { Task } from '@open-walnut/core';
import { useExperimental } from '@/hooks/useExperimental';
import { useTaskListSelect } from '@/contexts/TasksContext';
import './at-work-switch';

/** A stable lookup from the ids of the working tasks, rebuilt only when the set changes. */
function useLookup(key: string | null, on: boolean): WorkingTasks | undefined {
  return useMemo(() => (on ? new Set(key ? key.split(',') : []) : undefined), [key, on]);
}

const keyOf = (tasks: Iterable<Task>, among?: ReadonlySet<string>): string => [...workingTaskIds(tasks)].filter((id) => !among || among.has(id)).sort().join(',');

/**
 * The tasks he reads as Working now, from the task store (the top of a chat, the Threads list): a new answer only when the set changes. `skip`: a lookup is given above, so the tasks are not scanned.
 * `among`: the only tasks the caller reads (tasksOfThreads), so another task that starts or stops draws nothing of it.
 */
export function useWorkingTasks(skip = false, among?: ReadonlySet<string>): WorkingTasks | undefined {
  const on = useExperimental('threads_working_by_task');
  const key = useTaskListSelect(({ tasks }) => (on && !skip ? keyOf(tasks, among) : null), [on, skip, among]);
  return useLookup(key, on && !skip);
}

/**
 * The tasks whose work moves `threads`: those each is with (threadTaskIds), and the node that may back them (`node`:
 * backingNode), which it does only for a thread of its own that is with tasks (thread-groups.ts, nodeWorks after
 * withTasks): any other thread stands where it does whether the node is in a turn or not. Pure.
 */
export function tasksOfThreads(threads: Iterable<Parameters<typeof threadTaskIds>[0]>, node: string | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  for (const t of threads) {
    for (const id of threadTaskIds(t)) out.add(id);
    if (node && !t.owner && withTasks(t)) out.add(node);
  }
  return out;
}

/** `working` as one card reads it: of its own tasks alone, so a task of another card that starts or stops leaves it as it was. Pure. */
export function workingOf(working: WorkingTasks | undefined, threads: Iterable<Parameters<typeof threadTaskIds>[0]>, node: string | undefined): WorkingTasks | undefined {
  return working && new Set([...tasksOfThreads(threads, node)].filter((id) => working.has(id)));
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
