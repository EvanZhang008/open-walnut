/**
 * What a subtask that parked itself (`waiting`) waits on, for the notice its parent gets
 * (subtask-notices.ts) and the node that follows it (org-follow.ts). A park whose turn was only an
 * agent-ack is told too, in one line: the status push may say the same move, but its line is in memory
 * until it settles and gives way to a notice told a moment before, so it never stands for this one.
 */
import type { SubtaskNotice } from './subtask-notices.js';
import type { Task } from '../types.js';
import { workStatusOf } from '../user-status.js';

/** What the task's work waits on, beside a question it may hold open; undefined when its status does not say it waits. Pure. */
export function waitingOnOf(task: Pick<Task, 'user_status'> | null | undefined): string | undefined {
  const s = task ? workStatusOf(task) : undefined;
  return s?.state === 'waiting' && !task?.user_status?.transient ? s.waitingOn ?? '' : undefined;
}

async function storedWaitingOn(taskId: string): Promise<string | undefined> {
  try {
    const { getTask } = await import('../task-manager.js');
    return waitingOnOf(await getTask(taskId));
  } catch {
    return undefined;
  }
}

/** `notices`, each park with what it waits on: said when its turn wrote nothing (envelope-kit.ts). */
export async function withWaitingOn(notices: readonly SubtaskNotice[]): Promise<SubtaskNotice[]> {
  const out: SubtaskNotice[] = [];
  for (const n of notices) {
    const waitingOn = n.kind === 'waiting' ? await storedWaitingOn(n.child.id) : undefined;
    out.push(waitingOn === undefined ? n : { ...n, waitingOn });
  }
  return out;
}
