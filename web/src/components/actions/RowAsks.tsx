/**
 * What a task's row holds under it for the user, the same on every task list (Home's sections, the
 * other tabs): its asks as cards (TaskAsks), while the lists show cards at all.
 * Under the row, never inside it: the row is a button, and a box to type in cannot live in one.
 */
import type { Task } from '@open-walnut/core';
import { TaskAsks } from './TaskAsks';
import { useRowCardsSwitch } from './useRowCards';

export function RowAsks({ task }: { task: Task }) {
  // Hidden cards draw nothing, even where a list mounts this without asking useRowHasAsks first.
  if (!useRowCardsSwitch().shown) return null;
  return <TaskAsks task={task} />;
}
