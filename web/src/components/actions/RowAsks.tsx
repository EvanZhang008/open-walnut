/**
 * What a task's row holds under it for the user, the same on every task list (Home's sections, the
 * other tabs): its own thread's card when its Needs you is its thread's (ThreadAskCard; 2026-11-30,
 * an ask and its thread are one object, drawn once), then its Action needed items (ActionNeeded).
 * Under the row, never inside it: the row is a button, and a box to type in cannot live in one.
 *
 * Experiment ask_threads: its ask a thread holds (useHeldAskThread) is that thread's card, and its
 * own card is left out of the items; its other items (a prompt, an approval, a letter) still draw.
 * Until the thread is read, or once it is gone, the item draws as before.
 */
import type { Task } from '@open-walnut/core';
import { askThreadOf } from '@open-walnut/user-status';
import { ThreadAskCard, useHeldAskThread } from '@/components/org/ThreadAskCard';
import { ActionNeeded } from './ActionNeeded';

/** Whether the row has anything for the user under it (a done task has none). */
export function rowHasAsks(task: Task, isDone: boolean): boolean {
  return !isDone && (!!task.user_status?.actions?.length || !!askThreadOf(task.user_status));
}

export function RowAsks({ task }: { task: Task }) {
  const held = useHeldAskThread(task);
  const others = held ? (task.user_status?.actions ?? []).some((i) => i.id !== held.item) : !!task.user_status?.actions?.length;
  return (<>
    {askThreadOf(task.user_status) || held ? <ThreadAskCard task={task} /> : null}
    {others ? <ActionNeeded task={task} {...(held ? { accepts: (i: { id: string }) => i.id !== held.item } : {})} /> : null}
  </>);
}
