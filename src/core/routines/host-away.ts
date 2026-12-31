/**
 * A trigger or routine that runs on a host Walnut cannot reach is told to its team (2026-12-17: the
 * trigger ran on a laptop host that went offline; for two and a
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
 *
 * Two kinds of host are judged sooner (HostKind). One that stays on is out of reach only when something
 * is wrong, so an hour is enough. A task's pod that sleeps runs nothing at all until someone wakes it:
 * a check that its author put there by name is told as soon as one was due, to the task above, since
 * telling its own task would wake the pod after each sleep; and once for the trigger, not once per sleep.
 * Every other check of a pod runs on a machine that does not sleep (pods/checks.ts).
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
/** The same for a host that stays on. */
export const STAYS_ON_TELL_MS = 60 * 60 * 1000;
/** A check due this long ago in a pod that sleeps was missed, not late. */
export const POD_ASLEEP_GRACE_MS = 5 * 60_000;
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

/** `asleep`: a task's pod that sleeps or is gone. `stays-on`: a machine that is never off by itself. */
export type HostKind = 'asleep' | 'stays-on' | 'other';

export interface HostAway {
  host: string;
  /** Set when it is a pod that sleeps. */
  asleep?: true;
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
export function hostAwayOf(job: CronJob, now: number, clock: HostAwayClock, kind: HostKind = 'other'): HostAway | null {
  if (!job.enabled) return null;
  const host = jobHostOf(job);
  if (!host) return null;
  if (kind === 'asleep') {
    const since = silentSinceOf(job);
    const due = !Number.isFinite(since) ? undefined
      : job.check && job.schedule.kind === 'every' ? since + job.schedule.everyMs : scheduleNextRunAtMs({ ...job, enabled: true }, since);
    if (due === undefined || due + POD_ASLEEP_GRACE_MS > now) return null;
    return { host, asleep: true, silentSinceMs: since, downSinceMs: clock.downSince(host) ?? since, awayMs: now - since, kind: job.check ? 'trigger' : 'routine' };
  }
  const downSinceMs = clock.downSince(host);
  if (downSinceMs === undefined || !(downSinceMs < now)) return null;
  const silentSinceMs = silentSinceOf(job);
  if (!Number.isFinite(silentSinceMs) || !(silentSinceMs < now)) return null;
  let awayMs = 0;
  for (const d of clock.downIntervals(host, silentSinceMs, now)) awayMs += clock.awakeBetween(d.start, d.end);
  if (awayMs < (kind === 'stays-on' ? STAYS_ON_TELL_MS : HOST_AWAY_TELL_MS)) return null;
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
  if (away.asleep) {
    return `${whose} "${job.name}" (${job.id}) is not being checked: it runs only in the task's pod ${away.host}, which sleeps, and its last check was at ${new Date(away.silentSinceMs).toISOString()}. `
      + 'It checks again when the pod wakes, which a message to the task does. '
      + `To have it checked while the pod sleeps, ${audience.kind === 'owner' ? 'arm it' : 'have the task arm it'} again without a host: it then runs on a machine that does not sleep, which has only the task's triggers folder. `
      + 'You are told once for this trigger; trigger_list shows it as not checking for as long as it is so.';
  }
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

/** What a trigger told of once for good is recorded under: no silence begins at that time. */
const asleepKeyOf = (job: CronJob): number => -job.createdAtMs;

/** The hosts of Walnut's config by kind. */
export async function hostKindsNow(): Promise<(host: string) => Promise<HostKind>> {
  const [{ getConfig }, { isPodHost }, { hostStaysOn }, { checksHostOf }] = await Promise.all([
    import('../config-manager.js'), import('../pods/rows.js'), import('../hosts/capability-reader.js'), import('../pods/checks.js'),
  ]);
  const config = await getConfig({ view: true });
  const hosts = config.hosts ?? {};
  return async (host) => {
    if (host === checksHostOf(config)) return 'stays-on';
    const row = Object.hasOwn(hosts, host) ? hosts[host] : undefined;
    if (isPodHost(host, hosts)) return !row || row.enabled === false ? 'asleep' : 'other';
    return await hostStaysOn(host).catch(() => false) ? 'stays-on' : 'other';
  };
}

/** Down this long, a host's checks are shown as not reported: a link that drops for a moment is no news. */
const SHOWN_AFTER_MS = 5 * 60_000;

/** `jobs` with `away` on each that runs on a host nobody hears from now: since when, and whether it is a pod that sleeps. */
export async function withHostAway<T extends object>(jobs: T[], now = Date.now()): Promise<T[]> {
  const on = (j: T) => { const job = j as unknown as CronJob; return job.enabled && job.state ? jobHostOf(job) : undefined; };
  if (!jobs.some(on)) return jobs;
  const { getConfig } = await import('../config-manager.js');
  const { isPodHost } = await import('../pods/rows.js');
  const hosts = (await getConfig({ view: true })).hosts ?? {};
  return jobs.map((j) => {
    const host = on(j);
    if (!host) return j;
    const row = Object.hasOwn(hosts, host) ? hosts[host] : undefined;
    const asleep = isPodHost(host, hosts) && (!row || row.enabled === false);
    const since = linkDownSince(host);
    if (!asleep && (since === undefined || now - since < SHOWN_AFTER_MS)) return j;
    return { ...j, away: { sinceMs: since ?? silentSinceOf(j as unknown as CronJob), ...(asleep ? { asleep: true } : {}) } };
  });
}

export interface HostAwayDeps {
  jobs(): Promise<CronJob[]>;
  clock: HostAwayClock;
  /** What each host is, read once per pass. */
  hostKinds?(): Promise<(host: string) => HostKind | Promise<HostKind>>;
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
    if (jobHostOf(job) && (told[job.id] === silentSinceOf(job) || told[job.id] === asleepKeyOf(job))) keep[job.id] = told[job.id];
  }
  const kindOf = await deps.hostKinds?.() ?? (() => 'other' as const);
  const fresh: Array<{ job: CronJob; away: HostAway }> = [];
  for (const job of jobs) {
    const host = jobHostOf(job);
    if (!host) continue;
    const kind = await kindOf(host);
    // Told that its pod sleeps, it is told again only of another kind of silence.
    if (keep[job.id] !== undefined && (kind === 'asleep' || keep[job.id] !== asleepKeyOf(job))) continue;
    const away = hostAwayOf(job, now, deps.clock, kind);
    if (away) fresh.push({ job, away });
  }
  for (const { job, away } of fresh) keep[job.id] = away.asleep ? asleepKeyOf(job) : away.silentSinceMs;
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
export function hostsSettled(now: number, forMs = HOST_AWAY_SETTLE_MS): boolean {
  if (ownWakeExplains(now) || now - lastHostSignalAt() < forMs) return false;
  const woke = lastWokeAt();
  if (woke !== undefined && now - woke < forMs) return false;
  return process.uptime() * 1000 >= forMs;
}

function defaultDeps(): HostAwayDeps {
  return {
    jobs: primaryRoutineJobs,
    clock: hostAwayClock,
    hostKinds: hostKindsNow,
    settled: hostsSettled,
    async tellTeam({ taskId, job, away }) {
      const { tellTriggerTeam } = await import('./trigger-health.js');
      const tell = (reach: 'team' | 'above' | 'owner') => tellTriggerTeam({ taskId, jobId: job.id, ...(reach === 'owner' ? {} : { awayHost: away.host }), reach, text: (a) => hostAwayNotice(job, away, a) });
      // Nobody above can be told: its own task then, once, though that wakes its pod.
      const above = await tell(away.asleep ? 'above' : 'team');
      const out = away.asleep && above.to === null ? await tell('owner') : above;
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
