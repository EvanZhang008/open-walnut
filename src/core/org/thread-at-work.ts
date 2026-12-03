/**
 * Whether a thread's work is going on now (experiment threads_working_by_task). A thread handed to
 * a task, or the thread of a task below, is at work while one of its tasks is open and the status
 * the user reads for it is Working (userStateOf, the one reading the org's counts, the node's
 * header and the Brief's sections use too). The groups of his Threads (thread-groups.ts) draw such a
 * thread in Working instead of Waiting. Pure and web-safe; the switch's reader is handed in, as
 * thread-done-kind.ts does, so the rule itself stays pure.
 */
import { isOrgNode, userStateOf, type OrgTaskLike } from './org-tree.js';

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

/** The thread is with tasks: a task below owns it, or its node handed it to at least one. */
export const withTasks = (t: { owner?: unknown; tasks?: readonly string[] }): boolean => !!t.owner || !!t.tasks?.length;

/**
 * The node id that may back its own threads (`node` of the groups): the task whose Threads these are,
 * unless it is an org lead. Main, a VP and a router never do the work themselves (the org's rule,
 * org-tree.ts isOrgNode), so being in a turn backs none of their threads: only their tasks do. A plain
 * task that works itself and lists subtasks on its thread does back it. The one function the web and
 * the server both ask, so neither guesses from a title. Pure.
 */
export const backingNode = (task: { id: string; org_role?: string } | null | undefined): string | undefined => (task && !isOrgNode(task) ? task.id : undefined);

/**
 * The node whose thread this is works now (`node`: its id from backingNode, a lead's left out). A
 * thread of a task below is that task's own, never the listing node's, so the node never backs it.
 * False with the switch off or with no lookup. Pure but for the switch.
 */
export function nodeWorks(t: { owner?: unknown }, working: WorkingTasks | undefined, node: string | undefined): boolean {
  return !t.owner && !!node && !!working && workingByTaskOn() && working.has(node);
}

/** A task as the hand-off's clock reads it: its status, and when it last changed. */
export type StampedTask = Pick<OrgTaskLike, 'id' | 'phase' | 'user_status'> & { completed_at?: string; user_status?: { at?: string } };

/**
 * When a task's state last changed: its completion, or when its status was last written (review
 * round 2, F2). Never its `updated_at`: any write (a note, a title, Walnut's bookkeeping) moves that,
 * and a stopped task written to now and then would keep the node's reply clock from ever running. Pure.
 */
const stampOf = (t: StampedTask): string => [t.completed_at, t.user_status?.at].filter((x): x is string => typeof x === 'string').sort().pop() ?? '';

/**
 * A task his request was handed to has its result in since `after` (ISO): it finished, or it handed
 * its result back to read (his status Done or To read), and changed after then. Pure.
 */
export function resultSince(t: StampedTask, after: string): boolean {
  const s = userStateOf(t);
  return (s === 'done' || s === 'read') && stampOf(t) > after;
}

/** What the reply clock of a hand-off reads of a task (thread-view.ts threadOverdue): working now, and when it last changed. */
export interface HandedWork { working: boolean; at?: string }
export type HandedWorkOf = (taskId: string) => HandedWork | undefined;

/**
 * The lookup the reply clock takes for the tasks a request was handed to, from the list of tasks as
 * it stands: working by the one rule above (userStateOf, as workingTaskIds). Pure.
 */
export function handedWorkOf(tasks: Iterable<StampedTask>): HandedWorkOf {
  const by = new Map<string, HandedWork>();
  for (const t of tasks) { const at = stampOf(t); by.set(t.id, { working: userStateOf(t) === 'working', ...(at ? { at } : {}) }); }
  return (id) => by.get(id);
}

let readHandedWork: () => HandedWorkOf | undefined = () => undefined;

/**
 * Where every reader of the reply clock that holds no list of tasks reads the handed work (review
 * round 2, F1): the server (org/handed-work-feed.ts, its live task list) and the web (its task store,
 * components/org/handed-work-feed.ts) each hand theirs in, as the switch above is. The one rule is
 * handedWorkOf; a reader with the list at hand passes its own.
 */
export function setHandedWorkRead(fn: () => HandedWorkOf | undefined): void { readHandedWork = fn; }

/** The handed work as the registered reader has it now; undefined when none is registered (a test, a tool). */
export const handedWorkNow = (): HandedWorkOf | undefined => readHandedWork();
