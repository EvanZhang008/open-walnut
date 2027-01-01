/**
 * The start paths' side of one-session-per-task (one-session-per-task.ts):
 * before a new session is made for a task, the task's existing session is
 * either continued (it holds a conversation) or retired (its start failed
 * before a single turn ran, or its transcript is known lost).
 */
import type { SessionRecord } from '../types.js';
import { ACP_REDIRECT_PREFIX, sessionHasNoConversation, startNeverReachedHost, TaskSessionTakenError } from './one-session-per-task.js';
import { isSupersededSession } from './engine-switch-marker.js';
import { log } from '../../logging/index.js';

/** A start Walnut is still spawning: its row has no turn yet, but it is not dead. */
const SPAWN_WINDOW_MS = 5 * 60_000;

function stillSpawning(r: SessionRecord, now: number): boolean {
  if (r.status_reason !== 'awaiting_spawn') return false;
  const at = Date.parse(r.startedAt ?? '');
  return Number.isFinite(at) && now - at < SPAWN_WINDOW_MS;
}

/**
 * The task's active conversation (a start still spawning counts), or undefined
 * when the task is free for a new session. Sessions an engine switch replaced
 * are its history, never its conversation.
 *
 * Rows that never held a conversation are skipped. With `retire` (start paths
 * only, about to make the task's new session) they are also detached: unlinked
 * and kept in the task's `legacy_session_ids`, never deleted, because "no
 * conversation" is sometimes only a path mismatch on the host.
 */
export async function taskConversation(taskId: string, opts: { retire?: boolean } = {}): Promise<SessionRecord | undefined> {
  const { rows, empty } = await taskSessionRows(taskId);
  if (opts.retire) {
    for (const r of empty) await detachTaskSession(taskId, r.claudeSessionId, 'no conversation, replaced by a new start');
  }
  return rows
    .filter((r) => !empty.includes(r))
    .sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''))[0];
}

/**
 * The session a new message to this task continues: its conversation, or, while the task is moving to
 * another host or engine, the session it leaves (the message goes on with the task, switch-flight.ts).
 * A start path asks this, never taskConversation alone: mid-move that reads "free for a new session".
 */
export async function conversationToContinue(taskId: string, opts: { retire?: boolean } = {}): Promise<{ record: SessionRecord; moving: boolean } | undefined> {
  const { isSwitching, switchingFrom } = await import('./switch-flight.js');
  if (isSwitching(taskId)) {
    const { getSessionsForTask } = await import('../session-tracker.js');
    const from = (await getSessionsForTask(taskId)).find((r) => switchingFrom(r.claudeSessionId) === taskId);
    if (from) return { record: from, moving: true };
  }
  const record = await taskConversation(taskId, opts);
  return record ? { record, moving: false } : undefined;
}

/** The task's own session rows, and those of them that never held a conversation. */
export async function taskSessionRows(taskId: string): Promise<{ rows: SessionRecord[]; empty: SessionRecord[] }> {
  const { getSessionsForTask } = await import('../session-tracker.js');
  const now = Date.now();
  const rows = (await getSessionsForTask(taskId))
    .filter((r) => !r.archive_reason?.startsWith(ACP_REDIRECT_PREFIX) && !isSupersededSession(r));
  const empty = rows.filter((r) => sessionHasNoConversation(r) && !stillSpawning(r, now));
  if (!empty.some(startNeverReachedHost)) return { rows, empty };
  // Words sent to one that never ran still wait on it (a person's, typed while its host was away or
  // before they stopped it): they stay with the task, so the next start goes on under that session.
  const { queuesNow } = await import('../session-message-queue.js');
  const queues = await queuesNow();
  return { rows, empty: empty.filter((r) => !startNeverReachedHost(r) || !queues[r.claudeSessionId]?.length) };
}

/**
 * Unlink a session from its task and keep it as the task's history. The row
 * stays (with `legacyTaskId`), so nothing it held is lost.
 */
export async function detachTaskSession(taskId: string, sessionId: string, why: string): Promise<void> {
  const { updateSessionRecord } = await import('../session-tracker.js');
  await updateSessionRecord(sessionId, { taskId: '', legacyTaskId: taskId });
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => ({
    session_ids: (cur.session_ids ?? []).filter((sid) => sid !== sessionId),
    legacy_session_ids: [...new Set([...(cur.legacy_session_ids ?? []), sessionId])],
    ...(cur.session_id === sessionId ? { session_id: undefined } : {}),
    ...(cur.plan_session_id === sessionId ? { plan_session_id: undefined } : {}),
    ...(cur.exec_session_id === sessionId ? { exec_session_id: undefined } : {}),
  }), { source: 'one-session-per-task', push: false }).catch(() => { /* task gone */ });
  log.session.info('task session detached', { taskId, sessionId, why });
}

/** Throws TaskSessionTakenError unless the task can take a new session. */
export async function claimTaskForNewSession(taskId: string, attemptedSessionId = 'new'): Promise<void> {
  const existing = (await conversationToContinue(taskId, { retire: true }))?.record;
  if (existing) throw new TaskSessionTakenError(taskId, existing.claudeSessionId, attemptedSessionId);
}

/**
 * Continue the task's existing conversation with `text`: the one-session answer
 * to "start this task again". Unarchives it first (an archived session is a
 * closed tab, not a deleted conversation).
 */
export async function continueTaskConversation(
  record: SessionRecord,
  opts: {
    text: string; messageId?: string; callerSid?: string; expectReply?: boolean; replyTimeoutSecs?: number; handsOn?: string; source?: string;
    /** What started the task, when `source` says something else (task-start.ts keptStartSource): a person's Start ends their own Stop. */
    startSource?: string;
    /** The plugin job a caller `external` is, as its host vouched: the message names its App's job (session-send-core.ts). */
    callerJob?: import('../plugin-jobs/job-caller.js').VouchedJob;
    /** An outside program's sender key: into a task it created, the message is its own (core/program-owner.ts). */
    callerProgram?: import('../program-owner.js').ProgramCaller;
  },
): Promise<{ sessionId: string; requestId?: string; delivery: 'queued' | 'deferred'; waits?: import('./resume-pace.js').SentWait; handedOn?: string[]; handOnRefused?: { id: string; reason: string }[]; personStoppedAt?: string }> {
  const { updateSessionRecord } = await import('../session-tracker.js');
  // One its task is leaving stays archived: the message is held there and goes on with the task.
  const { switchingFrom } = await import('./switch-flight.js');
  if (record.archived && !switchingFrom(record.claudeSessionId)) {
    await updateSessionRecord(record.claudeSessionId, { archived: false, archive_reason: undefined });
  }
  if (opts.startSource && !opts.callerSid?.trim()) await (await import('./person-stop.js')).personStopHolds(record.claudeSessionId, opts.startSource, record);
  const { performSessionSend } = await import('./session-send-core.js');
  const sent = await performSessionSend({
    to: record.claudeSessionId,
    text: opts.text,
    callerSid: opts.callerSid,
    // A stable id: the same words sent again (a start queue pass cut short) are one message.
    ...(opts.messageId ? { messageId: opts.messageId, onceById: true as const } : {}),
    ...(opts.callerJob ? { callerJob: opts.callerJob } : {}),
    ...(opts.callerProgram ? { callerProgram: opts.callerProgram } : {}),
    ...(opts.source ? { source: opts.source } : {}),
    expectReply: opts.expectReply,
    replyTimeoutSecs: opts.replyTimeoutSecs,
    // Starting the task again: its answer is the whole task done (REPLY_TIMEOUT_BY_KIND).
    replyKind: 'start',
    ...(opts.handsOn ? { handsOn: opts.handsOn } : {}),
    force: true,
    reason: 'The task was started again; its one conversation continues here.',
  });
  return {
    sessionId: record.claudeSessionId, requestId: sent.requestId, delivery: sent.delivery,
    ...(sent.personStoppedAt ? { personStoppedAt: sent.personStoppedAt } : {}), ...(sent.waits ? { waits: sent.waits } : {}),
    ...(sent.handedOn ? { handedOn: sent.handedOn } : {}), ...(sent.handOnRefused ? { handOnRefused: sent.handOnRefused } : {}),
  };
}

/** Another session that already belongs to `taskId` (null = none). */
export async function otherTaskSessionIdFor(taskId: string, sessionId: string): Promise<string | null> {
  const { getDb } = await import('../session-db.js');
  const db = getDb();
  if (!db) return null;
  const { otherTaskSessionId } = await import('./one-session-per-task.js');
  return otherTaskSessionId(db, taskId, sessionId);
}
