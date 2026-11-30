/**
 * What a task's row holds under it for the user, the same on every task list (Home's sections, the
 * other tabs): its own thread's card when its Needs you is its thread's (ThreadAskCard; 2026-11-30,
 * an ask and its thread are one object, drawn once), then its Action needed items (ActionNeeded).
 * Under the row, never inside it: the row is a button, and a box to type in cannot live in one.
 */
import type { Task } from '@open-walnut/core';
import { askThreadOf } from '@open-walnut/user-status';
import { ThreadAskCard } from '@/components/org/ThreadAskCard';
import { ActionNeeded } from './ActionNeeded';

/** Whether the row has anything for the user under it (a done task has none). */
export function rowHasAsks(task: Task, isDone: boolean): boolean {
  return !isDone && (!!task.user_status?.actions?.length || !!askThreadOf(task.user_status));
}

export function RowAsks({ task }: { task: Task }) {
  return (<>
    {askThreadOf(task.user_status) ? <ThreadAskCard task={task} /> : null}
    {task.user_status?.actions?.length ? <ActionNeeded task={task} /> : null}
  </>);
}
