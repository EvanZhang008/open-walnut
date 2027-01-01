/**
 * Every kind of watch Walnut keeps, and how each one says what is broken in it now. All are read from
 * the state the watches already keep, at every pass (run.ts): a source stores nothing, so a watch that
 * works again is simply not named any more.
 *
 * A watch someone paused is never a fault, nor is one whose task is closed.
 *
 * A new kind of watch gets an entry here. The guards: WatchKind is typed (a kind with no source does
 * not compile); tests/core/watch-guard/watch-kinds-guard.test.ts reads the ops an agent arms a watch
 * with and the schedules a job can have, and fails on one no kind covers; and
 * tests/core/watch-guard/watch-loops-guard.test.ts does the same for the clocks behind them (loops.ts).
 */
import type { CronJob } from '../cron/types.js';
import type { Task } from '../types.js';
import { judgesSlots, missedRuns, routineOwnerTaskId } from '../cron/run-log.js';
import { triggerRunState } from '../cron/trigger-run-state.js';
import { MACHINE_FAULT_QUIET_MAX_MS, UNREADABLE_TELL_AFTER_MS } from '../cron/trigger-apply.js';
import { MAX_CONSECUTIVE_CHECK_ERRORS } from '../../providers/trigger-check-core.js';
import { SIGNED_OUT_WORDS } from '../../providers/trigger-sign-in-core.js';
import { CHECK_STALL_GRACE_MS, checkStallOf } from '../routines/check-stalls.js';
import { hostAwayOf, type HostAwayClock } from '../routines/host-away.js';
import { HOST_REPORTS_SETTLE_MS } from '../routines/missed-runs.js';
import { watchDueAt } from '../sessions/task-watch.js';
import { askedHosts, missedDue, type AskedSignIn } from './due.js';
import type { LoopFault } from './loops.js';
import type { WatchFault, WatchKind, WatchSource } from './types.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** A clock that did not ring this long after its time, this machine awake, is late. */
export const CLOCK_LATE_MS = 15 * MIN;
/** A reminder older than this is history: the Board still shows it due. */
export const REMINDER_OLD_MS = 7 * 24 * HOUR;
/** Mail the router's intake could not take for this long. It is tried again at every mail poll. */
export const MAIL_WAIT_MS = HOUR;
/** The hourly check of what the sources saw against what the router had is overdue past this. */
export const MAIL_CHECK_LATE_MS = 3 * HOUR;
/** A watch on a task whose watcher has no live session: unheard this long, or three of its periods. */
export const UNHEARD_MS = 6 * HOUR;
export const METRIC_BLIND_MS = HOUR;

export interface MailWaiting {
  /** The router's task, absent when no router reads the mailbox. */
  taskId?: string;
  areaId: string;
  waiting: number;
  oldestMs?: number;
  /** When the area's hourly check last ran, absent when it never did. */
  checkedMs?: number;
  /** What the last check could not read. */
  error?: string;
}

export interface BlindMetric { id: string; title: string; taskId?: string; sinceMs: number; error: string }

/** What the sources read. */
export interface WatchReads {
  /** Every routine as the primary records it, the ones switched off too. */
  jobs(): Promise<CronJob[]>;
  tasks(): Promise<Task[]>;
  mainTaskId(): Promise<string | undefined>;
  linkUp(host: string, from: number, to: number): boolean;
  /** Those whose check runs on no task's pod: one asleep checks nothing, reads as linked, and this notice would wake it. */
  offPods(jobs: CronJob[]): Promise<CronJob[]>;
  awayClock: HostAwayClock;
  /** False for `forMs` (default: until a silent host counts as away) after this machine woke or the server started. */
  settled(now: number, forMs?: number): boolean;
  slept(from: number, to: number): number;
  letters(): Promise<AskedSignIn[]>;
  /** Whether two names are one machine: a check and a letter may name it by different aliases. */
  sameHost(hosts: readonly string[]): Promise<(a: string, b: string) => boolean>;
  /** The tasks whose wait clock ran out and that nothing woke. */
  lateWaits(now: number): Promise<Array<{ task: Pick<Task, 'id' | 'title'>; atMs: number }>>;
  /** The Board reminders whose time passed and that reached nobody. */
  lateReminders(now: number): Promise<Array<{ taskId: string; target: string; atMs: number; note?: string }>>;
  loops(now: number): LoopFault[];
  /** Null: the monitor just started, so none can be called blind yet. */
  blindMetrics(): BlindMetric[] | null;
  mail(): Promise<MailWaiting[]>;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const ago = (now: number, ms: number): string => {
  const m = Math.max(1, Math.round((now - ms) / MIN));
  return m < 120 ? `${m} minutes` : `${Math.round(m / 60)} hours`;
};
const lastError = (job: CronJob): string => (job.state.lastCheck?.error ?? job.state.lastError ?? 'unknown error').replace(/\s+/g, ' ').slice(0, 300);
const sentence = (t: string): string => (/[.!?]$/.test(t) ? t : `${t}.`);
const nameOf = (job: CronJob): string => `"${job.name}" (${job.id})`;
const show = (job: CronJob): string => `walnut tools call trigger_list '${JSON.stringify({ name: job.id, full: true })}'`;

export function watchSources(r: WatchReads): Record<WatchKind, WatchSource> {
  const awake = (from: number, to: number): number => to - from - r.slept(from, to);
  const ownerOf = async (job: CronJob): Promise<string | undefined> => routineOwnerTaskId(job, await r.mainTaskId());
  const triggers = async (on: boolean): Promise<CronJob[]> => (await r.jobs()).filter((j) => j.check && j.enabled === on);
  const fault = async (job: CronJob, kind: WatchKind, sinceMs: number, problem: string, next: string): Promise<WatchFault> => {
    const taskId = await ownerOf(job);
    return { key: `${kind}:${job.id}`, kind, sinceMs, ...(taskId ? { taskId } : {}), ...(job.check?.host ? { host: job.check.host } : {}), problem, next };
  };

  return {
    'trigger-stopped': {
      watches: 'a trigger Walnut switched off after its checks failed',
      toldWhereItHappens: true,
      upAfterMs: 2 * HOUR,
      async faults(now) {
        const closed = new Set((await r.tasks()).filter((t) => t.phase === 'COMPLETE' || t.status === 'done').map((t) => t.id));
        const out: WatchFault[] = [];
        for (const job of await triggers(false)) {
          if (triggerRunState(job) !== 'stopped') continue;
          const taskId = await ownerOf(job);
          // Its work is over; what stopped it was told to the task above then (trigger-health.ts).
          if (taskId && closed.has(taskId)) continue;
          const since = job.state.lastCheck?.atMs ?? job.updatedAtMs;
          out.push(await fault(job, 'trigger-stopped', since,
            `The trigger ${nameOf(job)} was stopped ${ago(now, since)} ago (${iso(since)}) after ${MAX_CONSECUTIVE_CHECK_ERRORS} failed checks and checks nothing. Its last error: ${sentence(lastError(job))}`,
            `fix its script (${show(job)}), try it with trigger_test and its run line, then walnut tools call trigger_resume '{"id":"${job.id}"}'; or trigger_delete it when nobody needs it.`));
        }
        return out;
      },
    },
    'trigger-unreadable': {
      watches: 'a trigger whose checks run and cannot read what they watch',
      toldWhereItHappens: true,
      upAfterMs: 24 * HOUR,
      async faults(now) {
        const out: WatchFault[] = [];
        for (const job of await triggers(true)) {
          const since = job.state.unreadableSinceMs;
          const last = job.state.lastCheck;
          // Two readings that far apart, the rule of its own notice: an hourly check that missed once is not blind for an hour (2026-12-23).
          if (!last?.unreadable || since === undefined || last.atMs - since < UNREADABLE_TELL_AFTER_MS) continue;
          // A sign-in that is out blinds dozens at once and has a letter of its own (config trigger_sign_ins).
          if (lastError(job).includes(SIGNED_OUT_WORDS)) continue;
          out.push(await fault(job, 'trigger-unreadable', since,
            `The trigger ${nameOf(job)} runs but has not been able to read what it watches for ${ago(now, since)}: ${sentence(lastError(job))}`,
            `bring back what it reads, or fix the script: ${show(job)}`));
        }
        return out;
      },
    },
    'trigger-machine-fault': {
      watches: 'a trigger its machine keeps failing (a full disk, no server)',
      toldWhereItHappens: true,
      upAfterMs: null,
      whyNeverUp: 'the machine has an alarm of its own with a task on it (host.down, host.shell_broken, disk.free)',
      async faults(now) {
        const out: WatchFault[] = [];
        for (const job of await triggers(true)) {
          const since = job.state.machineFaultSinceMs;
          const last = job.state.lastCheck;
          if (!last?.fault || since === undefined || awake(since, last.atMs) < MACHINE_FAULT_QUIET_MAX_MS) continue;
          out.push(await fault(job, 'trigger-machine-fault', since,
            `The trigger ${nameOf(job)} has not checked for ${ago(now, since)}: its machine fails it (${lastError(job)})`,
            'nothing in its script is wrong; if the work cannot wait for the machine, watch it from another host.'));
        }
        return out;
      },
    },
    'trigger-stalled': {
      watches: 'a trigger whose host is linked and that reports no check',
      toldWhereItHappens: true,
      upAfterMs: 2 * HOUR,
      async faults(now) {
        const out: WatchFault[] = [];
        for (const job of await r.offPods(await triggers(true))) {
          // Its link over its last periods is enough: the time before may be out of this process's memory.
          const recent = 2 * (job.schedule.kind === 'every' ? job.schedule.everyMs : 0) + CHECK_STALL_GRACE_MS;
          const stall = checkStallOf(job, now, (host, from, to) => r.linkUp(host, Math.max(from, to - recent), to));
          if (!stall) continue;
          out.push(await fault(job, 'trigger-stalled', stall.lastMs,
            `The trigger ${nameOf(job)} has reported no check since ${iso(stall.lastMs)}, more than two of its periods, and its host ${stall.host} is linked.`,
            `run its line now with trigger_test (${show(job)}) and read its host's trigger log.`));
        }
        return out;
      },
    },
    'host-away': {
      watches: 'a trigger or routine whose host is out of reach',
      toldWhereItHappens: true,
      upAfterMs: null,
      whyNeverUp: 'told to the first task above it that is not on that host, and the host has an alarm of its own (host.down)',
      async faults(now) {
        const out: WatchFault[] = [];
        if (!r.settled(now)) return null;
        for (const job of await r.jobs()) {
          const away = hostAwayOf(job, now, r.awayClock);
          if (!away) continue;
          const f = await fault(job, 'host-away', away.silentSinceMs,
            `The ${away.kind} ${nameOf(job)} has reported nothing since ${iso(away.silentSinceMs)}: it runs only on ${away.host}, which is out of reach.`,
            `bring ${away.host} back, or pause it and arm the same check on a connected host.`);
          out.push({ ...f, awayHost: away.host });
        }
        return out;
      },
    },
    'routine-missed': {
      watches: 'a scheduled routine whose latest run did not happen or failed',
      toldWhereItHappens: true,
      upAfterMs: 12 * HOUR,
      async faults(now) {
        const out: WatchFault[] = [];
        for (const job of await r.jobs()) {
          if (!judgesSlots(job, now)) continue;
          // Newest first. A later run that went well: the routine works, and the old slot is its owner's to dismiss.
          const [missed] = missedRuns(job, now);
          const told = new Set(job.state.missedToldMs ?? []);
          const lastOk = (job.state.runLog ?? []).find((e) => e.status === 'ok')?.atMs ?? 0;
          if (!missed || !told.has(missed.slotMs) || lastOk > missed.slotMs) continue;
          out.push(await fault(job, 'routine-missed', missed.slotMs,
            `The routine ${nameOf(job)} did not run at ${iso(missed.slotMs)} and has not run since: ${missed.reason}`,
            `walnut tools call api '{"method":"POST","path":"/api/routines/${job.id}/run","body":{"catchUpMs":${missed.slotMs}}}' runs it now; /api/routines/${job.id}/missed/dismiss with {"slotMs":${missed.slotMs}} sets it aside.`));
        }
        return out;
      },
    },
    'routine-failing': {
      watches: 'a routine too frequent to be judged run by run, failing every time',
      upAfterMs: 12 * HOUR,
      async faults(now) {
        const out: WatchFault[] = [];
        for (const job of await r.jobs()) {
          const errors = job.state.consecutiveErrors ?? 0;
          if (job.check || !job.enabled || job.schedule.kind === 'at' || judgesSlots(job, now) || errors < MAX_CONSECUTIVE_CHECK_ERRORS) continue;
          // Since its last good run: the last failed one moves with every run, and would read as a new break.
          const lastOk = (job.state.runLog ?? []).find((e) => e.status === 'ok')?.atMs ?? job.createdAtMs;
          out.push(await fault(job, 'routine-failing', lastOk,
            `The routine ${nameOf(job)} failed its last ${errors} runs: ${sentence(lastError(job))}`,
            `read its run history (walnut tools call api '{"method":"GET","path":"/api/routines/${job.id}"}'), fix it, or pause it.`));
        }
        return out;
      },
    },
    'clock-late': {
      watches: 'a one-time clock: a routine at one time, the wait_until of a parked task',
      upAfterMs: 2 * HOUR,
      async faults(now) {
        const out: WatchFault[] = [];
        // Clocks and unsent runs catch up in seconds; a longer wait never ends on a day of a deploy every 12 minutes (2026-12-23).
        if (!r.settled(now, HOST_REPORTS_SETTLE_MS)) return null;
        const late = (atMs: number): boolean => awake(atMs, now) > CLOCK_LATE_MS;
        for (const job of await r.jobs()) {
          if (job.check || !job.enabled || job.schedule.kind !== 'at') continue;
          const at = Date.parse(job.schedule.at);
          if (!Number.isFinite(at) || !late(at) || (job.state.lastRunAtMs ?? 0) >= at || job.state.runningAtMs !== undefined || job.state.retrySlotMs !== undefined) continue;
          if (job.state.clockHost && !r.linkUp(job.state.clockHost, Math.max(at, now - CLOCK_LATE_MS), now)) continue;
          out.push(await fault(job, 'clock-late', at,
            `The one-time routine ${nameOf(job)} was due at ${iso(at)} and has not run.`,
            `do its work now, or start it: walnut tools call api '{"method":"POST","path":"/api/routines/${job.id}/run","body":{}}'.`));
        }
        // It ran once, failed, and never runs again. A day long: older ones are history.
        for (const job of await r.jobs()) {
          const ran = job.state.lastRunAtMs;
          if (job.check || job.enabled || job.schedule.kind !== 'at' || job.state.lastStatus !== 'error' || job.state.pausedAtMs !== undefined || ran === undefined || now - ran > 24 * HOUR) continue;
          const f = await fault(job, 'clock-late', ran,
            `The one-time routine ${nameOf(job)} ran at ${iso(ran)} and failed: ${sentence(lastError(job))}`,
            `run it again: walnut tools call api '{"method":"POST","path":"/api/routines/${job.id}/run","body":{}}'; or do its work and then set it aside: walnut tools call api '{"method":"PATCH","path":"/api/routines/${job.id}","body":{"enabled":false}}'.`);
          out.push({ ...f, key: `clock-late:failed:${job.id}` });
        }
        for (const { task, atMs } of await r.lateWaits(now)) {
          if (!late(atMs)) continue;
          out.push({
            key: `clock-late:wait:${task.id}`, kind: 'clock-late', sinceMs: atMs, taskId: task.id,
            problem: `The wait of task "${task.title.slice(0, 120)}" (${task.id}) ran out at ${iso(atMs)} and nothing woke it.`,
            next: 'look at what it waited for, then carry on or park it again.',
          });
        }
        const reminders = (await r.lateReminders(now)).filter((m) => late(m.atMs) && now - m.atMs < REMINDER_OLD_MS);
        const open = reminders.length ? new Map((await r.tasks()).filter((t) => t.phase !== 'COMPLETE' && t.status !== 'done').map((t) => [t.id, t] as const)) : new Map<string, Task>();
        for (const m of reminders) {
          const task = open.get(m.taskId);
          if (!task) continue;
          out.push({
            key: `clock-late:reminder:${m.taskId}:${m.target}:${m.atMs}`, kind: 'clock-late', sinceMs: m.atMs, taskId: m.taskId,
            problem: `The Board reminder on ${m.target} of task "${task.title.slice(0, 120)}" (${m.taskId}) was due at ${iso(m.atMs)} and reached nobody${m.note ? `: ${m.note.slice(0, 200)}` : '.'}`,
            next: 'raise that item with the user now, or clear it with board_remind.',
          });
        }
        return out;
      },
    },
    'due-missed': {
      watches: 'something a watch said it must tell by a time (an early reminder)',
      // The time it was for is near: the task above hears while there is still time to act.
      upAfterMs: 30 * MIN,
      async faults(now) {
        const owing = (await triggers(true)).filter((j) => j.state.due?.some((d) => d.atMs <= now));
        // Its host may still hold a fire this machine slept through.
        if (!r.settled(now, HOST_REPORTS_SETTLE_MS)) return null;
        if (!owing.length) return [];
        const letters = await r.letters();
        const sameHost = await r.sameHost([...new Set([...owing.flatMap((j) => (j.state.due ?? []).flatMap((d) => (d.signIn ? [d.signIn.host] : []))), ...askedHosts(letters)])]);
        const out: WatchFault[] = [];
        for (const job of owing) {
          for (const d of missedDue(job, letters, now, sameHost, r.slept)) {
            const f = await fault(job, 'due-missed', d.atMs,
              `The trigger ${nameOf(job)} was to tell by ${iso(d.atMs)}: ${d.what}. Nothing went out`
                + (d.signIn ? `: no letter to the user asked for ${d.signIn.host}'s sign-in that runs out at ${iso(d.signIn.expiresMs)}.` : ': it fired nothing for it.'),
              d.signIn
                ? 'ask the user for that sign-in now (a letter that names the host and the expiry), then find why the check stayed quiet.'
                : `if it still holds, tell whoever needs it now; then have the check fire an item with the id "${d.id}", or drop it from "due", so it reads as told (its script: ${show(job)}).`);
            out.push({ ...f, key: `${f.key}:${d.id}:${d.atMs}` });
          }
        }
        return out;
      },
    },
    'task-watch-unheard': {
      watches: 'a task_watch whose watcher has had no live session to tell',
      upAfterMs: 12 * HOUR,
      async faults(now) {
        const out: WatchFault[] = [];
        for (const task of await r.tasks()) {
          const w = task.watch;
          const since = Date.parse(w?.unheard_since ?? '');
          if (!w || !Number.isFinite(since) || task.phase === 'COMPLETE' || task.status === 'done') continue;
          // A completion ended it, or a status since then restarted its clock.
          if (watchDueAt(task) === null || Date.parse(task.status_report?.at ?? '') > since) continue;
          if (now - since < Math.max(UNHEARD_MS, 3 * w.every_ms)) continue;
          out.push({
            key: `task-watch-unheard:${task.id}:${w.by}`, kind: 'task-watch-unheard', sinceMs: since, taskId: w.by,
            problem: `The watch of task ${w.by} on "${task.title.slice(0, 120)}" (${task.id}) has told nobody since ${iso(since)}: the watcher's session was not running.`,
            next: `task_history '{"id":"${task.id}","limit":3}' shows where it stands; set the watch again (task_watch) or take it off.`,
          });
        }
        return out;
      },
    },
    'health-monitor-down': {
      watches: 'the health monitor itself (it watches every other loop: the watch.loop_down alarm)',
      upAfterMs: null,
      whyNeverUp: 'it belongs to no task, so Main hears it first',
      async faults(now) {
        return r.loops(now).filter((l) => l.id === 'health-monitor').map((l) => ({
          key: 'health-monitor-down', kind: 'health-monitor-down' as const, sinceMs: l.sinceMs,
          problem: `Walnut's health monitor does not run: ${l.words}. No Walnut Health alarm is judged.`,
          next: 'read the server log for "health monitor:" lines around that time and have the hang fixed; a restart of the server starts it again.',
        }));
      },
    },
    'health-metric-blind': {
      watches: 'a health metric of the user\'s own whose command gives no number',
      upAfterMs: 12 * HOUR,
      async faults(now) {
        const blind = r.blindMetrics();
        if (!blind) return null;
        return blind.filter((m) => now - m.sinceMs >= METRIC_BLIND_MS).map((m) => ({
          key: `health-metric-blind:${m.id}`, kind: 'health-metric-blind' as const, sinceMs: m.sinceMs, ...(m.taskId ? { taskId: m.taskId } : {}),
          problem: `The health metric "${m.title}" (${m.id}) has given no number for ${ago(now, m.sinceMs)}, so its alarm cannot ring: ${m.error}`,
          next: 'run its command by hand (config health_monitor.metrics) and fix it, or take the metric out.',
        }));
      },
    },
    'mail-waiting': {
      watches: 'mail and chat messages that wait to reach their router, and the hourly check that looks for lost ones',
      upAfterMs: 6 * HOUR,
      async faults(now) {
        const out: WatchFault[] = [];
        for (const m of await r.mail()) {
          const base = { kind: 'mail-waiting' as const, ...(m.taskId ? { taskId: m.taskId } : {}) };
          if (m.waiting > 0 && m.oldestMs !== undefined && now - m.oldestMs - r.slept(m.oldestMs, now) >= MAIL_WAIT_MS) {
            out.push({
              // After a long stop or a pause the next poll takes them: only what is still there then is told.
              ...base, key: `mail-waiting:${m.areaId}`, sinceMs: m.oldestMs, tellAfterMs: 15 * MIN,
              problem: `${m.waiting} new message${m.waiting === 1 ? ' has' : 's have'} waited to reach the router of area ${m.areaId}, the oldest since ${iso(m.oldestMs)}. Nobody has read ${m.waiting === 1 ? 'it' : 'them'}.`,
              next: 'read them in the mailbox itself now (the mail tools), then find why the intake refuses them: router/mail-intake-pending.json lists them, the server log says why ("mail intake").',
            });
          }
          if (m.checkedMs !== undefined && now - m.checkedMs - r.slept(m.checkedMs, now) >= MAIL_CHECK_LATE_MS) {
            out.push({
              ...base, key: `mail-waiting:check:${m.areaId}`, sinceMs: m.checkedMs, tellAfterMs: HOUR,
              problem: `The hourly look for messages the router of area ${m.areaId} never got last ran at ${iso(m.checkedMs)}.`,
              next: 'a lost message is not found while it does not run: read the server log for "router reconcile".',
            });
          } else if (m.error && m.checkedMs !== undefined) {
            out.push({
              ...base, key: `mail-waiting:blind:${m.areaId}`, sinceMs: m.checkedMs, tellAfterMs: 2 * HOUR,
              problem: `The hourly look for messages the router of area ${m.areaId} never got cannot read a source: ${m.error}`,
              next: 'its account may need a sign-in, or its plugin is off (Settings > Apps).',
            });
          }
        }
        return out;
      },
    },
  };
}

/** Told by an alarm of Walnut Health instead of a source here: the queue of each, and the alarm that rings. */
export const WATCHED_BY_ALARM: Readonly<Record<string, string>> = {
  'messages waiting for their session (held, queued, parked)': 'delivery.stuck',
  'every loop but the health monitor': 'watch.loop_down',
};
