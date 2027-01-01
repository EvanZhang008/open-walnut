/**
 * A task's phase once its switch or move is done, when nothing runs in the session it is on now. A switch that stopped
 * a turn takes the session that turn ran in off the task, so that turn's end hands nothing back, and a new session with
 * nothing to answer has no turn of its own to end: the task read "in progress" beside an idle session until somebody
 * wrote to it. It is handed back as a finished turn hands it back. One with a message on its way in, or a turn
 * running, is left to that turn's own end.
 */
import { log } from '../../logging/index.js';

export async function handBackIdleAfterSwitch(taskId: string, sessionId: string): Promise<void> {
  try {
    const { getTask } = await import('../task-manager.js');
    if ((await getTask(taskId)).phase !== 'IN_PROGRESS') return;
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const rec = await getSessionByClaudeId(sessionId);
    const { turnHold } = await import('./turn-end-wait.js');
    if (!rec || (await turnHold(rec, { queue: true, owner: true })) !== 'free') return;
    const { applySessionPhase } = await import('../phase.js');
    await applySessionPhase(taskId, 'reconciler', 'engine-switch', { newPhase: 'NEED_ACTION', sessionId, shouldApply: (cur) => cur.phase === 'IN_PROGRESS' });
  } catch (err) {
    log.session.warn('engine switch: the phase of the task could not be settled', { taskId, sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}
