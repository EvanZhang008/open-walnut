/**
 * Writes how the turn that took one trigger fire ended onto that fire's History row (fireLog
 * `answer`), for routines/trigger-answers.ts, which counts a trigger's fires answered with the
 * agent-ack line alone. Inside locked() + persist() like every write of the cron store, and it
 * emits no cron event: an audit field is not a lifecycle change.
 */
import type { CronServiceState, TriggerAuditEntry } from './types.js';
import { ensureLoaded, persist } from './store.js';
import { locked } from './timer.js';

/** What one try to record an answer found. */
export type FireAnswerWrite = 'recorded' | 'no-row' | 'answered' | 'no-trigger';

/**
 * The fire row `fire` names, by (epoch, seq): a batch's row carries its first fire's seq
 * (trigger-apply.ts `identity`). Pure: the new list with the answer set (and `ackNote` when that
 * fire carried the streak's line), or why not: no such row yet, or it has an answer already.
 */
export function withFireAnswer(
  list: TriggerAuditEntry[] | undefined,
  fire: { epoch?: string; seq: number },
  answer: 'ack' | 'words',
  ackNote = false,
): TriggerAuditEntry[] | 'no-row' | 'answered' {
  const at = Array.isArray(list) ? list.findIndex((e) => e.outcome === 'fired' && e.seq === fire.seq && (e.epoch ?? '') === (fire.epoch ?? '')) : -1;
  if (at < 0) return 'no-row';
  if (list![at]!.answer) return 'answered';
  return list!.map((e, i) => (i === at ? { ...e, answer, ...(ackNote ? { ackNote: true } : {}) } : e));
}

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
    const next = withFireAnswer(job.state?.fireLog, fire, answer, ackNote);
    if (typeof next === 'string') return next;
    job.state = { ...(job.state ?? {}), fireLog: next };
    await persist(state);
    return 'recorded';
  });
}
