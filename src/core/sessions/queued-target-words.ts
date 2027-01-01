/**
 * What the sender of a message to a task whose start still waits reads at once: the message went
 * nowhere, since when the start waits, why, how many go before it and what the sender can do. A bare
 * "not started, use task_start" sent the sender to a start that only waited again.
 */
import { clause } from '../../utils/format.js';
import { FIXES_HOST_HINT, roomWaitFacts } from '../../lib/room-wait-words.js';
import { thisMachine } from '../own-machine.js';
import type { SessionStartResult } from './task-start.js';

export async function queuedTargetWords(taskId: string): Promise<{ words: string; queued: NonNullable<SessionStartResult['queued']> } | null> {
  const task = await (await import('../task-manager.js')).getTask(taskId);
  // A held message is no start: its session is there and takes this one behind it.
  if (!task.start_queue || task.start_queue.held_session) return null;
  const queued = (await (await import('./start-queue.js')).queuedStartResult(task)).queued!;
  const { hostDisplayNameFor } = await import('../hosts/host-display-name.js');
  const waits = `Its start waits (${roomWaitFacts(queued)})`;
  const why = task.start_queue.wait_for_slot
    ? `no room on ${queued.host === '__local__' ? thisMachine() : await hostDisplayNameFor(queued.host)} (${clause(queued.reason)})` : clause(queued.reason);
  return {
    queued,
    words: `Task "${task.title}" (${task.id}) has not started yet, so your message was not delivered. ${waits}: ${clause(why)}. `
      + `Walnut starts it by itself; send this again once task_get shows it running.${task.start_queue.wait_for_slot ? ` ${FIXES_HOST_HINT}` : ''}`,
  };
}
