/**
 * What one task asks the user now, as cards he answers where they stand: its own thread's card when
 * its Needs you is its thread's (ThreadAskCard: an ask and its thread are one object, drawn once),
 * then its Action needed items (ActionNeeded). Nothing when it asks nothing.
 *
 * Mounted under a task's row (RowAsks, which follows the lists' "Show thread cards") and by a
 * plugin's page beside the thing the task is about (plugins/views.tsx `TaskAsks`), so an answer is
 * the same card and the same write in both.
 *
 * Experiment ask_threads: its ask a thread holds (useHeldAskThread) is that thread's card, and its
 * own card is left out of the items; its other items (a prompt, an approval, a letter) still draw.
 * Until the thread is read, or once it is gone, the item draws as before.
 */
import type { Task } from '@open-walnut/core';
import { askThreadOf } from '@open-walnut/user-status';
import { ThreadAskCard, useHeldAskThread } from '@/components/org/ThreadAskCard';
import { ActionNeeded } from './ActionNeeded';

export function TaskAsks({ task }: { task: Task }) {
  const held = useHeldAskThread(task);
  const others = held ? (task.user_status?.actions ?? []).some((i) => i.id !== held.item) : !!task.user_status?.actions?.length;
  return (<>
    {askThreadOf(task.user_status) || held ? <ThreadAskCard task={task} held={held} /> : null}
    {others ? <ActionNeeded task={task} {...(held ? { accepts: (i: { id: string }) => i.id !== held.item } : {})} /> : null}
  </>);
}
