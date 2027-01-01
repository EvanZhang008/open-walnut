/**
 * The one place every status of a task this page hears from the server passes: a live event (hooks/useTasks.ts) and every read of a
 * task, the full list and one by its id too (tasks.ts seedTask, seedTasks). An event can be missed, while the link is down; the read
 * after it says the same. With `asOf`, the moment that answer was asked for: an older read can come in after a newer event.
 */
import type { Task } from '@open-walnut/core';
import type { ActionItem } from '@open-walnut/user-status';

type Ear = (taskId: string, asks: readonly ActionItem[], asOf: number) => void;
const ears = new Set<Ear>();
export const onTasksHeard = (ear: Ear): void => { ears.add(ear); };

export function tasksHeard(tasks: readonly Pick<Task, 'id' | 'user_status'>[], asOf: number = performance.now()): void {
  for (const ear of ears) for (const t of tasks) if (t.user_status) ear(t.id, t.user_status.actions ?? [], asOf);
}

const ASKED = new WeakMap<object, number>();
/** The answer `body` was asked for at `at` (performance.now), as its request left (client.ts). */
export const noteAskedAt = (body: unknown, at: number): void => { if (body && typeof body === 'object') ASKED.set(body, at); };
export const askedAt = (body: object): number | undefined => ASKED.get(body);
