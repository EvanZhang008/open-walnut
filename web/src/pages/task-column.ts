/**
 * Where a task stands on Home's strip when it goes on in another session (a transfer's answer): the one place that decides
 * it, asked by MainPage for the Transfer window. A second column would push another task off the strip, and the two would
 * then fold into one at the wrong place.
 */
import type { Task } from '@open-walnut/core';
import { columnShowing } from '@/utils/open-session';
import { columnOfTask } from './advance-after-complete';
import type { SessionSlot } from './sessionColumns';

export interface StandingColumn {
  id: string;
  /** Its panel goes on to the session asked for. */
  goesOn: boolean;
}

/**
 * The column of the task that goes on from `from` in `to`, or null when none stands. Its panel may still show a session
 * before `from` (a reader it waits for), or be one further already, and is then left where it is. `to` the same as
 * `from` asks only where the task stands.
 */
export function standingColumn(strip: readonly SessionSlot[], task: Task | undefined, to: string, from: string): StandingColumn | null {
  const id = columnShowing(strip, to, from) ?? (task && columnOfTask(task, strip)?.id);
  if (!id) return null;
  const further = id !== from && id === task?.session_id;
  return { id, goesOn: id !== to && from !== to && !further };
}
