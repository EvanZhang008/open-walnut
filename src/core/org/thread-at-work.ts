/**
 * Whether a thread's work is going on now (experiment threads_working_by_task). A thread handed to
 * a task, or the thread of a task below, is at work while one of its tasks is open and the status
 * the user reads for it is Working (userStateOf, the one reading the org's counts, the node's
 * header and the Brief's sections use too). The groups of his Threads (thread-groups.ts) draw such a
 * thread in Working instead of Waiting. Pure and web-safe; the switch's reader is handed in, as
 * thread-done-kind.ts does, so the rule itself stays pure.
 */
import { userStateOf, type OrgTaskLike } from './org-tree.js';

/** The ids of the tasks whose status he reads as Working now: the lookup the groups take (`working`). */
export type WorkingTasks = ReadonlySet<string>;

let readSwitch: () => boolean = () => false;

/** Where the switch is read: the server (its config cache) and the web (its experiment flags) each hand theirs in. */
export function setWorkingByTaskRead(fn: () => boolean): void { readSwitch = fn; }

/** A thread whose task is working is drawn in Working, not Waiting. */
export const workingByTaskOn = (): boolean => readSwitch();

/** The tasks he reads as Working now, from the list of tasks as it stands. A finished task is never in it. Pure. */
export function workingTaskIds(tasks: Iterable<Pick<OrgTaskLike, 'id' | 'phase' | 'user_status'>>): WorkingTasks {
  const out = new Set<string>();
  for (const t of tasks) if (userStateOf(t) === 'working') out.add(t.id);
  return out;
}

/** The ids of the tasks a thread is with: the task below that owns it, and the tasks it was handed to. */
export function threadTaskIds(t: { owner?: { task_id: string }; tasks?: readonly string[] }): string[] {
  return [...(t.owner ? [t.owner.task_id] : []), ...(t.tasks ?? [])];
}

/**
 * One of the thread's tasks is working now. False with the switch off or with no lookup given (a
 * caller that does not know its tasks reads every thread as before). Pure but for the switch.
 */
export function atWork(t: { owner?: { task_id: string }; tasks?: readonly string[] }, working: WorkingTasks | undefined): boolean {
  return !!working && workingByTaskOn() && threadTaskIds(t).some((id) => working.has(id));
}
