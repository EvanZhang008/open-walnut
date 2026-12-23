/**
 * A routine run that did not happen is told to whoever owns the routine (cron/run-log.ts decides
 * what was missed). 2026-11-08: the daily org reflection did not run, and nobody knew until a
 * reflection the next day found no task for it.
 *
 * Every few minutes the primary looks at each routine's missed runs and tells, once per missed
 * slot: the routine's owner task (or its lead, when the owner has no session), the way a failing
 * trigger is told (trigger-health.ts), never the user. The task is the first of the routine's
 * owner, the task it delivers into now, and the org's Main that can be reached
 * (cron/run-log.ts routineOwnerChain); only a routine with none of them (a Walnut whose org was
 * never used) goes on the user's notifications. Either way the Routines page shows it.
 * The notice says how to run the missed one now and how to set it aside.
 *
 * A routine whose clock a host holds (clock-handover.ts) runs there and is reported here: while this
 * machine slept or the host's link was down, its runs could not be reported yet, and the host sends
 * them when the link is back. Its slots are judged only once the link has been up a while with no
 * wake on this machine (hostReportsIn). 2026-12-11: a lid-shut Mac's dark wake at 04:21Z judged the
 * daily reflection's 04:00Z slot missed; clouddev had run it at 04:00:35Z and its report came at
 * 04:49:18Z, after the real wake, so the owner was told of a run that happened and its dismiss was
 * refused (409). Ratchet: tests/core/routines/missed-runs-host-clock.test.ts.
 */

import { noteWatchTold } from '../watch-guard/told.js';
import { log } from '../../logging/index.js';
import type { CronJob } from '../cron/types.js';
import { missedRuns, routineOwnerChain, type MissedRun } from '../cron/run-log.js';
import { pointInTime } from '../time-words.js';
import { slotWords } from '../cron/trigger-timing.js';
import { linkUpThroughout } from '../../providers/host-link-ledger.js';
import { loopFailed, watchLoop } from '../watch-guard/loops.js';
import { lastHostSignalAt, ownWakeExplains } from '../../providers/daemon-reconnect-cause.js';

export const MISSED_SWEEP_MS = 5 * 60_000;
const FIRST_SWEEP_MS = 90_000;
/**
 * How long a host's link stays up, with no wake or network change on this machine, before what its
 * clock ran is taken as reported: a host sends its unsent runs within seconds of a link coming back
 * (2026-12-11: 6 s, and again 31 s later after a lost ack).
 */
export const HOST_REPORTS_SETTLE_MS = 3 * 60_000;

/**
 * Whether the runs of a clock `host` holds have all reached this server by `now`: its link has been
 * up the last HOST_REPORTS_SETTLE_MS as this process saw it, and this machine did not wake or change
 * network in that time. Unknown (no link seen yet) is false: the next sweep looks again.
 */
export function hostReportsIn(host: string, now: number): boolean {
  const from = now - HOST_REPORTS_SETTLE_MS;
  if (ownWakeExplains(now) || lastHostSignalAt() >= from) return false;
  return linkUpThroughout(host, from, now, now);
}

/**
 * The slot's time as Walnut writes a point in time ("Nov 8, 8:00 AM"; a notice is kept, so never
 * "today"). A routine on another zone than this server's (the user's Mac) says it in its own zone,
 * named: "Nov 8, 8:00 AM PST".
 */
export function slotLabel(job: Pick<CronJob, 'schedule'>, slotMs: number): string {
  const tz = job.schedule.kind === 'cron' && job.schedule.tz ? job.schedule.tz : undefined;
  if (!tz || tz === Intl.DateTimeFormat().resolvedOptions().timeZone) return pointInTime(slotMs, { dated: true }) || new Date(slotMs).toISOString();
  return slotWords(slotMs, tz, { year: 'other' });
}

/** A reason as one sentence: its own full stop kept, one added when it has none. */
export function sentence(text: string): string {
  const t = text.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** The owner's notice: what was missed, why, and the two ways on. */
export function missedRunNotice(job: Pick<CronJob, 'id' | 'name' | 'schedule'>, missed: MissedRun[], about: 'owner' | 'lead'): string {
  const whose = about === 'owner' ? 'Your routine' : 'The routine';
  const lines = missed.map((m) => `- ${slotLabel(job, m.slotMs)} (${new Date(m.slotMs).toISOString()}): ${m.reason}`);
  const first = missed[0];
  return [
    `${whose} "${job.name}" (${job.id}) missed ${missed.length === 1 ? 'a run' : `${missed.length} runs`}; nothing ran in ${missed.length === 1 ? 'its place' : 'their place'}:`,
    ...lines,
    `To run it now for that time: walnut tools call api '{"method":"POST","path":"/api/routines/${job.id}/run","body":{"catchUpMs":${first.slotMs}}}'.`,
    `To set it aside (no run): walnut tools call api '{"method":"POST","path":"/api/routines/${job.id}/missed/dismiss","body":{"slotMs":${first.slotMs}}}'.`,
    `Its run history is "runLog" in walnut tools call api '{"method":"GET","path":"/api/routines/${job.id}"}'. The Routines page shows it too.`,
  ].join('\n');
}

type Service = {
  list(opts?: { includeDisabled?: boolean }): Promise<CronJob[]>;
  markMissed(id: string, mark: { told?: number[] }): Promise<CronJob | null>;
};

export interface MissedRunDeps {
  service(): Promise<Service | null>;
  tellTeam(input: { taskId: string; job: CronJob; missed: MissedRun[] }): Promise<boolean>;
  bell(input: { job: CronJob; missed: MissedRun[] }): Promise<void>;
  /** The org's Main now, the owner of a routine that has none and delivers into no task. */
  mainTaskId(): Promise<string | undefined>;
  /** Whether a host's reports are in (hostReportsIn); absent, every host's are. */
  hostReportsIn?(host: string, now: number): boolean;
  now(): number;
}

/** One pass: tell each routine's new missed runs. Returns how many routines were told about. */
export async function noticeMissedRunsOnce(deps: MissedRunDeps = defaultDeps()): Promise<number> {
  const service = await deps.service();
  if (!service) return 0;
  const now = deps.now();
  const main = await deps.mainTaskId();
  let told = 0;
  for (const job of await service.list({ includeDisabled: false })) {
    const known = new Set(job.state.missedToldMs ?? []);
    const fresh = missedRuns(job, now).filter((m) => !known.has(m.slotMs));
    if (!fresh.length) continue;
    // Its clock is on a host whose runs may not have been reported yet: judged at a later sweep, never told now.
    const clockHost = job.state.clockHost;
    if (clockHost && deps.hostReportsIn && !deps.hostReportsIn(clockHost, now)) continue;
    // Recorded first: a notice that fails is not retried every five minutes into a session.
    await service.markMissed(job.id, { told: fresh.map((m) => m.slotMs) });
    const chain = routineOwnerChain(job, main);
    // Its owner, else the task it delivers into, else Main: the first that can be told. Never the
    // user while one of them exists; a routine with none is the user's own.
    let owner: string | undefined;
    let reached = false;
    for (const taskId of chain) {
      owner = taskId;
      if ((reached = await deps.tellTeam({ taskId, job, missed: fresh }))) break;
    }
    if (!chain.length) await deps.bell({ job, missed: fresh });
    log.cron.warn('routine missed a run', {
      jobId: job.id, jobName: job.name, slots: fresh.map((m) => new Date(m.slotMs).toISOString()),
      reasons: fresh.map((m) => m.reason), told: owner ? (reached ? 'owner' : 'nobody (Routines page only)') : 'notifications',
      ...(owner ? { ownerTaskId: owner } : {}),
    });
    told++;
  }
  return told;
}

function defaultDeps(): MissedRunDeps {
  return {
    async service() {
      const { getCronService } = await import('../../web/routes/cron.js');
      return getCronService();
    },
    async tellTeam({ taskId, job, missed }) {
      const { tellTriggerTeam } = await import('./trigger-health.js');
      const out = await tellTriggerTeam({
        taskId, jobId: job.id, reach: 'team',
        text: (a) => missedRunNotice(job, missed, a.kind === 'owner' ? 'owner' : 'lead'),
      });
      await noteWatchTold('routine-missed', job.id, missed[0]!.slotMs, out);
      return out.to !== null;
    },
    async bell({ job, missed }) {
      const { addNotification } = await import('../notifications/store.js');
      const first = missed[0];
      await addNotification({
        kind: 'cron', severity: 'warning',
        title: `Routine "${job.name}" missed ${missed.length === 1 ? 'a run' : `${missed.length} runs`}`,
        body: `${slotLabel(job, first.slotMs)}: ${sentence(first.reason)} Open Routines to run it now or set it aside.`,
        dedupKey: `routine-missed:${job.id}:${first.slotMs}`,
      });
    },
    async mainTaskId() {
      const { currentMainTaskId } = await import('./routine-owner.js');
      return currentMainTaskId();
    },
    hostReportsIn,
    now: () => Date.now(),
  };
}

/** The primary's sweep. */
export function startMissedRunSweep(): { stop: () => void } {
  let stopped = false;
  let running = false;
  const beat = watchLoop('routine-sweeps', MISSED_SWEEP_MS);
  const run = (): void => {
    if (stopped || running) return;
    running = true;
    const failed = (what: string) => (err: unknown): void => {
      loopFailed('routine-sweeps', err);
      log.cron.warn(`${what} failed`, { error: err instanceof Error ? err.message : String(err) });
    };
    void beat.pass(() => noticeMissedRunsOnce()
      .catch(failed('missed-run sweep'))
      // A periodic check that stopped reporting while its host stayed linked (check-stalls.ts).
      .then(() => import('./check-stalls.js').then((m) => m.noticeCheckStallsOnce()))
      .catch(failed('check-stall sweep'))
      // A trigger or routine whose host is out of reach, which no notice above can tell (host-away.ts).
      .then(() => import('./host-away.js').then((m) => m.noticeHostAwayOnce()))
      .catch(failed('host-away sweep'))
      // Every kind of watch that is still broken after its first notice, or that no notice covers (watch-guard/).
      .then(() => import('../watch-guard/run.js').then((m) => m.runWatchPassNow()))
      .catch(failed('watch pass')))
      .finally(() => { running = false; });
  };
  const first = setTimeout(run, FIRST_SWEEP_MS);
  first.unref?.();
  const every = setInterval(run, MISSED_SWEEP_MS);
  every.unref?.();
  return { stop: () => { stopped = true; beat.stop(); clearTimeout(first); clearInterval(every); } };
}
