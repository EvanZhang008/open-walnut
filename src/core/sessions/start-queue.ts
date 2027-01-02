/**
 * Automatic starts with no named host or folder wait explicitly for capacity (2026-11-11).
 * Task.start_queue keeps the original request until a suitable host admits it. A full replay
 * stays waiting; another failure is recorded on the task and told to its asker. Older entries
 * without wait_for_slot keep their one-shot replay for compatibility.
 *
 * Dropped with nothing told: an entry whose task completed, or whose asking task completed or is gone.
 * A task that got a session some other way since (a person's start, a newer `last_start`, a move to
 * another host): no start is left to make, and the entry's words go into that session, once
 * (queued-start-words.ts). A task on the move keeps its entry until the move ended. A team stop (team-stop.ts) holds its team's entries until team_resume. On the
 * task's page Start now runs an entry as the user's own start and Cancel drops it, saying so on
 * the task (src/web/routes/task-v1.ts). An entry with `held_session` is no start but a resume held
 * for a Mac (mac-resume-hold.ts): each pass offers it to a Mac that is back, and Start now and Cancel
 * end its wait.
 *
 * A server that is stopping takes no further entry and fails none: each stays for the next server.
 * The one already claimed is restart recovery's when the stop cut its start (start-recovery.ts).
 *
 * Primary only: one coalesced pass soon after boot and every 15 seconds. A cloud
 * companion never runs one, and an ephemeral server only touches what was queued after it booted,
 * so neither starts work it copied from the user's real data. `WALNUT_START_QUEUE=0` turns it
 * off, `=1` lets an ephemeral server run every entry.
 */

import { loopFailed, watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import { randomUUID } from 'node:crypto';
import type { StartQueueEntry, Task, TaskPriority } from '../types.js';
import { log } from '../../logging/index.js';
import type { SessionStartParams, SessionStartResult } from './task-start.js';
import type { HostsFullDetail } from './host-admission.js';
import { clause } from '../../utils/format.js';
import { isServerStopping } from '../server-stopping.js';
import { storedProgramCaller } from '../program-owner.js';
import { handOverQueuedWords, recordQueuedFireSent, tellQueuedFireLost } from './queued-start-words.js';

export const START_QUEUE_SOURCE = 'start-queue';
/** The first pass after boot, then one every so often for a team resumed since. */
export const START_QUEUE_FIRST_MS = 30_000;
export const START_QUEUE_INTERVAL_MS = 15_000;

const PRIORITY_RANK: Record<TaskPriority, number> = { immediate: 0, important: 1, none: 2, backlog: 3 };

type Queued = Pick<Task, 'id' | 'priority'> & { start_queue?: StartQueueEntry | null };

/** Main uses the routine launch plumbing, but its automatic start is ordinary work. */
export function isQueuedRoutine(t: Queued): boolean {
  return !!t.start_queue?.routine && t.start_queue.routine.source !== 'org-autostart';
}

/** Accepted routine fires first, then task priority, age and a stable id tie-break. */
export function queueOrder(a: Queued, b: Queued): number {
  const rank = (t: Queued) => PRIORITY_RANK[t.priority ?? 'none'] ?? PRIORITY_RANK.none;
  return Number(!isQueuedRoutine(a)) - Number(!isQueuedRoutine(b))
    || rank(a) - rank(b)
    || (a.start_queue?.at ?? '').localeCompare(b.start_queue?.at ?? '')
    || a.id.localeCompare(b.id);
}

/**
 * The queued tasks in the order the queue takes them (copies), and every task by id (the store's
 * own rows: never edit one). Read off the store's rows, not a copy of all of them: the pass runs
 * every START_QUEUE_INTERVAL_MS, and a copy of every task there was most of the board's copies on
 * the Mac (2026-11-30: about 540k task rows in ten minutes).
 */
async function queuedLine(notBefore?: number): Promise<{ line: Task[]; byId: ReadonlyMap<string, Task> }> {
  const [{ taskStoreSnapshot }, { tasksByIdOf }] = await Promise.all([import('../task-manager.js'), import('../same-ask-tree.js')]);
  const all = await taskStoreSnapshot();
  const line = all.filter((t) => t.start_queue && (notBefore === undefined || Date.parse(t.start_queue.at) >= notBefore))
    .map((t) => ({ ...t })).sort(queueOrder);
  return { line, byId: tasksByIdOf(all) };
}

export async function queuedStartResult(task: Task, detail?: HostsFullDetail): Promise<SessionStartResult> {
  const entry = task.start_queue!;
  const { line } = await queuedLine();
  // A message that waits for room (resume-pace.ts) is shown there too and is no start.
  const position = Math.max(1, line.filter((t) => !t.start_queue?.paced).findIndex((t) => t.id === task.id) + 1);
  return { taskId: task.id, title: task.title, started: false, queued: {
    position, ahead: position - 1, since: entry.at,
    host: entry.host ?? '__local__', reason: entry.reason ?? 'waiting for a free slot',
    running: detail?.running ?? [], ...(detail?.cap !== undefined ? { cap: detail.cap } : {}),
  } };
}

/** The outside program a queued start was asked by (core/program-owner.ts), when it was one. */
function callerProgramOf(entry: StartQueueEntry): { callerProgram?: import('../program-owner.js').ProgramCaller } {
  const program = storedProgramCaller(entry.caller_program);
  return program ? { callerProgram: program } : {};
}

/** Store the original start once. Retries never replace its message or make another waiting task. */
export async function waitForHostSlot(params: SessionStartParams, detail: HostsFullDetail): Promise<SessionStartResult> {
  return queueStart(params, detail.taskId, { host: detail.host, reason: detail.reason, wait: 'slot' }, detail);
}

/**
 * The one way a start goes into the queue: a slot wait (a full host) or a wait for a machine that
 * has what a `@tag` start asks for (capable-host-wait.ts), which keeps the selector as its host
 * and its folder, so the replay picks again among the machines connected then. `placed`: a wait
 * for a Mac that placement chose (capable-host-wait.ts waitForMac) keeps no host, so the replay
 * is placed again.
 */
export async function queueStart(params: SessionStartParams, taskId: string, what: { host: string; reason: string; wait: 'slot' | 'host' | 'pod' | 'companion'; placed?: boolean; macWhy?: string }, detail?: HostsFullDetail): Promise<SessionStartResult> {
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const caller = params.callerSid ? await getSessionByClaudeId(params.callerSid).catch(() => null) : null;
  const unknownCaller = !!params.callerSid && !caller?.taskId;
  // A pod is already on its way for the task: an outside caller's start waits for it, capped like any unproven one.
  if (unknownCaller && what.wait !== 'pod' && what.wait !== 'companion') throw new Error('An automatic slot wait needs its asking task');
  const entry: StartQueueEntry = {
    at: new Date().toISOString(), parent_id: caller?.taskId ?? taskId, caller_sid: caller?.claudeSessionId ?? '',
    ...(params.callerUnproven || unknownCaller ? { caller_unproven: true as const } : {}),
    // The outside program that asked it (core/program-owner.ts): the hash of its key, never the key.
    ...(params.callerProgram ? { caller_program: { label: params.callerProgram.label, host: params.callerProgram.host, key_hash: params.callerProgram.keyHash } } : {}),
    ...(!caller ? { source: params.source } : {}),
    host: what.host, reason: what.reason, ...(what.wait === 'slot' ? { wait_for_slot: true as const } : what.wait === 'pod' ? { wait_for_pod: true as const } : what.wait === 'companion' ? { wait_for_companion: true as const } : { wait_for_host: true as const }),
    ...(what.macWhy ? { mac_why: what.macWhy } : {}),
    params: {
      // A wait for a machine keeps where it asked to run: the selector and its folder as chosen.
      ...(what.wait === 'companion' || (what.wait === 'host' && !what.placed) ? {
        ...(what.wait === 'host' ? { host: what.host } : params.host !== undefined ? { host: params.host } : {}),
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        ...(params.createCwd ? { createCwd: true } : {}), ...(params.cwdChosen ? { cwdChosen: true } : {}),
      } : {}),
      // A pod asked for by name is asked for again by the replay (core/pods/start.ts).
      ...(what.wait === 'pod' && params.host !== undefined ? { host: params.host } : {}),
      ...(params.message !== undefined ? { message: params.message } : {}),
      ...(params.builtMessage !== undefined ? { builtMessage: params.builtMessage } : {}),
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.mode !== undefined ? { mode: params.mode } : {}),
      ...(params.effort !== undefined ? { effort: params.effort } : {}),
      ...(params.engine !== undefined ? { engine: params.engine } : {}),
      ...(params.expectReply !== undefined ? { expectReply: params.expectReply } : {}),
      ...(params.replyTimeoutSecs !== undefined ? { replyTimeoutSecs: params.replyTimeoutSecs } : {}),
      ...(params.handsOn !== undefined ? { handsOn: params.handsOn } : {}),
      ...(params.noWorkspace ? { noWorkspace: true } : {}),
      ...(what.wait === 'companion' && params.workspace ? { workspace: params.workspace } : {}),
    },
  };
  await updateTaskRaw(taskId, (cur) => cur.phase === 'COMPLETE' || cur.last_start?.state === 'starting' ? null
    // It waits already and was asked again another way (fixes_host): its place stays, why it waits is said anew.
    // A line that only shows a message waiting for room (paced) holds no start: this one takes its place.
    : cur.start_queue && !cur.start_queue.paced ? (cur.start_queue.wait_for_slot && what.wait === 'slot' && cur.start_queue.reason !== what.reason ? { start_queue: { ...cur.start_queue, host: what.host, reason: what.reason } } : null)
    : { start_queue: entry }, { emitEvent: true, push: false, source: START_QUEUE_SOURCE });
  const task = await getTask(taskId);
  if (!task.start_queue) throw new Error(`Task ${task.id} changed before its slot wait could be recorded`);
  return queuedStartResult(task, detail);
}

/** True when a team stop is in force on the task or one of its ancestors. Cycle-safe. */
export function heldByTeamStop(task: Pick<Task, 'id' | 'parent_task_id' | 'team_stop'>, byId: ReadonlyMap<string, Pick<Task, 'id' | 'parent_task_id' | 'team_stop'>>): boolean {
  const seen = new Set<string>();
  let cur: Pick<Task, 'id' | 'parent_task_id' | 'team_stop'> | undefined = task;
  while (cur && !seen.has(cur.id)) {
    if (cur.team_stop) return true;
    seen.add(cur.id);
    cur = cur.parent_task_id ? byId.get(cur.parent_task_id) : undefined;
  }
  return false;
}

/** Read the routine switch once per queue pass, not once per waiting task. */
export async function queuedRoutineSwitches(): Promise<ReadonlyMap<string, boolean> | undefined> {
  const { getCronService } = await import('../../web/routes/cron.js');
  const service = getCronService();
  return service ? new Map((await service.list({ includeDisabled: true })).map((job) => [job.id, job.enabled])) : undefined;
}

export function routineQueueEnabled(task: Task, switches: ReadonlyMap<string, boolean> | undefined): boolean {
  const jobId = task.routine_start?.job_id ?? task.start_queue?.routine?.jobId;
  return !task.start_queue?.routine || !jobId || !switches || switches.get(jobId) === true;
}

/** Routine entries that cannot run must not come back through the boot retry. */
function droppedRoutine(task: Task, error: string): Partial<Task> {
  return task.start_queue?.routine && task.routine_start ? { routine_start: {
    ...task.routine_start, state: 'failed', launch: undefined, error,
  } } : {};
}

async function recordDroppedRoutine(taskId: string, record: Task['routine_start']): Promise<void> {
  if (!record?.error) return;
  const { defaultRunStartDeps } = await import('../routines/run-start-deps.js');
  await defaultRunStartDeps().recordFailure(record, taskId, record.error);
}

/** Drop a task's queued start (it started, it completed, it was stopped). Never throws. */
export async function clearStartQueue(taskId: string, why: string, queuedAt?: string): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  let record: Task['routine_start'];
  try {
    const res = await updateTaskRaw(taskId, (cur) => {
      if (!cur.start_queue || (queuedAt && cur.start_queue.at !== queuedAt)) return null;
      const error = `This queued run did not run: ${clause(why)}.`;
      const patch = droppedRoutine(cur, error);
      const launch = cur.start_queue.routine;
      record = patch.routine_start ?? (launch?.jobId ? { job_id: launch.jobId, job_name: launch.sessionTitle ?? launch.taskTitle ?? 'Trigger',
        run_at: cur.start_queue.at, attempt_at: cur.start_queue.at, attempt: 1, state: 'failed', error } : undefined);
      return { start_queue: null, ...patch };
    }, { emitEvent: true, push: false, source: START_QUEUE_SOURCE });
    if (res.changed) {
      log.session.info('queued start cleared', { taskId, why });
      await recordDroppedRoutine(taskId, record);
    }
    return res.changed;
  } catch {
    return false;
  }
}

/** Tries of a hand-over that threw, by entry: past the limit it fails loudly instead of waiting on. */
const handOverTries = new Map<string, number>();
const HAND_OVER_TRIES_MAX = 20;

/**
 * The entry's task has a session it did not start: its words go there and the entry ends, `dropped`.
 * `held` while that cannot be done yet, `failed` (told) when nobody can take them.
 */
async function endOvertaken(task: Task, entry: StartQueueEntry, why: string): Promise<'dropped' | 'held' | 'failed'> {
  const key = `${task.id} ${entry.at}`;
  try {
    // Read again: the caller may hold a minute-old copy, and one the user started or cancelled since says nothing more.
    const { getTask } = await import('../task-manager.js');
    if ((await getTask(task.id)).start_queue?.at !== entry.at) return 'dropped';
    // A routine switched off or removed meanwhile is not wanted any more, its queued words with it.
    const routine = await routineNow(task, entry);
    if (routine !== 'on') {
      await clearStartQueue(task.id, routine === 'removed' ? 'routine removed' : 'its routine was switched off', entry.at);
      return 'dropped';
    }
    const r = await handOverQueuedWords(task.id, entry);
    if (r.how === 'wait') return 'held';
    // Its row may still be on its way here: asked again before it counts as gone.
    if (r.how === 'nobody') throw new Error('its task was started another way meanwhile, and that session is gone');
    handOverTries.delete(key);
    if (r.how === 'nothing') {
      await clearStartQueue(task.id, why, entry.at);
      return 'dropped';
    }
    const { updateTaskRaw } = await import('../task-manager.js');
    await updateTaskRaw(task.id, (cur) => cur.start_queue?.at !== entry.at ? null : {
      start_queue: null,
      ...(cur.start_queue.routine && cur.routine_start ? { routine_start: { ...cur.routine_start, state: 'started' as const, session_id: r.sessionId, launch: undefined, error: undefined } } : {}),
    }, { emitEvent: true, push: false, source: START_QUEUE_SOURCE });
    await recordQueuedFireSent(task, entry, r.sessionId);
    return 'dropped';
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const tries = (handOverTries.get(key) ?? 0) + 1;
    handOverTries.set(key, tries);
    log.session.warn('queued start: its words could not go into the session the task has now', { taskId: task.id, why, tries, error });
    if (tries < HAND_OVER_TRIES_MAX) return 'held';
    handOverTries.delete(key);
    await failLoudly(task, entry, error, { running: true });
    return 'failed';
  }
}

/** The routine a queued run is of, as it stands now. `on` too for a start no routine asked, and before the routines are up. */
async function routineNow(task: Pick<Task, 'routine_start'>, entry: StartQueueEntry): Promise<'on' | 'off' | 'removed'> {
  const jobId = entry.routine && (task.routine_start?.job_id ?? entry.routine.jobId);
  const { getCronService } = await import('../../web/routes/cron.js');
  const service = jobId ? getCronService() : undefined;
  if (!service) return 'on';
  const job = (await service.list({ includeDisabled: true })).find((j) => j.id === jobId);
  return !job ? 'removed' : job.enabled ? 'on' : 'off';
}

/**
 * Another start of the task went through (task-start.ts). The same asker's newer start, or one with
 * the same words, takes the queued one's place; any other's leaves words nobody read, which go in now.
 */
export async function queuedStartOvertaken(taskId: string, by: { callerSid?: string; message?: string }): Promise<void> {
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const entry = task?.start_queue;
  // A message that waits for room (resume-pace.ts) is no queued start: its own wait ends its line.
  if (!task || !entry || entry.paced) return;
  const sameAsker = !entry.routine && !!entry.caller_sid && entry.caller_sid === by.callerSid?.trim();
  const sameWords = !!by.message?.trim() && by.message.trim() === (entry.routine?.message ?? entry.params.message)?.trim();
  if (sameAsker || sameWords) await clearStartQueue(taskId, 'started', entry.at);
  // A stopped team hears nothing new until it goes on: the passes keep the words till then.
  else if (!heldByTeamStop(task, (await queuedLine()).byId)) await endOvertaken(task, entry, 'started');
}

/**
 * The user's Start now on a queued start (the task's page): the start as it was asked, with its
 * asker's reply request, run now as the user's own start, which never waits for a slot. Null
 * when nothing is queued for the task.
 */
export async function startQueuedNow(taskId: string): Promise<SessionStartResult | null> {
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId);
  const entry = task.start_queue;
  if (!entry) return null;
  // A resume held for a Mac goes on here with its session, as the person's own word (mac-resume-hold.ts).
  // One that waits for room on its host goes on now too (resume-pace.ts).
  if (entry.paced) return (await import('./resume-pace-view.js')).personEndsPace(task, entry, true);
  if (entry.held_session) return (await import('./mac-resume-hold.js')).personEndsHold(task, true);
  if (entry.routine) {
    const { defaultRunStartDeps } = await import('../routines/run-start-deps.js');
    const result = await defaultRunStartDeps().launch(entry.routine, { existingTaskId: taskId,
      queuedAt: entry.at, byPerson: true,
      ...(entry.routine_session_id ? { preassignedSessionId: entry.routine_session_id } : {}),
    });
    return { taskId, title: result.task.title, started: true, ...(entry.routine_session_id ? { sessionId: entry.routine_session_id } : {}) };
  }
  const { startSessionForTask } = await import('./task-start.js');
  return await startSessionForTask({ ...entry.params, taskIdPrefix: taskId, callerSid: entry.caller_sid, callerUnproven: entry.caller_unproven === true, ...callerProgramOf(entry), source: entry.source ?? START_QUEUE_SOURCE, byPerson: true, queuedAt: entry.at });
}

/**
 * The user cancelled a queued start: it goes, and the task says so where its asker reads it
 * (task_get `execution`: an error naming the cancel), so the asker does not wait for a start that
 * never comes.
 */
export async function cancelQueuedStartByPerson(taskId: string): Promise<boolean> {
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  // A resume held for a Mac is no start: its wait ends and its session keeps its messages (mac-resume-hold.ts).
  const held = await getTask(taskId).catch(() => null);
  if (held?.start_queue?.paced) { await (await import('./resume-pace-view.js')).personEndsPace(held, held.start_queue, false); return true; }
  if (held?.start_queue?.held_session) return !!(await (await import('./mac-resume-hold.js')).personEndsHold(held, false))?.taskId;
  let record: Task['routine_start'];
  const res = await updateTaskRaw(taskId, (cur) => {
    if (!cur.start_queue) return null;
    const error = 'The user cancelled this queued run; it did not run.';
    const patch = droppedRoutine(cur, error);
    const launch = cur.start_queue.routine;
    record = patch.routine_start ?? (launch?.jobId ? { job_id: launch.jobId, job_name: launch.sessionTitle ?? launch.taskTitle ?? 'Trigger',
      run_at: cur.start_queue.at, attempt_at: cur.start_queue.at, attempt: 1, state: 'failed', error } : undefined);
    return { start_queue: null, ...patch,
      last_start: { id: randomUUID(), at: new Date().toISOString(), state: 'failed' as const, error: 'The user cancelled this queued start; it did not run.' },
    };
  }, { emitEvent: true, push: false, source: START_QUEUE_SOURCE }).catch(() => ({ changed: false }));
  if (res.changed) {
    log.session.info('queued start cancelled by the user', { taskId });
    await recordDroppedRoutine(taskId, record);
  }
  return res.changed;
}

/**
 * A queued start that could not start: the entry goes, the failure is the task's `last_start`
 * (unless its own start recorded one), and its asking session is told now, so it can fix it.
 * `running`: the task works in a session it got another way, and only these words reached nobody;
 * no start failed then, and none is recorded.
 */
async function failLoudly(task: Task, entry: StartQueueEntry, error: string, opts: { running?: boolean } = {}): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(task.id, (cur) => {
    if (cur.start_queue?.at !== entry.at) return null;
    const recorded = opts.running || (!!cur.last_start && cur.last_start.at >= entry.at);
    return {
      start_queue: null,
      ...droppedRoutine(cur, error),
      ...(recorded ? {} : { last_start: { id: randomUUID(), at: new Date().toISOString(), state: 'failed' as const, error } }),
    };
  }, { emitEvent: true, push: false, source: START_QUEUE_SOURCE }).catch(() => null);
  log.session.warn('queued start failed and was dropped', { taskId: task.id, askerId: entry.parent_id, error });
  await tellQueuedFireLost(task, entry, error);
  try {
    const { resolveReplyDestination, isLive } = await import('./reply-routing.js');
    const destination = await resolveReplyDestination(entry.caller_sid).catch(() => null);
    if (!destination || !isLive(destination.session)) return;
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
    const text = buildWalnutMessage({
      kind: 'notification',
      attrs: { from: 'Walnut', 'about-task': task.id, outcome: 'error', note: 'automated Walnut status notice' },
      body: opts.running
        ? `"${task.title}" (${task.id}), which you started and Walnut had queued since ${entry.at}, was started another way meanwhile, and the words of your start did not reach its session: ${error}\nSend them with task_send if it still needs them.`
        : `"${task.title}" (${task.id}), which you started and Walnut had queued since ${entry.at}, did not start: ${error}\n`
        + (entry.wait_for_host
          ? 'Its wait for a machine that has what it asks for ended with this failure. Read task_get for the cause before retrying the same id.'
          : entry.wait_for_slot
          ? 'Its capacity wait ended with this failure. Read task_get for the cause before retrying the same id.'
          : 'This older queued start was tried once and failed. Read task_get for it before retrying the same id.'),
    });
    const { deliverToSession } = await import('./session-send-core.js');
    await deliverToSession(destination.session, { busText: text, enqueueText: text, source: 'walnut-notify', ...(destination.session.taskId ? { taskId: destination.session.taskId } : {}) });
  } catch (err) {
    log.session.warn('queued start failure not told', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
  }
}

export interface DrainResult {
  started: string[];
  /** Over with no start: done, its asker done or gone, or its words went into a session the task got another way. */
  dropped: string[];
  held: string[];
  /** Could not start: dropped, with the failure on the task and its asker told. */
  failed: string[];
}

let draining: Promise<DrainResult> | null = null;

/** One pass at a time; ticks during a slow start share its pass instead of piling up. */
export function drainStartQueue(opts: { notBefore?: number } = {}): Promise<DrainResult> {
  if (draining) return draining;
  const run = drainNow(opts).finally(() => { if (draining === run) draining = null; });
  draining = run;
  return run;
}

/** Starts in ready pods made at the same time (each up to a minute or two while its session comes up). */
const POD_STARTS_AT_ONCE = 8;

async function drainNow(opts: { notBefore?: number }): Promise<DrainResult> {
  const out: DrainResult = { started: [], dropped: [], held: [], failed: [] };
  const { line, byId } = await queuedLine(opts.notBefore);
  if (!line.length) return out;
  const { getSessionsForTask, getSessionByClaudeId } = await import('../session-tracker.js');
  const { startSessionForTask, SessionExistsError, QueuedStartGoneError } = await import('./task-start.js');
  const { isSwitching } = await import('./switch-flight.js');
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  const serve = async (queued: Task): Promise<void> => {
    if (isServerStopping()) { out.held.push(queued.id); return; }
    // Read again: a start earlier in this pass can take a minute, and the user may have started or
    // cancelled this one meanwhile. An entry changed since is another start's, for the next pass.
    const t = await getTask(queued.id).catch(() => null);
    const entry = t?.start_queue;
    if (!t || !entry || entry.at !== queued.start_queue!.at) return;
    if (t.phase === 'COMPLETE') {
      await clearStartQueue(t.id, 'task complete', entry.at);
      out.dropped.push(t.id);
      return;
    }
    // On its way to another host: a start now would be a second session beside the one it brings up.
    if (isSwitching(t.id)) { out.held.push(t.id); return; }
    if (heldByTeamStop(t, byId)) { out.held.push(t.id); return; }
    // A start of it waits for its workspace (its words are kept there alone): one more would overwrite
    // it. This entry's own is over; another's goes first, and its session then gets these words.
    // One whose launch failed is over: it would hold this one for good.
    const preparing = t.workspace?.launch_error ? undefined : t.workspace?.pending_start;
    if (preparing) {
      // Queued by that very start, its host full once the workspace was ready: its own launch is still
      // ending, and this entry is the one that counts (workspaces/manager.ts launchPending).
      if (entry.at > preparing.at) { out.held.push(t.id); return; }
      if (preparing.message.trim() !== (entry.routine?.message ?? entry.params.message)?.trim()) { out.held.push(t.id); return; }
      await clearStartQueue(t.id, 'started, its workspace is being made', entry.at);
      out.dropped.push(t.id);
      return;
    }
    // Started some other way since it was queued (a person's start, a message that resumed it).
    if (t.last_start && t.last_start.at > entry.at && t.last_start.state !== 'failed') {
      out[await endOvertaken(t, entry, 'started since queued')].push(t.id);
      return;
    }
    // The task whose session queued it finished or is gone: nobody waits for this start any more.
    const askerTaskId = (await getSessionByClaudeId(entry.caller_sid).catch(() => null))?.taskId ?? entry.parent_id;
    const asker = byId.get(askerTaskId);
    if (!asker || asker.phase === 'COMPLETE') {
      await clearStartQueue(t.id, asker ? 'caller complete' : 'caller gone', entry.at);
      out.dropped.push(t.id);
      return;
    }
    // A session began since it was queued by a path that writes no last_start (the web's Start,
    // the phone, a quick start, a move): its words go into that one.
    const records = await getSessionsForTask(t.id).catch(() => []);
    if (records.some((r) => (r.startedAt ?? '') > entry.at)) {
      out[await endOvertaken(t, entry, 'session since queued')].push(t.id);
      return;
    }
    if (t.org_role === 'main' || t.org_role === 'lead') {
      const { isOrgEnabled } = await import('../org/org-enabled.js');
      if (!await isOrgEnabled()) { out.held.push(t.id); return; }
    }
    // A message that waits for room on its host (resume-pace.ts): shown here, delivered there.
    if (entry.paced) {
      const { servePaced } = await import('./resume-pace-view.js');
      out[await servePaced(t, entry).catch(() => 'held' as const)].push(t.id);
      return;
    }
    // A resume held for a Mac (mac-resume-hold.ts): no start, its session goes to a Mac that is back.
    if (entry.held_session) {
      const { serveMacHold } = await import('./mac-resume-hold.js');
      const step = await serveMacHold(t, entry).catch(() => 'held' as const);
      out[step === 'moving' ? 'started' : step === 'ended' ? 'failed' : step === 'dropped' ? 'dropped' : 'held'].push(t.id);
      return;
    }
    try {
      if (entry.routine) {
        const routine = await routineNow(t, entry);
        if (routine === 'removed') { await clearStartQueue(t.id, 'routine removed', entry.at); out.dropped.push(t.id); return; }
        if (routine === 'off') { out.held.push(t.id); return; }
        const { defaultRunStartDeps } = await import('../routines/run-start-deps.js');
        await defaultRunStartDeps().launch(entry.routine, {
          existingTaskId: t.id, queuedAt: entry.at,
          ...(entry.routine_session_id ? { preassignedSessionId: entry.routine_session_id } : {}),
        });
        out.started.push(t.id);
        return;
      }
      // Placed again: it goes to the host with room that has its files (start-placement.ts).
      const result = await startSessionForTask({ ...entry.params, taskIdPrefix: t.id, callerSid: entry.caller_sid, callerUnproven: entry.caller_unproven === true, ...callerProgramOf(entry), source: entry.source ?? START_QUEUE_SOURCE, queuedAt: entry.at, answerWithinMs: 110_000 });
      if (result.queued) { out.held.push(t.id); return; }
      out.started.push(t.id);
      log.session.info('queued start started', { taskId: t.id, askerId: entry.parent_id, host: entry.host, queuedAt: entry.at });
    } catch (err) {
      const { HostsFullError, SERVER_STOPPING_REASON } = await import('./host-admission.js');
      if (entry.wait_for_slot && err instanceof HostsFullError) {
        // Asked during a restart that is over: it waits for what its host lacks now.
        if (entry.reason === SERVER_STOPPING_REASON && err.detail.reason !== SERVER_STOPPING_REASON) {
          await updateTaskRaw(t.id, (cur) => cur.start_queue?.at === entry.at ? { start_queue: { ...cur.start_queue, reason: err.detail.reason } } : null,
            { emitEvent: true, push: false, source: START_QUEUE_SOURCE }).catch(() => null);
        }
        out.held.push(t.id);
        return;
      }
      // A wait for a machine that has what it asks for: held while one is out of reach (or full).
      if (entry.wait_for_host && err instanceof HostsFullError) { out.held.push(t.id); return; }
      // Its pod is still opening (core/pods/start.ts); one that failed starts elsewhere instead of throwing.
      if (entry.wait_for_pod && (err as Error | null)?.name === 'PodNotReadyError') { out.held.push(t.id); return; }
      // The cloud companion's machine may have started it (offline-merge/companion-start-wait.ts): its turn is not over,
      // whatever it waited for before.
      if ((err as Error | null)?.name === 'CompanionUnreadError') {
        // The companion's journal named a machine since it was queued, or that one is read: the task says what it waits for now.
        const on = (err as import('../offline-merge/companion-start-wait.js').CompanionUnreadError).on;
        if (entry.wait_for_companion && (entry.host !== on.host || entry.reason !== on.reason)) {
          await updateTaskRaw(t.id, (cur) => cur.start_queue?.at === entry.at ? { start_queue: { ...cur.start_queue, ...on } } : null,
            { emitEvent: true, push: false, source: START_QUEUE_SOURCE }).catch(() => null);
        }
        out.held.push(t.id);
        return;
      }
      if (entry.wait_for_companion && err instanceof HostsFullError) { out.held.push(t.id); return; }
      if (entry.wait_for_pod && err instanceof HostsFullError) { out.held.push(t.id); return; }
      const hostWait = entry.wait_for_host ? await import('./capable-host-wait.js') : null;
      if (hostWait && await hostWait.stillWaitingForHost(entry, err, t.id)) { out.held.push(t.id); return; }
      // The user cancelled it while it was placed: nothing started, the cancel is on the task.
      if (err instanceof QueuedStartGoneError) { out.dropped.push(t.id); return; }
      if (err instanceof SessionExistsError) {
        const { isTaskStarting } = await import('./task-start.js');
        if (isTaskStarting(t.id)) { out.held.push(t.id); return; }
        out[await endOvertaken(t, entry, 'already started')].push(t.id);
        return;
      }
      // Cut short by this server's stop before it was claimed: nothing about the start failed.
      if (isServerStopping() && (await getTask(t.id).catch(() => null))?.start_queue?.at === entry.at) { out.held.push(t.id); return; }
      const error = err instanceof Error ? err.message : String(err);
      await failLoudly(t, entry, hostWait ? hostWait.endWords(entry, err, error) : error);
      out.failed.push(t.id);
    }
  };
  // A start that waits for its own pod takes nobody's place, and pods opened together are ready together.
  const pods = line.filter((t) => t.start_queue?.wait_for_pod);
  await Promise.all([
    (async () => { for (const t of line) if (!t.start_queue?.wait_for_pod) await serve(t); })(),
    ...Array.from({ length: POD_STARTS_AT_ONCE }, async () => { for (let t = pods.shift(); t; t = pods.shift()) await serve(t); }),
  ]);
  return out;
}

// ── The passes (primary only) ──

let first: ReturnType<typeof setTimeout> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let beat: WatchLoop | null = null;
let notBefore: number | undefined;
let live = false;

function drainLogged(): Promise<void> {
  return drainStartQueue(notBefore !== undefined ? { notBefore } : {})
    .then((r) => {
      if (r.started.length || r.failed.length) log.session.info('start queue: old queued starts run', { started: r.started, failed: r.failed, held: r.held });
    })
    .catch((err) => {
      loopFailed('start-queue', err);
      log.session.warn('start queue: pass failed', { error: err instanceof Error ? err.message : String(err) });
    });
}

/** Something a queued start waits for is there: a pass now, not at the next tick. */
export function pokeStarts(): void { if (live) void drainLogged(); }

/** On the primary, after boot. */
export async function startStartQueue(opts: { ephemeral?: boolean; cloud?: boolean } = {}): Promise<{ stop(): void }> {
  const flag = process.env.WALNUT_START_QUEUE;
  if (live || opts.cloud || flag === '0') return { stop: () => {} };
  live = true;
  notBefore = opts.ephemeral && flag !== '1' ? Date.now() : undefined;
  first = setTimeout(() => { first = null; void drainLogged(); }, START_QUEUE_FIRST_MS);
  first.unref?.();
  beat = watchLoop('start-queue', START_QUEUE_INTERVAL_MS);
  timer = setInterval(() => beat?.tick(drainLogged), START_QUEUE_INTERVAL_MS);
  timer.unref?.();
  return { stop: stopStartQueue };
}

/** Wait, at most `ms`, for the start a pass has in hand to settle (a stopping server's pass takes no other). */
export async function queuedStartInHandSettled(ms: number): Promise<void> {
  if (!draining) return;
  let cap: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([draining.catch(() => undefined), new Promise<void>((resolve) => { cap = setTimeout(resolve, ms); })]);
  clearTimeout(cap);
}

export function stopStartQueue(): void {
  if (!live) return;
  live = false;
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  beat?.stop();
  first = null;
  timer = null;
}
