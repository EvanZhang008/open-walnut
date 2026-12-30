/**
 * Timer / execution engine — adapted from moltbot/src/cron/service/timer.ts
 *
 * Simplified for Walnut's single-process model:
 * - Uses broadcastCronNotification + runMainAgentWithPrompt instead of
 *   enqueueSystemEvent + requestHeartbeatNow.
 * - No agentId routing, no channel/provider delivery fields.
 * - Simple promise-chain locking (no store-level lock map).
 */

import type { CronJob, CronServiceState, CronEvent, ExecutorRunContext, SentInfo, SentRun } from './types.js';
import { cloudModeSkipsJob, computeJobNextRunAtMs, isClockOwned, nextWakeAtMs, recomputeNextRuns, scheduleNextRunAtMs } from './jobs.js';
import { diskStampOf, ensureLoaded, forgetDiskStamp, keepsStore, persist } from './store.js';
import { withFileLock } from '../../utils/file-lock.js';
import { copyCallerCounter, registerSampleNote } from '../observability/memory-ledger.js';
import {
  appendFireRow, auditDelivery, injectedPreview, wakeAuditEntry, TRIGGER_FIRE_LOG_MAX,
} from './trigger-audit.js';
import { whereSent } from './held-fires.js';
import { scheduledSlotLine } from '../../providers/trigger-envelope-core.js';
import {
  appendRun, catchUpNote, HELD_RECHECK_MS, judgesSlots, runEntry, runFailed, runSlots, SLOT_RETRIES,
} from './run-log.js';
import { amendAsSent, asSentResult, sentRunOutcome, unrecordedSentRun } from './sent-run.js';
import { beginOutwardSend, doorRefusalMessage, doorsClosed, knownOpState, leaderPermitActive, onceOutwardDoorsOpened, outwardDoorRefusal, registersOps, reportOutwardSend } from '../leader/switch/doors.js';

const MAX_TIMER_DELAY_MS = 60_000;

/**
 * Maximum wall-clock time for a single job execution. Acts as a safety net
 * on top of the per-provider / per-agent timeouts to prevent one stuck job
 * from wedging the entire cron lane.
 */
const DEFAULT_JOB_TIMEOUT_MS = 10 * 60_000; // 10 minutes

/**
 * The whole run's cap. An init processor's `timeoutSeconds` bounds that ACTION only
 * (executeJobCore): it used to cap the whole run too, so the Inbox Triage routine
 * (a 30 s batch action) cut its own executor's start, which may wait up to a minute
 * for room on its host (routines/run-start-deps.ts ROUTINE_WAIT_MS). The run was
 * failed with "timed out" while the start went on unowned, and Run now still read
 * `ran: true` (2026-11-10 CI). Exported for the guard test.
 */
export function jobTimeoutMs(job: Pick<CronJob, 'payload' | 'initProcessor'>): number {
  if (job.payload.kind === 'agentTurn' && typeof job.payload.timeoutSeconds === 'number') {
    return job.payload.timeoutSeconds * 1_000;
  }
  const init = initTimeoutMs(job);
  return Math.max(DEFAULT_JOB_TIMEOUT_MS, init ?? 0);
}

function initTimeoutMs(job: Pick<CronJob, 'initProcessor'>): number | undefined {
  const s = job.initProcessor?.timeoutSeconds;
  return typeof s === 'number' && Number.isFinite(s) && s > 0 ? s * 1_000 : undefined;
}

/** Race `work` against `ms`; the timer never outlives the race. */
async function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Exponential backoff delays (in ms) indexed by consecutive error count.
 * After the last entry the delay stays constant.
 */
const ERROR_BACKOFF_SCHEDULE_MS = [
  30_000,         // 1st error  ->  30 s
  60_000,         // 2nd error  ->   1 min
  5 * 60_000,     // 3rd error  ->   5 min
  15 * 60_000,    // 4th error  ->  15 min
  60 * 60_000,    // 5th+ error ->  60 min
];

function errorBackoffMs(consecutiveErrors: number): number {
  const idx = Math.min(consecutiveErrors - 1, ERROR_BACKOFF_SCHEDULE_MS.length - 1);
  return ERROR_BACKOFF_SCHEDULE_MS[Math.max(0, idx)];
}

// ── Locking ──

/**
 * Two-layer lock. The promise chain serializes async operations within this
 * process; the file lock (`${storePath}.lock`) serializes read-modify-write
 * cycles ACROSS processes. 2026-08-04 incident: an orphaned second server
 * shared cron-jobs.json with prod — each side blind-wrote its stale snapshot,
 * flapping jobs back to a due state and re-firing a daily job ~19× in a day.
 * All locked sections here are short (load + mutate + persist), so holding
 * the file lock for their duration is safe. Sections that read a kept store
 * (lockedInProcess: quiet trigger checks; keptSection: lists, clock placements)
 * skip the file lock and take it before any write.
 */
export async function locked<T>(state: CronServiceState, fn: () => Promise<T>): Promise<T> {
  // Before the await: the frames above are the ops that asked.
  noteCronFileLock();
  return await inProcessSection(state, () => withFileLock(state.deps.storePath, fn));
}

/**
 * Who takes the store's file lock (`cronFileLocksBy` on each memory sample line). Each lock cycle
 * makes about a dozen file events, and macOS's file event daemon keeps them all while one of its
 * subscribers lags: 2026-12-06 the Mac's server still took it about 40 times a minute after quiet
 * trigger checks stopped taking it, and nothing said which ops.
 */
const noteCronFileLock = copyCallerCounter('cronFileLocks', 4);

/**
 * The in-process half of `locked` alone: in order with every other op of this process, but with no
 * file lock. For a section that only reads the files and changes memory; one that writes takes the
 * file lock itself first (trigger-check-batch.ts).
 */
export async function lockedInProcess<T>(state: CronServiceState, fn: () => Promise<T>): Promise<T> {
  return await inProcessSection(state, fn);
}

/** What a `keptSection` step found: its answer, whether the store must be written, and what follows a write. */
export interface KeptStep<T> {
  value: T;
  write: boolean;
  /** Runs after the write (re-arm the timer, send events). */
  afterWrite?: () => void;
}

const keptCounts = { lockless: 0, written: 0, reread: 0 };
registerSampleNote('cronKept', () => `lockless=${keptCounts.lockless} written=${keptCounts.written} reread=${keptCounts.reread}`);

/**
 * A section that reads the store and writes only when it changed something (a list whose recompute
 * moved a next run, a clock placement that handed one over). In this process's order, but with no
 * file lock while both files still carry the stamps this process last saw: the store in memory is
 * then what a locked reload would read. A step that must write takes the file lock; when another
 * writer changed the files meanwhile, it runs again on what they hold, under the lock.
 *
 * 2026-12-06, the Mac: lists (each push of a host's triggers, the status pass, the stranded sweep)
 * and clock placements took the lock about 40 times a minute, a dozen file events each, kept by
 * macOS's file event daemon while one of its subscribers lagged (it grew past 10 GB).
 * `step` must leave the store as it found it when it answers `write: false`.
 */
export async function keptSection<T>(state: CronServiceState, step: () => Promise<KeptStep<T>> | KeptStep<T>): Promise<T> {
  return await inProcessSection(state, async () => {
    if (keepsStore(state, await diskStampOf(state))) {
      state.keptAt = Date.now();
      const first = await step();
      if (!first.write) {
        keptCounts.lockless += 1;
        return first.value;
      }
      return await withStoreFileLock(state, async () => {
        if (state.disk && await diskStampOf(state) === state.disk.stamp) {
          keptCounts.written += 1;
          await persist(state);
          first.afterWrite?.();
          return first.value;
        }
        keptCounts.reread += 1;
        // The store in memory carries the step's changes: never keep it (a stat that failed once
        // and then matched would keep it, and the step would find nothing left to do).
        forgetDiskStamp(state);
        return await lockedStep(state, step);
      });
    }
    return await withStoreFileLock(state, () => lockedStep(state, step));
  });
}

async function lockedStep<T>(state: CronServiceState, step: () => Promise<KeptStep<T>> | KeptStep<T>): Promise<T> {
  await ensureLoaded(state, { forceReload: true, skipRecompute: true });
  const r = await step();
  if (r.write) {
    await persist(state);
    r.afterWrite?.();
  }
  return r.value;
}

/** The file half of `locked`, taken inside a `lockedInProcess` section that must write after all. */
export async function withStoreFileLock<T>(state: CronServiceState, fn: () => Promise<T>): Promise<T> {
  noteCronFileLock();
  return await withFileLock(state.deps.storePath, fn);
}

async function inProcessSection<T>(state: CronServiceState, fn: () => Promise<T>): Promise<T> {
  const prev = state.op;
  state.lockSeq = (state.lockSeq ?? 0) + 1;
  let resolve!: () => void;
  state.op = new Promise<void>((r) => { resolve = r; });
  await prev.catch(() => {});
  try {
    return await fn();
  } catch (err) {
    // The op may have changed the store in memory and never written it: read the files again.
    forgetDiskStamp(state);
    throw err;
  } finally {
    resolve();
  }
}

/** Lazy accessor — tolerates states constructed without the field (tests). */
export function replayGuardOf(state: CronServiceState): Map<string, number | null> {
  if (!state.replayGuard) state.replayGuard = new Map();
  return state.replayGuard;
}

/**
 * True when this process already executed the job for the current schedule
 * slot, regardless of what the (shared, externally writable) store file says.
 * `null` guard = no future runs (finished one-shot).
 */
function replayGuardBlocks(state: CronServiceState, job: CronJob, nowMs: number): boolean {
  const guard = replayGuardOf(state).get(job.id);
  if (guard === undefined) return false;
  if (guard === null || nowMs < guard) {
    state.deps.log.warn('replay guard: job already ran this slot — skipping despite due store state', {
      jobId: job.id,
      jobName: job.name,
      guardUntilMs: guard,
      storeNextRunAtMs: job.state.nextRunAtMs,
    });
    return true;
  }
  return false;
}

// ── Event emission ──

export function emit(state: CronServiceState, evt: CronEvent): void {
  try {
    state.deps.onEvent?.(evt);
  } catch {
    /* ignore subscriber errors */
  }
}

// ── Timer management ──

export function armTimer(state: CronServiceState): void {
  if (state.timer) {
    clearTimeout(state.timer);
  }
  state.timer = null;

  if (!state.deps.cronEnabled) {
    state.deps.log.debug('armTimer skipped - scheduler disabled');
    return;
  }

  const nextAt = nextWakeAtMs(state);
  // A machine without the write permission takes no due slot (findDueJobs), so nextWakeAtMs
  // offers none: it ticks the moment the permission arrives, and polls once a minute meanwhile
  // (a stopped timer has no poll left, and the opening then arms nothing).
  if (!nextAt && doorsClosed()) {
    state.timer = setTimeout(() => {
      void onTimer(state).catch((err) => state.deps.log.error('timer tick failed', { err: String(err) }));
    }, MAX_TIMER_DELAY_MS);
    onceOutwardDoorsOpened(`cron-timer:${state.deps.storePath}`, () => {
      if (!state.timer) return;
      clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        void onTimer(state).catch((err) => state.deps.log.error('timer tick failed', { err: String(err) }));
      }, 0);
    });
    return;
  }
  if (!nextAt) {
    const jobCount = state.store?.jobs.length ?? 0;
    const enabledCount = state.store?.jobs.filter((j) => j.enabled).length ?? 0;
    state.deps.log.debug('armTimer skipped - no jobs with nextRunAtMs', { jobCount, enabledCount });
    return;
  }

  const now = state.deps.nowMs();
  const delay = Math.max(nextAt - now, 0);
  // Wake at least once a minute to avoid schedule drift and recover quickly
  // when the process was paused or wall-clock time jumps.
  const clampedDelay = Math.min(delay, MAX_TIMER_DELAY_MS);

  state.timer = setTimeout(async () => {
    try {
      await onTimer(state);
    } catch (err) {
      state.deps.log.error('timer tick failed', { err: String(err) });
    }
  }, clampedDelay);

  state.deps.log.debug('timer armed', {
    nextAt,
    delayMs: clampedDelay,
    clamped: delay > MAX_TIMER_DELAY_MS,
  });
}

export function stopTimer(state: CronServiceState): void {
  if (state.timer) {
    clearTimeout(state.timer);
  }
  state.timer = null;
}

// ── Core execution ──

/** What a dispatch observed and produced, for the wake counter + its audit line. */
export type JobRunOutcome = {
  status: 'ok' | 'error' | 'skipped';
  error?: string;
  startedAt: number;
  endedAt: number;
  /**
   * Wake jobs: the counter value the dispatch OBSERVED. Subtracted (never
   * zeroed) so an event that arrived mid-run survives into the next batch.
   */
  wakeObserved?: number;
  /** The executor's own sentence, for the wake fire's audit row. */
  summary?: string;
  /** The text this run actually handed the executor, for the injected preview. */
  dispatched?: string;
  /** The session the run landed in, when the executor named one. */
  sessionId?: string;
  /** Its message waits for its task's move (TriggerAuditDelivery.heldMessageId). */
  heldMessageId?: string;
  /** Run now: a person asked for this run, the schedule did not. */
  manual?: boolean;
  /** The newest slot this run stood for (run-log.ts runSlots); absent for Run now. */
  slotMs?: number;
  /** The oldest, when it stood for every slot from it to `slotMs`. */
  firstSlotMs?: number;
  /** A catch-up run made for this missed slot. */
  catchUpMs?: number;
  /** The run failed because something broke before it did its work: worth another try in its slot. */
  retryable?: boolean;
  /** The run was held behind an earlier one that has not started (that run's task): its slots stay owed. */
  heldBy?: string;
};

/**
 * Apply the result of a job execution to the job's state.
 * Handles consecutive error tracking, exponential backoff, one-shot disable,
 * the wake counter, and nextRunAtMs computation. Returns `true` if the job
 * should be deleted.
 */
export function applyJobResult(
  state: CronServiceState,
  job: CronJob,
  result: JobRunOutcome,
): boolean {
  job.state.runningAtMs = undefined;
  // This run is recorded now: its sent mark (sent-run.ts), and an older run's, have done their part.
  if (job.state.sentRun && job.state.sentRun.startedAtMs <= result.startedAt) delete job.state.sentRun;
  job.state.lastRunAtMs = result.startedAt;
  job.state.lastStatus = result.status;
  job.state.lastDurationMs = Math.max(0, result.endedAt - result.startedAt);
  job.state.lastError = result.error;
  // No updatedAtMs: a run changes no definition. It moved the definitions file (cron-jobs.json,
  // 1 MB, git-synced) at every run and every fire of every trigger: 4 of its 6 writes in seven
  // minutes on the live server (2026-12-11). Nothing reads it (the routines copy and the revision
  // leave it out); its end is the state's lastRunAtMs and lastDurationMs.

  // Track consecutive errors for backoff / auto-disable.
  if (result.status === 'error') {
    job.state.consecutiveErrors = (job.state.consecutiveErrors ?? 0) + 1;
  } else {
    job.state.consecutiveErrors = 0;
  }

  // Wake counter: SUBTRACT what the dispatch observed instead of zeroing it.
  // This runs AFTER the executor, so events that arrived during the run are
  // already in the counter — zeroing would silently swallow that whole batch
  // (the one subtlety this feature has). Applied for 'skipped' too, for the same
  // reason the replay guard below is: the slot was consumed either way.
  //
  // NOT applied to a run that ERRORED. The count is the record that those items
  // arrived and have not been looked at, and an error means nobody looked: the run
  // never reached a session, or the session died before reading its batch. Taking
  // the count anyway spent the batch on nothing AND left the routine below its
  // threshold, so the backoff retry arrived as "no new items" (skipWhenIdle) and
  // the clock leg stalled until the threshold filled again from scratch.
  //
  // NOT applied to a run held behind an earlier one that has not started either: nobody looked
  // at those items, and its look again must still see them (or skipWhenIdle would read the owed
  // slots as "no new items" and settle them with nothing done).
  if (job.wake) {
    const observed = result.status === 'error' || result.heldBy ? 0 : Math.max(0, Math.floor(result.wakeObserved ?? 0));
    job.state.wakeCount = Math.max(0, (job.state.wakeCount ?? 0) - observed);
    if (observed > 0 && result.status !== 'skipped') {
      // One audit row per wake fire, with the text the run injected. A 'skipped'
      // run never reached an executor, so calling that a fire would be a lie —
      // its lastStatus/lastError carry the reason instead.
      job.state.fireLog = appendFireRow(
        job.state.fireLog,
        wakeAuditEntry({
          atMs: result.startedAt,
          items: observed,
          durationMs: job.state.lastDurationMs,
          ...(result.error ? { error: result.error } : {}),
          delivery: auditDelivery({
            status: result.status === 'error' ? 'error' : 'ok',
            retry: false,
            ...whereSent(result),
            ...(result.error ? { error: result.error } : {}),
          }),
          ...(result.dispatched ? { injected: injectedPreview(result.dispatched) } : {}),
        }),
        TRIGGER_FIRE_LOG_MAX,
      );
    }
  }

  recordSessionRun(job, result);
  const retryAt = slotRetryAtMs(job, result) ?? heldRecheckAtMs(job, result);
  settleOwed(job, result, retryAt);

  const shouldDelete =
    job.schedule.kind === 'at' && result.status === 'ok' && job.deleteAfterRun === true;

  // Arm the replay guard for every terminal result (including 'skipped' —
  // the slot was consumed either way). Set below once nextRunAtMs is known.
  const armGuard = (nextMs: number | undefined) => {
    replayGuardOf(state).set(job.id, typeof nextMs === 'number' ? nextMs : null);
  };

  if (!shouldDelete) {
    if (job.schedule.kind === 'at') {
      // One-shot jobs are always disabled after ANY terminal status
      // (ok, error, or skipped). This prevents tight-loop rescheduling.
      job.enabled = false;
      job.state.nextRunAtMs = undefined;
      armGuard(undefined);
      if (result.status === 'error') {
        state.deps.log.warn('disabling one-shot job after error', {
          jobId: job.id,
          jobName: job.name,
          consecutiveErrors: job.state.consecutiveErrors,
          error: result.error,
        });
      }
    } else if (retryAt !== undefined) {
      // A start that broke (no room on the host) is tried again inside its own slot: a daily
      // routine's next slot is a day away, and the 2026-11-08 reflection lost its day that way.
      // A run held behind one that has not started looks again the same way (2026-11-12).
      job.state.nextRunAtMs = retryAt;
      armGuard(retryAt);
      state.deps.log.info(result.heldBy
        ? 'routine run held behind an earlier run that has not started: looking again'
        : 'routine start failed: trying again in its slot', {
        jobId: job.id, slotMs: job.state.retrySlotMs, owedFromMs: job.state.owedFromMs,
        ...(result.heldBy ? { heldBy: result.heldBy } : { attempt: job.state.consecutiveErrors }), nextRunAtMs: retryAt,
      });
    } else if (result.status === 'error' && job.enabled) {
      // Apply exponential backoff for errored jobs to prevent retry storms.
      const backoff = errorBackoffMs(job.state.consecutiveErrors ?? 1);
      const normalNext = computeJobNextRunAtMs(job, result.endedAt);
      const backoffNext = result.endedAt + backoff;
      // Use whichever is later: the natural next run or the backoff delay.
      job.state.nextRunAtMs =
        normalNext !== undefined ? Math.max(normalNext, backoffNext) : backoffNext;
      armGuard(job.state.nextRunAtMs);
      state.deps.log.info('applying error backoff', {
        jobId: job.id,
        consecutiveErrors: job.state.consecutiveErrors,
        backoffMs: backoff,
        nextRunAtMs: job.state.nextRunAtMs,
      });
    } else if (job.enabled) {
      job.state.nextRunAtMs = computeJobNextRunAtMs(job, result.endedAt);
      armGuard(job.state.nextRunAtMs);
    } else {
      job.state.nextRunAtMs = undefined;
      armGuard(undefined);
    }
  } else {
    replayGuardOf(state).delete(job.id);
  }
  recordRoutineRun(state, job, result, retryAt);

  return shouldDelete;
}

/**
 * When a failed run is tried again inside its slot (run-log.ts SLOT_RETRIES): a recurring routine
 * whose start broke before it did its work, while its tries last and the try lands before the
 * next slot. Sets or clears `retrySlotMs`; undefined = no retry.
 */
function slotRetryAtMs(job: CronJob, result: JobRunOutcome): number | undefined {
  const slot = result.slotMs;
  // Tries of this slot so far, this one included: counted per slot, so yesterday's failures
  // never use up today's tries.
  const tries = triesOfSlot(job, slot) + 1;
  // Only a routine judged slot by slot (hourly or slower): a frequent one's next slot is soon anyway.
  if (result.status !== 'error' || !result.retryable || slot === undefined || tries > SLOT_RETRIES
    || !judgesSlots(job, result.endedAt)) {
    delete job.state.retrySlotMs;
    return undefined;
  }
  const at = result.endedAt + errorBackoffMs(tries);
  const next = computeJobNextRunAtMs(job, Math.max(slot, result.endedAt) + 1);
  if (next !== undefined && at >= next) {
    delete job.state.retrySlotMs;
    return undefined;
  }
  job.state.retrySlotMs = slot;
  return at;
}

/**
 * When a run held behind an earlier one that has not started looks again (2026-11-12: Inbox
 * Triage's 16:20 run waited for a slot on a full Mac, and every run after it skipped): soon, inside
 * its slot, while the routine is judged slot by slot; at its next slot otherwise, which stands for
 * the owed ones too (run-log.ts runSlots). Sets `retrySlotMs`; undefined = no look again.
 */
function heldRecheckAtMs(job: CronJob, result: JobRunOutcome): number | undefined {
  const slot = result.slotMs;
  if (!result.heldBy || slot === undefined || !job.enabled || !judgesSlots(job, result.endedAt)) return undefined;
  const at = result.endedAt + HELD_RECHECK_MS;
  const next = computeJobNextRunAtMs(job, Math.max(slot, result.endedAt) + 1);
  if (next !== undefined && at >= next) return undefined;
  job.state.retrySlotMs = slot;
  return at;
}

/**
 * The slots still owed after this run (`owedFromMs`, run-log.ts runSlots). A held run, or a failed
 * start tried again, keeps every slot it stood for owed: the next run stands for them. Any other
 * scheduled run settled them, good or failed (a failure is then each slot's missed run, with its
 * error). A run that stood for no slot (Run now, a trigger) leaves them as they are.
 */
function settleOwed(job: CronJob, result: JobRunOutcome, retryAt: number | undefined): void {
  if (result.slotMs === undefined) return;
  const owes = (result.heldBy && judgesSlots(job, result.endedAt)) || retryAt !== undefined;
  if (!owes || !job.enabled) {
    delete job.state.owedFromMs;
    return;
  }
  // Only the slots this run stood for. The run it waits for owes its own slot only if it is
  // recorded failed while this backlog lasts (ops.ts recordRunStartFailure); one that starts
  // did its work, and the next run must not claim it did not.
  const first = result.firstSlotMs ?? result.slotMs;
  const prior = job.state.owedFromMs;
  job.state.owedFromMs = typeof prior === 'number' ? Math.min(prior, first) : first;
}

/** Runs already recorded for `slot` that tried to do its work (a held run did not try). */
function triesOfSlot(job: CronJob, slot: number | undefined): number {
  if (slot === undefined) return 0;
  return (job.state.runLog ?? []).filter((e) => e.slotMs === slot && !e.heldBy).length;
}

/** The run's row in the routine's history, and its error in the log (run-log.ts). */
function recordRoutineRun(state: CronServiceState, job: CronJob, result: JobRunOutcome, retryAt: number | undefined): void {
  if (job.check) return;
  // A try again of a slot whose start had failed is the slot's second (third...) row.
  const attempt = result.heldBy ? 1 : triesOfSlot(job, result.slotMs) + 1;
  const entry = runEntry({
    atMs: result.startedAt,
    durationMs: result.endedAt - result.startedAt,
    status: result.status,
    ...(result.slotMs !== undefined ? { slotMs: result.slotMs } : {}),
    ...(result.firstSlotMs !== undefined ? { firstSlotMs: result.firstSlotMs } : {}),
    ...(result.heldBy ? { heldBy: result.heldBy } : {}),
    ...(result.error ? { error: result.error } : {}),
    ...(result.summary ? { summary: result.summary } : {}),
    ...(result.sessionId ? { sessionId: result.sessionId } : {}),
    ...(result.manual ? { manual: true } : {}),
    ...(result.catchUpMs !== undefined ? { catchUpMs: result.catchUpMs } : {}),
    ...(attempt > 1 ? { attempt } : {}),
    // A held run's look again is not a retry of a failure: owedFromMs keeps its slots.
    ...(retryAt !== undefined && !result.heldBy ? { willRetryAtMs: retryAt } : {}),
  });
  job.state.runLog = appendRun(job.state.runLog, entry, (s) => scheduleNextRunAtMs(job, s + 1));
  // The history begins with this run's slots, so they are judged too.
  job.state.runLogSinceMs ??= Math.min(result.firstSlotMs ?? result.slotMs ?? result.startedAt, result.startedAt);
  if (runFailed(entry)) {
    state.deps.log.warn('routine run failed', {
      jobId: job.id, jobName: job.name, status: result.status, error: result.error,
      slotMs: result.slotMs, durationMs: entry.durationMs, ...(retryAt !== undefined ? { retryAtMs: retryAt } : {}),
    });
  }
}

/**
 * A routine that runs in a task's session keeps one History row per run, the
 * row a host's daemon leaves when the clock is there (clock-routine-v1): the
 * task's badge reads the same list wherever the clock is, Run now included.
 */
function recordSessionRun(job: CronJob, result: JobRunOutcome): void {
  if (job.executor?.type !== 'session' || job.wake || job.check || result.status === 'skipped') return;
  job.state.fireLog = appendFireRow(
    job.state.fireLog,
    {
      ...wakeAuditEntry({
        atMs: result.startedAt,
        items: 0,
        durationMs: job.state.lastDurationMs,
        ...(result.error ? { error: result.error } : {}),
        delivery: auditDelivery({
          status: result.status === 'error' ? 'error' : 'ok',
          retry: false,
          ...whereSent(result),
          ...(result.error ? { error: result.error } : {}),
        }),
        ...(result.dispatched ? { injected: injectedPreview(result.dispatched) } : {}),
      }),
      ...(result.manual ? { manual: true as const } : {}),
    },
    TRIGGER_FIRE_LOG_MAX,
  );
  job.state.fireCount = (job.state.fireCount ?? job.state.lastFireSeq ?? 0) + 1;
}

/**
 * Dispatch a single job to the appropriate execution target.
 *
 * - **main** session target: broadcast a cron notification, then optionally
 *   wake the main agent immediately (wakeMode === 'now').
 * - **isolated** session target: run an isolated agent job, then optionally
 *   announce the result back to the main session.
 */
/** How one execution ended, as executeJobCore reports it. */
export interface JobExecution {
  status: 'ok' | 'error' | 'skipped';
  error?: string;
  summary?: string;
  /** The text handed to the executor, for the wake fire's audit preview. */
  dispatched?: string;
  sessionId?: string;
  /** Its message waits for its task's move (TriggerAuditDelivery.heldMessageId). */
  heldMessageId?: string;
  /** The executor broke rather than declined (registry.ts runExecutor). */
  retryable?: boolean;
  /** The init processor declined only because an earlier run has not started (its task). */
  heldBy?: string;
  /** The outward door refused the run before it started (releaseRefusedRun): nothing ran. */
  notPermitted?: true;
}

/** A catch-up run: the slot it stands for, or every slot from `fromMs` to `toMs` (run-log.ts). */
type CatchUp = { fromMs: number; toMs?: number };

/** What executeJob hands every delivery of the run (ExecutorRunContext). */
type RunCtx = Pick<ExecutorRunContext, 'slotMs' | 'markSent'>;

async function executeJobCore(
  state: CronServiceState,
  job: CronJob,
  /** A human pressed Run now. The idle gate is a cadence rule, and they outrank it. */
  forced = false,
  /** A catch-up run: the executor is told which runs it stands for (run-log.ts). */
  catchUp?: CatchUp,
  /** The run's slot and its sent mark (sent-run.ts), handed to whatever delivers its work. */
  runCtx: RunCtx = {},
): Promise<JobExecution> {
  // ── Wake: nothing new, nothing to do ──
  // Here rather than in findDueJobs: a job filtered out THERE keeps a past-due
  // nextRunAtMs and is re-evaluated on every tick forever. Reaching this point
  // means the slot is spent — applyJobResult computes the next run for a
  // 'skipped' result and arms the replay guard. Before the init processor too:
  // an idle slot must cost neither an action nor a model call.
  //
  // `forced` is exempt. Run now is a person asking to see this routine work, and
  // answering it with a silent 'skipped' (no reason anywhere on the card, because a
  // skip writes no lastError and no fire row) reads as the button being broken.
  if (!forced && job.wake?.skipWhenIdle && (job.state.wakeCount ?? 0) === 0) {
    return { status: 'skipped', summary: 'no new items' };
  }

  // ── Init processor (optional pre-step action) ──
  let initOutput: string | undefined;
  if (job.initProcessor) {
    if (!state.deps.runAction) {
      return { status: 'skipped', error: 'no action runner configured' };
    }
    const actionTimeout = initTimeoutMs(job);
    const actionRun = state.deps.runAction(
      job.initProcessor.actionId,
      job.initProcessor.params ?? {},
    );
    let actionResult: Awaited<typeof actionRun>;
    try {
      actionResult = actionTimeout === undefined
        ? await actionRun
        : await withTimeout(actionRun, actionTimeout,
          `cron: init processor '${job.initProcessor.actionId}' timed out after ${actionTimeout / 1_000}s`);
    } catch (err) {
      return { status: 'error', error: err instanceof Error ? err.message : String(err) };
    }
    if (actionResult.status === 'error') {
      return { status: 'error', error: actionResult.error };
    }
    // The action DECLINED this fire (see CronServiceDeps.runAction). Returning
    // before the executor is the whole point: an init processor is the only place
    // that can refuse a run before a session, a task or a model call exists.
    // `heldBy`: declined only because an earlier run has not started; its slots stay owed.
    if (actionResult.status === 'skipped') {
      const heldBy = typeof actionResult.heldBy === 'string' && actionResult.heldBy.trim() ? actionResult.heldBy.trim() : undefined;
      return { status: 'skipped', summary: actionResult.summary, ...(heldBy ? { heldBy } : {}) };
    }

    // targetAgent used to pipe the action result into a config-defined action
    // agent that ran inside the server. Recorded as a failed run rather than
    // silently ignored: the field is still in stored jobs, and a job that looks
    // like it ran while doing nothing is worse than one that says why it didn't.
    if (job.initProcessor.targetAgent) {
      return { status: 'error', error: 'action agents were removed; use the claude-code executor' };
    }

    // invokeAgent=false → return action result directly, done
    if (job.initProcessor.invokeAgent === false) {
      return {
        status: actionResult.status,
        summary: actionResult.summary,
        error: actionResult.error,
      };
    }

    // invokeAgent=true (default) → inject output into payload, continue normal flow
    initOutput = actionResult.summary
      || (actionResult.data ? JSON.stringify(actionResult.data) : undefined)
      || `[action '${job.initProcessor.actionId}' completed with no output]`;
  }
  // A catch-up run says which run it is, ahead of everything the session reads; a scheduled one names
  // its slot, in the routine's zone with the date (2026-11-28: a turn that ran late on a sleeping Mac read
  // "today" from another timestamp and skipped the day). Every executor below reads this lead.
  const tz = job.schedule.kind === 'cron' ? job.schedule.tz : undefined;
  const lead = catchUp ? `${catchUpNote(catchUp.fromMs, state.deps.nowMs(), catchUp.toMs, tz)}\n\n`
    : runCtx.slotMs !== undefined ? `${scheduledSlotLine(runCtx.slotMs, tz)}\n\n` : '';

  // ── Routines layer: non-legacy executors (e.g. claude-code) dispatch via
  // runExecutor. main-agent/walnut-agent executors fall through to the legacy
  // paths below, which carry the notification/announce plumbing.
  const executor = job.executor;
  const isLegacyExecutor =
    !executor || executor.type === 'main-agent' || executor.type === 'walnut-agent';
  if (!isLegacyExecutor) {
    if (!state.deps.runExecutor) {
      return { status: 'skipped', error: `executor '${executor.type}' requires runExecutor dependency` };
    }
    const instructions = typeof executor.config?.instructions === 'string'
      ? executor.config.instructions
      : '';
    if (!instructions.trim() && !initOutput) {
      return { status: 'skipped', error: `executor '${executor.type}' requires non-empty instructions` };
    }
    const message = lead + (initOutput ? `${initOutput}\n\n${instructions}` : instructions);
    const ctx: ExecutorRunContext = {
      ...runCtx,
      ...(catchUp ? { runForMs: catchUp.fromMs } : {}),
      ...(initOutput ? { parts: { lead, initOutput, instructions } } : {}),
    };
    const res = await state.deps.runExecutor(job, executor, message, ctx);
    // `delivered.text` is the exact text a session received when the executor
    // knows it (the session executor does); otherwise the message we dispatched
    // is the honest answer to "what did this run inject".
    return {
      ...res,
      dispatched: res.delivered?.text ?? message,
      ...(res.delivered?.sessionId ? { sessionId: res.delivered.sessionId } : {}),
      ...(res.delivered?.heldMessageId ? { heldMessageId: res.delivered.heldMessageId } : {}),
    };
  }

  if (job.sessionTarget === 'main') {
    if (job.payload.kind !== 'systemEvent' || !job.payload.text.trim()) {
      return {
        status: 'skipped',
        error: 'main job requires non-empty systemEvent text',
      };
    }

    const text = lead + (initOutput ? `${initOutput}\n\n${job.payload.text}` : job.payload.text);
    // The answer comes in the Main task's session, never in the home chat.
    await state.deps.broadcastCronNotification(text, job.name, { agentWillRespond: false });

    if (job.wakeMode === 'now') {
      try {
        await state.deps.runMainAgentWithPrompt(text, job.name, job, runCtx);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        state.deps.log.warn('runMainAgentWithPrompt failed', {
          jobId: job.id,
          err: errMsg,
        });
        // Return error status so backoff engages. The notification was already
        // broadcast, but the agent failed — callers should back off and retry.
        return { status: 'error', error: errMsg, summary: text, dispatched: text };
      }
    } else {
      // Queue for agent's next interaction (next-cycle)
      state.deps.queueCronNotificationForAgent?.(text, job.name);
    }

    return { status: 'ok', summary: text, dispatched: text };
  }

  // Isolated session target
  if (job.payload.kind !== 'agentTurn') {
    return { status: 'skipped', error: 'isolated job requires payload.kind=agentTurn' };
  }

  const message = lead + (initOutput ? `${initOutput}\n\n${job.payload.message}` : job.payload.message);
  const res = await state.deps.runIsolatedAgentJob({
    job,
    message,
    ...(runCtx.markSent ? { markSent: runCtx.markSent } : {}),
  });

  // Post a short summary back to the main session if delivery mode is 'announce'.
  const summaryText = res.summary?.trim();
  const deliveryMode = job.delivery?.mode ?? 'none';

  if (summaryText && deliveryMode === 'announce') {
    const prefix = 'Cron';
    const label =
      res.status === 'error' ? `${prefix} (error): ${summaryText}` : `${prefix}: ${summaryText}`;
    await state.deps.broadcastCronNotification(label, job.name, { agentWillRespond: false });

    if (job.wakeMode === 'now') {
      try {
        await state.deps.runMainAgentWithPrompt(label, job.name, job);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        state.deps.log.warn('runMainAgentWithPrompt failed (announce)', {
          jobId: job.id,
          err: errMsg,
        });
        // Propagate error so backoff engages (notification already broadcast)
        return { status: 'error', error: errMsg, summary: res.summary, dispatched: message };
      }
    }
  }

  return {
    status: res.status,
    error: res.error,
    summary: res.summary,
    dispatched: message,
  };
}

/**
 * THE entry every server-clock run takes: the timer's tick, the boot catch-up (`start`) and a
 * Run (`run`, due or forced). Decides the slots a scheduled run stands for (run-log.ts runSlots),
 * updates state, emits events, handles the timeout and applies the result to a fresh load. No
 * other path calls executeJobCore or records a scheduled run (scheduled-run-entry-guard.test.ts).
 */
export async function executeJob(
  state: CronServiceState,
  job: CronJob,
  /** `catchUpMs`: a forced run made for this missed slot (run-log.ts). */
  options: { forced?: boolean; catchUpMs?: number } = {},
): Promise<JobExecution> {
  if (!job.state) {
    job.state = {};
  }
  const registers = slotRegisters(job, options.forced === true);
  // Backstop of the outward door (findDueJobs and run() check it before a slot is taken): a
  // permission lost in between releases the running marker and leaves the slot due. A slot that
  // registers has its begin below as its door, and no check before it (slotRegisters).
  if (!registers && leaderPermitActive()) {
    const refused = outwardDoorRefusal('cron-fire', cronFireOpId(job));
    if (refused) return await releaseRefusedRun(state, job, refused);
  }
  // The leader switch's automatic takeover on (doors.ts registersOps): a scheduled slot's op id goes to the witnesses
  // first, so a slot the old leader ran after the copy this server started from is set aside here, never run twice.
  if (registers) {
    const opId = cronFireOpId(job);
    try {
      await beginOutwardSend('cron-fire', opId);
    } catch (err) {
      if (knownOpState(err)) return await settleSetAside(state, job, state.deps.nowMs());
      return await releaseRefusedRun(state, job, doorRefusalMessage(err));
    }
    // Begun is run: the outcome is "sent" whatever the run does (at most once, never again under this id).
    reportOutwardSend(opId, 'sent');
  }
  const startedAt = state.deps.nowMs();
  // A run the schedule asked for (a tick, a boot catch-up, a due run) stands for its slots, every
  // one that came due since and every one still owed (run-log.ts runSlots); Run now for none.
  const slots = options.forced ? undefined : runSlots(job, startedAt);
  if (slots === null) return await settleSetAside(state, job, startedAt);
  const catchUp: CatchUp | undefined = options.catchUpMs !== undefined
    ? { fromMs: options.catchUpMs }
    : slots?.late ? { fromMs: slots.firstSlotMs ?? slots.slotMs, toMs: slots.slotMs } : undefined;
  job.state.runningAtMs = startedAt;
  job.state.lastError = undefined;
  // Read at DISPATCH, before the executor runs: this is the batch this run owns.
  // Anything counted after this point belongs to the next run (see applyJobResult).
  const wakeObserved = job.wake ? job.state.wakeCount ?? 0 : 0;
  emit(state, { jobId: job.id, action: 'started', runAtMs: startedAt });

  // The run's sent mark (sent-run.ts): written the moment its work is durable, not when the
  // executor returns, so a restart, a sleep through the timeout or a throw after the send
  // never repeats the slot or calls it failed.
  const sent = sentMarker(state, job.id, () => ({
    startedAtMs: startedAt,
    ...(slots ? { slotMs: slots.slotMs } : {}),
    ...(slots?.firstSlotMs !== undefined ? { firstSlotMs: slots.firstSlotMs } : {}),
    ...(options.catchUpMs !== undefined ? { catchUpMs: options.catchUpMs } : {}),
    ...(options.forced ? { manual: true as const } : {}),
    ...(job.wake ? { wakeObserved } : {}),
  }));
  const runCtx: RunCtx = { markSent: sent.mark, ...(slots ? { slotMs: slots.slotMs } : {}) };
  const inFlight = runsInFlightOf(state);
  inFlight.set(job.id, startedAt);
  try {
    return await runAndRecord(state, job, options, startedAt, slots, catchUp, wakeObserved, sent, runCtx);
  } finally {
    if (inFlight.get(job.id) === startedAt) inFlight.delete(job.id);
  }
}

/** Lazy accessor, like replayGuardOf: the runs executing in this process. */
function runsInFlightOf(state: CronServiceState): Map<string, number> {
  if (!state.runsInFlight) state.runsInFlight = new Map();
  return state.runsInFlight;
}

/** executeJob's run and its record, while the run is counted in flight. */
async function runAndRecord(
  state: CronServiceState,
  job: CronJob,
  options: { forced?: boolean; catchUpMs?: number },
  startedAt: number,
  slots: ReturnType<typeof runSlots>,
  catchUp: CatchUp | undefined,
  wakeObserved: number,
  sent: ReturnType<typeof sentMarker>,
  runCtx: RunCtx,
): Promise<JobExecution> {
  // Outer timeout wraps the entire job (init processor + payload execution);
  // the init processor's own timeout bounds only the action (jobTimeoutMs).
  let coreResult: JobExecution;

  try {
    coreResult = await withTimeout(
      executeJobCore(state, job, options.forced === true, catchUp, runCtx),
      jobTimeoutMs(job),
      'cron: job execution timed out',
    );
  } catch (err) {
    coreResult = { status: 'error', error: String(err) };
  }
  coreResult = asSentResult(coreResult, sent.recording());

  const endedAt = state.deps.nowMs();

  // Apply the result under the lock to a FRESH load: execution can take
  // minutes, during which another process may have rewritten the store.
  // Applying to the pre-execution snapshot and blind-persisting it would
  // revert those external writes (2026-08-04 re-fire storm).
  await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const target = state.store?.jobs.find((j) => j.id === job.id) ?? job;
    // Settled from its sent mark while it ran (a marker cleared as stuck): recorded already.
    if (!target.state.sentRun && sent.recording() && (target.state.lastRunAtMs ?? -1) >= startedAt) return;
    const wasOn = target.enabled;
    const shouldDelete = applyJobResult(state, target, {
      status: coreResult.status,
      error: coreResult.error,
      startedAt,
      endedAt,
      wakeObserved,
      summary: coreResult.summary,
      dispatched: coreResult.dispatched,
      sessionId: coreResult.sessionId,
      heldMessageId: coreResult.heldMessageId,
      ...(options.forced ? { manual: true } : {}),
      ...(slots ? { slotMs: slots.slotMs } : {}),
      ...(slots?.firstSlotMs !== undefined ? { firstSlotMs: slots.firstSlotMs } : {}),
      ...(options.catchUpMs !== undefined ? { catchUpMs: options.catchUpMs } : {}),
      ...(coreResult.retryable ? { retryable: true } : {}),
      ...(coreResult.heldBy ? { heldBy: coreResult.heldBy } : {}),
    });

    emit(state, {
      jobId: target.id,
      action: 'finished',
      status: coreResult.status,
      error: coreResult.error,
      summary: coreResult.summary,
      runAtMs: startedAt,
      durationMs: target.state.lastDurationMs,
      nextRunAtMs: target.state.nextRunAtMs,
      // A one-shot's run switched it off: no longer armed (user-status-sync.ts routinesChanged).
      ...(wasOn && !target.enabled ? { edit: true as const } : {}),
    });

    if (shouldDelete) removeJob(state, target.id);
    await persist(state);
  });
  return coreResult;
}

/**
 * The run's sent mark: `mark` is what executors call (ExecutorRunContext.markSent), the first call
 * only. Before the run is recorded it writes `state.sentRun`; after (the timeout recorded it failed
 * first) it corrects that record (sent-run.ts amendAsSent). `recording()` is the mark as the
 * record must use it, and from then on a mark corrects the record instead.
 */
function sentMarker(state: CronServiceState, jobId: string, base: () => Omit<SentRun, 'atMs'>): {
  mark: (info?: SentInfo) => Promise<void>;
  recording: () => SentRun | undefined;
} {
  let sent: SentRun | undefined;
  let recorded = false;
  let write: Promise<void> | undefined;
  const mark = (info: SentInfo = {}): Promise<void> => {
    if (write) return write;
    sent = { ...base(), atMs: state.deps.nowMs(), ...(info.sessionId ? { sessionId: info.sessionId } : {}), ...(info.summary ? { summary: info.summary } : {}) };
    const mine = sent;
    write = (recorded ? amendRecorded(state, jobId, mine) : writeSentMark(state, jobId, mine)).catch((err) => {
      state.deps.log.warn('routine run: its sent mark was not written', { jobId, error: err instanceof Error ? err.message : String(err) });
    });
    return write;
  };
  return { mark, recording: () => { recorded = true; return sent; } };
}

async function writeSentMark(state: CronServiceState, jobId: string, sent: SentRun): Promise<void> {
  await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const target = state.store?.jobs.find((j) => j.id === jobId);
    // Gone, or this run is recorded already: nothing to mark.
    if (!target || (target.state.lastRunAtMs ?? -1) >= sent.startedAtMs) return;
    target.state.sentRun = sent;
    state.deps.log.info('routine run: its work went out', { jobId, slotMs: sent.slotMs, sessionId: sent.sessionId });
    await persist(state);
  });
}

async function amendRecorded(state: CronServiceState, jobId: string, sent: SentRun): Promise<void> {
  await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const target = state.store?.jobs.find((j) => j.id === jobId);
    if (!target || !amendAsSent(target, sent)) return;
    replayGuardOf(state).set(target.id, target.state.nextRunAtMs ?? null);
    state.deps.log.warn('routine run recorded failed, then its work went out: recorded ok', { jobId, slotMs: sent.slotMs });
    emit(state, { jobId, action: 'finished', status: 'ok', summary: target.state.runLog?.[0]?.summary, runAtMs: sent.startedAtMs, nextRunAtMs: target.state.nextRunAtMs });
    // A one-shot that did its work goes, as one that ran ok does (applyJobResult's deleteAfterRun).
    if (target.schedule.kind === 'at' && target.deleteAfterRun === true) removeJob(state, target.id);
    await persist(state);
  });
}

/**
 * Runs whose work went out and whose process stopped before their record was written: recorded
 * as run (sent-run.ts), so the slot is never run again. Only a job with no run in flight (at boot
 * every marker is stale; at a tick, one cleared as stuck). Call under the lock on a fresh load;
 * the caller persists when this returns true.
 */
export function settleSentRuns(state: CronServiceState): boolean {
  let changed = false;
  for (const job of state.store?.jobs ?? []) {
    if (!job.state) continue;
    const had = job.state.sentRun !== undefined;
    const sent = unrecordedSentRun(job);
    if (!sent) {
      changed ||= had;
      continue;
    }
    // Its run is still going: a run in another process keeps its marker, one here is counted in
    // flight (a pause or the stuck-marker sweep may have cleared its marker): it records itself.
    if (typeof job.state.runningAtMs === 'number' || runsInFlightOf(state).get(job.id) === sent.startedAtMs) continue;
    const outcome = sentRunOutcome(sent);
    const wasOn = job.enabled;
    const shouldDelete = applyJobResult(state, job, outcome);
    changed = true;
    state.deps.log.warn('routine run had sent before the server stopped: recorded, not run again', {
      jobId: job.id, jobName: job.name, slotMs: sent.slotMs, sentAtMs: sent.atMs, nextRunAtMs: job.state.nextRunAtMs,
    });
    emit(state, {
      jobId: job.id, action: 'finished', status: 'ok', summary: outcome.summary,
      runAtMs: outcome.startedAt, durationMs: job.state.lastDurationMs, nextRunAtMs: job.state.nextRunAtMs,
      ...(wasOn && !job.enabled ? { edit: true as const } : {}),
    });
    if (shouldDelete) removeJob(state, job.id);
  }
  return changed;
}

/** A one-shot that ran is removed, as executeJob removes it (deleteAfterRun). */
function removeJob(state: CronServiceState, jobId: string): void {
  if (!state.store) return;
  state.store.jobs = state.store.jobs.filter((j) => j.id !== jobId);
  replayGuardOf(state).delete(jobId);
  emit(state, { jobId, action: 'removed' });
}

/**
 * Every slot a due run would stand for was set aside (Dismiss): nothing runs and no row is
 * written; the routine moves on to its next slot, under the lock, to a fresh load.
 */
async function settleSetAside(state: CronServiceState, job: CronJob, nowMs: number): Promise<JobExecution> {
  const summary = 'every slot this run stood for was set aside';
  await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const target = state.store?.jobs.find((j) => j.id === job.id) ?? job;
    target.state.runningAtMs = undefined;
    delete target.state.retrySlotMs;
    delete target.state.owedFromMs;
    target.state.nextRunAtMs = computeJobNextRunAtMs(target, nowMs + 1);
    replayGuardOf(state).set(target.id, target.state.nextRunAtMs ?? null);
    state.deps.log.info('routine run not made: its slots were set aside', { jobId: target.id, nextRunAtMs: target.state.nextRunAtMs });
    // 'finished', not 'updated': the definition did not change.
    emit(state, { jobId: target.id, action: 'finished', status: 'skipped', summary, runAtMs: nowMs, nextRunAtMs: target.state.nextRunAtMs });
    await persist(state);
  });
  return { status: 'skipped', summary };
}

/**
 * Whether this run's slot registers its op id with the witnesses before it runs (the automatic takeover on, doors.ts
 * registersOps): a scheduled run, not a Run now (its op id would be the next slot's, which it must not take), and one
 * with a slot (a run with nextRunAtMs unset would share `<job>:now` with every other).
 *
 * Such a slot has ONE door, its begin (beginOutwardSend): it writes the line that the slot passed (a `send`) only once a
 * majority took the op id, or a refusal. No door check that writes a passing line comes before it: a server killed
 * between that check and its begin left a line that the slot passed for a slot it never ran, and the successor, which
 * the witnesses rightly let run it, ran it again by that line (the takeover rehearsal, 2026-12-02: "on both:
 * cron-fire:<job>:<slot>"). A check before the slot is taken asks with the query (outwardDoorsOpen), which writes none.
 */
export function slotRegisters(job: CronJob, forced: boolean): boolean {
  return !forced && typeof job.state?.nextRunAtMs === 'number' && registersOps('cron-fire');
}

/** The op id a routine's fire asks the door under: its job and the slot it would run. */
export function cronFireOpId(job: CronJob): string {
  return `${job.id}:${job.state.nextRunAtMs ?? 'now'}`;
}

/** executeJob refused at its door: only the running marker goes, so the slot stays due. */
async function releaseRefusedRun(state: CronServiceState, job: CronJob, why: string): Promise<JobExecution> {
  await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const target = state.store?.jobs.find((j) => j.id === job.id) ?? job;
    target.state.runningAtMs = undefined;
    await persist(state);
  });
  job.state.runningAtMs = undefined;
  state.deps.log.info('routine run not made: this machine does not hold the write permission', { jobId: job.id, why });
  return { status: 'skipped', summary: 'not-permitted', notPermitted: true };
}

// ── Timer tick ──

/**
 * The jobs whose due slot this server's timer runs now: at a tick, and at boot for the slots that
 * came due while the server was down (one run each, standing for all of them: run-log.ts
 * runSlots). Returns the list without executing: callers run it outside the lock, so an agent
 * that calls cron tools during a run cannot deadlock.
 */
export function findDueJobs(state: CronServiceState): CronJob[] {
  if (!state.store) return [];
  const now = state.deps.nowMs();
  return state.store.jobs.filter((j) => {
    if (!j.state) j.state = {};
    if (!j.enabled) return false;
    // A trigger is the daemon's job to run: nextRunAtMs here is only its last
    // report, and running the executor from the server would deliver a fire
    // nothing decided (no check output, no dedup, no seen set). It missed nothing
    // while the server was down either (its daemon kept polling).
    if (j.check) return false;
    // A clock a host's daemon holds: that daemon runs its slots (clock-routine-v1),
    // and catches up there, by the same one-run rule.
    if (isClockOwned(j)) return false;
    if (typeof j.state.runningAtMs === 'number') return false;
    if (j.schedule.kind === 'at' && j.state.lastStatus === 'ok') return false;
    const next = j.state.nextRunAtMs;
    if (!(typeof next === 'number' && now >= next)) return false;
    if (replayGuardBlocks(state, j, now)) return false;
    if (cloudModeSkipsJob(j)) {
      state.deps.log.info('replica: skipping non-allowlisted cron job', { jobId: j.id, jobName: j.name });
      return false;
    }
    // The outward door: a machine without the write permission leaves the slot due (never
    // advanced), for the server that holds it to run once through its catch-up (runSlots).
    if (doorsClosed()) return false;
    return true;
  });
}

/**
 * Main timer tick. Reload store, find due jobs, execute them sequentially,
 * apply results, persist, and re-arm the timer.
 */
export async function onTimer(state: CronServiceState): Promise<void> {
  if (state.running) return;
  state.running = true;

  try {
    // Phase 1: find due jobs under lock, mark them running
    const dueJobs = await locked(state, async () => {
      await ensureLoaded(state, { forceReload: true, skipRecompute: true });
      // A run that sent and was cut off before its record (its marker cleared as stuck) is recorded, not run again.
      const settled = settleSentRuns(state);
      const due = findDueJobs(state);

      if (due.length === 0) {
        const changed = recomputeNextRuns(state);
        if (changed || settled) await persist(state);
        return [];
      }

      const now = state.deps.nowMs();
      for (const job of due) {
        job.state.runningAtMs = now;
        job.state.lastError = undefined;
      }
      await persist(state);

      return due;
    });

    // Phase 2: run each due job, one by one, outside the lock, through the one entry every
    // scheduled run takes (executeJob): the slots it stands for (run-log.ts runSlots), its
    // timeout, its result applied to a fresh load. A new scheduler path calls executeJob too
    // (tests/core/cron/scheduled-run-entry-guard.test.ts).
    for (const job of dueJobs) {
      try {
        await executeJob(state, job);
      } catch (err) {
        state.deps.log.warn(`job failed: ${String(err)}`, { jobId: job.id, jobName: job.name });
      }
    }

    // Phase 3: the next runs of every job, under the lock, to a fresh load.
    if (dueJobs.length > 0) {
      await locked(state, async () => {
        await ensureLoaded(state, { forceReload: true, skipRecompute: true });
        recomputeNextRuns(state);
        await persist(state);
      });
    }
  } finally {
    state.running = false;
    armTimer(state);
  }
}
