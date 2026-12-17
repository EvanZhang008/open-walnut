/**
 * Writes how the turn that took one trigger fire ended onto that fire's History row (fireLog
 * `answer`), for routines/trigger-answers.ts, which counts a trigger's fires answered with the
 * agent-ack line alone. Inside locked() + persist() like every write of the cron store, and it
 * emits no cron event: an audit field is not a lifecycle change.
 */
import type { CronServiceState, TriggerAuditEntry } from './types.js';
import { ensureLoaded, persist } from './store.js';
import { locked } from './timer.js';

/**
 * The fire row `fire` names, by (epoch, seq): a batch's row carries its lowest seq. Pure: a new
 * list with the answer set, or null when no fired row matches or it already has one.
 */
export function withFireAnswer(
  list: TriggerAuditEntry[] | undefined,
  fire: { epoch?: string; seq: number },
  answer: 'ack' | 'words',
): TriggerAuditEntry[] | null {
  if (!Array.isArray(list)) return null;
  const at = list.findIndex((e) => e.outcome === 'fired' && e.seq === fire.seq && (e.epoch ?? '') === (fire.epoch ?? ''));
  if (at < 0 || list[at]!.answer) return null;
  return list.map((e, i) => (i === at ? { ...e, answer } : e));
}

export async function recordFireAnswer(
  state: CronServiceState,
  id: string,
  fire: { epoch?: string; seq: number },
  answer: 'ack' | 'words',
): Promise<boolean> {
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const job = state.store?.jobs.find((j) => j.id === id);
    const next = job ? withFireAnswer(job.state?.fireLog, fire, answer) : null;
    if (!job || !next) return false;
    job.state = { ...(job.state ?? {}), fireLog: next };
    await persist(state);
    return true;
  });
}
