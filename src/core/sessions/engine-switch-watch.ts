/**
 * A switch picked while a turn runs waits for that turn's end (engine-switch.ts),
 * so the running work is not cut off. The pick is stored on the task
 * (`engine_switch.state = 'pending'`), so it survives a restart; this module
 * runs it once the old session is free, after the short settle a background
 * command's follow-up turn needs (team-stop.ts does the same).
 *
 * A pending switch always ends, by a clock as well as by events. Status events alone are
 * not enough: a turn that leaves a command running in the background keeps the session
 * `running`, so no status event comes and the switch would stay pending:
 *  - every status change of the session looks again, and so does a poll every
 *    TURN_END_POLL_MS, so a missed event costs at most one poll;
 *  - work the finished turn left running (a detached command, an armed wakeup) holds it
 *    SWITCH_BACKGROUND_GRACE_MS from when it was first seen holding it; then the switch
 *    runs and stops that work, and the new session is told (BACKGROUND_CUT_NOTE);
 *  - a move carries over what it stops, so it never fails for waiting: a prompt left unanswered
 *    MOVE_PERSON_GRACE_MS, or a turn past SWITCH_PENDING_MAX_MS, is stopped and the new session goes on
 *    from there; a wakeup alone does not hold it (left-running.ts);
 *  - a turn (or a queued message) still holding a switch SWITCH_PENDING_MAX_MS after the ask
 *    fails it: `engine_switch.state = 'failed'` with the reason, its message kept for the
 *    user, and the task's session is told.
 * A pending switch that ends without a new session is told to the agent that asked (switch-asker.ts).
 * The wait itself is turn-end-wait.ts; lifecycle-waits.ts lists it.
 */
import { log } from '../../logging/index.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import type { EngineSwitchState, Task } from '../types.js';
import type { SwitchHold } from './engine-switch.js';
import { endOfSwitch, tellSwitchAsker, tellSwitchFailed } from './switch-asker.js';
import { TurnEndWait, turnEndVerdict, type TurnEndVerdict, type TurnHold } from './turn-end-wait.js';

export const SWITCH_BACKGROUND_GRACE_MS = 10 * 60_000;
export const SWITCH_PENDING_MAX_MS = 2 * 60 * 60_000;
/** A move a person asked for waits this long on a prompt open to them, then asks it again on the new host. Any other
 *  asker's waits as background work does: a person may be reading the prompt, and knows of no move. */
export const MOVE_PERSON_GRACE_MS = 30_000;
const LIMITS = { backgroundGraceMs: SWITCH_BACKGROUND_GRACE_MS, maxMs: SWITCH_PENDING_MAX_MS };
const moveLimits = (by: string | undefined) => ({ ...LIMITS, personGraceMs: by === 'human' ? MOVE_PERSON_GRACE_MS : SWITCH_BACKGROUND_GRACE_MS });

export type PendingVerdict = TurnEndVerdict;

/** What a pending switch does now, from what holds it and for how long. */
export function pendingVerdict(input: { hold: TurnHold; askedAt: number; backgroundSince?: number; personSince?: number; now: number; move?: { by?: string } }): PendingVerdict {
  return turnEndVerdict({ ...input, limits: input.move ? moveLimits(input.move.by) : LIMITS });
}

let taskManagerMod: Promise<typeof import('../task-manager.js')> | null = null;
const taskManager = () => (taskManagerMod ??= import('../task-manager.js'));

async function pendingOf(taskId: string, sessionId: string): Promise<EngineSwitchState | null> {
  const { getTask } = await taskManager();
  const pending = (await getTask(taskId).catch(() => null))?.engine_switch;
  return pending?.state === 'pending' && pending.from_session_id === sessionId ? pending : null;
}

const waiter = new TurnEndWait<{ taskId: string }>({
  name: 'engine-switch-turn-end',
  limits: LIMITS,
  queue: true,
  // A record can say stopped over a CLI that is mid-turn (replaced-session.ts): its daemon decides.
  owner: true,
  asked: async (sid, { taskId }) => {
    const pending = await pendingOf(taskId, sid);
    return pending ? { askedAt: Date.parse(pending.at), limits: pending.move ? moveLimits(pending.by) : LIMITS } : null;
  },
  act: async (sid, { taskId }, verdict, hold) => {
    const pending = await pendingOf(taskId, sid);
    if (!pending) return;
    if (verdict === 'expire') { await expireSwitch(taskId, pending, hold); return; }
    if (verdict === 'run-over-background') {
      log.session.info('engine switch: runs over the background work its turn left', { taskId, sessionId: sid, switchId: pending.id });
    }
    const { runEngineSwitch } = await import('./engine-switch.js');
    // A session busy again parks it once more, and that calls watchPendingSwitch (engine-switch.ts execute).
    try {
      await runEngineSwitch(taskId, pending, { overBackground: verdict === 'run-over-background', now: verdict === 'run-over-turn' });
    } catch (err) {
      // Whoever cancelled or replaced it meanwhile told its asker (engine-switch.ts).
      if ((err as { code?: unknown }).code !== 'switch_cancelled') await tellSwitchFailed(taskId, pending, err);
      throw err;
    }
  },
});

export function watchPendingSwitch(taskId: string, sessionId: string): void {
  waiter.watch(sessionId, { taskId });
}

/** Tests: the pending switches being watched (sessionId → taskId). */
export function watchedSwitchesForTest(): Map<string, string> {
  return new Map(waiter.values().map(([sid, d]) => [sid, d.taskId]));
}

/** The words a failed wait leaves on the task and tells its session. */
export function expiredSwitchText(sw: Pick<EngineSwitchState, 'to'>, hold: SwitchHold): string {
  const what = `The switch to ${sw.to.engine}`;
  const why = hold === 'queue' ? 'a message queued for its session was still waiting to be delivered' : 'its session was still in a turn';
  return `${what} waited ${Math.round(SWITCH_PENDING_MAX_MS / 3_600_000)} hours and ${why}, so it did not run. `
    + 'The task stays on its current session. Ask for it again once the session is free.';
}

async function expireSwitch(taskId: string, sw: EngineSwitchState, hold: SwitchHold): Promise<void> {
  const error = expiredSwitchText(sw, hold);
  const { updateTaskRaw } = await import('../task-manager.js');
  let failed = false;
  await updateTaskRaw(taskId, (cur) => {
    if (cur.engine_switch?.id !== sw.id || cur.engine_switch.state !== 'pending') return null;
    failed = true;
    // Its message stays, as for every failed switch: the user can still send it here or let it go.
    return { engine_switch: { ...cur.engine_switch, state: 'failed', error } };
  }, { source: 'engine-switch', emitEvent: true });
  if (!failed) return;
  await (await import('./engine-switch-io.js')).releaseToOldSession(taskId, sw.from_session_id);
  await (await import('./engine-switch.js')).runWaitingPicks(taskId);
  log.session.warn('engine switch: the wait ran out; the task stays on its session', { taskId, switchId: sw.id, hold, from: sw.from_session_id });
  // The agent that asked acts on it now; the task's own session, when another asked, reads it with its next turn.
  if (await tellSwitchAsker([endOfSwitch(taskId, sw, error)]) === sw.from_session_id) return;
  await tellExpired(taskId, sw, error).catch((err: unknown) => log.session.warn('engine switch: telling the session the wait ran out failed', {
    taskId, error: err instanceof Error ? err.message : String(err),
  }));
}

/** The task's session hears it, never woken for it. */
async function tellExpired(taskId: string, sw: EngineSwitchState, error: string): Promise<void> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const { deliverToSession } = await import('./session-send-core.js');
  const { createEnvelopeKit } = await import('../peers/envelope-kit.js');
  const kit = createEnvelopeKit();
  const text = kit.buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', 'about-task': taskId, outcome: 'switch-expired', note: 'automated Walnut status notice' },
    body: `${error} A status notice, not a request: nothing waits on an answer.`,
  });
  const rec = await getSessionByClaudeId(sw.from_session_id).catch(() => null);
  if (!rec || rec.archived) return;
  await deliverToSession(rec, { busText: text, enqueueText: text, source: 'walnut-notify', taskId: rec.taskId });
}

/**
 * At startup: a pending switch waits again (or runs, when its turn is over); one a
 * restart cut mid-way is put back to pending, after its old session is restored as
 * the task's session when no new one took over. A switch the previous server's stop cut
 * short (a deploy) is such a one: it kept `switching` (engine-switch-restart.ts) and keeps its
 * `interrupted` note, whose pieces already set up the rerun reuses.
 */
export function resumeEngineSwitches(): Promise<number> {
  // One pass at a time: a hold's end (a start in doubt now stopped) asks for one while another may run.
  const run = passes.then(resumePass, resumePass);
  passes = run.catch(() => 0);
  return run;
}
let passes: Promise<unknown> = Promise.resolve();

async function resumePass(): Promise<number> {
  try {
    return await resumeSwitches();
  } catch (err) {
    resumeAgain();
    throw err;
  } finally {
    // Every switch a restart cut is settled (or its resume threw): rows any move left on the
    // way are placed now, and the sweep keeps trying those that do not land.
    const { settleStrandedTransits } = await import('../session-queue-transit.js');
    await settleStrandedTransits({ switches: true }).catch(() => 0);
    // Marks a switch held for a new session's row that had not come (a host's session): written
    // for the rows here now, the rest when they arrive (held-session-marks.ts).
    const { armHeldMarks } = await import('./held-session-marks.js');
    await armHeldMarks().catch(() => 0);
  }
}

async function resumeSwitches(): Promise<number> {
  const { listTasks } = await import('../task-manager.js');
  // The running markers an earlier server left: its switches ended with it (the deploy hold).
  const { sweepRunningSwitchMarkers } = await import('./running-switches.js');
  await sweepRunningSwitchMarkers().catch(() => 0);
  // A switch this server runs now is no restart's: the look comes 15 s after the boot, when a switch
  // asked since may still be under way (2026-11-25: its old session was made the task's again
  // under the live run, and the run's resume then met a second active session).
  const { dropSettledCutMoves, inFlight, inLine, placing } = await import('./switch-flight.js');
  const tasks = await listTasks();
  dropSettledCutMoves(tasks);
  let n = 0;
  let again = false;
  const line: Array<{ taskId: string; switchId: string; at: string }> = [];
  for (const task of tasks) {
    const sw = task.engine_switch;
    if (!sw || (sw.state !== 'pending' && sw.state !== 'switching') || inFlight.has(task.id) || inLine.has(sw.id)) continue;
    n++;
    // A team move's members its line had not reached: one after another here too.
    if (sw.state === 'pending' && sw.in_line) { line.push({ taskId: task.id, switchId: sw.id, at: sw.at }); continue; }
    // One that fails keeps no other waiting, and is looked at again: until it is decided its messages are held and nothing starts.
    try {
      await resumeOne(task, sw);
    } catch (err) {
      again = true;
      log.session.warn('engine switch: resuming it after a restart failed; trying again', { taskId: task.id, switchId: sw.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  // The ones with no session yet whose files were on the way (transfer/move-unstarted.ts), one after another.
  const unplaced = tasks.filter((t) => t.start_move && !placing.has(t.id));
  // A person's picks that waited behind another switch (engine-switch-picks.ts): next, unless that one still waits or runs here.
  const picked = tasks.filter((t) => t.engine_picks?.length);
  const cutSends = tasks.filter((t) => t.engine_switch?.sending_here);
  if (picked.length || cutSends.length) {
    const { runWaitingPicks, showCutDelivery } = await import('./engine-switch.js');
    for (const t of cutSends) await showCutDelivery(t.id).catch(() => { /* the next look asks again */ });
    for (const t of picked) await runWaitingPicks(t.id);
  }
  if (unplaced.length) {
    n += unplaced.length;
    const { resumeUnstarted } = await import('../transfer/move-unstarted.js');
    void resumeUnstarted(unplaced.map((t) => t.id));
  }
  if (line.length) {
    const { runLine } = await import('./engine-switch.js');
    void runLine(line.sort((a, b) => a.at.localeCompare(b.at)));
  }
  if (again) resumeAgain(); else resumeTries = 0;
  if (n > 0) log.session.info('engine switches resumed at startup', { count: n });
  return n;
}

const RESUME_RETRY_MS = 30_000;
const RESUME_RETRY_MAX_MS = 5 * 60_000;
let resumeTries = 0;
function resumeAgain(): void {
  setTimeout(() => {
    if (homeWritesStopped()) return;
    void resumeEngineSwitches().catch(() => { /* said by the pass, which asks again */ });
  }, Math.min(RESUME_RETRY_MS * 2 ** resumeTries++, RESUME_RETRY_MAX_MS)).unref?.();
}

/** One switch or move the restart found pending or cut: finished, put back to wait, or said failed. Every step may run again. */
async function resumeOne(task: Pick<Task, 'id'>, sw: EngineSwitchState): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  if (sw.state === 'switching' && sw.starting_since) {
    // The server died while the new session started: as a stop that cut it there would have written it.
    const { starting_since: since, ...rest } = sw;
    sw = { ...rest, interrupted: {
      // An earlier stop's record of the pieces it set up stands; a stop that cut this start named it itself.
      ...(sw.interrupted ?? { at: new Date().toISOString(), by: '', cause: 'this server ended while the new session was starting' }),
      unconfirmed_start: sw.interrupted?.unconfirmed_start ?? { since },
    } };
    const cut = sw;
    await updateTaskRaw(task.id, (cur) => (cur.engine_switch?.id === cut.id && cur.engine_switch.state === 'switching' ? { engine_switch: cut } : null), { source: 'engine-switch', emitEvent: true });
  }
  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js');
  const { cutMoveDecided } = await import('./switch-flight.js');
  if (sw.state === 'switching') {
    // Its held rows wait in the switch's transit in the queue file (session-queue-transit.ts); an
    // older server kept them on the task (`held_rows`): those go into the transit first, and a
    // failure leaves the switch as it is for the next pass rather than the rows nowhere.
    if (sw.held_rows?.length) {
      const { adoptIntoTransit } = await import('../session-queue-transit.js');
      try {
        await adoptIntoTransit(sw.id, 'switch', sw.from_session_id, sw.held_rows as never[]);
      } catch (err) {
        throw new Error(`its held messages could not be stored: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const { landHeldRows, releaseToOldSession } = await import('./engine-switch-io.js');
    const { taskConversation } = await import('./task-session-claim.js');
    const active = await taskConversation(task.id);
    const { endUnconfirmedStarts, tookOver } = await import('./engine-switch-restart.js');
    // A run the stop cut short (`interrupted`) took over only when the new session's record says
    // so: a start that never confirmed may still be the task's session (its detach can fail).
    const holding = active && active.claudeSessionId !== sw.from_session_id ? active.claudeSessionId : undefined;
    const took = !!holding && (!sw.interrupted || tookOver(await getSessionByClaudeId(holding).catch(() => null), sw));
    if (holding && took) {
      // The new session started (or the earlier one was resumed) before the restart:
      // finish what follows it (each step is idempotent).
      const to = holding;
      // A person's Stop goes along before anything is sent there, as in the cut run (person-stop.ts).
      const stopped = sw.by === 'human' ? null : await getSessionByClaudeId(sw.from_session_id).catch(() => null);
      if (stopped) await (await import('./person-stop.js')).carryPersonStop(stopped, to).catch((err: unknown) => log.session.warn('engine switch: the person\'s stop was not carried over after a restart', {
        taskId: task.id, sessionId: to, error: err instanceof Error ? err.message : String(err),
      }));
      const first = sw.resume_session_id === to ? sw.resume_message : sw.start_message;
      if (first) {
        // Its message may not have been queued yet; the same id collapses onto it when it was.
        const { sendResumeMessage } = await import('./engine-switch-resume.js');
        await sendResumeMessage(task.id, sw, to, first, sw.to.permission_mode).catch((err: unknown) => log.session.warn('engine switch: resending the resume message failed', {
          taskId: task.id, sessionId: to, error: err instanceof Error ? err.message : String(err),
        }));
      }
      // What a person left on the old row, when the restart came before it was given over (takeover-settings.ts).
      const [leftRow, toRow] = await Promise.all([sw.from_session_id, to].map((id) => getSessionByClaudeId(id).catch(() => null)));
      if (leftRow && toRow && !(sw.resume_session_id === to ? toRow.resumedBySwitch : toRow.engineSwitch)?.marks) {
        const { carriedRow, continuesTranscript } = await import('./takeover-settings.js');
        await updateSessionRecord(to, carriedRow(leftRow, { sameTranscript: continuesTranscript(toRow, leftRow) })).catch(() => {});
      }
      const lostFrom = sw.move && sw.from_host_lost ? new Date().toISOString() : undefined;
      await updateSessionRecord(sw.from_session_id, { supersededBy: to, ...(lostFrom && !leftRow?.workLeft ? { workLeft: { at: lostFrom } } : {}) }).catch(() => {});
      // The restart may have come between the start and the old session's stop: it ends now,
      // through its owner, so the task never keeps two live sessions (replaced-session.ts).
      const replaced = await getSessionByClaudeId(sw.from_session_id).catch(() => null);
      if (replaced) {
        const { endReplacedSession } = await import('./replaced-session.js');
        await endReplacedSession(replaced, { taskId: task.id }).catch((err: unknown) => log.session.warn('engine switch: the replaced session could not be stopped after a restart', {
          taskId: task.id, sessionId: sw.from_session_id, error: err instanceof Error ? err.message : String(err),
        }));
      }
      const { retargetRequestsToSession } = await import('../session-requests.js');
      await retargetRequestsToSession(sw.from_session_id, to).catch(() => 0);
      await landHeldRows(to, [], sw.id, { release: true });
      const [{ owedFrom, stillOwed, takeoverPlace }, { normalizeHost }] = await Promise.all([import('./engine-switch-place.js'), import('../transfer/planner.js')]);
      const holder = await getSessionByClaudeId(to).catch(() => null);
      await updateTaskRaw(task.id, (cur) => ({
        // The task is on the engine its user picked now: a fallback start's note is done.
        engine_fallback: null,
        ...(lostFrom && !stillOwed(cur.owed_files, normalizeHost(replaced?.host ?? sw.from_host)) ? { owed_files: owedFrom(normalizeHost(replaced?.host ?? sw.from_host), lostFrom) } : {}),
        // Its folder, and the isolated workspace it leaves, as the cut run would have written them (engine-switch-place.ts).
        ...takeoverPlace(cur, sw, replaced?.host ?? sw.from_host, normalizeHost(holder?.host ?? sw.to.host), holder?.cwd),
        engine_switch: {
          ...sw, state: 'done', message: undefined, display_text: undefined, dictation: undefined, held_rows: undefined, error: undefined, interrupted: undefined,
          resume_session_id: undefined, resume_message: undefined, start_message: undefined, session_id: to, ...(sw.resume_session_id === to ? { resumed: true } : {}),
        },
      }), { source: 'engine-switch', emitEvent: true });
      cutMoveDecided(task.id);
      if (lostFrom) void import('../transfer/fetch-left-work.js').then((m) => m.fetchLeftWorkIfBack(normalizeHost(replaced?.host ?? sw.from_host))).catch(() => { /* said there */ });
      // Messages held on the old session, in the cut run or since the restart (switch-flight.ts noteCutMoves), go too.
      await (await import('./engine-switch.js')).carryLateRows(task.id, sw.from_session_id, to);
      return;
    }
    // A start the cut run made that never confirmed is stopped through its owner first: one that
    // may still run keeps the switch from running again (two CLIs would share the work).
    const owed = sw.interrupted?.start_owed;
    const live = owed ?? (sw.interrupted ? await endUnconfirmedStarts(task.id, sw, holding) : null);
    if (live && sw.carry_records && !owed) {
      // A move that carries the engine's records waits for the owner's stop of its new session before the old one
      // comes back, for a bounded time (engine-switch-records.ts stopInDoubtStart); then this resume runs again for it.
      log.session.warn('engine switch: a cut start may still run; the move waits for its stop before the old session comes back', { taskId: task.id, switchId: sw.id, why: live });
      // Held as a move in flight meanwhile (holdInDoubtMove): messages wait, no start goes ahead, its transit stays.
      const start = sw.interrupted?.unconfirmed_start;
      const [{ stopInDoubtStart }, { holdInDoubtMove }] = await Promise.all([import('./engine-switch-records.js'), import('./engine-switch.js')]);
      let ended!: Promise<'stopped' | 'owed'>;
      // Not decided yet: the cut mark stays, so nothing starts a second session between this hold's end and the pass it asks for.
      await holdInDoubtMove(task.id, sw, () => (ended = stopInDoubtStart(task.id, sw, start?.session_id ?? holding, start?.since ?? sw.at)));
      void ended?.then(async (how) => {
        // The wait ran out: the pass below puts the old session back and ends the move, never runs it again.
        if (how === 'owed') {
          await updateTaskRaw(task.id, (cur) => (cur.engine_switch?.id === sw.id && cur.engine_switch.interrupted
            ? { engine_switch: { ...cur.engine_switch, interrupted: { ...cur.engine_switch.interrupted, start_owed: live } } } : null), { source: 'engine-switch', emitEvent: true });
        }
        await resumeEngineSwitches();
      }).catch(() => { /* this server stops: the next boot looks again */ });
      return;
    }
    const old = await getSessionByClaudeId(sw.from_session_id).catch(() => null);
    if (old?.archived) await updateSessionRecord(old.claudeSessionId, { archived: false, archive_reason: undefined }).catch(() => {});
    if (old) {
      const { linkSession } = await import('../task-manager.js');
      await linkSession(task.id, old.claudeSessionId).catch(() => {});
      await landHeldRows(old.claudeSessionId, [], sw.id);
    }
    cutMoveDecided(task.id);
    // Messages held for the move stay held while it runs again, and go with it: given back to the old
    // session they would start a turn there, and the move would wait for it. One that does not run gives them back.
    if (live) {
      if (old) await releaseToOldSession(task.id, old.claudeSessionId);
      const error = `A restart cut this ${sw.move ? 'move' : 'switch'} short, and the session it was starting could not be stopped (${live}), so it did not run again. The task stays on its session; stop that session, then ask again.`;
      log.session.warn('engine switch: a cut start may still run; the switch does not run again', { taskId: task.id, switchId: sw.id, why: live });
      await updateTaskRaw(task.id, { engine_switch: { ...sw, state: 'failed', error, held_rows: undefined, resume_session_id: undefined, resume_message: undefined, start_message: undefined, interrupted: undefined } }, { source: 'engine-switch', emitEvent: true });
      await tellSwitchAsker([endOfSwitch(task.id, sw, error)]);
      return;
    }
    // An unconfirmed start is stopped: the next run starts clean of it.
    const interrupted = sw.interrupted ? { ...sw.interrupted, unconfirmed_start: undefined } : undefined;
    await updateTaskRaw(task.id, { engine_switch: { ...sw, state: 'pending', held_rows: undefined, resume_session_id: undefined, resume_message: undefined, start_message: undefined, interrupted } }, { source: 'engine-switch', emitEvent: true });
  }
  // The watch looks at once and keeps the deadlines (counted from `sw.at`, kept on the task).
  watchPendingSwitch(task.id, sw.from_session_id);
}
