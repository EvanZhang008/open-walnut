/**
 * Which tasks keep Threads (threads-model.ts): the user's own requests to them, one thread per
 * subject. Main and every lead always do. Any other task keeps them once the user turned them on
 * in its ⋮ menu (Task.threads_on; 2026-11-18, the user, about a leader task whose asks piled up in
 * one chat: "we should be able to enable the thread for a leader, default off ... click the more
 * and select to open"). A router never does.
 *
 * Every place that files, reads, reminds or answers a node's threads asks this one function, never
 * org_role itself (tests/core/org/keeps-threads-ratchet.test.ts fails on a new raw check).
 */
import { switchesMoved } from '../switch-epoch.js';

/** The two fields that decide it (a Task, or the prompt builder's slice of one). */
export type ThreadKeeper = { org_role?: string; threads_on?: boolean; threads_only?: boolean };

/**
 * The experiment task_threads (2026-11-19, the user: "let's make all a thread, thread auto open for
 * all task"): every task keeps Threads unless the user turned them off for it (threads_on false).
 * Set by the status sync from the config on boot and on every config change (user-status-sync.ts).
 */
let everyTask = false;
/** Whether the status sync has read the switch yet: before that a task's Threads rules may only look off. */
let everyTaskRead = false;
export function setThreadsForEveryTask(on: boolean): void { if (on !== everyTask) switchesMoved(); everyTask = on; everyTaskRead = true; }
export function threadsForEveryTask(): boolean { return everyTask; }
export function threadsForEveryTaskRead(): boolean { return everyTaskRead; }
/** Tests: as in a server whose status sync has not read the switch yet. */
export function _resetThreadsForEveryTaskForTesting(): void { if (everyTask) switchesMoved(); everyTask = false; everyTaskRead = false; }

/**
 * The experiment threads_modes (2026-11-30, the user: "thread only mode ... don't track the normal
 * chat any more, talk straight to the thread"): the + menu's Threads row sets Off, On or Threads
 * only (Task.threads_only). Set from the config with the switches above (sessions/prompt-inputs.ts,
 * user-status-sync.ts); off, a task set to Threads only reads as On everywhere, and a leader's
 * threads_on is never read. A leader turned off keeps its place in the Org's flows (its teams'
 * threads still pop up past it to Main and Needs you, thread-popup.ts): only its own threads stop.
 */
let threadsModes = false;
export function setThreadsModes(on: boolean): void { if (on !== threadsModes) switchesMoved(); threadsModes = on; }
export function threadsModesOn(): boolean { return threadsModes; }

/**
 * The experiment threads (experimental.ts; 2026-12-16, the user: "the thread thing should be disable
 * for public customer, I think it is not ready"): Threads as a whole. Off, nobody keeps them: a task
 * reads as one with no Threads, and Main and every lead as one whose Threads he turned off (the
 * threads_modes path: its teams' threads go past it, its Brief and its away flow stay). Nothing on
 * disk is touched, so turning it on brings every thread back. Set from the config with the switches
 * above; before the first reading it is on, as every Walnut before the switch was.
 */
let threadsOn = true;
export function setThreadsOn(on: boolean): void { if (on !== threadsOn) switchesMoved(); threadsOn = on; }
export function threadsOnNow(): boolean { return threadsOn; }

/** Main or a lead: a node that keeps Threads whenever they are on for it, whatever its switches say now. */
export function threadsLeader(task: Pick<ThreadKeeper, 'org_role'> | null | undefined): boolean {
  return task?.org_role === 'main' || task?.org_role === 'lead';
}

export function keepsThreads(task: ThreadKeeper | null | undefined, forEveryTask = everyTask, modes = threadsModes, on = threadsOn): boolean {
  if (!task || !on) return false;
  // Under threads_modes the user can turn a leader's off too (2026-11-30, the design he agreed:
  // "leader 也能关"); before it a leader's threads_on is never read.
  if (task.org_role === 'main' || task.org_role === 'lead') return !(modes && task.threads_on === false);
  if (task.org_role) return false;
  return task.threads_on === true || (forEveryTask && task.threads_on !== false);
}

/**
 * Is the task's threads_on the user's own switch, so a row may carry it (task-projection.ts)? Any
 * task but a router; Main's and a lead's too, since threads_modes can turn theirs off or to Only.
 */
export function threadsSwitchable(task: ThreadKeeper | null | undefined): boolean {
  return !!task && (!task.org_role || threadsLeader(task));
}

/** Does this task keep Threads only (no chat of its own for him)? Only one that keeps Threads, under threads_modes. */
export function threadsOnlyFor(task: ThreadKeeper | null | undefined, modes = threadsModes, forEveryTask = everyTask): boolean {
  return modes && task?.threads_only === true && keepsThreads(task, forEveryTask, modes);
}

/**
 * Who hears that the user is away and has its letters of one absence threaded (user-away.ts,
 * away-thread.ts, morning-report.ts): any task that keeps Threads, and Main or a lead even with its
 * Threads turned off (threads_modes: only its own threads stop, its away flow stays; review 2026-11-30).
 */
export function hearsAway(task: ThreadKeeper | null | undefined, forEveryTask = everyTask): boolean {
  return threadsLeader(task) || keepsThreads(task, forEveryTask);
}

/**
 * The experiment ask_threads (2026-12-01, the user: a task's question for him is a thread of that
 * task): set from the config with the switches above (user-status-sync.ts, sessions/prompt-inputs.ts;
 * org/ask-threads.ts reads it fresh for a route).
 */
let askThreads = false;
export function setAskThreads(on: boolean): void { if (on !== askThreads) switchesMoved(); askThreads = on; }
export function askThreadsNow(): boolean { return askThreads; }

/**
 * Whether a task's own question lives on one of its threads (org/thread-report-ask.ts): a task that
 * is no Org node and keeps Threads, and with ask_threads on every such task, Threads off included.
 * One that does not keep Threads holds only the threads Walnut opened for its questions (the mark,
 * org/ask-threads.ts askThreadsServed); its other threads stay hidden.
 */
export function holdsAskThreads(task: ThreadKeeper | null | undefined, on = askThreads): boolean {
  if (!task || task.org_role) return false;
  return on || keepsThreads(task);
}

/** Main or a lead whose Threads the user turned off (threads_modes): its kept threads hold no subject open for its teams. */
export function leaderThreadsOff(task: ThreadKeeper | null | undefined, modes = threadsModes): boolean {
  return threadsLeader(task) && !keepsThreads(task, everyTask, modes);
}
