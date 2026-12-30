/** What a task's first session is told, and what is over, when a move chose its host before it started (move-unstarted.ts). */
import type { Task } from '../types.js';
import { usedUpStart } from '../sessions/kept-start.js';
import { normalizeHost } from './planner.js';

/** What leads the first message of a start on the host the task was moved to: what went along, what did not. */
export function movedHereNote(task: Pick<Task, 'start_host'>, host: string | undefined): string {
  const at = task.start_host;
  const wentAlong = at?.note;
  return wentAlong && normalizeHost(host) === at.host ? `This task was moved to this host before it started. What went along:\n${wentAlong}\n\n` : '';
}

/** The task has its session now: the choice is used up, wherever that session runs. */
export async function useUpStartHost(taskId: string): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => (cur.start_host || cur.start_choices ? usedUpStart(cur) : null), { source: 'task-start', emitEvent: true });
}
