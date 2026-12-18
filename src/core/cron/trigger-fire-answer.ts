/**
 * Writes how the turn that took one trigger fire ended onto that fire's History row (fireLog
 * `answer`), for routines/trigger-answers.ts, which counts a trigger's fires answered with the
 * agent-ack line alone. Inside locked() + persist() like every write of the cron store, and it
 * emits no cron event: an audit field is not a lifecycle change.
 */
import type { CronServiceState } from './types.js';
import { fireAnswerRefusal, withFireAnswer } from './trigger-audit.js';
import { ensureLoaded, persist } from './store.js';
import { locked } from './timer.js';

/** What one try to record an answer found. */
export type FireAnswerWrite = 'recorded' | 'no-row' | 'answered' | 'no-trigger';

export async function recordFireAnswer(
  state: CronServiceState,
  id: string,
  fire: { epoch?: string; seq: number },
  answer: 'ack' | 'words',
  ackNote = false,
): Promise<FireAnswerWrite> {
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const job = state.store?.jobs.find((j) => j.id === id);
    if (!job) return 'no-trigger';
    const refused = fireAnswerRefusal(job.state?.fireLog, fire);
    if (refused) return refused;
    job.state = { ...(job.state ?? {}), fireLog: withFireAnswer(job.state?.fireLog, fire, answer, ackNote) };
    await persist(state);
    return 'recorded';
  });
}
