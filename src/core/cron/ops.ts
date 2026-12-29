/**
 * Public API operations — adapted from moltbot/src/cron/service/ops.ts
 *
 * Each function acquires the lock, loads the store, performs its operation,
 * persists, re-arms the timer, and emits events as needed.
 */

import type { CronJob, CronJobCreate, CronJobPatch, CronServiceState, CronStatusSummary, TriggerAuditEntry } from './types.js';
import { applyRunOutcome, auditDelivery, patchFireRows } from './trigger-audit.js';
import { landedSummary } from './held-fires.js';
import {
  applyJobPatch,
  clockOnDaemon,
  computeJobNextRunAtMs,
  createJob,
  findJobOrThrow,
  isClockOwned,
  isJobDue,
  nextWakeAtMs,
  recomputeNextRuns,
  scheduleNextRunAtMs,
} from './jobs.js';
import { diskStampOf, ensureLoaded, flushCronAudit, flushCronSteps, persist, warnIfDisabled } from './store.js';
import { armTimer, cronFireOpId, emit, executeJob, findDueJobs, keptSection, locked, replayGuardOf, settleSentRuns, slotRegisters, stopTimer } from './timer.js';
import { WALNUT_HOME } from '../../constants.js';
import { flushRoutineChecks } from './trigger-apply.js';
import { leaderPermitActive, outwardDoorRefusal, outwardDoorsOpen, registersOps } from '../leader/switch/doors.js';
import { CronJobChangedError, cronJobRevision } from './job-revision.js';

export async function start(state: CronServiceState): Promise<void> {
  state.stopped = false;
  // Phase 1: Load store, clear stale markers, find missed jobs (under lock)
  const missed = await locked(state, async () => {
    if (!state.deps.cronEnabled) {
      state.deps.log.info('cron disabled', { enabled: false });
      return [];
    }

    await ensureLoaded(state, { skipRecompute: true });
    const jobs = state.store?.jobs ?? [];

    // Clear stale running markers from previous process
    const bootAt = state.deps.nowMs();
    for (const job of jobs) {
      // A routine's run history begins here when it has none yet (run-log.ts): no earlier slot is judged.
      if (!job.check && job.state.runLogSinceMs === undefined) job.state.runLogSinceMs = bootAt;
      if (typeof job.state.runningAtMs === 'number') {
        state.deps.log.warn('clearing stale running marker on startup', {
          jobId: job.id,
          runningAtMs: job.state.runningAtMs,
        });
        job.state.runningAtMs = undefined;
      }
    }
    // A run that sent before the previous process stopped is recorded now, never run again
    // (sent-run.ts). One with a running marker and no sent mark did nothing durable: it runs below.
    settleSentRuns(state);

    const missedJobs = findDueJobs(state);

    // Mark missed jobs as running so they aren't picked up by a concurrent tick
    if (missedJobs.length > 0) {
      const now = state.deps.nowMs();
      for (const job of missedJobs) {
        job.state.runningAtMs = now;
      }
      state.deps.log.info('found missed jobs after restart', {
        count: missedJobs.length,
        jobIds: missedJobs.map((j) => j.id),
      });
    }

    recomputeNextRuns(state);
    await persist(state);
    armTimer(state);

    state.deps.log.info('cron started', {
      enabled: true,
      jobs: state.store?.jobs.length ?? 0,
      nextWakeAtMs: nextWakeAtMs(state) ?? null,
    });

    return missedJobs;
  });

  // Phase 2: Execute missed jobs OUTSIDE the lock (prevents deadlock when
  // agent calls cron tools during job execution). Each run stands for every slot
  // that came due while the server was down (run-log.ts runSlots): one late run,
  // a catch-up, never a missed-run notice for them. One job's throw does not
  // leave the others marked running.
  if (missed.length > 0) {
    try {
      for (const job of missed) {
        try {
          await executeJob(state, job);
        } catch (err) {
          state.deps.log.warn(`missed job failed: ${String(err)}`, { jobId: job.id, jobName: job.name });
        }
      }
    } finally {
      // Phase 3: Always finalize under lock, even if execution threw.
      // This clears runningAtMs markers and re-arms the timer.
      await locked(state, async () => {
        await ensureLoaded(state, { forceReload: true, skipRecompute: true });
        recomputeNextRuns(state);
        await persist(state);
        armTimer(state);
      });
    }
  }
}

/** Stop the clock; the promise settles once the routine checks, the history and the definitions' steps still waiting are written. */
export function stop(state: CronServiceState): Promise<void> {
  stopTimer(state);
  state.stopped = true;
  return flushRoutineChecks(state).then(() => flushCronAudit(state)).then(() => flushCronSteps(state));
}

export async function status(state: CronServiceState): Promise<CronStatusSummary> {
  return await locked(state, async () => {
    // forceReload: recomputeNextRuns below may persist — never from a stale snapshot.
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    if (state.store) {
      const changed = recomputeNextRuns(state);
      if (changed) await persist(state);
    }
    return {
      enabled: state.deps.cronEnabled,
      storePath: state.deps.storePath,
      jobs: state.store?.jobs.length ?? 0,
      nextWakeAtMs: state.deps.cronEnabled ? (nextWakeAtMs(state) ?? null) : null,
    };
  });
}

export async function list(state: CronServiceState, opts?: { includeDisabled?: boolean; recompute?: boolean }) {
  // The store as the files hold it (kept, or reloaded under the lock); a recompute that moved a
  // next run is written under the lock, never from a stale snapshot (timer.ts keptSection).
  return await keptSection(state, () => {
    // recompute:false reads as stored: a reader that compiles a push must not move
    // a slot that is due right now past the timer that is about to run it.
    const changed = Boolean(state.store && opts?.recompute !== false && recomputeNextRuns(state));
    const includeDisabled = opts?.includeDisabled === true;
    const jobs = (state.store?.jobs ?? []).filter((j) => includeDisabled || j.enabled);
    return { value: [...jobs].sort((a, b) => (a.state.nextRunAtMs ?? 0) - (b.state.nextRunAtMs ?? 0)), write: changed };
  });
}

/** How long the jobs as this process last read or wrote them stand in for the store (listKept). */
export const KEPT_LIST_MAX_AGE_MS = 60_000;

/**
 * The jobs as this process last read or wrote them, without waiting for the store's lock: a
 * reader that only shows them (the user-status pass). Every op reloads the store under the lock,
 * and each recorded trigger check is one, so on the Mac (2026-11-20: a check recorded every second
 * or so, a 1.9 MB store) a list waited behind them for up to 11.7 s, and a brief_write for that list.
 * Older than `maxAgeMs`, never loaded, or with files another writer changed since: the locked list,
 * as stored (no recompute).
 */
export async function listKept(state: CronServiceState, opts?: { includeDisabled?: boolean; maxAgeMs?: number }) {
  const maxAgeMs = opts?.maxAgeMs ?? KEPT_LIST_MAX_AGE_MS;
  // Files another writer changed since this process last read or wrote them (a second process,
  // git-sync, the routines copy) are read again by the locked list: two stats, no lock. Without this
  // a read showed the store as this process held it for up to a minute after such a write.
  // Taken once: this read holds no lock, so an op may replace either while the stamps are read.
  const { store, disk } = state;
  if (!store || state.keptAt === undefined || Date.now() - state.keptAt > maxAgeMs
    || !disk || (await diskStampOf(state)) !== disk.stamp) {
    return await list(state, { includeDisabled: opts?.includeDisabled, recompute: false });
  }
  const jobs = store.jobs.filter((j) => opts?.includeDisabled === true || j.enabled);
  return [...jobs].sort((a, b) => (a.state.nextRunAtMs ?? 0) - (b.state.nextRunAtMs ?? 0));
}

export async function add(state: CronServiceState, input: CronJobCreate, opts?: { id?: string }) {
  return await locked(state, async () => {
    warnIfDisabled(state, 'add');
    // forceReload on every mutating op: the store file is shared with other
    // processes (and git-sync), so mutating a stale in-memory snapshot and
    // blind-writing it would revert their changes (2026-08-04 re-fire storm).
    await ensureLoaded(state, { forceReload: true });
    // An id given by its creator (a host's trigger, trigger-api.ts) is stored once: the
    // caller compared the two, and two replays that raced both get the one job.
    const prior = opts?.id ? state.store?.jobs.find((j) => j.id === opts.id) : undefined;
    if (prior) return prior;
    const job = createJob(state, input, opts?.id);
    state.store?.jobs.push(job);

    // Defensive: recompute all next-run times to ensure consistency
    recomputeNextRuns(state);
    await persist(state);
    armTimer(state);

    state.deps.log.info('job added', {
      jobId: job.id,
      jobName: job.name,
      nextRunAtMs: job.state.nextRunAtMs,
      schedulerNextWakeAtMs: nextWakeAtMs(state) ?? null,
      timerArmed: state.timer !== null,
      cronEnabled: state.deps.cronEnabled,
    });

    emit(state, {
      jobId: job.id,
      action: 'added',
      nextRunAtMs: job.state.nextRunAtMs,
    });
    return job;
  });
}

/**
 * Apply one patch to the loaded store's job, in memory: no lock, no write (update and updateMany
 * own those). Throws before any change when the id is unknown or the revision is stale.
 */
function applyUpdate(state: CronServiceState, id: string, patch: CronJobPatch, opts?: { expectedRevision?: string }): CronJob {
  const job = findJobOrThrow(state, id);
  if (opts?.expectedRevision !== undefined && cronJobRevision(job) !== opts.expectedRevision) throw new CronJobChangedError();
  const now = state.deps.nowMs();
  const wasEnabled = job.enabled;
  const prevSchedule = job.schedule;

  applyJobPatch(job, patch);
  // Switching off one that Walnut switched off (its check failed, its one run failed) is a pause too:
  // the switch alone, never a form that saves what it showed (checkActsFor is the server's own addition).
  const pausesStopped = patch.enabled === false && !wasEnabled && job.state.pausedAtMs === undefined
    && Object.keys(patch).every((k) => k === 'enabled' || k === 'checkActsFor');
  if (job.enabled !== wasEnabled || pausesStopped) markSwitched(job, now);
  // A form saves the schedule it showed even when only the name or the task changed:
  // the same schedule is no change, so its anchor and next run stay (2026-11-05, a
  // review: renaming a 2-hourly routine put its next run 2 hours out).
  const sameSchedule = patch.schedule !== undefined && sameScheduleAs(prevSchedule, patch.schedule);
  if (sameSchedule) job.schedule = prevSchedule;

  // Fix up anchorMs for 'every' schedules if it's missing or invalid
  if (job.schedule.kind === 'every') {
    const anchor = job.schedule.anchorMs;
    if (typeof anchor !== 'number' || !Number.isFinite(anchor)) {
      const fallbackAnchorMs =
        patch.schedule?.kind === 'every'
          ? now
          : typeof job.createdAtMs === 'number' && Number.isFinite(job.createdAtMs)
            ? job.createdAtMs
            : now;
      job.schedule = {
        ...job.schedule,
        anchorMs: Math.max(0, Math.floor(fallbackAnchorMs)),
      };
    }
  }

  const scheduleChanged = patch.schedule !== undefined && !sameSchedule;
  // A trigger's next run is the daemon's report; an `enabled` it already had
  // (a stale Resume, a repeated Pause) must not replace it with a server guess.
  const enabledChanged = patch.enabled !== undefined && (job.enabled !== wasEnabled || !clockOnDaemon(job));

  job.updatedAtMs = now;
  if (scheduleChanged || enabledChanged) {
    // Deliberate user edit — the old slot's replay guard no longer applies.
    replayGuardOf(state).delete(id);
    if (job.enabled) {
      if (scheduleChanged || !wasEnabled) startScheduleOver(job, now);
      job.state.nextRunAtMs = computeJobNextRunAtMs(job, now);
      restartHostClock(job, now);
    } else {
      job.state.nextRunAtMs = undefined;
      job.state.runningAtMs = undefined;
    }
  }
  return job;
}

export async function update(state: CronServiceState, id: string, patch: CronJobPatch, opts?: { expectedRevision?: string }) {
  return await locked(state, async () => {
    warnIfDisabled(state, 'update');
    await ensureLoaded(state, { forceReload: true });
    const job = applyUpdate(state, id, patch, opts);
    await persist(state);
    armTimer(state);
    emit(state, { jobId: id, action: 'updated', nextRunAtMs: job.state.nextRunAtMs, edit: true });
    return job;
  });
}

/** One entry's answer from updateMany: the changed job, or why that one was left as it was. */
export type UpdateManyResult = { id: string; job: CronJob } | { id: string; error: Error };

/**
 * Patch several jobs under ONE lock with ONE write of the two files. A team stop or resume changes
 * about a hundred triggers at once, and a call each rewrote both whole files (1.2 MB and 0.94 MB)
 * every time: 123 and 137 writes in the 70 seconds after a boot's team resume (2026-11-30, the live
 * server's heap from 0.5 GB to 2 GB). An entry that fails (unknown id, a stale revision, a bad patch)
 * is answered with its error and left as it was; the others are written together.
 */
export async function updateMany(
  state: CronServiceState,
  entries: ReadonlyArray<{ id: string; patch: CronJobPatch; opts?: { expectedRevision?: string } }>,
): Promise<UpdateManyResult[]> {
  if (entries.length === 0) return [];
  return await locked(state, async () => {
    warnIfDisabled(state, 'update');
    await ensureLoaded(state, { forceReload: true });
    const results: UpdateManyResult[] = [];
    for (const { id, patch, opts } of entries) {
      const at = state.store?.jobs.findIndex((j) => j.id === id) ?? -1;
      const before = at >= 0 ? structuredClone(state.store!.jobs[at]) : undefined;
      const guard = replayGuardOf(state);
      const hadGuard = guard.has(id);
      const guardBefore = guard.get(id);
      try {
        results.push({ id, job: applyUpdate(state, id, patch, opts) });
      } catch (err) {
        // A patch that threw half way must not reach the write with what it changed so far.
        if (before && at >= 0) state.store!.jobs[at] = before;
        // And its replay guard, which the patch dropped before it threw.
        if (hadGuard) guard.set(id, guardBefore!);
        results.push({ id, error: err instanceof Error ? err : new Error(String(err)) });
      }
    }
    const changed = results.filter((r): r is { id: string; job: CronJob } => 'job' in r);
    if (changed.length > 0) {
      await persist(state);
      armTimer(state);
      for (const { id, job } of changed) emit(state, { jobId: id, action: 'updated', nextRunAtMs: job.state.nextRunAtMs, edit: true });
    }
    return results;
  });
}

export async function remove(state: CronServiceState, id: string) {
  return await locked(state, async () => {
    warnIfDisabled(state, 'remove');
    await ensureLoaded(state, { forceReload: true });
    const before = state.store?.jobs.length ?? 0;
    if (!state.store) {
      return { ok: false, removed: false } as const;
    }
    replayGuardOf(state).delete(id);
    state.store.jobs = state.store.jobs.filter((j) => j.id !== id);
    const removed = state.store.jobs.length !== before;
    await persist(state);
    armTimer(state);
    if (removed) {
      emit(state, { jobId: id, action: 'removed' });
    }
    return { ok: true, removed } as const;
  });
}

/**
 * "Run now" for a TRIGGER: relay `triggers.run` to the host's daemon and answer
 * with its reply. The server deliberately cannot do this itself — the run needs
 * the per-trigger `state` cursor, the `seen` set and the daily counter, all of
 * which live next to the script on that host. The fire (if any) comes back
 * through the normal `trigger.fired` event, so this reply only says the daemon
 * accepted the request.
 */
async function relayCheckRun(job: CronJob) {
  // The outward door before the daemon is asked: the check's fire would come back to a server
  // that may not act on it, so a machine without the write permission does not start it. With the
  // automatic takeover on the fire it brings back has its own door, its begin (trigger-apply.ts):
  // this asks without a line that an operation passed.
  if (leaderPermitActive() && (registersOps('trigger-fire') ? !outwardDoorsOpen() : outwardDoorRefusal('trigger-fire', `run:${job.id}`))) {
    return { ok: true, ran: false, reason: 'not-permitted' as const };
  }
  const host = job.check?.host || '__local__';
  const { triggerDaemonOrReason } = await import('../routines/trigger-daemon.js');
  const resolved = await triggerDaemonOrReason(host);
  if ('reason' in resolved) return { status: 'skipped' as const, error: resolved.reason };
  try {
    // 60s: a check may take up to its 300s cap, but the daemon answers
    // triggers.run as soon as it has STARTED the run ({ran, started}); the
    // outcome arrives later as a trigger.checked / trigger.fired event.
    // `triggerId`, never `id`: send() builds the frame as {id, cmd, ...params},
    // so a param named `id` overwrites the numeric RPC correlation id and the
    // reply is dropped as unmatched (a silent 30s timeout with no log line).
    const reply = await resolved.conn.send('triggers.run', { triggerId: job.id, home: WALNUT_HOME }, 60_000);
    if (reply.ok !== true) {
      return { status: 'error' as const, error: typeof reply.error === 'string' ? reply.error : `the Walnut server on ${host} refused triggers.run` };
    }
    return { status: 'ok' as const, host, ran: true as const, ...(typeof reply.outcome === 'string' ? { outcome: reply.outcome } : {}) };
  } catch (err) {
    return { status: 'error' as const, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function run(state: CronServiceState, id: string, mode?: 'due' | 'force', opts: { catchUpMs?: number } = {}) {
  // Phase 1: validate and mark running under lock
  const phase1 = await locked(state, async () => {
    warnIfDisabled(state, 'run');
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const job = findJobOrThrow(state, id);
    if (job.check) return { relay: job };
    // A run that already sent is recorded first (sent-run.ts): a due run then finds its slot done.
    if (settleSentRuns(state)) await persist(state);
    if (typeof job.state.runningAtMs === 'number') {
      return { ok: true, ran: false, reason: 'already-running' as const };
    }
    const now = state.deps.nowMs();
    const due = isJobDue(job, now, { forced: mode === 'force' });
    if (!due) {
      return { ok: true, ran: false, reason: 'not-due' as const };
    }
    // Replay guard applies to 'due' runs only — an explicit force is the user
    // deliberately re-running the job.
    if (mode !== 'force') {
      const guard = replayGuardOf(state).get(id);
      if (guard === null || (typeof guard === 'number' && now < guard)) {
        return { ok: true, ran: false, reason: 'already-ran-this-slot' as const };
      }
    }
    // The outward door, before the slot is taken: a refused run leaves it due for the server
    // that holds the write permission. A slot that registers asks without a line that it passed:
    // its begin in executeJob is its door (timer.ts slotRegisters).
    if (leaderPermitActive() && (slotRegisters(job, mode === 'force') ? !outwardDoorsOpen() : outwardDoorRefusal('cron-fire', cronFireOpId(job)))) {
      return { ok: true, ran: false, reason: 'not-permitted' as const };
    }
    // Mark running and persist so the lock can be released
    job.state.runningAtMs = now;
    job.state.lastError = undefined;
    await persist(state);
    return { job };
  });

  const relayTarget = (phase1 as { relay?: CronJob }).relay;
  if (relayTarget) {
    return await relayCheckRun(relayTarget);
  }

  if (!('job' in phase1)) {
    return phase1;
  }

  const { job: jobToRun } = phase1;

  // Phase 2: execute OUTSIDE the lock (prevents deadlock when agent calls cron tools)
  let outcome: Awaited<ReturnType<typeof executeJob>>;
  try {
    outcome = await executeJob(state, jobToRun!, {
      forced: mode === 'force',
      ...(mode === 'force' && opts.catchUpMs !== undefined ? { catchUpMs: opts.catchUpMs } : {}),
    });
  } finally {
    // Phase 3: Always finalize under lock, even if execution threw.
    await locked(state, async () => {
      recomputeNextRuns(state);
      await persist(state);
      armTimer(state);
    });
  }

  // The backstop door refused it (the permission was lost after the slot was taken): nothing ran.
  if (outcome.notPermitted) return { ok: true, ran: false, reason: 'not-permitted' as const };
  // A run that failed or declined says so: `ran: true` alone read as "it worked" to Run now
  // while the run had timed out and made nothing (2026-11-10 CI, the Inbox Triage e2e).
  if (outcome.status === 'ok') return { ok: true, ran: true } as const;
  return {
    ok: true, ran: true, status: outcome.status,
    ...(outcome.error ? { error: outcome.error } : {}),
    ...(outcome.summary ? { summary: outcome.summary } : {}),
  } as const;
}

/** What a bump did, so the caller can decide whether to run the routine. */
export type WakeBumpResult = {
  jobId: string;
  /** The counter AFTER this bump. */
  count: number;
  threshold: number;
  /** The counter reached the threshold: the caller should run the routine now. */
  due: boolean;
};

/**
 * Add `n` counted events to a wake routine's counter.
 *
 * Inside locked() + persist() like every other write here, so the counter lands
 * in the machine-local cron-state.json sidecar (persist strips `state` from the
 * git-synced definitions file) and a concurrent run's subtract cannot interleave
 * with it. Returns null when the job is gone, disabled, or has no `wake` —
 * a stale in-memory watcher list must not resurrect a deleted counter.
 *
 * Deliberately emits NO cron event: a counter bump is not a lifecycle change,
 * and broadcasting one per flush would spam every browser and re-arm the
 * subscriber that caused it.
 */
export async function bumpWake(
  state: CronServiceState,
  id: string,
  n: number,
): Promise<WakeBumpResult | null> {
  const add = Number.isFinite(n) ? Math.floor(n) : 0;
  if (add <= 0) return null;
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const job = state.store?.jobs.find((j) => j.id === id);
    if (!job || !job.wake || !job.enabled) return null;
    if (!job.state) job.state = {};
    const count = (job.state.wakeCount ?? 0) + add;
    job.state.wakeCount = count;
    job.state.wakeLastAtMs = state.deps.nowMs();
    await persist(state);
    const threshold = job.wake.threshold;
    return { jobId: id, count, threshold, due: threshold > 0 && count >= threshold };
  });
}

/**
 * Record how a run ENDED, long after its dispatch returned.
 *
 * A routine whose executor starts a session is "ok" the moment the session
 * exists — everything the run actually did happens afterwards, and only the layer
 * watching that session learns it (src/core/triage/runs.ts on session:result).
 * This is how that verdict reaches the card: it merges into the fire row that
 * names this run (`ref`, e.g. its task id, which the dispatch summary carries), or
 * appends one when the run left none — a clock-driven run leaves no fire row at
 * all, because applyJobResult only logs a fire when a wake counter was consumed.
 *
 * Inside locked() + persist() like every other write here, and it emits NO cron
 * event: an audit row is not a lifecycle change, and broadcasting one would
 * re-arm the wake subscriber for nothing.
 */
export async function recordRunOutcome(
  state: CronServiceState,
  id: string,
  entry: TriggerAuditEntry,
  ref: string,
): Promise<boolean> {
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const job = state.store?.jobs.find((j) => j.id === id);
    if (!job) return false;
    if (!job.state) job.state = {};
    applyRunOutcome(job.state, entry, ref);
    await persist(state);
    return true;
  });
}

/**
 * Fires whose messages waited for their task's move (delivery.heldMessageId) are in a session's queue
 * now, the new one or, after a move that failed, the old one again: their records name it. Answers how many jobs changed.
 */
export async function settleHeldFires(state: CronServiceState, messageIds: readonly string[], sessionId: string): Promise<number> {
  const ids = new Set(messageIds);
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    let n = 0;
    for (const job of state.store?.jobs ?? []) {
      if (job.state && patchFireRows(job.state, (row) => {
        if (!row.delivery?.heldMessageId || !ids.has(row.delivery.heldMessageId)) return null;
        const { heldMessageId: _held, ...delivery } = row.delivery;
        return { ...row, delivery: { ...delivery, sessionId, summary: landedSummary(sessionId) } };
      })) n++;
    }
    if (n > 0) await persist(state);
    return n;
  });
}

/**
 * A run whose session never started, learned after the dispatch returned 'ok'
 * (routines/run-start.ts). The card's status becomes that run's real result,
 * unless a later run has replaced it since; the History row is merged either way.
 */
export async function recordRunStartFailure(
  state: CronServiceState,
  id: string,
  input: { runAtMs: number; error: string; ref: string; sessionId?: string },
): Promise<boolean> {
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const job = state.store?.jobs.find((j) => j.id === id);
    if (!job) return false;
    if (!job.state) job.state = {};
    const last = job.state.lastRunAtMs;
    // A clock tick of slack: the timer stamps lastRunAtMs from the same dispatch time.
    if (typeof last !== 'number' || last <= input.runAtMs + 5_000) {
      job.state.lastStatus = 'error';
      job.state.lastError = input.error;
      job.state.consecutiveErrors = (job.state.consecutiveErrors ?? 0) + 1;
    }
    applyRunOutcome(job.state, {
      atMs: input.runAtMs,
      outcome: 'fired',
      error: input.error.slice(0, 300),
      delivery: auditDelivery({
        status: 'error',
        retry: false,
        // The full task id stays in the summary, so the row is found by `ref` again.
        summary: `task ${input.ref}: the session never started`,
        error: input.error,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      }),
    }, input.ref);
    // The run's history row read "started": it did not (run-log.ts counts the slot missed).
    // Found by the run's task id (its summary names it), else by its dispatch time: a host's clock
    // run replayed late carries the fire's time, not the dispatch's.
    if (job.state.runLog) {
      const byRef = job.state.runLog.some((e) => e.status === 'ok' && !!e.summary?.includes(input.ref));
      const failed: number[] = [];
      job.state.runLog = job.state.runLog.map((e) => {
        if (!(e.status === 'ok' && (byRef ? !!e.summary?.includes(input.ref) : Math.abs(e.atMs - input.runAtMs) <= 5_000))) return e;
        const slot = e.firstSlotMs ?? e.slotMs;
        if (typeof slot === 'number') failed.push(slot);
        return { ...e, status: 'error' as const, error: input.error.slice(0, 300) };
      });
      // Runs are held behind this one still (an owed backlog, run-log.ts runSlots): the run that
      // ends that backlog takes this run's work too, so it stands for this slot as well. With no
      // backlog left, the slot stays a missed run with this error.
      const owed = job.state.owedFromMs;
      if (typeof owed === 'number' && failed.length) job.state.owedFromMs = Math.min(owed, ...failed);
    }
    await persist(state);
    // 'finished', not 'updated': the definition did not change (no wake or clock recompile).
    emit(state, { jobId: job.id, action: 'finished', status: job.state.lastStatus, error: input.error, runAtMs: input.runAtMs, nextRunAtMs: job.state.nextRunAtMs });
    return true;
  });
}

/**
 * A deliberate switch off is a pause and is stamped, so the task card can say
 * "Paused 2h ago" and tell it apart from a trigger the server stopped after its
 * check kept failing (which never passes through here). Switching on clears it
 * and starts the error count over: after a pause, so a check that was still
 * running and failed while it was off cannot stop it at once; after a stop, so
 * the fixed check gets its full count and its first failure is reported again
 * (trigger-health.ts, whose once-in-6h limit starts over too), instead of one
 * more failure stopping it unannounced.
 */
function markSwitched(job: CronJob, now: number): void {
  if (job.enabled) {
    job.state.consecutiveErrors = 0;
    job.state.checkErrorNoticeAtMs = undefined;
    job.state.pausedAtMs = undefined;
    return;
  }
  job.state.pausedAtMs = now;
}

export async function toggle(state: CronServiceState, id: string) {
  return await locked(state, async () => {
    warnIfDisabled(state, 'toggle');
    await ensureLoaded(state, { forceReload: true });
    const job = findJobOrThrow(state, id);
    const now = state.deps.nowMs();

    job.enabled = !job.enabled;
    job.updatedAtMs = now;
    markSwitched(job, now);
    // Deliberate user edit — drop the replay guard so re-enabling schedules fresh.
    replayGuardOf(state).delete(id);

    if (job.enabled) {
      startScheduleOver(job, now);
      job.state.nextRunAtMs = computeJobNextRunAtMs(job, now);
      restartHostClock(job, now);
    } else {
      job.state.nextRunAtMs = undefined;
      job.state.runningAtMs = undefined;
    }

    await persist(state);
    armTimer(state);
    emit(state, {
      jobId: id,
      action: 'updated',
      nextRunAtMs: job.state.nextRunAtMs,
      edit: true,
    });
    return job;
  });
}

/**
 * A schedule edit or a resume starts the schedule over: runs a host made under a
 * clock that came back before it are history, no longer slots of this schedule
 * (clock-fire.ts records them and runs none).
 */
function startScheduleOver(job: CronJob, now: number): void {
  delete job.state.clockReturned;
  // Slots before now were not expected of this schedule (run-log.ts missedRuns), nor owed.
  job.state.expectFromMs = now;
  delete job.state.retrySlotMs;
  delete job.state.owedFromMs;
}

/**
 * A schedule edit or a resume starts a host's clock over (clock-routine-v1): a new
 * first slot, which the next push hands that daemon. The daemon drops a run it
 * still owed under the old one, as the server's own timer forgets a missed slot
 * when the schedule changes.
 */
function restartHostClock(job: CronJob, now: number): void {
  if (!isClockOwned(job)) return;
  const next = scheduleNextRunAtMs(job, now);
  job.state.nextRunAtMs = next;
  if (next !== undefined) job.state.clockFromMs = next;
}

/**
 * Boot repair of `session` routine targets (routines/target-repair.ts decides).
 * Applied under the lock only where the target is still the one decided on.
 * `retarget` rewrites it to a task; `disable` turns the routine off with the
 * reason on its card, for a target nothing can deliver to.
 */
export async function applyTargetRepairs(
  state: CronServiceState,
  repairs: Array<{ id: string; from: string; retarget?: string; disable?: string }>,
): Promise<string[]> {
  if (repairs.length === 0) return [];
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const done: string[] = [];
    for (const r of repairs) {
      const job = state.store?.jobs.find((j) => j.id === r.id);
      const config = job?.executor?.type === 'session' ? job.executor.config as Record<string, unknown> : undefined;
      if (!job || !config || config.target !== r.from) continue;
      if (r.retarget) {
        config.target = r.retarget;
      } else if (r.disable) {
        job.enabled = false;
        job.state.nextRunAtMs = undefined;
        job.state.lastStatus = 'error';
        job.state.lastError = r.disable;
      } else {
        continue;
      }
      job.updatedAtMs = state.deps.nowMs();
      done.push(job.id);
    }
    if (done.length > 0) {
      await persist(state);
      for (const id of done) emit(state, { jobId: id, action: 'updated', edit: true });
      armTimer(state);
    }
    return done;
  });
}

/** Newest first, bounded, no repeats. */
function markList(list: number[] | undefined, add: number[]): number[] {
  return [...new Set([...add, ...(list ?? [])])].sort((a, b) => b - a).slice(0, 20);
}

/**
 * A routine's missed slots (run-log.ts): `dismiss` sets one aside (a person or an agent chose not
 * to run it), `told` records the slots its owner heard about. Returns the job, or null when gone.
 */
export async function markMissed(
  state: CronServiceState, id: string, mark: { dismiss?: number[]; told?: number[] },
): Promise<CronJob | null> {
  return await locked(state, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const job = state.store?.jobs.find((j) => j.id === id);
    if (!job) return null;
    if (mark.dismiss?.length) job.state.missedDismissedMs = markList(job.state.missedDismissedMs, mark.dismiss);
    if (mark.told?.length) job.state.missedToldMs = markList(job.state.missedToldMs, mark.told);
    await persist(state);
    if (mark.dismiss?.length) emit(state, { jobId: id, action: 'updated', nextRunAtMs: job.state.nextRunAtMs });
    return job;
  });
}

/** The same schedule, but for an interval's anchor when the new one names none. */
export function sameScheduleAs(prev: CronJob['schedule'], next: CronJob['schedule']): boolean {
  if (prev.kind !== next.kind) return false;
  if (prev.kind === 'every' && next.kind === 'every') {
    return prev.everyMs === next.everyMs && (next.anchorMs === undefined || next.anchorMs === prev.anchorMs);
  }
  if (prev.kind === 'cron' && next.kind === 'cron') return prev.expr === next.expr && (prev.tz ?? '') === (next.tz ?? '');
  if (prev.kind === 'at' && next.kind === 'at') return prev.at === next.at;
  return false;
}
