/**
 * Whether a session's task is held for the user now: it waits on him (its derived status reads
 * 'needs', user-status.ts) or it is snoozed (src/core/snooze.ts). A normal turn would move such a
 * task on his board (phase.ts: NEED_ACTION to IN_PROGRESS and back, an unread mark, a push), so held
 * notes reach it only in a quiet turn (held-notices-sweep.ts), and their kept row never goes out as a
 * normal row on its own (session-message-queue.ts markProcessing).
 */
export async function heldForUserNow(sessionId: string): Promise<boolean> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const taskId = (await getSessionByClaudeId(sessionId))?.taskId;
  if (!taskId) return false;
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  // A host replica whose copy of the task lags: held, so a held-notes row waits for the next message
  // rather than going alone as a normal turn (never lost). The leader holds the task store: not found is not held.
  if (!task) return (await import('../server-role.js')).isHostReplica();
  const { snoozedUntil } = await import('../snooze.js');
  return task.user_status?.state === 'needs' || !!snoozedUntil(task);
}
