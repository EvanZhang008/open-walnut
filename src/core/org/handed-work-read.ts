/**
 * The handed work the reply clock reads (review round 2, F1): for a task a request was handed to,
 * whether it works now and when its state last changed (thread-at-work.ts handedWorkOf, the one
 * rule), and the registered reader every reader of the clock that holds no list of tasks asks
 * (thread-view.ts threadOverdue). The server (org/handed-work-feed.ts, its live task list) and the
 * web (its task store, components/org/handed-work-feed.ts) each hand theirs in; a reader with the
 * list at hand passes its own. No imports: thread-view.ts, which the web bundles, imports this, and
 * thread-at-work.ts's imports would bring the server's switches with it.
 * Guard: tests/core/org/reply-clock-readers-guard.test.ts.
 */

/** What the reply clock of a hand-off reads of a task: working now, and when it last changed. */
export interface HandedWork { working: boolean; at?: string }
export type HandedWorkOf = (taskId: string) => HandedWork | undefined;

let readHandedWork: () => HandedWorkOf | undefined = () => undefined;

/** Hand in where the handed work is read: the server's feed, or the web's. */
export function setHandedWorkRead(fn: () => HandedWorkOf | undefined): void { readHandedWork = fn; }

/** The handed work as the registered reader has it now; undefined when none is registered (a test, a tool). */
export const handedWorkNow = (): HandedWorkOf | undefined => readHandedWork();
