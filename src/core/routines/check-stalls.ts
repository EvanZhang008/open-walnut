/**
 * A trigger whose host is linked and that has not checked for more than two of its periods says
 * so to its owner, so that a stall is known without anyone having to watch the trigger's last
 * check time. A trigger's checks are reported by its host; while the host's link or this Walnut was down, no report could come,
 * and those that ran then come with the next configure (providers/trigger-unsent-checks.ts): so
 * only a window in which the link was up the whole time and this machine never woke counts.
 * Told once per stall (until a newer check comes), the way a missed run is (missed-runs.ts).
 * A check in a task's pod is no member: the pod sleeps with no outage of its link on record, and this notice
 * would wake it after every sleep. host-away.ts tells of that one, without waking it. A stall on a pod that is up is told by nobody: only an explicit `host` puts a check there.
 */
import { noteWatchTold } from '../watch-guard/told.js';
import { log } from '../../logging/index.js';
import type { CronJob } from '../cron/types.js';
import { routineOwnerChain } from '../cron/run-log.js';
import { linkUpThroughout } from '../../providers/host-link-ledger.js';
import { lastHostSignalAt } from '../../providers/daemon-reconnect-cause.js';
import { CHECK_ERROR_BACKOFF_MS, MAX_CONSECUTIVE_CHECK_ERRORS } from '../../providers/trigger-check-core.js';

/** Past two periods, this much more before a stall counts: a check's own time and a late tick. */
export const CHECK_STALL_GRACE_MS = 5 * 60_000;

export interface CheckStall { lastMs: number; overdueMs: number; everyMs: number; host: string }

/** The stall of `job` at `now`, or null: it checked lately, it is not a periodic check, or its host's link was not up throughout. */
export function checkStallOf(job: CronJob, now: number, linkUp: (host: string, from: number, to: number) => boolean): CheckStall | null {
  if (!job.enabled || !job.check || job.schedule.kind !== 'every') return null;
  if (!(job.schedule.everyMs > 0)) return null;
  // A check failing in a row runs on the host's backoff, as the daemon paces it (daemon-trigger-runs.ts triggerCadenceMs).
  const everyMs = (job.state.consecutiveErrors ?? 0) >= MAX_CONSECUTIVE_CHECK_ERRORS
    ? Math.max(job.schedule.everyMs, CHECK_ERROR_BACKOFF_MS) : job.schedule.everyMs;
  const lastMs = job.state.lastCheck?.atMs ?? job.state.expectFromMs ?? job.createdAtMs;
  if (!Number.isFinite(lastMs)) return null;
  const overdueMs = now - lastMs;
  if (overdueMs <= 2 * everyMs + CHECK_STALL_GRACE_MS) return null;
  const host = job.check.host;
  if (!linkUp(host, lastMs, now)) return null;
  return { lastMs, overdueMs, everyMs, host };
}

/** The owner's notice. */
export function checkStallNotice(job: Pick<CronJob, 'id' | 'name'>, stall: CheckStall): string {
  const mins = (ms: number) => Math.round(ms / 60_000);
  return [
    `Your trigger "${job.name}" (${job.id}) has not reported a check for ${mins(stall.overdueMs)} minutes, more than two of its ${mins(stall.everyMs)}-minute periods, `
      + `while its host ${stall.host} stayed linked the whole time. Its last check was at ${new Date(stall.lastMs).toISOString()}.`,
    `Look at its host's trigger log (its "trigger run" lines for ${job.id}) or run its line now with trigger_test (walnut tools call trigger_list '{"name":"${job.id}","full":true}' shows it).`,
  ].join('\n');
}

export interface CheckStallDeps {
  jobs(): Promise<CronJob[]>;
  linkUp(host: string, from: number, to: number): boolean;
  tellTeam(input: { taskId: string; job: CronJob; stall: CheckStall }): Promise<boolean>;
  mainTaskId(): Promise<string | undefined>;
  now(): number;
}

/** Last check time told per trigger: a stall is told once, until a newer check comes. */
const told = new Map<string, number>();

/** One pass: tell each new stall. Returns how many were told. */
export async function noticeCheckStallsOnce(deps: CheckStallDeps = defaultDeps()): Promise<number> {
  const now = deps.now();
  const main = await deps.mainTaskId();
  let n = 0;
  for (const job of await deps.jobs()) {
    const stall = checkStallOf(job, now, deps.linkUp);
    if (!stall || told.get(job.id) === stall.lastMs) continue;
    told.set(job.id, stall.lastMs);
    let reached = false;
    for (const taskId of routineOwnerChain(job, main)) {
      if ((reached = await deps.tellTeam({ taskId, job, stall }))) break;
    }
    log.cron.warn('trigger has not checked for over two periods', {
      jobId: job.id, jobName: job.name, host: stall.host, lastCheck: new Date(stall.lastMs).toISOString(),
      overdueMin: Math.round(stall.overdueMs / 60_000), told: reached ? 'owner' : 'nobody (Routines page and Health only)',
    });
    n++;
  }
  return n;
}

/** Test seam. */
export function resetCheckStallsForTest(): void { told.clear(); }

/** Whether `host`'s link was up through all of [from, to], as far as this machine could see. */
export function checkLinkUp(host: string, from: number, to: number): boolean {
  // This machine slept or changed network inside the window: its links did not see it all.
  if (lastHostSignalAt() >= from) return false;
  return linkUpThroughout(host, from, to);
}

function defaultDeps(): CheckStallDeps {
  return {
    jobs: async () => offPods(await primaryRoutineJobs()),
    linkUp: checkLinkUp,
    async tellTeam({ taskId, job, stall }) {
      const { tellTriggerTeam } = await import('./trigger-health.js');
      const out = await tellTriggerTeam({ taskId, jobId: job.id, host: stall.host, reach: 'team', text: () => checkStallNotice(job, stall) });
      await noteWatchTold('trigger-stalled', job.id, stall.lastMs, out);
      return out.to !== null;
    },
    mainTaskId: primaryMainTaskId,
    now: () => Date.now(),
  };
}

/** Those of `jobs` whose check runs on no task's pod. Whoever asks checkStallOf asks it of these only. */
export async function offPods(jobs: CronJob[]): Promise<CronJob[]> {
  const { getConfig } = await import('../config-manager.js');
  const { taskOfPodRow } = await import('../pods/checks.js');
  const { POD_NAME_RE } = await import('../../pods/protocol.js');
  const config = await getConfig({ view: true });
  // A pod that is gone has no row left, only its name.
  const onPod = (host: string | undefined) => !!host && (taskOfPodRow(config, host) !== undefined || (POD_NAME_RE.test(host) && !config.hosts?.[host]));
  return jobs.filter((j) => !onPod(j.check?.host));
}

/** The enabled routines as the primary records them; none on a follower, whose copy is not where checks and runs are recorded. */
export async function primaryRoutineJobs(): Promise<CronJob[]> {
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return [];
  const { getCronService } = await import('../../web/routes/cron.js');
  const service = getCronService();
  return service ? service.list({ includeDisabled: false }) : [];
}

/** The org's Main now: the last of a routine's owner chain (cron/run-log.ts routineOwnerChain). */
export async function primaryMainTaskId(): Promise<string | undefined> {
  const { currentMainTaskId } = await import('./routine-owner.js');
  return currentMainTaskId();
}
