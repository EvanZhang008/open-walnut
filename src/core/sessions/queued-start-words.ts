/**
 * What a queued start (Task.start_queue, start-queue.ts) was to say, when its task got a session some
 * other way first: a move to another host brought one up, a person started it, another start won. The
 * start itself is over then, its words are not: they go into the session the task has now, once, as a
 * message. Before, the entry was dropped with its words and nobody was told (a trigger's alarm, queued
 * behind a full host while its task moved, was lost and its record went on saying it would be sent).
 */
import { createHash } from 'node:crypto';
import type { StartQueueEntry, Task } from '../types.js';
import { log } from '../../logging/index.js';
import { storedProgramCaller } from '../program-owner.js';

/**
 * `sent`: they are in the session's queue. `nothing`: there is nothing left to say (no words, or the
 * session is this start's own). `wait`: the task's session is on its way, ask again. `nobody`:
 * no session can take them.
 */
export type HandOver = { how: 'sent'; sessionId: string } | { how: 'nothing' } | { how: 'wait' } | { how: 'nobody' };

/** One id per queued start, so a pass a crash cut short sends its words once. */
export function queuedWordsId(taskId: string, at: string): string {
  return `qm-queued-${createHash('sha256').update(`${taskId}\u0000${at}`).digest('hex').slice(0, 20)}`;
}

export async function handOverQueuedWords(taskId: string, entry: StartQueueEntry): Promise<HandOver> {
  const words = (entry.routine?.message ?? entry.params.message)?.trim();
  if (entry.held_session || !words) return { how: 'nothing' };
  const { isSwitching } = await import('./switch-flight.js');
  if (isSwitching(taskId)) return { how: 'wait' };
  // Started, with its workspace still being made: its session comes, and takes them then.
  const { getTask } = await import('../task-manager.js');
  const ws = (await getTask(taskId)).workspace;
  if (ws?.pending_start && !ws.launch_error) return { how: 'wait' };
  const { conversationToContinue, continueTaskConversation } = await import('./task-session-claim.js');
  const record = (await conversationToContinue(taskId))?.record;
  if (!record) return { how: 'nobody' };
  const sessionId = record.claudeSessionId;
  if (entry.routine_session_id === sessionId) return { how: 'nothing' };
  const messageId = queuedWordsId(taskId, entry.at);
  if (entry.routine) {
    const { sendMessageToSession } = await import('../session-message-queue.js');
    await sendMessageToSession(sessionId, words, { source: 'routine-trigger', taskId, messageId, onceById: true });
  } else {
    const program = storedProgramCaller(entry.caller_program);
    await continueTaskConversation(record, {
      text: words, messageId, callerSid: entry.caller_sid, source: entry.source ?? 'start-queue',
      expectReply: entry.params.expectReply, replyTimeoutSecs: entry.params.replyTimeoutSecs,
      ...(entry.params.handsOn ? { handsOn: entry.params.handsOn } : {}), ...(program ? { callerProgram: program } : {}),
    }).catch((err: unknown) => {
      // Its asker sent the session these very words itself meanwhile: they are there.
      const said = (err as { detail?: { duplicate?: unknown; repeat?: unknown } } | null)?.detail;
      if (!said?.duplicate && !said?.repeat) throw err;
    });
  }
  log.session.info('queued start: its words went into the session the task has now', { taskId, sessionId, queuedAt: entry.at, trigger: entry.routine?.jobId });
  return { how: 'sent', sessionId };
}

/** The trigger whose queued fire this is; a clock routine's run has its own record (Task.routine_start) and hand-back. */
function triggerOf(task: Pick<Task, 'routine_start'>, entry: StartQueueEntry): string | undefined {
  return task.routine_start ? undefined : entry.routine?.jobId;
}

/** The trigger's record says where its queued fire went, in place of "waiting for a free slot". Never throws. */
export async function recordQueuedFireSent(task: Pick<Task, 'id' | 'routine_start'>, entry: StartQueueEntry, sessionId: string): Promise<void> {
  const jobId = triggerOf(task, entry);
  if (!jobId) return;
  const [{ getCronService }, { auditDelivery }] = await Promise.all([import('../../web/routes/cron.js'), import('../cron/trigger-audit.js')]);
  await getCronService()?.recordRunOutcome(jobId, {
    atMs: Date.parse(entry.at), outcome: 'fired',
    delivery: auditDelivery({ status: 'ok', retry: false, sessionId, summary: `task ${task.id}: sent to the session it has now; it got one while this waited for a free slot` }),
  }, task.id).catch((err: unknown) => log.cron.warn('trigger record not updated after its queued fire was sent', { jobId, error: err instanceof Error ? err.message : String(err) }));
}

/**
 * A trigger's queued fire reached nobody: its task hears so now, with the words, else that task's
 * lead (trigger-health.ts tellTriggerTeam). The record alone is read by no one. Never throws.
 */
export async function tellQueuedFireLost(task: Pick<Task, 'id' | 'routine_start'>, entry: StartQueueEntry, error: string): Promise<void> {
  const jobId = triggerOf(task, entry);
  if (!jobId) return;
  try {
    const [{ buildRoutineTroubleNotice, tellTriggerTeam }, { parseWalnutMessage }] = await Promise.all([
      import('../routines/trigger-health.js'), import('../peers/walnut-message-tag.js')]);
    const words = entry.routine!.message;
    const name = entry.routine!.sessionTitle ?? 'A trigger';
    await tellTriggerTeam({
      taskId: task.id, jobId, reach: 'team',
      text: (a) => buildRoutineTroubleNotice({
        title: `${name} fired at ${entry.at} and its message was not delivered`,
        body: `${error.replace(/[.\s]+$/, '')}. It will not be sent again. What it said:\n${Array.from(parseWalnutMessage(words)?.body ?? words).slice(0, 6_000).join('')}`,
      }, a),
    });
  } catch (err) {
    log.cron.warn('a lost queued fire could not be told', { jobId, taskId: task.id, error: err instanceof Error ? err.message : String(err) });
  }
}
