/**
 * Job lifecycle logic — adapted from moltbot/src/cron/service/jobs.ts
 */

import { generateId } from '../../utils/format.js';
import { isFollower } from '../server-role.js';
import { doorsClosed } from '../leader/switch/doors.js';
import type {
  CronJob,
  CronJobCreate,
  CronJobPatch,
  CronPayload,
  CronPayloadPatch,
  CronDelivery,
  CronServiceState,
  InitProcessor,
} from './types.js';
import { computeNextRunAtMs } from './schedule.js';
import { syncExecutorFields } from './executor-compat.js';

const STUCK_RUN_MS = 2 * 60 * 60 * 1000; // 2 hours

// ── Replica cron allowlist ──

/** Infra jobs allowed to run on the cloud companion: git-sync + backup. */
const CLOUD_ALLOWED_JOB_RE = /git[-_ ]?sync|backup/i;

/**
 * Replica guard: on a replica (the cloud companion; a host replica runs no cron at all) only infra jobs (git-sync /
 * backup-related) may run — business crons (daily summaries, agent jobs)
 * would double-run with the primary box since cron-jobs.json syncs via git.
 * Matched against job name, tag, and initProcessor.actionId. Applied at
 * due-job SELECTION (not execution) so skipped jobs never write job state
 * (a terminal result here would e.g. disable one-shot jobs the primary box
 * still needs to run). `follower` is a parameter for direct unit testing.
 */
export function cloudModeSkipsJob(job: CronJob, follower: boolean = isFollower()): boolean {
  if (!follower) return false;
  const tag = (job as { tag?: string }).tag ?? '';
  return !(
    CLOUD_ALLOWED_JOB_RE.test(job.name)
    || CLOUD_ALLOWED_JOB_RE.test(tag)
    || CLOUD_ALLOWED_JOB_RE.test(job.initProcessor?.actionId ?? '')
  );
}

export function resolveEveryAnchorMs(schedule: { everyMs: number; anchorMs?: number }, fallbackMs: number): number {
  const raw = schedule.anchorMs;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.floor(raw));
  }
  return Math.max(0, Math.floor(fallbackMs));
}

export function assertSupportedJobSpec(job: Pick<CronJob, 'sessionTarget' | 'payload'>): void {
  if (job.sessionTarget === 'main' && job.payload.kind !== 'systemEvent') {
    throw new Error('main cron jobs require payload.kind="systemEvent"');
  }
  if (job.sessionTarget === 'isolated' && job.payload.kind !== 'agentTurn') {
    throw new Error('isolated cron jobs require payload.kind="agentTurn"');
  }
}

/**
 * A check and a wake counter are two different things deciding the same
 * question, so a job may carry only one. The check runs on its host's daemon,
 * which owns the dedup and the fire; a server-side counter beside it would run
 * the routine on items that daemon never saw. Refused at create AND patch so no
 * path (REST, agent tool, relay) can store the combination.
 */
export function assertWakeAllowed(job: Pick<CronJob, 'wake' | 'check'>): void {
  if (job.wake && job.check) {
    throw new Error('wake events cannot be combined with a check: the check already decides when this routine fires');
  }
}

export function findJobOrThrow(state: CronServiceState, id: string): CronJob {
  const job = state.store?.jobs.find((j) => j.id === id);
  if (!job) throw new Error(`unknown cron job id: ${id}`);
  return job;
}

/**
 * The routine's clock is on a host's daemon (clock-routine-v1): the server's
 * timer never ticks it, and its next run is that daemon's report.
 */
export function isClockOwned(job: Pick<CronJob, 'state'>): boolean {
  return typeof job.state?.clockHost === 'string' && job.state.clockHost.length > 0;
}

/** True when a daemon holds this routine's clock: a check trigger, or a clock routine handed to a host. */
export function clockOnDaemon(job: CronJob): boolean {
  return !!job.check || isClockOwned(job);
}

export function computeJobNextRunAtMs(job: CronJob, nowMs: number): number | undefined {
  if (!job.enabled) return undefined;

  // A trigger's clock lives on its host's daemon. Whatever that daemon last
  // reported IS the next check time, so the server keeps it verbatim instead of
  // computing a second (always wrong) answer next to it. Same for a clock
  // routine whose clock is on a host.
  if (clockOnDaemon(job)) return job.state.nextRunAtMs;
  return scheduleNextRunAtMs(job, nowMs);
}

/** The next slot by the schedule alone, wherever the clock lives (a handover and an edit start from it). */
export function scheduleNextRunAtMs(job: CronJob, nowMs: number): number | undefined {
  if (!job.enabled) return undefined;
  if (job.schedule.kind === 'every') {
    const anchorMs = resolveEveryAnchorMs(job.schedule, job.createdAtMs);
    return computeNextRunAtMs({ ...job.schedule, anchorMs }, nowMs);
  }

  if (job.schedule.kind === 'at') {
    // One-shot jobs stay due until they successfully finish
    if (job.state.lastStatus === 'ok' && job.state.lastRunAtMs) {
      return undefined;
    }
    const atMs = new Date(job.schedule.at).getTime();
    if (!Number.isFinite(atMs)) return undefined;
    // Its slot was a host's (the clock came back after that host held it): the
    // run is that host's, and its report is on the way, so the server never runs it.
    const back = job.state.clockReturned;
    if (back && (back.beforeMs === undefined || atMs < back.beforeMs)) return undefined;
    return atMs;
  }

  return cronNextRunAtMs(job.schedule, nowMs);
}

/**
 * A cron slot at or after `nowMs`. Inside the hour a daylight saving change
 * repeats, a pattern finer than an hour has none (the schedule math answers
 * nothing there), so the search starts again an hour later, as a host's clock
 * does after a run (clock-schedule-core.ts `afterRun`): the routine runs the
 * same wherever its clock is, and never stops in that hour.
 */
function cronNextRunAtMs(schedule: CronJob['schedule'], nowMs: number): number | undefined {
  let from = nowMs;
  for (let tries = 0; tries < 4; tries++) {
    const next = computeNextRunAtMs(schedule, from);
    if (next !== undefined) return next;
    from += 3_600_000;
  }
  return undefined;
}

/**
 * A slot this server's timer still has to run: due, never run (by the job's
 * record or by this process's replay guard), and on this server's clock. Only a
 * run (applyJobResult) or the boot catch-up moves it on, so a reader that
 * recomputes (a list, a status, an edit of another routine) never skips it.
 */
function dueSlotUnrun(state: CronServiceState, job: CronJob, nowMs: number): boolean {
  const next = job.state.nextRunAtMs;
  if (typeof next !== 'number' || nowMs < next) return false;
  if (clockOnDaemon(job) || cloudModeSkipsJob(job)) return false;
  const last = job.state.lastRunAtMs;
  if (typeof last === 'number' && last >= next) return false;
  const guard = state.replayGuard?.get(job.id);
  return guard === undefined || (guard !== null && guard <= next);
}

export function recomputeNextRuns(state: CronServiceState): boolean {
  if (!state.store) return false;
  let changed = false;
  const now = state.deps.nowMs();

  for (const job of state.store.jobs) {
    if (!job.state) {
      job.state = {};
      changed = true;
    }
    if (!job.enabled) {
      if (job.state.nextRunAtMs !== undefined) {
        job.state.nextRunAtMs = undefined;
        changed = true;
      }
      if (job.state.runningAtMs !== undefined) {
        job.state.runningAtMs = undefined;
        changed = true;
      }
      continue;
    }
    // Clear stuck running markers
    const runningAt = job.state.runningAtMs;
    if (typeof runningAt === 'number' && now - runningAt > STUCK_RUN_MS) {
      state.deps.log.warn('clearing stuck running marker', { jobId: job.id, runningAtMs: runningAt });
      job.state.runningAtMs = undefined;
      changed = true;
    }
    // Only recompute if missing or past-due, and never over a slot still to run.
    const nextRun = job.state.nextRunAtMs;
    if (dueSlotUnrun(state, job, now)) continue;
    if (nextRun === undefined || now >= nextRun) {
      const newNext = computeJobNextRunAtMs(job, now);
      if (job.state.nextRunAtMs !== newNext) {
        job.state.nextRunAtMs = newNext;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * When the timer must look next: the earliest moment findDueJobs would take a
 * job, never a slot it refuses (that wakes the timer at once, again and again).
 */
export function nextWakeAtMs(state: CronServiceState): number | undefined {
  let min: number | undefined;
  for (const j of state.store?.jobs ?? []) {
    const at = wakeAtMsOf(state, j);
    if (at !== undefined && (min === undefined || at < min)) min = at;
  }
  return min;
}

function wakeAtMsOf(state: CronServiceState, j: CronJob): number | undefined {
  // Cloud-skipped jobs must not drive the timer: a pending one-shot 'at' job
  // keeps its past-due nextRunAtMs until it actually runs (on the primary box),
  // so including it here would re-arm the timer with delay 0 in a tight loop.
  // Check jobs are excluded for the same reason cloud-skipped ones are: their
  // nextRunAtMs is a daemon REPORT, routinely already in the past, and the timer
  // would then re-arm with delay 0 forever over a job it must never run.
  if (!j.enabled || !j.state || clockOnDaemon(j) || cloudModeSkipsJob(j)) return undefined;
  // Without the write permission findDueJobs takes nothing: no slot may wake the timer at once
  // (armTimer polls instead until the permission arrives).
  if (doorsClosed()) return undefined;
  // A run in flight re-arms the timer when it ends; a marker left by a run that
  // never ended is cleared by the recompute once it is stuck.
  if (typeof j.state.runningAtMs === 'number') return j.state.runningAtMs + STUCK_RUN_MS;
  const next = j.state.nextRunAtMs;
  if (typeof next !== 'number') return undefined;
  // The replay guard says this process ran the slot: not before the guard's slot.
  const guard = state.replayGuard?.get(j.id);
  if (guard === null) return undefined;
  return typeof guard === 'number' && guard > next ? guard : next;
}

/**
 * An id no job in the store holds. generateId() is base36(now) plus 16 random bits, so ids minted
 * in one millisecond collide (200 of them: about one time in four). Two jobs with one id share one
 * entry of cron-state.json (keyed by id), so the next write kept only the second job's state: the
 * first one's checks, error count and next run were lost without a word.
 */
function unusedJobId(state: CronServiceState): string {
  const taken = new Set(state.store?.jobs.map((j) => j.id));
  for (let attempt = 0; attempt < 100; attempt++) {
    const id = generateId();
    if (!taken.has(id)) return id;
  }
  throw new Error('cron: no unused job id after 100 tries');
}

export function createJob(state: CronServiceState, input: CronJobCreate, givenId?: string): CronJob {
  const now = state.deps.nowMs();
  // A given id that is taken is the caller's to handle (ops.add returns the job that holds it).
  const id = givenId || unusedJobId(state);
  const schedule =
    input.schedule.kind === 'every'
      ? { ...input.schedule, anchorMs: resolveEveryAnchorMs(input.schedule, now) }
      : input.schedule;

  const deleteAfterRun =
    typeof input.deleteAfterRun === 'boolean'
      ? input.deleteAfterRun
      : schedule.kind === 'at' ? true : undefined;

  const enabled = typeof input.enabled === 'boolean' ? input.enabled : true;

  // Executor-shaped input may omit the legacy fields; syncExecutorFields below
  // derives them from the executor. Input with neither is invalid.
  if (!input.executor && !input.payload) {
    throw new Error('cron job requires a payload or an executor');
  }
  const legacySessionTarget = input.sessionTarget ?? 'isolated';
  const legacyPayload: CronPayload = input.payload ?? { kind: 'agentTurn', message: '' };

  const job: CronJob = {
    id,
    name: input.name.trim(),
    description: input.description?.trim() || undefined,
    enabled,
    deleteAfterRun,
    createdAtMs: now,
    updatedAtMs: now,
    schedule,
    sessionTarget: legacySessionTarget,
    wakeMode: input.wakeMode,
    initProcessor: input.initProcessor,
    payload: legacyPayload,
    delivery: input.delivery,
    executor: input.executor,
    // Normalized input may carry an explicit null (a patch's "clear"); a create
    // has nothing to clear, so anything but a real object means no trigger.
    check: input.check && typeof input.check === 'object' ? input.check : undefined,
    wake: input.wake && typeof input.wake === 'object' ? input.wake : undefined,
    ...(typeof input.ownerTaskId === 'string' && input.ownerTaskId.trim() ? { ownerTaskId: input.ownerTaskId.trim() } : {}),
    // '' is kept: the server decided "no task" (core/hosts/trigger-caller.ts checkActsForOf).
    ...(typeof input.checkActsFor === 'string' ? { checkActsFor: input.checkActsFor.trim() } : {}),
    ...(input.ownWork === true ? { ownWork: true } : {}),
    state: { ...input.state },
  };

  // Keep executor ↔ legacy fields consistent (derives whichever side is missing)
  syncExecutorFields(job);
  assertSupportedJobSpec(job);
  assertWakeAllowed(job);
  // Its schedule starts now: no earlier slot is expected of it (run-log.ts missedRuns).
  job.state.expectFromMs ??= now;
  // Its history begins with it, so a run it misses before its first run is still seen.
  job.state.runLogSinceMs ??= now;
  job.state.nextRunAtMs = computeJobNextRunAtMs(job, now);
  return job;
}

export function applyJobPatch(job: CronJob, patch: CronJobPatch): void {
  if ('name' in patch && patch.name) {
    job.name = patch.name.trim();
  }
  if ('description' in patch) {
    job.description = patch.description?.trim() || undefined;
  }
  if (typeof patch.enabled === 'boolean') {
    job.enabled = patch.enabled;
  }
  if (typeof patch.deleteAfterRun === 'boolean') {
    job.deleteAfterRun = patch.deleteAfterRun;
  }
  if ('ownerTaskId' in patch) {
    const owner = typeof patch.ownerTaskId === 'string' ? patch.ownerTaskId.trim() : '';
    if (owner) job.ownerTaskId = owner;
    else delete job.ownerTaskId;
  }
  // Set only by the server (routines-core.ts settleCheckActsFor); '' is "no task", kept as such.
  if (typeof patch.checkActsFor === 'string') job.checkActsFor = patch.checkActsFor.trim();
  if (typeof patch.ownWork === 'boolean') {
    if (patch.ownWork) job.ownWork = true;
    else delete job.ownWork;
  }
  if (patch.schedule) {
    job.schedule = patch.schedule;
  }
  if (patch.sessionTarget) {
    job.sessionTarget = patch.sessionTarget;
  }
  if (patch.wakeMode) {
    job.wakeMode = patch.wakeMode;
  }
  if (patch.payload) {
    job.payload = mergeCronPayload(job.payload, patch.payload);
  }
  if ('initProcessor' in patch) {
    if (patch.initProcessor === null) {
      job.initProcessor = undefined;
    } else if (patch.initProcessor) {
      const merged = { ...job.initProcessor, ...patch.initProcessor };
      if (typeof merged.actionId === 'string' && merged.actionId.length > 0) {
        job.initProcessor = merged as InitProcessor;
      }
    }
  }
  if (patch.delivery) {
    job.delivery = mergeCronDelivery(job.delivery, patch.delivery);
  }
  if (job.sessionTarget === 'main' && job.delivery) {
    job.delivery = undefined;
  }
  if (patch.state) {
    job.state = { ...job.state, ...patch.state };
  }
  if ('check' in patch) {
    // null turns a trigger back into a plain time-only routine; the caller is
    // responsible for pushing the (now shorter) set to the old host.
    job.check = patch.check === null || patch.check === undefined ? undefined : patch.check;
  }
  if ('wake' in patch) {
    // Key PRESENCE is the whole contract: null clears the counter, absent keeps
    // it. The form's save omits `wake`, so it can never erase one.
    job.wake = patch.wake === null || patch.wake === undefined ? undefined : patch.wake;
  }
  // Executor ↔ legacy consistency:
  // - patch.executor present → executor is canonical, legacy fields re-derived.
  // - legacy-only patch on a legacy-type job → re-derive executor from legacy.
  // - legacy-only patch on a non-legacy job (e.g. claude-code) → carry the new
  //   instructions into the executor config, don't downgrade the type.
  if (patch.executor) {
    job.executor = patch.executor;
  } else if (patch.payload || patch.sessionTarget) {
    const type = job.executor?.type;
    if (!type || type === 'main-agent' || type === 'walnut-agent') {
      job.executor = undefined; // re-derived by syncExecutorFields below
    } else if (job.executor) {
      const instructions = job.payload.kind === 'agentTurn' ? job.payload.message : job.payload.text;
      job.executor = { ...job.executor, config: { ...job.executor.config, instructions } };
    }
  }
  syncExecutorFields(job);
  assertSupportedJobSpec(job);
  assertWakeAllowed(job);
}

function mergeCronPayload(existing: CronPayload, patch: CronPayloadPatch): CronPayload {
  if (patch.kind !== existing.kind) {
    return buildPayloadFromPatch(patch);
  }

  if (patch.kind === 'systemEvent') {
    if (existing.kind !== 'systemEvent') return buildPayloadFromPatch(patch);
    const text = typeof patch.text === 'string' ? patch.text : existing.text;
    return { kind: 'systemEvent', text };
  }

  if (existing.kind !== 'agentTurn') return buildPayloadFromPatch(patch);
  const next = { ...existing };
  if (typeof patch.message === 'string') next.message = patch.message;
  if (typeof patch.timeoutSeconds === 'number') next.timeoutSeconds = patch.timeoutSeconds;
  return next;
}

function buildPayloadFromPatch(patch: CronPayloadPatch): CronPayload {
  if (patch.kind === 'systemEvent') {
    if (typeof patch.text !== 'string' || patch.text.length === 0) {
      throw new Error('cron.update payload.kind="systemEvent" requires text');
    }
    return { kind: 'systemEvent', text: patch.text };
  }
  if (typeof patch.message !== 'string' || patch.message.length === 0) {
    throw new Error('cron.update payload.kind="agentTurn" requires message');
  }
  return {
    kind: 'agentTurn',
    message: patch.message,
    timeoutSeconds: patch.timeoutSeconds,
  };
}

function mergeCronDelivery(
  existing: CronDelivery | undefined,
  patch: Partial<CronDelivery>,
): CronDelivery {
  const next: CronDelivery = {
    mode: existing?.mode ?? 'none',
    bestEffort: existing?.bestEffort,
  };
  if (typeof patch.mode === 'string') next.mode = patch.mode;
  if (typeof patch.bestEffort === 'boolean') next.bestEffort = patch.bestEffort;
  return next;
}

export function isJobDue(job: CronJob, nowMs: number, opts: { forced: boolean }): boolean {
  if (!job.state) job.state = {};
  if (typeof job.state.runningAtMs === 'number') return false;
  if (opts.forced) return true;
  // A slot of a clock a host's daemon holds is that daemon's to run.
  if (isClockOwned(job)) return false;
  return job.enabled && typeof job.state.nextRunAtMs === 'number' && nowMs >= job.state.nextRunAtMs;
}
