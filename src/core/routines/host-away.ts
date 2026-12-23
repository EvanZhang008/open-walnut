/**
 * A trigger or routine that runs on a host Walnut cannot reach is told to its team (2026-12-17: the
 * "TestFlight from main" trigger ran on a laptop host that went offline at 12-15 00:04Z; for two and a
 * half days no build reached TestFlight, 13 iOS commits piled up on main, and nobody was told until
 * another task wanted a build).
 *
 * Every job that runs on a host's own clock is a member of this class: a check trigger (`check.host`,
 * the host's Walnut server runs the check) and a clock routine a host holds (`state.clockHost`). While
 * that host's link is down nothing reports, so no failure, stall (check-stalls.ts) or missed run
 * (missed-runs.ts, which waits for the host's reports) is ever told: those notices all need the host.
 * This sweep is the one that does not. JOB_HOST_FIELDS lists every field that puts a job on a host;
 * tests/core/routines/host-away.test.ts reads cron/types.ts and fails when a new one appears.
 *
 * Told: once per silence (the time since the job last reported), when its host is down now, the
 * link was down for HOST_AWAY_TELL_MS of that silence counted in this Walnut's own awake, running time
 * (this machine's sleep or a server restart is not the host's outage; a link that flaps adds up), and
 * a run came due in it. A day, so a laptop host shut every night is not told every morning. The owner
 * chain hears it (cron/run-log.ts routineOwnerChain), each task through tellTriggerTeam with the away
 * host left out: a session on that host cannot read it, so the task above it (its lead) is told
 * instead. Walnut tells rather than moves the job: a check reads its own host's files and tools, so
 * only the team knows where it can run.
 */
import { noteWatchTold } from '../watch-guard/told.js';
import path from 'node:path';
import { log } from '../../logging/index.js';
import { WALNUT_HOME } from '../../constants.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import type { CronJob } from '../cron/types.js';
import { routineOwnerChain } from '../cron/run-log.js';
import { scheduleNextRunAtMs } from '../cron/jobs.js';
import type { TriggerNoticeAudience } from './trigger-health.js';
import { linkDownIntervals, linkDownSince } from '../../providers/host-link-ledger.js';
import { awakeBetween, lastWokeAt, serverDownIntervals } from '../../lib/sleep-ledger.js';
import { lastHostSignalAt, ownWakeExplains } from '../../providers/daemon-reconnect-cause.js';
import { primaryMainTaskId, primaryRoutineJobs } from './check-stalls.js';

/** Down this long within a job's silence (this Walnut awake and running) before its team hears it. */
export const HOST_AWAY_TELL_MS = 24 * 60 * 60 * 1000;
/** Right after this machine woke or a server started, links are still coming back: no sweep judges then. */
export const HOST_AWAY_SETTLE_MS = 10 * 60_000;

/** Every field of a job that names the host it runs on, read in this order (the guard test checks the list is whole). */
export const JOB_HOST_FIELDS = ['check.host', 'state.clockHost'] as const;

/** The host whose own clock runs this job, or undefined when this server's timer runs it. */
export function jobHostOf(job: Pick<CronJob, 'check' | 'state'>): string | undefined {
  const host = job.check?.host ?? job.state?.clockHost;
  return host && host !== '__local__' ? host : undefined;
}

/**
 * When the job last reported: a trigger its last check, a routine its last run; else when reports
 * were first expected. A trigger's lastRunAtMs is this server's own (a Run now), never the host's.
 */
export function silentSinceOf(job: CronJob): number {
  const reported = job.check ? job.state.lastCheck?.atMs : job.state.lastRunAtMs;
  return reported ?? job.state.expectFromMs ?? job.createdAtMs;
}

export interface HostAway {
  host: string;
  /** When the job last reported (silentSinceOf): the key it is told once under. */
  silentSinceMs: number;
  /** When the link went down this time. */
  downSinceMs: number;
  /** How long the link was down within the silence, this Walnut awake and running. */
  awayMs: number;
  kind: 'trigger' | 'routine';
}

export interface HostAwayClock {
  /** When the link to `host` went down, or undefined while it is up (or never seen). */
  downSince(host: string): number | undefined;
  /** The parts of [from, to] the link to `host` was down. */
  downIntervals(host: string, from: number, to: number): Array<{ start: number; end: number }>;
  /** How much of [from, to] this Walnut was awake and running. */
  awakeBetween(from: number, to: number): number;
}

/** The outage that silences `job` at `now`, or null. */
export function hostAwayOf(job: CronJob, now: number, clock: HostAwayClock): HostAway | null {
  if (!job.enabled) return null;
  const host = jobHostOf(job);
  if (!host) return null;
  const downSinceMs = clock.downSince(host);
  if (downSinceMs === undefined || !(downSinceMs < now)) return null;
  const silentSinceMs = silentSinceOf(job);
  if (!Number.isFinite(silentSinceMs) || !(silentSinceMs < now)) return null;
  let awayMs = 0;
  for (const d of clock.downIntervals(host, silentSinceMs, now)) awayMs += clock.awakeBetween(d.start, d.end);
  if (awayMs < HOST_AWAY_TELL_MS) return null;
  // Nothing came due in the silence (a weekly routine): nothing was missed yet.
  const due = scheduleNextRunAtMs({ ...job, enabled: true }, silentSinceMs);
  if (due === undefined || due > now) return null;
  return { host, silentSinceMs, downSinceMs, awayMs, kind: job.check ? 'trigger' : 'routine' };
}

/** The notice, for a task of the job's owner chain or for a task above it. */
export function hostAwayNotice(job: Pick<CronJob, 'id' | 'name'>, away: HostAway, audience: TriggerNoticeAudience): string {
  const hours = Math.round(away.awayMs / 3_600_000);
  const what = away.kind === 'trigger' ? 'trigger' : 'routine';
  const whose = audience.kind === 'owner' ? `The ${what}` : `The ${what} of task "${audience.owner.title}" (${audience.owner.id})`;
  const verb = away.kind === 'trigger' ? 'checked' : 'ran';
  const why = audience.kind === 'owner'
    ? ' You are told as the first task of its owner chain (its owner, the task it delivers into, then Main) that could be reached.'
    : ' You are told because that task cannot be reached: its sessions are on that host or it has none.';
  // Only the link may be down: the host may still be running it, and its fires come when the link is back.
  const maybe = `If only the link is down, ${away.host} may still be running it and its results come when the link is back.`;
  const move = away.kind === 'trigger'
    ? `If it must keep working now, pause this one first (trigger_pause '{"id":"${job.id}"}', which reaches ${away.host} when it is back), then arm the same check on a connected host that has what the script needs; or bring ${away.host} back.`
    : `Its runs wait for ${away.host}; if its work must run elsewhere now, pause it (trigger_pause '{"id":"${job.id}"}') and set that work up where it can run.`;
  return `${whose} "${job.name}" (${job.id}) has reported no ${verb === 'checked' ? 'check' : 'run'} since ${new Date(away.silentSinceMs).toISOString()}: it runs only on ${away.host}, `
    + `which has been unreachable since ${new Date(away.downSinceMs).toISOString()} (about ${hours} h of that while this Walnut was up). ${maybe} ${move}${why}`;
}

export interface HostAwayDeps {
  jobs(): Promise<CronJob[]>;
  clock: HostAwayClock;
  /** False right after this machine woke or a server started: links are still coming back. */
  settled(now: number): boolean;
  tellTeam(input: { taskId: string; job: CronJob; away: HostAway }): Promise<boolean>;
  mainTaskId(): Promise<string | undefined>;
  /** Which silence each job was told about (kept on disk: a deploy must not tell it again). */
  readTold(): Promise<Record<string, number>>;
  writeTold(told: Record<string, number>): Promise<void>;
  now(): number;
}

/** One pass: tell each new silence. Returns how many jobs were told about. */
export async function noticeHostAwayOnce(deps: HostAwayDeps = defaultDeps()): Promise<number> {
  const now = deps.now();
  if (!deps.settled(now)) return 0;
  const told = await deps.readTold();
  const jobs = await deps.jobs();
  // No routines read (no cron service yet, a follower): nothing to judge, and the record stays as it is.
  if (!jobs.length) return 0;
  // A silence told about stays recorded until the job reports again (or is gone or paused).
  const keep: Record<string, number> = {};
  for (const job of jobs) {
    if (jobHostOf(job) && told[job.id] === silentSinceOf(job)) keep[job.id] = told[job.id];
  }
  const fresh = jobs.map((job) => (keep[job.id] === undefined ? { job, away: hostAwayOf(job, now, deps.clock) } : null))
    .filter((e): e is { job: CronJob; away: HostAway } => !!e?.away);
  for (const { job, away } of fresh) keep[job.id] = away.silentSinceMs;
  const changed = Object.keys(keep).length !== Object.keys(told).length || Object.entries(keep).some(([k, v]) => told[k] !== v);
  // Recorded before anyone is told: a notice that fails is never retried into a session every sweep.
  if (changed) await deps.writeTold(keep);
  if (!fresh.length) return 0;
  const main = await deps.mainTaskId();
  for (const { job, away } of fresh) {
    let reached: string | null = null;
    for (const taskId of routineOwnerChain(job, main)) {
      if (await deps.tellTeam({ taskId, job, away })) { reached = taskId; break; }
    }
    log.cron.warn('job runs on a host that is out of reach', {
      jobId: job.id, jobName: job.name, kind: away.kind, host: away.host, silentSince: new Date(away.silentSinceMs).toISOString(),
      downSince: new Date(away.downSinceMs).toISOString(), awayMin: Math.round(away.awayMs / 60_000), told: reached ?? 'nobody (logged only)',
    });
  }
  return fresh.length;
}

const toldFile = () => path.join(WALNUT_HOME, 'routine-state', 'host-away-told.json');

export const hostAwayClock: HostAwayClock = {
  downSince: (host) => linkDownSince(host),
  downIntervals: (host, from, to) => linkDownIntervals(host, from, to),
  // A server restart while asleep is subtracted twice: that only makes a notice later, never false.
  awakeBetween: (from, to) => {
    let down = 0;
    for (const d of serverDownIntervals(from, to)) down += d.end - d.start;
    return Math.max(0, awakeBetween(from, to) - down);
  },
};

/** False right after this machine woke or the server started: links are still coming back. */
export function hostsSettled(now: number): boolean {
  if (ownWakeExplains(now) || now - lastHostSignalAt() < HOST_AWAY_SETTLE_MS) return false;
  const woke = lastWokeAt();
  if (woke !== undefined && now - woke < HOST_AWAY_SETTLE_MS) return false;
  return process.uptime() * 1000 >= HOST_AWAY_SETTLE_MS;
}

function defaultDeps(): HostAwayDeps {
  return {
    jobs: primaryRoutineJobs,
    clock: hostAwayClock,
    settled: hostsSettled,
    async tellTeam({ taskId, job, away }) {
      const { tellTriggerTeam } = await import('./trigger-health.js');
      const out = await tellTriggerTeam({ taskId, jobId: job.id, awayHost: away.host, reach: 'team', text: (a) => hostAwayNotice(job, away, a) });
      await noteWatchTold('host-away', job.id, away.silentSinceMs, out);
      return out.to !== null;
    },
    mainTaskId: primaryMainTaskId,
    readTold: async () => {
      // An unreadable record starts over (each silence told once more), never stops the sweep for good.
      const raw = await readJsonFile<Record<string, unknown>>(toldFile(), {}).catch(() => ({}));
      return Object.fromEntries(Object.entries(raw ?? {}).filter((e): e is [string, number] => typeof e[1] === 'number'));
    },
    writeTold: (told) => writeJsonFile(toldFile(), told),
    now: () => Date.now(),
  };
}
