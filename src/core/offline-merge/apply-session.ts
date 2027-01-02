/**
 * The journal v2 kind `session` on the Mac (docs/plan/walnut-replica-servers-impl.md
 * section 8, WP12): a new Ask Walnut session a host started while this Mac was away.
 * offline-handover.ts drains it after the ask's `task-create` (the same journal, in
 * order) and then has the connection look at the session as a reconnect does, so the
 * live CLI is attached (the rescue).
 *
 * Adoption here:
 *   - the session record, with host = the drained host's alias, its cwd, mode, model and
 *     effort, and the persona this Mac renders for that agent WITHOUT a walnut MCP mount:
 *     like every session this Mac runs on a remote host, its walnut tools are the `walnut`
 *     CLI there, which the host's daemon points at its gateway socket (a mount of this
 *     Mac's execPath does not exist there, and one of the host's app would talk to that
 *     host's 127.0.0.1:3456);
 *   - the task stamped as an ask of that agent (walnut_agent, and agent_id through
 *     updateTaskRaw: updateTask does not take it), so it lists under `Ask <agent>`, and
 *     linked to the session as this Mac's own start links it (the exec or plan slot, then
 *     session_id), so the Ask panel finds it after a reload and on every device;
 *   - title and organize scheduled here, never on the host (it holds no credentials).
 *
 * A run's task may have come through another journal: the companion that led records a task, and
 * another machine runs its session (made-while-away.ts). The two drains have no order, so a `run: 'task'`
 * record whose task is not here yet waits apart for it (WaitsApart notYet), what its session did there
 * waiting with it (offline-handover.ts), instead of being refused and its process ended. It is refused at
 * once when its task's create was decided here and left no task. The wait ends without its task only when
 * the companion was read to its end after the record came (companion-read.ts), or, with no companion set
 * up, when it runs out: it is then given up into the letter and its process ended as a refused run's is. A record of a kind of run this server does not
 * know is refused, its process left alone: the letter names the session.
 *
 * Idempotent: an existing record for the sid is a no-op. A task the Mac never got (its
 * create was refused) refuses the session too, into the letter.
 *
 * What a host may claim: only a task its OWN journal created (the task's created_by_op is
 * an op this Mac drained from that host), or, for a run, one the companion made (whoseRunTask), so a compromised host can never attach a session
 * to one of this Mac's tasks or stamp it as an ask; and only a mode this Mac's template for
 * that host allows (bypass only with the host's ask_bypass), else the record takes the
 * plain default (a resume from this Mac never runs in a mode the user did not allow). A keyed task
 * (idempotency_key) counts as that journal's when the journal asked for the same key and payload, whoever's
 * row it is: one key is one task. A second session of it is refused and left running, never ended.
 *
 * A record with `routine` is a claude-code routine's run the host started itself while
 * this Mac was away (clock-host-start-v1, clock-host-start-core.ts), on a task its own
 * journal created just before. It is adopted as this Mac files a routine's run
 * (quickStartSession): no agent stamp and no persona, the routine's title already on the
 * task, the task's folder set, the session context this Mac appends, and no title or
 * organize pass (a routine names both). Its mode is checked against the routine modes
 * (spawn-template.ts hostRoutineModes), never the ask rule. The run itself (its History
 * row) is recorded from the fire, which the host marked as started (trigger-events.ts).
 *
 * A record with `run: 'task'` is a plain session of a task made on that host while this Mac
 * was away (a plugin job's task_create, started from its project's session defaults and the
 * routine template: host-start-core.ts planTask). It is adopted the same way as a
 * routine's run (adoptRun), without the routine: never an ask, the task's folder set, the
 * session context this Mac appends, and the phase its start gives a TODO task online (In
 * Progress; the host's own record then hands a turn that already ended back:
 * adopted-state.ts). Any other `run` is refused, never taken for an ask.
 *
 * A session record no rule takes is a RefusedWrite, the stores' own refusals included (one
 * session per task, a session of one task): never an error the drain retries, which would hold
 * the host's later records. An error that may pass (a busy database, a config read) stays a
 * retry. A `run: 'task'` record refused, or given up after its retries, has its CLI ended through
 * the daemon that owns it (endRefusedRun, called by offline-handover.ts once the letter says so),
 * since nothing here will ever look at it. An ask's stamp is written only once its record is.
 */

import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js';
import { isInboxProject } from '../inbox-project.js';
import { thisMachine } from '../own-machine.js';
import { log } from '../../logging/index.js';
import { RefusedWrite, WaitsApart } from './patch-check.js';
import { resolveTaskId, withOp } from './apply-fields.js';
import { givenStartTaken, givenToHost } from './given-starts.js';
import { createDecided, madeBy, runTaskId, whoseRunTask } from './made-while-away.js';
import type { V2Context, V2Record } from './apply-v2.js';
import { SESSION_MODEL_CLI_MAP, VALID_SESSION_EFFORT_IDS, VALID_SESSION_MODE_IDS, type SessionEffort, type SessionMode } from '../types.js';
import { folderRecord } from '../sessions/folder-record.js';
import { isCreatedByKey } from '../task-create-key.js';
import { startIsTheHosts, yieldOwnStart } from './own-start-cut.js';

const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Sessions adopted by the drain now running, by host: offline-handover.ts settles (adopted-state.ts) and rescues them after the batch. */
export const adoptedSessions = new Map<string, Set<string>>();

export async function applySession(ctx: V2Context, record: V2Record): Promise<void> {
  try {
    await applySessionRecord(ctx, record);
  } catch (err) {
    throw refusalOf(err) ?? err;
  }
}

/** The stores' own refusals of a session record (see the header), as a RefusedWrite; null for any other error. */
const STORE_REFUSALS = new Set(['TaskSessionTakenError', 'SessionOwnedByOtherTaskError']);
function refusalOf(err: unknown): RefusedWrite | null {
  if (err instanceof RefusedWrite) return err;
  return err instanceof Error && STORE_REFUSALS.has(err.name) ? new RefusedWrite(err.message) : null;
}

/** A task by its exact id, null only when there is none: any other error (a busy database) is thrown, a retry. */
async function taskOrNull(id: string): Promise<import('../types.js').Task | null> {
  if (!id) return null;
  const [{ getTask }, { missingIdMessage }] = await Promise.all([import('../task-manager.js'), import('../../lib/id-ref.js')]);
  return getTask(id).catch((err: unknown) => {
    if (err instanceof Error && err.message === missingIdMessage(id)) return null;
    throw err;
  });
}

async function applySessionRecord(ctx: V2Context, record: V2Record): Promise<void> {
  const sid = typeof record.sid === 'string' ? record.sid : '';
  if (!SID_RE.test(sid)) throw new RefusedWrite('a session record without a session id');
  const { getSessionByClaudeId, createSessionRecord } = await import('../session-tracker.js');
  const existing = await getSessionByClaudeId(sid);
  if (existing) {
    // An earlier drain made the record (its ack was lost, or it stopped before the link or the
    // rescue): the task gets the link and an ask its stamp now if it lacks them, never a second
    // record, and the connection looks at the CLI as after the first drain.
    const linkedTo = existing.taskId ? await taskOrNull(existing.taskId) : null;
    if (linkedTo) {
      const ours = existing.host === ctx.hostKey;
      if (ours && isAsk(record)) await stampAsk(linkedTo, record);
      if (!(linkedTo.session_ids ?? []).includes(sid)) await linkAdopted(linkedTo.id, sid, existing.mode === 'plan' ? 'plan' : 'exec');
      if (ours) rescueAfterBatch(ctx.hostKey, sid);
    }
    ctx.result.skipped++;
    return;
  }
  // Before anything waits for its task: what this server can never take is not waited for.
  if (record.routine === undefined && record.run !== undefined && record.run !== 'task') {
    throw new RefusedWrite(`session ${sid} on ${ctx.hostKey} is of a kind of run ${thisMachine()} does not know (${String(record.run)}); it was not taken over and is left running there`);
  }
  const run = taskRunSession(record) !== null;
  const ownTask = isOwnTaskRun(record, ctx.hostKey);
  const given = ownTask && record.given === true;
  const minted = String(record.taskId ?? '');
  const taskId = run ? runTaskId(ctx.hostKey, minted, ctx.remap) : resolveTaskId(ctx.hostKey, minted, ctx.remap);
  // Given by the companion, whose word of it may come after this record: waited for, and never ended (isOwnTaskRun).
  if (given && !givenToHost(taskId, ctx.hostKey)) throw new WaitsApart(`no word of the cloud companion that it gave the start of task ${taskId} to ${ctx.hostKey} has reached ${thisMachine()}`, { notYet: true });
  const task = await taskOrNull(taskId);
  if (!task || task.id !== taskId) {
    if (run && !ownTask && taskId && !createDecided(record.opId)) throw new WaitsApart(`the task of session ${sid} (${taskId}) has not reached ${thisMachine()}`, { notYet: true });
    throw new RefusedWrite(`the task of that ask (${taskId}) is not on ${thisMachine()}`);
  }
  const whose = ownTask ? 'run' : run ? whoseRunTask(ctx.hostKey, task) : madeBy(ctx.hostKey, task) ? 'run' : 'other';
  if (whose === 'unknown') {
    throw new RefusedWrite(`session ${sid} on ${ctx.hostKey} works for a task whose origin ${thisMachine()} no longer knows (${taskId}); it was not taken over and is left running there`, { leavesRunning: true });
  }
  if (whose === 'other') {
    throw new RefusedWrite(`the task of that ask (${taskId}) was not created by ${ctx.hostKey} while ${thisMachine()} was away`);
  }
  // A run the host started from the routine template: a routine's, or a plugin job's new task's.
  if (record.routine !== undefined) return await adoptRun(ctx, record, sid, task, routineOf(record));
  if (run) {
    await adoptRun(ctx, record, sid, task, null).catch((err: unknown) => {
      if (!ownTask || !(err instanceof Error) || err.name !== 'TaskSessionTakenError') throw err;
      return adoptBeside(ctx, record, sid, task);
    });
    if (given) givenStartTaken(taskId, ctx.hostKey);
    return;
  }
  const agentId = agentOf(record);
  const cwd = typeof record.cwd === 'string' && record.cwd.startsWith('/') ? record.cwd : undefined;
  const mode = await allowedMode(ctx.hostKey, record.mode, sid);
  const effort = typeof record.effort === 'string' && VALID_SESSION_EFFORT_IDS.has(record.effort) ? record.effort as SessionEffort : undefined;
  const model = typeof record.model === 'string' && record.model ? (SESSION_MODEL_CLI_MAP[record.model] ?? record.model) : undefined;
  // The persona this Mac renders for that agent, without this Mac's walnut mount (see above).
  let profile: import('../types.js').SessionProfile | undefined;
  try {
    const [{ buildLaneProfile }, { getConfig }] = await Promise.all([
      import('../sessions/personal-ai-lane.js'), import('../config-manager.js'),
    ]);
    // Its session context (below) carries USER.md.
    const built = (await buildLaneProfile(await getConfig(), agentId, { userInSessionContext: true })).profile;
    const { mcpServers: _mac, ...rest } = built;
    profile = rest;
  } catch (err) {
    log.session.warn('offline handover: no persona for an adopted ask; a cold resume runs without it', { host: ctx.hostKey, sessionId: sid, taskId, error: err instanceof Error ? err.message : String(err) });
  }
  let appendPrompt = '';
  try {
    const { buildSessionContext } = await import('../sessions/session-context.js');
    appendPrompt = (await buildSessionContext(taskId, cwd, ctx.hostKey)).systemPrompt;
  } catch { /* the context is additive: a resume without it still answers */ }
  const title = typeof record.title === 'string' ? record.title.slice(0, 500) : '';
  await adoptOutsideRecord({ claudeSessionId: sid, taskId, profile }, () => createSessionRecord(sid, taskId, task.project ?? '', cwd, {
    host: ctx.hostKey,
    ...(title ? { title } : {}),
    ...(mode ? { mode } : {}),
    ...(model ? { cliModel: model } : {}),
    ...(effort ? { effort } : {}),
    ...(profile ? { profile } : {}),
    appliedAppendSystemPrompt: appendPrompt,
    // Until the host's record is applied, after the batch (adopted-state.ts); the rescue then attaches to a CLI at work.
    initialProcessStatus: 'stopped',
  }));
  // The person's first words went in with the start (their device asked for it), as withStartLine records them online.
  if (record.actor?.kind === 'device' && typeof record.firstMessage === 'string' && record.firstMessage.trim()) {
    const { recordStartLine } = await import('../sessions/delivery-ledger.js');
    const { PERSON_DELIVERY_SOURCE } = await import('../sessions/person-delivery.js');
    const startedAt = typeof record.startedAt === 'number' && record.startedAt > 0 ? record.startedAt + ctx.offset : ctx.at;
    await recordStartLine({ sessionId: sid, taskId, source: PERSON_DELIVERY_SOURCE, from: 'person', at: new Date(startedAt).toISOString() });
  }
  // The ask's stamp and the task's session, as this Mac's own start links it (claude-code-session.ts
  // after init), only now the record is made (a refused record leaves the task as it was). A
  // write that fails throws, and the retry takes the branch above.
  rescueAfterBatch(ctx.hostKey, sid);
  await stampAsk(task, record);
  await linkAdopted(taskId, sid, mode === 'plan' ? 'plan' : 'exec');
  ctx.result.replayed++;
  log.session.info('offline handover: adopted an ask the host started while this Mac was away', { host: ctx.hostKey, sessionId: sid, taskId, agentId, mode, model });
  scheduleFollowups(sid, taskId, cwd ?? '', typeof record.firstMessage === 'string' ? record.firstMessage : '', task.title ?? '', task.project ?? '');
}

const isAsk = (record: V2Record) => record.routine === undefined && record.run === undefined;
const agentOf = (record: V2Record) => (typeof record.agentId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(record.agentId) ? record.agentId : 'general');

/** The task stamped as an ask of the record's agent (see the header), unless it is already. */
async function stampAsk(task: import('../types.js').Task, record: V2Record): Promise<void> {
  const agentId = agentOf(record);
  if (task.walnut_agent && (agentId === 'general' || task.agent_id === agentId)) return;
  const { updateTaskRaw } = await import('../task-manager.js');
  // agent_id is create-time data for updateTask; the raw write takes it (lane-ask-link.ts stampAsAsk).
  await updateTaskRaw(task.id, { walnut_agent: true, ...(agentId !== 'general' ? { agent_id: agentId } : {}) }, { source: 'offline-handover' });
}

type RunRecord = { kind?: unknown; run?: unknown; routine?: unknown; sid?: unknown; primaryTask?: unknown; given?: unknown };
/**
 * A run of one of this Mac's own tasks, started while it was away because this Mac said it takes that: by the
 * companion's machine (`task-start-primary`), or by a machine that says the companion gave it the start (`given`).
 * It is never ended here, whatever becomes of its record.
 */
const isOwnTaskRun = (record: RunRecord, hostKey: string): boolean => record.primaryTask === true && (hostKey === CLOUD_BOX_HOST_ALIAS || record.given === true) && taskRunSession(record) !== null;

/** The session of a `run: 'task'` record a host started alone (its id), or null for any other record. */
export function taskRunSession(record: RunRecord): string | null {
  if (record.kind !== 'session' || record.run !== 'task' || record.routine !== undefined) return null;
  return typeof record.sid === 'string' && SID_RE.test(record.sid) ? record.sid : null;
}

/**
 * The letter's words for a refused or given-up run whose CLI is ended (endRefusedRun), or '': that it is
 * asked to end, what stays true when its host does not answer, and how to get back to what it did.
 */
export function refusedRunWords(record: RunRecord & { cwd?: unknown }, hostKey: string): string {
  const sid = taskRunSession(record);
  if (!sid) return '';
  const cwd = typeof record.cwd === 'string' && record.cwd ? ` in ${record.cwd}` : '';
  if (isOwnTaskRun(record, hostKey)) return `; its session ${sid} on ${hostKey} is left running. To go on from it, run "claude --resume ${sid}"${cwd} on ${hostKey}`;
  return `; its session ${sid} on ${hostKey} is being ended (it goes on there if ${hostKey} cannot be reached). Its conversation and its files stay there: to go on from it, run "claude --resume ${sid}"${cwd} on ${hostKey}`;
}

/** Between two asks to end a run whose host gave no answer. */
let endAgainMs: readonly number[] = [5_000, 60_000, 5 * 60_000];
/** Tests only: shorter waits (null: the real ones). */
export function _setEndAgainForTesting(ms: readonly number[] | null): void { endAgainMs = ms ?? [5_000, 60_000, 5 * 60_000]; }

/**
 * A refused or given-up run's CLI, ended through the daemon that owns it (owner-stop.ts: the
 * server never signals a pid). Not awaited: the drain goes on whatever the daemon answers. A host that
 * gave no answer (its link went down as the drain ended) is asked again a few times.
 */
export function endRefusedRun(record: RunRecord, hostKey: string, asked = 0): void {
  // A start of a task this Mac made itself: it did what this Mac said it may, so it is never ended for it.
  if (isOwnTaskRun(record, hostKey)) return;
  const sid = taskRunSession(record);
  if (!sid) return;
  void (async () => {
    const { stopThroughOwner } = await import('../sessions/owner-stop.js');
    const outcome = await stopThroughOwner({ claudeSessionId: sid, host: hostKey }, 'maintenance', `its start while ${thisMachine()} was away was not adopted`);
    const again = outcome === 'unreachable' || outcome === 'unknown' ? endAgainMs[asked] : undefined;
    if (again !== undefined) setTimeout(() => endRefusedRun(record, hostKey, asked + 1), again).unref?.();
    const line = { host: hostKey, sessionId: sid, outcome, asks: asked + 1, ...(again !== undefined ? { againInMs: again } : {}) };
    if (outcome === 'stopped' || again !== undefined) log.session.info('offline handover: a session this Mac did not adopt was asked to end', line);
    else log.session.warn('offline handover: a session that was not adopted goes on on its host; it did not end when asked', line);
  })().catch((err: unknown) => log.session.warn('offline handover: a session this Mac did not adopt could not be asked to end', { host: hostKey, sessionId: sid, error: err instanceof Error ? err.message : String(err) }));
}

/** The routine a routine run's record names (see the header); refused without one. */
function routineOf(record: V2Record): { id: string; slotMs: number } {
  const r = record.routine as { id?: unknown; slotMs?: unknown } | null;
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || typeof r.slotMs !== 'number') throw new RefusedWrite('a session record of a routine run without its routine');
  return { id: r.id, slotMs: r.slotMs };
}

/**
 * A run the host started from the routine template (see the header): a routine's (`routine`
 * set) or a plugin job's new task's (`run: 'task'`). Its session record and the task's link.
 */
async function adoptRun(
  ctx: V2Context, record: V2Record, sid: string, task: import('../types.js').Task, routine: { id: string; slotMs: number } | null,
): Promise<void> {
  const { createSessionRecord } = await import('../session-tracker.js');
  const { updateTaskRaw } = await import('../task-manager.js');
  const taskId = task.id;
  // A start of this Mac's own that its absence cut before it came up gives way to this one.
  if (!routine) await yieldOwnStart(task, sid);
  const cwd = typeof record.cwd === 'string' && record.cwd.startsWith('/') ? record.cwd : undefined;
  const mode = await allowedRoutineMode(ctx.hostKey, record.mode, sid);
  const effort = typeof record.effort === 'string' && VALID_SESSION_EFFORT_IDS.has(record.effort) ? record.effort as SessionEffort : undefined;
  const model = typeof record.model === 'string' && record.model ? (SESSION_MODEL_CLI_MAP[record.model] ?? record.model) : undefined;
  // The run's folder on its task, as quickStartSession files it (a queued create cannot carry it).
  if (cwd && !task.cwd) await updateTaskRaw(taskId, { ...folderRecord(cwd, ctx.hostKey) }, { source: 'offline-handover' });
  let appendPrompt = '';
  try {
    const { buildSessionContext } = await import('../sessions/session-context.js');
    appendPrompt = (await buildSessionContext(taskId, cwd, ctx.hostKey)).systemPrompt;
  } catch { /* the context is additive: a resume without it still answers */ }
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.slice(0, 500) : task.title ?? '';
  // A task's start sent its first message (`run: 'task'`): the phase that input gives online, written
  // BEFORE the session record, so the host's record of it (adopted-state.ts) hands a turn that
  // already ended back exactly as online (session-snapshot-apply.ts: a phase set after the record's
  // status would read as a person's later choice and be kept).
  // A drain cut between that phase and the record (a crash) left the phase written: this drain's
  // retry takes it as its own (ownStartPhase), so a refusal now still takes it back.
  const started = routine ? null : await startPhase(taskId, sid, ctx.at, ctx.hostKey) ?? await ownStartPhase(taskId, sid, ctx.hostKey);
  try {
    await adoptOutsideRecord({ claudeSessionId: sid, taskId }, () => createSessionRecord(sid, taskId, task.project ?? '', cwd, {
      host: ctx.hostKey,
      ...(title ? { title } : {}),
      ...(mode ? { mode } : {}),
      ...(model ? { cliModel: model } : {}),
      ...(effort ? { effort } : {}),
      appliedAppendSystemPrompt: appendPrompt,
      initialProcessStatus: 'stopped',
    }));
  } catch (err) {
    // No session was adopted: the task reads as it did (a retry writes the phase again).
    if (started) await undoStartPhase(taskId, started);
    // One key, one task, and each side had started it before it heard of the other: both sessions may have
    // worked, so neither is ended; the letter names this one, for whoever goes on from it.
    if (isCreatedByKey(task.created_by_op) && err instanceof Error && err.name === 'TaskSessionTakenError') {
      throw new RefusedWrite(`task ${taskId} was started on ${thisMachine()} and, while that did not answer, on ${ctx.hostKey} too. The task keeps the session it had${task.session_id ? ` (${task.session_id})` : ''}; session ${sid} on ${ctx.hostKey} was not taken over and is left running there. To read or go on from it, run "claude --resume ${sid}"${cwd ? ` in ${cwd}` : ''} on ${ctx.hostKey}`, { leavesRunning: true });
    }
    throw err;
  }
  rescueAfterBatch(ctx.hostKey, sid);
  await linkAdopted(taskId, sid, mode === 'plan' ? 'plan' : 'exec');
  await noteStandInEngine(taskId, record, ctx);
  if (!routine) await startIsTheHosts(taskId, sid, ctx.hostKey, Number.isFinite(ctx.at) ? ctx.at : Date.now());
  ctx.result.replayed++;
  if (routine) log.session.info('offline handover: adopted a routine run the host started while this Mac was away', { host: ctx.hostKey, sessionId: sid, taskId, jobId: routine.id, slotMs: routine.slotMs, mode, model });
  else log.session.info('offline handover: adopted the session of a task a plugin job created while this Mac was away', { host: ctx.hostKey, sessionId: sid, taskId, mode, model });
}

/** The host ran Claude Code in place of the default engine (start-core.ts): the task says so, as one on the fallback engine does. */
async function noteStandInEngine(taskId: string, record: V2Record, ctx: V2Context): Promise<void> {
  const { isKnownEngine } = await import('../agents/engine-registry.js');
  const from = record.insteadOf;
  if (!isKnownEngine(from)) return;
  const at = new Date(Number.isFinite(ctx.at) ? ctx.at : Date.now()).toISOString();
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, { engine_fallback: { from, to: 'claude', why: 'mac_away', host: ctx.hostKey, at } }, { source: 'offline-handover' })
    .catch((err: unknown) => log.session.warn('offline handover: a task could not say which engine ran it in place of its default', { taskId, from, error: err instanceof Error ? err.message : String(err) }));
}

/**
 * This Mac started its own task too, so the task has its session. The companion's machine, or the one it gave the start to, did work in
 * the other one, and a task holds one session: that session stays, on a task of its own beside this one
 * (under the same parent, as private as this one: kept-with.ts), and the letter asks the person which to
 * keep. Neither is ended.
 */
async function adoptBeside(ctx: V2Context, record: V2Record, sid: string, task: import('../types.js').Task): Promise<void> {
  const [{ addTaskIdempotently }, { bus, EventNames }, { bornOf }] = await Promise.all([import('../task-create-idempotency.js'), import('../event-bus.js'), import('./kept-with.js')]);
  const where = ctx.hostKey === CLOUD_BOX_HOST_ALIAS ? 'the cloud companion\'s machine' : ctx.hostKey;
  const { task: beside, reused } = await addTaskIdempotently({
    title: `${task.title} (second session)`, project: task.project, ...await bornOf(task),
    description: `This session was started on ${where} while ${thisMachine()} was away, for the task "${task.title}" (${task.id}), which was started on ${thisMachine()} too.`,
    // The session alone says which create this is: the first task's words may change before a retry.
  }, `second-session:${sid}`, { sid });
  if (!reused) {
    bus.emit(EventNames.TASK_CREATED, { task: beside }, ['web-ui'], { source: 'offline-handover' });
    // Before the adoption: once the session's record is here, a drain cut after it says no more of this one.
    ctx.conflicts.addDurable([{ kind: 'second-session', seq: record.seq, ...(record.opId ? { opId: record.opId } : {}), recordKind: 'session', taskId: task.id, replica: beside.id, ...(record.given === true ? { field: ctx.hostKey } : {}) }]);
  }
  await adoptRun(ctx, record, sid, beside, null);
  log.session.warn('offline handover: a task was started here and on another machine; both sessions are kept', { host: ctx.hostKey, taskId: task.id, secondTaskId: beside.id, sessionId: sid });
}

/**
 * The phase a task's start gives it online, for a task still TODO: the start's message is the
 * session's input. Its field time is the start's own (`startedAt`, this server's clock), not the
 * drain's, so a phase the host wrote after the start (drained next, judged newer by time:
 * task-fields.ts) still wins over it. The task keeps a mark of that write (startPhaseMark, in
 * applied_ops), so a retry of this drain knows the phase as its own (ownStartPhase). Returns when
 * it was written (`phase_changed_at`), or null when nothing moved.
 */
async function startPhase(taskId: string, sid: string, startedAt: number, hostKey: string): Promise<string | null> {
  const { applySessionPhase } = await import('../phase.js');
  const moved = await applySessionPhase(taskId, 'session:input', 'offline-handover', {
    sessionId: sid, shouldApply: (current) => current.phase === 'TODO',
  });
  if (!moved.changed) return null;
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  const written = (await getTask(taskId)).phase_changed_at ?? null;
  if (!written) return null;
  const at = Number.isFinite(startedAt) ? new Date(startedAt).toISOString() : '';
  await updateTaskRaw(taskId, (t) => ({
    ...(at && (t.field_at?.phase ?? '') > at ? { field_at: { ...(t.field_at ?? {}), phase: at } } : {}),
    applied_ops: withOp(t, startPhaseMark(hostKey, sid, written)),
  }), {
    source: 'offline-handover',
    shouldUpdate: (t) => t.phase === 'IN_PROGRESS' && t.phase_changed_at === written,
  }).catch((err: unknown) => log.session.warn('offline handover: a start\'s phase kept the drain\'s time', { taskId, error: err instanceof Error ? err.message : String(err) }));
  return written;
}

/** The mark of the phase a host's start wrote on its task: the host, the session, and when. */
export function startPhaseMark(hostKey: string, sid: string, writtenAt: string): string {
  return `start-phase|${hostKey}|${sid}|${writtenAt}`;
}

/**
 * The phase an earlier drain of this same start wrote (startPhase) and then did not live to give
 * a session (the record is drained again): the task In Progress, this session not linked to it,
 * and its phase still the very one that drain marked. A phase anyone else set (a person's In
 * Progress a moment before the start) carries no such mark, so a refusal never takes it back.
 * Returns its `phase_changed_at`, or null.
 */
async function ownStartPhase(taskId: string, sid: string, hostKey: string): Promise<string | null> {
  const { getTask } = await import('../task-manager.js');
  const t = await getTask(taskId).catch(() => null);
  if (!t || t.phase !== 'IN_PROGRESS' || (t.session_ids ?? []).includes(sid) || !t.phase_changed_at) return null;
  return (t.applied_ops ?? []).includes(startPhaseMark(hostKey, sid, t.phase_changed_at)) ? t.phase_changed_at : null;
}

/**
 * The start's phase taken back, only while nothing moved it since: through the phase API, so it
 * is pushed and told as the forward write was (the task's status, its parent's notice).
 */
async function undoStartPhase(taskId: string, writtenAt: string): Promise<void> {
  const { applySessionPhase } = await import('../phase.js');
  await applySessionPhase(taskId, 'reconciler', 'offline-handover', {
    newPhase: 'TODO', shouldApply: (current) => current.phase === 'IN_PROGRESS' && current.phase_changed_at === writtenAt,
  }).catch((err: unknown) => log.session.warn('offline handover: a refused run\'s start phase was not taken back', { taskId, error: err instanceof Error ? err.message : String(err) }));
}

/**
 * A host's adopted session is outside history (router/history-write.ts): never into an area task
 * or with an area profile. Checked first, and the store's own check maps the same way.
 */
async function adoptOutsideRecord(
  record: { claudeSessionId: string; taskId: string; profile?: import('../types.js').SessionProfile },
  create: () => Promise<unknown>,
): Promise<void> {
  const { assertOutsideHistoryImport, isHistoryRefusal, taskDbHandle } = await import('../router/history-write.js');
  try {
    assertOutsideHistoryImport(record, taskDbHandle());
    await create();
  } catch (err) {
    if (isHistoryRefusal(err)) throw new RefusedWrite((err as Error).message);
    throw err;
  }
}

/** A run's mode when this Mac lets a routine-template run start in it on a host; else the plain default. */
async function allowedRoutineMode(hostKey: string, raw: unknown, sid: string): Promise<SessionMode | undefined> {
  if (typeof raw !== 'string' || !VALID_SESSION_MODE_IDS.has(raw)) return undefined;
  const { hostRoutineModes } = await import('../../providers/spawn-template.js');
  if (Object.prototype.hasOwnProperty.call(hostRoutineModes().modes, raw)) return raw as SessionMode;
  log.session.warn('offline handover: an adopted run names a mode the routine template may not start in; it keeps the default', { host: hostKey, sessionId: sid, mode: raw });
  return 'default';
}

/** The record's mode when this Mac's template for that host allows it; else the plain default. */
async function allowedMode(hostKey: string, raw: unknown, sid: string): Promise<SessionMode | undefined> {
  if (typeof raw !== 'string' || !VALID_SESSION_MODE_IDS.has(raw)) return undefined;
  const [{ hostAskModes }, { getConfig }] = await Promise.all([
    import('../../providers/spawn-template.js'), import('../config-manager.js'),
  ]);
  const bypass = (await getConfig()).hosts?.[hostKey]?.server?.ask_bypass === true;
  if (Object.prototype.hasOwnProperty.call(hostAskModes(bypass).modes, raw)) return raw as SessionMode;
  log.session.warn('offline handover: an adopted ask names a mode its host may not start; it keeps the default', { host: hostKey, sessionId: sid, mode: raw });
  return 'default';
}

/** The rescue after the batch looks at the adopted session's CLI as a reconnect does. */
function rescueAfterBatch(hostKey: string, sid: string): void {
  const set = adoptedSessions.get(hostKey) ?? new Set<string>();
  set.add(sid);
  adoptedSessions.set(hostKey, set);
}

/** Link an adopted session to its task (slot and list) and tell the web. */
async function linkAdopted(taskId: string, sid: string, slot: 'plan' | 'exec'): Promise<void> {
  const { linkSessionSlot, linkSession } = await import('../task-manager.js');
  await linkSessionSlot(taskId, sid, slot);
  const { task: linked } = await linkSession(taskId, sid);
  const { bus, EventNames } = await import('../event-bus.js');
  bus.emit(EventNames.TASK_UPDATED, { task: linked }, ['web-ui'], { source: 'offline-handover' });
}

/** Title and organize, here after adoption (the host holds no model credentials). Fire and forget. */
function scheduleFollowups(sid: string, taskId: string, cwd: string, message: string, title: string, project: string): void {
  void (async () => {
    const { backgroundAiDisabled } = await import('../cheap-model.js');
    if (backgroundAiDisabled() || !message.trim()) return;
    const [{ autoTitleFromLaunch }, { organizeQuickStartTask }] = await Promise.all([
      import('../session-hooks/builtins.js'), import('../session-organize.js'),
    ]);
    // The ask still wears its placeholder (its project's name): the launch title replaces it.
    await autoTitleFromLaunch(sid, taskId, message, cwd, title).catch((err: unknown) => log.session.warn('offline handover: an adopted ask was not titled', { sessionId: sid, taskId, error: err instanceof Error ? err.message : String(err) }));
    // As a launch here: placement only for a task its launch left unfiled (an ask names its project).
    if (isInboxProject(project)) await organizeQuickStartTask(taskId, cwd, message).catch((err: unknown) => log.session.warn('offline handover: an adopted ask was not organized', { sessionId: sid, taskId, error: err instanceof Error ? err.message : String(err) }));
  })().catch(() => {});
}
