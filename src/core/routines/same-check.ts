/**
 * The armed triggers that already run the same check for the same task on the same host, so a new
 * one would fire beside them on every change (trigger_create says so in a WARNING).
 *
 * 2026-12-07, the org reflection: a session told that nothing would wake it read its armed watch as
 * gone (its last check said `"idle": true`, which the status does not count as a wake) and armed a
 * second trigger with the very same script a minute later; both would fire together.
 */
import type { CronJob } from '../cron/types.js';
import { wakesTask } from './routine-wake-target.js';

/** A check with no host runs on this machine. */
const LOCAL_HOST = '__local__';

export interface SameCheck { id: string; name: string }

/** The trigger's own check, as the duplicate rule compares it. */
export interface CheckKey { run: string; host: string; cwd: string; target: string }

/** The task a trigger delivers into (a session or router executor), or undefined: the one rule routine-wake-target.ts keeps. */
function targetOf(job: Pick<CronJob, 'executor'>): string | undefined {
  const t = (job.executor?.config as { target?: unknown } | undefined)?.target;
  return wakesTask(job) && typeof t === 'string' ? t : undefined;
}

/** Armed jobs among `jobs` with the same run line, host, directory and target task as `key`. Pure. */
export function sameCheckTriggers(jobs: readonly CronJob[], key: CheckKey): SameCheck[] {
  const run = key.run.trim();
  if (!run) return [];
  return jobs
    .filter((j) => j.enabled && !!j.check && j.check.run.trim() === run && (j.check.host || LOCAL_HOST) === (key.host || LOCAL_HOST)
      // A relative script in another directory is another script (as trigger-api.ts recentTestRun compares them).
      && (j.check.cwd ?? '') === key.cwd && targetOf(j) === key.target)
    .map((j) => ({ id: j.id, name: j.name }));
}

/** The same, read from the routine store now. Never throws: a store it cannot read finds none. */
export async function sameCheckNow(key: CheckKey): Promise<SameCheck[]> {
  try {
    const { listRoutines } = await import('./routines-core.js');
    const { jobs } = await listRoutines(false, { kept: true });
    return sameCheckTriggers(jobs as CronJob[], key);
  } catch {
    return [];
  }
}

/** trigger_create's warning for them, '' when none. Pure. */
export function sameCheckWarning(same: readonly SameCheck[], host: string): string {
  if (!same.length) return '';
  const ids = same.map((s) => `${s.id} ("${s.name}")`).join(', ');
  return `${same.length === 1 ? 'Trigger' : 'Triggers'} ${ids} of the same task already ${same.length === 1 ? 'runs' : 'run'} this same check on ${host}, armed: `
    + 'the new one fires beside it on every change. Keep one: trigger_delete the copy you do not want, or trigger_update the old one instead of arming another.';
}
