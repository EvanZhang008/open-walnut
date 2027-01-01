/**
 * A routine run that starts a session is a run only once that session is up.
 *
 * The claude-code executor and the isolated walnut-agent path both create a task
 * and emit SESSION_START, which the session runner handles on its own time. They
 * used to report the run 'ok' the moment the event was out. 2026-10-26: this
 * Mac's session daemon was down from 08:00 to 09:16 PT; the 08:00 run of a
 * twice-daily routine was caught up at 09:17, its task was made, the spawn
 * failed, and because the launch carried no session id nothing recorded the
 * failure anywhere. The routine read "OK", the task sat In Progress with no
 * session, and only a later reflection noticed.
 *
 * Now every such launch mints its session id (so the record exists before the
 * spawn and the spawn's failure lands on it), and the run is held to a start
 * deadline:
 *
 *   attempt 1 ── started ──────────────────────────────► done (run ok)
 *      │ failed, or no process within the deadline
 *      ▼
 *   wait (retry delay, then up to hostWaitMs for the host's daemon to serve)
 *      ▼
 *   the host cancels attempt 1 ── it is running after all ► done (run ok)
 *      │ cancelled (the daemon now refuses that start for good)
 *      ▼
 *   attempt 2 on the same task ── started ─────────────► done (row says "on retry")
 *      │ failed again
 *      ▼
 *   run recorded failed on the routine (lastStatus/lastError, a History row),
 *   the task handed back (NEED_ACTION + a note with the reason), one notification
 *
 * Attempt 1 is cancelled on its host before attempt 2 goes, because a start
 * that missed its deadline may still run: the daemon executes a buffered start
 * once it unwedges (inc-1787511363340), and the two would run the routine twice
 * under two session ids. When the host cannot confirm the cancel, the run is not
 * retried, unless the runner itself reported the spawn failed. A run more than
 * staleAfterMs past its time (a server down for hours) is never started late.
 *
 * The first few seconds are waited inline so an ordinary run reports a confirmed
 * start; the rest runs after the executor returns, because the cron lane runs
 * jobs one by one and a trigger fire has a 2-minute delivery budget. The state
 * rides the task (`routine_start`), so a restart in the middle picks it up.
 */

import type { RoutineLaunch, RoutineStart, SessionRecord, Task } from '../types.js';
import { log } from '../../logging/index.js';
import type { RunStartDeps } from './run-start-deps.js';
import type { SentInfo } from '../cron/types.js';

export type { RoutineLaunch, RoutineStart };

export interface RunStartTimings {
  /** Waited inside the executor before it returns. */
  inlineWaitMs: number;
  /** One attempt's deadline, from its launch. */
  attemptDeadlineMs: number;
  /** Pause between a failed first attempt and the retry. */
  retryDelayMs: number;
  /** After the pause, how long the retry waits for the host's daemon to serve. */
  hostWaitMs: number;
  /** A run this far past its time is not retried (a start picked up after a long outage). */
  staleAfterMs: number;
  pollMs: number;
}

export const DEFAULT_RUN_START_TIMINGS: RunStartTimings = {
  inlineWaitMs: 15_000,
  attemptDeadlineMs: 120_000,
  retryDelayMs: 60_000,
  hostWaitMs: 10 * 60_000,
  staleAfterMs: 6 * 3_600_000,
  pollMs: 500,
};

export type StartVerdict =
  | { kind: 'started' }
  | { kind: 'failed'; reason: string }
  | { kind: 'pending' };

const LIVE = new Set(['running', 'idle']);

/**
 * Stamps a record keeps when no process ever ran for it: the seed, a start that
 * failed or was swept as an orphan, a restart before the spawn. A record that
 * ran keeps its outputFile and moves to a run's own stamp (a turn's end, the
 * snapshot projection, an exit the daemon reported), and its pid is cleared
 * when the process ends: so a pid alone cannot be the test.
 */
const NEVER_RAN = new Set(['awaiting_spawn', 'api_error', 'orphan_no_pid', 'server_restart']);

/**
 * Stamps only a session that ran gets: a turn, an exit or a stop of a running
 * process, the snapshot of a session its daemon holds. Every other stamp on a
 * record with no pid and no output file (a host that went away, a liveness probe
 * that failed) says nothing about the start, so the deadline and the host decide.
 */
const RAN = new Set([
  'session_started', 'turn_completed', 'message_sent', 'normal_completion', 'idle_timeout', 'idle_eviction',
  'daemon_reported_exit', 'turn_interrupted', 'user_stopped', 'user_terminated', 'expected_teardown',
  'restart_reinitialize', 'auto_recovered', 'reconciled_authoritative', 'streaming_evidence_self_heal',
  'snapshot_projection',
]);

/**
 * What a session record says about its start. A pid or an output file is the
 * daemon's confirmation; a stopped or errored record that never left the
 * never-ran stamps is a start that failed. `spawn_outcome_unknown` is not a
 * verdict: the daemon may still run the start. Nor is a host-loss stamp.
 */
export function startVerdictOf(rec: SessionRecord | null, errorText?: string): StartVerdict {
  if (!rec) return { kind: 'pending' };
  if (typeof rec.pid === 'number' && rec.pid > 1) return { kind: 'started' };
  if (rec.outputFile) return { kind: 'started' };
  if (LIVE.has(rec.process_status) && rec.status_reason !== 'awaiting_spawn') return { kind: 'started' };
  if (rec.status_reason === 'spawn_outcome_unknown') return { kind: 'pending' };
  if (rec.process_status === 'stopped' || rec.process_status === 'error') {
    if (rec.status_reason && RAN.has(rec.status_reason)) return { kind: 'started' };
    if (!rec.status_reason || NEVER_RAN.has(rec.status_reason)) {
      return { kind: 'failed', reason: errorText || rec.errorMessage || 'the session process could not be started' };
    }
    return errorText ? { kind: 'failed', reason: errorText } : { kind: 'pending' };
  }
  // The runner's SESSION_ERROR for a spawn that never got a pid.
  if (errorText) return { kind: 'failed', reason: errorText };
  return { kind: 'pending' };
}

/**
 * Whether a task has a session. Only a record whose start is known to have failed is none: one that ran,
 * runs, or may still come up (spawn outcome unknown) is its session.
 */
export async function taskHasSession(taskId: string): Promise<boolean> {
  const { getSessionsForTask } = await import('../session-tracker.js');
  return (await getSessionsForTask(taskId)).some((s) => startVerdictOf(s).kind !== 'failed');
}

/** How a trigger fire's own session id stands on a later delivery of the fire (RoutineRunInput.onceKey, the session executor). */
export type OnceSessionState = 'started' | 'pending' | 'failed' | 'unsure';

/**
 * A trigger fire's own session id (routine-run-ids.ts triggerRunSessionIds), judged for a delivery of the fire again.
 * A session that started: the fire ran. One recorded and not started yet is pending until its attempt deadline, then
 * its host is asked, as a start's own retry asks it (run-start-deps.ts cancelStart): 'alive' is a run, 'cancelled'
 * gives the id up (its record marked failed), no answer leaves it pending. One that failed (its record, or
 * `startFailed`: its run's start record says failed) gives its id up only when its host confirms nothing runs it;
 * with no answer it is 'unsure', never started again (a second start could run it twice).
 */
export async function judgeOnceSession(
  sid: string, rec: SessionRecord | null,
  deps: Pick<RunStartDeps, 'now' | 'cancelStart' | 'failSession'>,
  opts: { startFailed?: boolean; deadlineMs?: number; host?: string } = {},
): Promise<OnceSessionState> {
  const verdict = startVerdictOf(rec);
  if (verdict.kind === 'started') return 'started';
  const pending = verdict.kind === 'pending' && !opts.startFailed;
  if (pending) {
    const since = Date.parse(rec?.last_status_change ?? rec?.startedAt ?? '');
    if (Number.isFinite(since) && deps.now() - since < (opts.deadlineMs ?? DEFAULT_RUN_START_TIMINGS.attemptDeadlineMs)) return 'pending';
  }
  const fate = await deps.cancelStart(sid, opts.host);
  if (fate === 'alive') return 'started';
  if (fate === 'cancelled') {
    if (rec && verdict.kind === 'pending'
      && await deps.failSession(sid, 'its start never came: the trigger fire went on under its next own session id') === 'came_up') return 'started';
    return 'failed';
  }
  return pending ? 'pending' : 'unsure';
}

/** A trigger fire's run that is not launched again (RoutineRunInput.onceKey): a final error, never retried. */
export class OnceRefusedError extends Error {
  constructor(message: string) { super(message); this.name = 'OnceRefusedError'; }
}

/** A session on the task that came up, other than the attempt being judged. */
function startedElsewhere(sessions: SessionRecord[], exceptSid: string | undefined, sinceIso: string): boolean {
  return sessions.some((s) => s.claudeSessionId !== exceptSid && !s.archived
    && (s.startedAt ?? '') >= sinceIso && startVerdictOf(s).kind === 'started');
}

export interface RoutineRunInput {
  job: { id: string; name: string };
  /** The run's dispatch time (the routine's `runningAtMs`), which keys its result. */
  runAtMs: number;
  launch: RoutineLaunch;
  /**
   * Called once the launch is accepted (its task exists, its session is starting or queued): the
   * run's work is out, whatever its start watch decides later (cron/sent-run.ts markSent).
   */
  onLaunched?: (info: SentInfo) => unknown;
  /**
   * A trigger fire's run with the leader switch's automatic takeover on: its message id. The run launches under the
   * fire's own session ids (routine-run-ids.ts triggerRunSessionIds, derived from it), when its engine takes one. A run
   * already made under one of them (its session record, or a task that names it while it waits for a slot) is that
   * run: nothing launches again. Started: `ranAlready`. Still starting or waiting: `followed` (its own watch decides it,
   * and retries it once). Never started: the next id. The records are written before the spawn and ride the copy.
   */
  onceKey?: string;
}

export interface RoutineRunStarted {
  task: Task;
  sessionId?: string;
  /** 'started': confirmed inline. 'pending': the watch decides after the executor returns. */
  confirmed: boolean;
  queued?: true;
  /** The actual launch, including a capacity-safe fallback host and directory. */
  launch?: RoutineLaunch;
  /** The run was made and started already under the fire's own session id (RoutineRunInput.onceKey): nothing was launched now. */
  ranAlready?: true;
  /** The run was made already and is still starting or waiting for a slot: it is followed, nothing was launched now. */
  followed?: true;
}

interface ErrorTap { text?: string; stop: () => void }

/** Watches still running in this process, by task id (tests and the boot pickup). */
const watches = new Map<string, Promise<void>>();
const starts = new Map<string, Promise<RoutineRunStarted>>();

export function _runStartWatchesForTesting(): Map<string, Promise<void>> {
  return watches;
}

/** Tell the run its launch is accepted. Never throws: the mark is the cron engine's to keep. */
function launched(input: RoutineRunInput, taskId: string, sessionId: string | undefined): void {
  try {
    void input.onLaunched?.({ ...(sessionId ? { sessionId } : {}), summary: `Started a session for task ${taskId}` });
  } catch (err) {
    log.cron.warn('routine run: onLaunched threw', { jobId: input.job.id, taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

export class RoutineRunStarter {
  constructor(private readonly deps: RunStartDeps, private readonly t: RunStartTimings = DEFAULT_RUN_START_TIMINGS) {}

  /**
   * Make the run's task, start its session, and hold the run to its deadline.
   * A launch that throws (the host gate, an unknown agent) throws to the caller,
   * which reports it as the run's error the way it always did.
   */
  start(input: RoutineRunInput): Promise<RoutineRunStarted> {
    const key = `${input.job.id}|${input.runAtMs}`;
    const flight = starts.get(key);
    if (flight) return flight;
    const run = this.startOnce(input).finally(() => { if (starts.get(key) === run) starts.delete(key); });
    starts.set(key, run);
    return run;
  }

  private async startOnce(input: RoutineRunInput): Promise<RoutineRunStarted> {
    let onceSid: string | undefined;
    if (input.onceKey) {
      const once = await this.onceRun(input, input.onceKey);
      if ('run' in once) {
        launched(input, once.run.task.id, once.run.queued ? undefined : once.run.sessionId);
        log.cron.info('routine run: a run under this fire\'s own session id was made already; nothing is launched again', {
          jobId: input.job.id, taskId: once.run.task.id, sessionId: once.run.sessionId, started: !!once.run.ranAlready,
        });
        return once.run;
      }
      onceSid = once.sid;
    }
    const prior = await this.deps.findRun?.(input.job.id, new Date(input.runAtMs).toISOString());
    if (prior?.routine_start?.state === 'failed') throw new Error(prior.routine_start.error || 'This dispatched run did not start');
    if (prior?.routine_start) launched(input, prior.id, prior.routine_start.session_id);
    if (prior?.routine_start) return { task: prior, confirmed: prior.routine_start.state === 'started',
      launch: prior.start_queue?.routine ?? prior.routine_start.launch ?? input.launch,
      ...(prior.start_queue?.routine ? { queued: true as const } : {}),
      ...(prior.routine_start.session_id && !prior.start_queue ? { sessionId: prior.routine_start.session_id } : {}),
    };
    const minted = await this.deps.mintSessionId(input.launch.host, input.launch.model, input.launch.walnutAgent ? undefined : input.launch.project, input.launch);
    // An engine that takes an id gets the fire's own (RoutineRunInput.onceKey); one that issues its own gets none.
    const sid = minted && onceSid ? onceSid : minted;
    const attemptAt = this.deps.now();
    // Listening before the launch: a spawn can fail before the launch returns.
    const tap = this.tap(sid);
    const record: RoutineStart = {
      job_id: input.job.id,
      job_name: input.job.name,
      run_at: new Date(input.runAtMs).toISOString(),
      attempt: 1,
      attempt_at: new Date(attemptAt).toISOString(),
      ...(sid ? { session_id: sid } : {}),
      state: 'starting',
      launch: input.launch,
    };
    let task: Task;
    let queued: true | undefined;
    let placed: RoutineLaunch | undefined;
    try {
      ({ task, queued, launch: placed } = await this.deps.launch(input.launch, { preassignedSessionId: sid, record }));
      // The watch and its retry follow the host that actually took the slot.
      if (placed) record.launch = placed;
    } catch (err) {
      tap.stop();
      throw err;
    }
    if (!queued) await this.deps.writeStart(task.id, record);
    launched(input, task.id, queued ? undefined : sid);
    if (queued) {
      tap.stop();
      return { task, confirmed: false, queued: true, launch: record.launch };
    }
    const inline = await this.observe(task.id, sid, record.attempt_at, tap, attemptAt + Math.min(this.t.inlineWaitMs, this.t.attemptDeadlineMs));
    if (inline.kind === 'started') {
      tap.stop();
      await this.settle(task.id, record, { state: 'started' });
      return { task, ...(sid ? { sessionId: sid } : {}), confirmed: true, launch: record.launch };
    }
    this.follow(task.id, record, tap);
    return { task, ...(sid ? { sessionId: sid } : {}), confirmed: false, launch: record.launch };
  }

  /**
   * The run a trigger fire made already under one of its own session ids (RoutineRunInput.onceKey), or the id a new
   * launch takes. Per id, in order: no record and no task naming it: free, the launch takes it. A task waiting for a slot
   * under it, or a run whose start record says starting: followed (its watch is resumed here when no watch holds it).
   * A run that started: ran already. A run that failed, or a record that never ran: the next id, once its host confirms
   * nothing runs it (judgeOnceSession; no answer: not launched again). A seeded record with no start record (the copy
   * was cut between the two) is given one on its own host and folder and followed, so its watch decides it.
   */
  private async onceRun(input: RoutineRunInput, key: string): Promise<{ run: RoutineRunStarted } | { sid: string }> {
    const { triggerRunSessionIds } = await import('./routine-run-ids.js');
    const ids = triggerRunSessionIds(key);
    const named = await this.deps.findRunBySession?.(ids) ?? new Map<string, Task>();
    for (const sid of ids) {
      const rec = await this.deps.getSession(sid);
      const task = named.get(sid) ?? (rec?.taskId ? await this.deps.getTask(rec.taskId) : null);
      if (!rec && !task) return { sid };
      if (!task) continue;
      const base = { task, launch: task.start_queue?.routine ?? task.routine_start?.launch ?? input.launch };
      if (task.start_queue) return { run: { ...base, confirmed: false, queued: true, followed: true } };
      const rs = task.routine_start;
      if (rs?.state === 'started') return { run: { ...base, confirmed: true, sessionId: rs.session_id ?? sid, ranAlready: true } };
      if (rs?.state === 'starting') {
        this.resume(task.id, rs);
        return { run: { ...base, confirmed: false, sessionId: rs.session_id ?? sid, followed: true } };
      }
      const ranHere = { run: { ...base, confirmed: true, sessionId: sid, ranAlready: true as const } };
      if (rs?.state === 'failed' || startVerdictOf(rec).kind !== 'pending') {
        // Started, or failed: a failed one gives its id up only once its host confirms nothing runs it.
        const failed = rs?.state === 'failed';
        const host = rs?.launch?.host ?? input.launch.host;
        let state = await judgeOnceSession(sid, rec, this.deps, { startFailed: failed, ...(host ? { host } : {}) });
        // Its last try ran under another id (the start's own retry): that one must be confirmed stopped too.
        if (state === 'failed' && failed && rs?.session_id && rs.session_id !== sid) {
          state = await judgeOnceSession(rs.session_id, await this.deps.getSession(rs.session_id), this.deps, { startFailed: true, ...(host ? { host } : {}) });
        }
        if (state === 'started') return ranHere;
        if (state === 'failed') continue;
        throw new OnceRefusedError(`This trigger fire's run under session ${sid} failed and its host did not confirm it stopped: it is not launched again (a second start could run it twice)`);
      }
      // Seeded, its start record never written: this run's own watch takes it from here, on the host and folder
      // the record was made for.
      const record: RoutineStart = {
        job_id: input.job.id, job_name: input.job.name, run_at: new Date(input.runAtMs).toISOString(), attempt: 1,
        attempt_at: new Date(this.deps.now()).toISOString(), session_id: sid, state: 'starting',
        launch: { ...input.launch, ...(rec?.host ? { host: rec.host } : {}), ...(rec?.cwd ? { cwd: rec.cwd } : {}) },
      };
      await this.deps.writeStart(task.id, record);
      this.resume(task.id, record);
      return { run: { ...base, launch: record.launch!, confirmed: false, sessionId: sid, followed: true } };
    }
    throw new OnceRefusedError(`This trigger fire's run did not start under any of its ${ids.length} own session ids; it is not launched again`);
  }

  /** A queued launch failed for a reason other than capacity. */
  async failCapacity(taskId: string, error: string, record: RoutineStart): Promise<void> {
    if (!await this.deps.failClaimedStart?.(taskId, record, error)) return;
    await this.deps.recordFailure(record, taskId, error);
    await this.deps.handBack(taskId, record, error);
  }

  /** A retry can leave its old watch just as the queue admits its next attempt. */
  resumeFromCapacity(taskId: string, record: RoutineStart): void {
    const previous = watches.get(taskId);
    if (!previous) return this.resume(taskId, record);
    void previous.then(async () => {
      const current = (await this.deps.getTask(taskId))?.routine_start;
      if (current?.state === 'starting' && current.attempt_at === record.attempt_at && current.session_id === record.session_id) this.resume(taskId, record);
    }).catch((error) => log.cron.warn('routine capacity watch not resumed', { taskId, error: String(error) }));
  }

  /** Continue a start a previous server process left unsettled. */
  resume(taskId: string, record: RoutineStart): void {
    if (record.state !== 'starting' || watches.has(taskId)) return;
    this.follow(taskId, record, this.tap(record.session_id));
  }

  /** The newest SESSION_ERROR text for one attempt's session: the reason a record does not keep. */
  private tap(sid: string | undefined): ErrorTap {
    const tap: ErrorTap = { stop: () => {} };
    if (sid) tap.stop = this.deps.onSessionError(sid, (text) => { tap.text = text; });
    return tap;
  }

  private follow(taskId: string, record: RoutineStart, tap: ErrorTap): void {
    const run = this.finish(taskId, record, tap)
      .catch((err) => log.cron.error('routine start watch failed', {
        taskId, jobId: record.job_id, error: err instanceof Error ? err.message : String(err),
      }))
      .finally(() => { if (watches.get(taskId) === run) watches.delete(taskId); });
    watches.set(taskId, run);
  }

  private async finish(taskId: string, first: RoutineStart, firstTap: ErrorTap): Promise<void> {
    let current = first;
    let verdict = await this.watchAttempt(taskId, current, firstTap);
    if (verdict.kind === 'started') return await this.started(taskId, current);
    let reason = verdict.reason;
    if (current.attempt === 1) {
      log.cron.warn('routine run: session did not start, retrying once', { taskId, jobId: current.job_id, sessionId: current.session_id, reason });
      await this.deps.sleep(this.t.retryDelayMs);
      await this.waitForHost(current.launch?.host);
      const fate = current.session_id ? await this.deps.cancelStart(current.session_id) : 'cancelled';
      if (fate === 'alive') return await this.started(taskId, current);
      const blocked = await this.retryBlocker(taskId, current, fate, verdict.definite);
      if (blocked === 'started') return await this.started(taskId, current);
      if (blocked === 'closed') {
        if (await this.failAttempt(current, reason) === 'came_up') return await this.started(taskId, current);
        await this.settle(taskId, current, { state: 'failed', error: 'the task was closed before its retry' });
        return;
      }
      if (blocked) {
        reason = `${reason}; ${blocked}`;
      } else {
        if (await this.failAttempt(current, reason) === 'came_up') return await this.started(taskId, current);
        const retried = await this.retry(taskId, current);
        if ('continued' in retried) {
          await this.settle(taskId, { ...current, session_id: retried.continued }, { state: 'started' });
          return;
        }
        if ('queued' in retried) return;
        if ('error' in retried) {
          reason = `${reason}; the retry could not be launched: ${retried.error}`;
        } else {
          current = retried.record;
          verdict = await this.watchAttempt(taskId, current, retried.tap);
          if (verdict.kind === 'started') return await this.started(taskId, current);
          reason = verdict.reason;
          // The last attempt too may still come up: cancel it if its host answers now.
          if (current.session_id && (await this.deps.cancelStart(current.session_id)) === 'alive') {
            return await this.started(taskId, current);
          }
        }
      }
    }
    if (await this.failAttempt(current, reason) === 'came_up') return await this.started(taskId, current);
    const error = `The session for this run never started (${current.attempt === 2 ? 'tried twice' : 'not retried'}): ${reason}`;
    log.cron.error('routine run: session never started', { taskId, jobId: current.job_id, reason });
    await this.settle(taskId, current, { state: 'failed', error });
    await this.deps.recordFailure(current, taskId, error);
    // The user may have closed or started the task while the run was being tried.
    const task = await this.deps.getTask(taskId);
    if (!task || task.phase === 'COMPLETE') return;
    if (startedElsewhere(await this.deps.sessionsForTask(taskId), current.session_id, first.attempt_at)) return;
    await this.deps.handBack(taskId, current, error);
  }

  /** Mark the attempt's record failed; 'came_up' when its session came up meanwhile (a start, not a failure). */
  private async failAttempt(rs: RoutineStart, reason: string): Promise<'came_up' | void> {
    if (rs.session_id) return await this.deps.failSession(rs.session_id, reason);
  }

  private async started(taskId: string, rs: RoutineStart): Promise<void> {
    await this.settle(taskId, rs, { state: 'started' });
    if (rs.attempt === 2 || rs.waited_for_slot) await this.deps.recordStartedOnRetry(rs, taskId);
  }

  /**
   * Why attempt 1 must not be retried, if anything: 'started' (it or another
   * session came up), 'closed', or the reason to add to the failure.
   */
  private async retryBlocker(
    taskId: string,
    current: RoutineStart,
    fate: 'cancelled' | 'unknown',
    definite: boolean,
  ): Promise<'started' | 'closed' | string | null> {
    const task = await this.deps.getTask(taskId);
    if (!task || task.phase === 'COMPLETE') return 'closed';
    if (current.session_id && startVerdictOf(await this.deps.getSession(current.session_id)).kind === 'started') return 'started';
    if (startedElsewhere(await this.deps.sessionsForTask(taskId), current.session_id, current.attempt_at)) return 'started';
    if (fate === 'unknown' && !definite) {
      return 'its host did not confirm the first try was stopped, so it was not retried (a second start could run it twice)';
    }
    const late = this.deps.now() - Date.parse(current.run_at);
    if (!current.waited_for_slot && late > this.t.staleAfterMs) {
      return `the run is ${Math.round(late / 3_600_000)}h past its time, too late to start it now`;
    }
    if (!current.launch) return 'the retry had nothing to start from';
    return null;
  }

  private async retry(taskId: string, prev: RoutineStart): Promise<{ record: RoutineStart; tap: ErrorTap } | { continued: string } | { queued: true } | { error: string }> {
    const launch = prev.launch!;
    const sid = await this.deps.mintSessionId(launch.host, launch.model, launch.walnutAgent ? undefined : launch.project, launch);
    const next: RoutineStart = {
      ...prev,
      attempt: 2,
      attempt_at: new Date(this.deps.now()).toISOString(),
      ...(sid ? { session_id: sid } : { session_id: undefined }),
    };
    await this.deps.writeStart(taskId, next);
    const tap = this.tap(sid);
    try {
      const { continued, queued } = await this.deps.launch(launch, { preassignedSessionId: sid, existingTaskId: taskId, record: next });
      if (queued) { tap.stop(); return { queued: true }; }
      // The task had a conversation after all (one session per task): the run went there.
      if (continued && continued !== sid) {
        tap.stop();
        return { continued };
      }
    } catch (err) {
      tap.stop();
      return { error: err instanceof Error ? err.message : String(err) };
    }
    log.cron.info('routine run: retry launched', { taskId, jobId: prev.job_id, sessionId: sid });
    return { record: next, tap };
  }

  /**
   * One attempt, from its launch to its deadline (a resumed watch keeps the
   * original clock). `definite`: this process heard the runner say the spawn
   * failed, so no process can come up for it later.
   */
  private async watchAttempt(
    taskId: string,
    rs: RoutineStart,
    tap: ErrorTap,
  ): Promise<{ kind: 'started' } | { kind: 'failed'; reason: string; definite: boolean }> {
    try {
      const deadline = Date.parse(rs.attempt_at) + this.t.attemptDeadlineMs;
      const v = await this.observe(taskId, rs.session_id, rs.attempt_at, tap, deadline);
      if (v.kind === 'started') return v;
      if (v.kind === 'failed') return { ...v, definite: !!tap.text };
      return { kind: 'failed', reason: `no session process came up within ${Math.round(this.t.attemptDeadlineMs / 1000)}s`, definite: false };
    } finally {
      tap.stop();
    }
  }

  private async observe(
    taskId: string,
    sid: string | undefined,
    sinceIso: string,
    tap: ErrorTap,
    deadline: number,
  ): Promise<StartVerdict> {
    for (;;) {
      let v: StartVerdict;
      if (sid) {
        v = startVerdictOf(await this.deps.getSession(sid), tap.text);
      } else {
        // An engine that issues its own id: the task's newest session since the launch.
        const mine = (await this.deps.sessionsForTask(taskId))
          .filter((s) => (s.startedAt ?? '') >= sinceIso)
          .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))[0] ?? null;
        v = startVerdictOf(mine);
      }
      if (v.kind !== 'pending') return v;
      if (this.deps.now() >= deadline) return v;
      await this.deps.sleep(Math.min(this.t.pollMs, Math.max(0, deadline - this.deps.now())));
    }
  }

  private async waitForHost(host: string | undefined): Promise<void> {
    const until = this.deps.now() + this.t.hostWaitMs;
    while (!(await this.deps.hostServing(host)) && this.deps.now() < until) {
      await this.deps.sleep(Math.min(15_000, this.t.hostWaitMs));
    }
  }

  private async settle(taskId: string, rs: RoutineStart, patch: Pick<RoutineStart, 'state'> & { error?: string }): Promise<void> {
    const { launch: _dropped, ...rest } = rs;
    await this.deps.writeStart(taskId, { ...rest, ...patch });
  }
}
