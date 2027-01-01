/**
 * session executor — deliver into the conversation on a task: the live session
 * when its CLI is up, the stopped one (cold `--resume`) when the idle reaper got
 * there first, and a new session on the same task only when neither exists.
 *
 * This is the outcome half of walnut-trigger (docs/plan/walnut-trigger.md): the
 * daemon decided something happened, and the conversation that should hear about
 * it is the one that set the trigger up, typically hours ago. The task is the
 * durable home — a session can die and be restarted without the conversation
 * losing its place on the board — which is exactly the resolution the watcher's
 * `trigger_session` outcome performs (the session pick is shared in
 * ../session-target.ts; the rest is duplicated here on purpose, since importing
 * an executor from another executor would tie two independent surfaces together).
 *
 * The one thing it will NOT do: resurrect a task the human closed. A completed
 * or deleted target is an ERROR plus a notification, never a new task — a
 * trigger that keeps recreating work the user finished is worse than one that
 * says it has nowhere to deliver.
 */

import { randomUUID } from 'node:crypto';
import { WALNUT_HOME } from '../../../constants.js';
import { log } from '../../../logging/index.js';
import type { ExecutorDefinition, ExecutorRunResult } from '../types.js';
import type { CronJob, ExecutorRunContext } from '../../cron/types.js';
import { routineRunIdsOf, triggerRunSessionIds } from '../routine-run-ids.js';
import { parseWalnutMessage, sessionHandle } from '../../peers/walnut-message-tag.js';
import { buildScheduledSessionMessage } from '../trigger-envelope.js';
import { chooseFireText } from '../trigger-fire-text.js';
import {
  isLiveSessionStatus, pickDeliverySession, type DeliveryPickOptions, type DeliverySessionCandidate,
} from '../session-target.js';
import { clearHostGateNotices, noteHostGateRefusal } from '../host-gate-notice.js';
import { routinePlacementOf } from '../run-placement.js';
import { clause } from '../../../utils/format.js';
import { leavesHost, movingFrom } from '../../sessions/switch-flight.js';

export interface SessionExecutorConfig {
  /** Task the session belongs to. Resolved from `session: 'this'` at create time. */
  target: string;
  prompt: string;
  /** Mirror of `prompt` — the cron engine's legacy pipeline reads this name. */
  instructions?: string;
}

/**
 * Everything this executor does to the outside world, in one injectable object
 * (same shape as the watcher's `toolDeps`, for the same reason: the resolution
 * logic is what needs testing, not the four modules it reaches through).
 */
export interface SessionDelivery {
  /** Sessions recorded on the task, in any order (`lastActiveAt` breaks ties). */
  sessionsForTask(taskId: string): Promise<Array<DeliverySessionCandidate & {
    claudeSessionId: string;
    title?: string;
    host?: string;
  }>>;
  /**
   * `messageId`: the run's one message id (one per routine and slot), so a run of the same slot
   * again meets the row still queued. `onStored`: called the moment the row is stored, with that row
   * (without one when the queue took the id before and stored nothing now). `onceById`:
   * the queue takes the id once, ever (session-message-queue.ts enqueueMessage), not only while queued.
   */
  sendToSession(sessionId: string, message: string, taskId: string, opts?: { messageId?: string; onStored?: (row?: StoredRow) => void; stillWanted?: () => boolean; onceById?: true }): Promise<void>;
  getTask(taskId: string): Promise<{ id: string; cwd?: string; cwd_place?: import('../../sessions/folder-record.js').FolderPlace; phase?: string; transferred_to?: string; org_role?: string; start_queue?: { routine_session_id?: string } | null } | null>;
  /**
   * When `id` is a session id rather than a task id: its task ('' = a session
   * with no task). Undefined = no such session.
   */
  taskOfSession?(id: string): Promise<string | undefined>;
  /**
   * Returns the new session's id when the launch knows it up front (an id minted
   * for the launch, whose record exists before this returns). An engine that
   * issues its own ids reports nothing, and the executor waits for the record.
   */
  startSession(params: { message: string; taskId: string; cwd: string; host?: string; title?: string; jobId?: string; sessionId?: string }): Promise<{ sessionId?: string; queued?: true } | void>;
  /**
   * How a trigger fire's own session (routine-run-ids.ts triggerRunSessionIds) stands, by its record and, past its
   * start deadline or once failed, by its host (run-start.ts judgeOnceSession); null when there is no record.
   */
  sessionStart?(sessionId: string): Promise<'started' | 'failed' | 'pending' | 'unsure' | null>;
  /** Whether the session queue took this message id once already (session-message-queue.ts takenOnce). */
  takenOnce?(messageId: string): Promise<boolean>;
  /**
   * A launch carried a message taken by its id once (ExecutorRunContext.onceById): the queue records the id, so a
   * replay of it into the launched session queues nothing (session-message-queue.ts noteTakenOnce).
   */
  noteTakenOnce?(messageId: string): Promise<void>;
  /**
   * A problem the run met. A trigger's (a routine with a check) goes to its task, or that task's
   * lead, never to the user; a routine the user made himself (no check) is his to hear about.
   */
  notify(input: { title: string; body?: string; dedupKey: string; taskId?: string; userRoutine?: boolean }): Promise<void>;
}

type StoredRow = Pick<import('../../session-message-queue.js').QueuedMessage, 'id' | 'sessionId' | 'message'>;

export interface SessionExecutorDeps {
  delivery?: SessionDelivery;
  /** How long a launch that reported no id may take to show its session record. */
  launchVisibleWaitMs?: number;
  /** How long a delivery waits for the one ahead of it on the same task. */
  taskWaitMaxMs?: number;
  /** After this, a delivery that has not finished stops holding its task. */
  taskHoldMaxMs?: number;
}

/** A launch's record normally appears within a second or two; a cold remote spawn takes longer. */
const LAUNCH_VISIBLE_WAIT_MS = 20_000;
const LAUNCH_VISIBLE_POLL_MS = 250;
/**
 * Both inside the fire's 2-minute delivery budget (cron/trigger-apply.ts), with
 * room for the work itself: a delivery that waited this long gives up BEFORE
 * doing anything (a transient failure, so the daemon replays the fire), because
 * one that ran after its caller had timed out would be delivered twice.
 */
const TASK_WAIT_MAX_MS = 45_000;
const TASK_HOLD_MAX_MS = 60_000;

/** Real wiring. Kept out of the executor body so tests can swap it whole. */
function defaultDelivery(): SessionDelivery {
  return {
    async sessionsForTask(taskId) {
      const { getSessionsForTask } = await import('../../session-tracker.js');
      return await getSessionsForTask(taskId).catch(() => []);
    },
    async sendToSession(sessionId, message, taskId, opts) {
      const { sendMessageToSession, tookIdBefore } = await import('../../session-message-queue.js');
      const onStored = opts?.onStored;
      await sendMessageToSession(sessionId, message, {
        source: 'routine-trigger', taskId,
        ...(opts?.messageId ? { messageId: opts.messageId } : {}),
        ...(onStored ? { onStored: (row) => onStored(tookIdBefore(row) ? undefined : row) } : {}),
        ...(opts?.stillWanted ? { stillWanted: opts.stillWanted } : {}),
        ...(opts?.onceById ? { onceById: true as const } : {}),
      });
    },
    async sessionStart(sessionId) {
      const { getSessionByClaudeId } = await import('../../session-tracker.js');
      const rec = await getSessionByClaudeId(sessionId);
      if (!rec) return null;
      const { judgeOnceSession } = await import('../run-start.js');
      const { defaultRunStartDeps } = await import('../run-start-deps.js');
      return await judgeOnceSession(sessionId, rec, defaultRunStartDeps());
    },
    async takenOnce(messageId) {
      const { takenOnce } = await import('../../session-message-queue.js');
      return await takenOnce(messageId);
    },
    async noteTakenOnce(messageId) {
      const { noteTakenOnce } = await import('../../session-message-queue.js');
      await noteTakenOnce(messageId);
    },
    async getTask(taskId) {
      const { getTask } = await import('../../task-manager.js');
      return await getTask(taskId).catch(() => null);
    },
    async taskOfSession(id) {
      const { getSessionByClaudeId } = await import('../../session-tracker.js');
      const rec = await getSessionByClaudeId(id).catch(() => null);
      // A session detached from its task still names it (the one repairs retarget to).
      return rec ? rec.taskId || rec.legacyTaskId || '' : undefined;
    },
    async startSession(params) {
      const { defaultRunStartDeps } = await import('../run-start-deps.js');
      const { getConfig } = await import('../../config-manager.js');
      const { resolveDefaultEngine } = await import('../../agents/default-engine.js');
      const { isAcpEngine, normalizeEngine } = await import('../../agents/engine-registry.js');
      const host = params.host && params.host !== '__local__' ? params.host : undefined;
      // Resolved here, not left to the launch, so an id is minted only for an
      // engine that accepts one. The minted id is what lets the NEXT delivery see
      // this session: its record is written before the launch returns.
      const engine = normalizeEngine(resolveDefaultEngine(await getConfig(), { host }));
      // A trigger fire's own id when it has one (the takeover on): the same on every machine and try.
      const sessionId = isAcpEngine(engine) ? undefined : params.sessionId ?? randomUUID();
      const { task, queued } = await defaultRunStartDeps().launch({
        message: params.message, cwd: params.cwd, ...(params.jobId ? { jobId: params.jobId } : {}),
        ...(params.cwd === WALNUT_HOME ? { walnutAgent: true } : {}),
        ...(host ? { host } : {}),
        ...(params.title ? { sessionTitle: params.title } : {}),
        source: 'routine-trigger',
      }, { existingTaskId: params.taskId, ...(sessionId ? { preassignedSessionId: sessionId } : {}) });
      if (queued) return { queued: true };
      // Never the task's slot: the task was read before the launch, so its slot
      // still named the session this launch replaced.
      // A task that already had its conversation continued it (one session per task).
      const { continuedSessionOf } = await import('../../sessions/quick-start.js');
      const delivered = continuedSessionOf(task) ?? sessionId;
      return delivered ? { sessionId: delivered } : {};
    },
    // A trigger's trouble goes to its own task, else that task's lead, never the user
    // (trigger-health.ts): a target that completed, a host that refused its session.
    // The same problem is told once a day; a routine with no task is only logged.
    async notify(input) {
      if (input.userRoutine) {
        const { addNotification } = await import('../../notifications/store.js');
        await addNotification({
          kind: 'cron', severity: 'warning', title: input.title,
          ...(input.body ? { body: input.body } : {}), dedupKey: input.dedupKey, ...(input.taskId ? { taskId: input.taskId } : {}),
        });
        return;
      }
      const { buildRoutineTroubleNotice, tellTriggerTeam, toldRecently } = await import('../trigger-health.js');
      if (toldRecently(input.dedupKey)) return;
      await tellTriggerTeam({
        taskId: input.taskId, jobId: input.dedupKey, reach: 'team',
        text: (a) => buildRoutineTroubleNotice({ title: input.title, body: input.body ?? '' }, a),
      });
    },
  };
}

/** The envelope to deliver. A fire arrives already wrapped; a plain scheduled run is wrapped here. */
function envelopeFor(job: CronJob, message: string, prompt: string): string {
  const parsed = parseWalnutMessage(message);
  if (parsed?.kind === 'trigger') return message;
  // The slot is named by the clock's lead in `message` (cron/timer.ts), not again here.
  const body = message.trim() || prompt;
  return buildScheduledSessionMessage(job, body);
}

export function createSessionExecutor(deps: SessionExecutorDeps = {}): ExecutorDefinition {
  const delivery = deps.delivery ?? defaultDelivery();
  const launchVisibleWaitMs = deps.launchVisibleWaitMs ?? LAUNCH_VISIBLE_WAIT_MS;
  const taskWaitMaxMs = deps.taskWaitMaxMs ?? TASK_WAIT_MAX_MS;
  const taskHoldMaxMs = deps.taskHoldMaxMs ?? TASK_HOLD_MAX_MS;

  /**
   * One delivery per TASK at a time, across every routine that targets it. Each
   * delivery decides from the task's sessions whether to start one, so two that
   * overlap both see "none" and start two: two triggers on one task firing at a
   * reconnect is the ordinary way to get there.
   */
  const taskTails = new Map<string, Promise<void>>();
  async function oneAtATime<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    const before = taskTails.get(taskId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    const tail = before.then(() => mine);
    taskTails.set(taskId, tail);
    const done = () => {
      release();
      if (taskTails.get(taskId) === tail) taskTails.delete(taskId);
    };
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const acquired = await Promise.race([
      before.then(() => true),
      new Promise<false>((resolve) => { waitTimer = setTimeout(() => resolve(false), taskWaitMaxMs); }),
    ]);
    clearTimeout(waitTimer);
    if (!acquired) {
      // Keep the queue moving behind us: our turn passes the moment it comes.
      void before.then(done);
      throw new Error(`another delivery to task ${taskId} is still running`);
    }
    const lease = setTimeout(done, taskHoldMaxMs);
    try {
      return await fn();
    } finally {
      clearTimeout(lease);
      done();
    }
  }

  /** The session a launch that reported no id created, once its record shows up. */
  async function awaitLaunchedSession(taskId: string, pickOpts: DeliveryPickOptions): Promise<string | undefined> {
    const deadline = Date.now() + launchVisibleWaitMs;
    for (;;) {
      const found = pickDeliverySession(await delivery.sessionsForTask(taskId), pickOpts);
      if (found) return found.claudeSessionId;
      if (Date.now() >= deadline) return undefined;
      await new Promise((resolve) => setTimeout(resolve, LAUNCH_VISIBLE_POLL_MS));
    }
  }

  return {
    type: 'session',
    label: 'Session',
    description:
      'Sends the prompt into the chat of a task, starting that chat again if it has stopped.',
    configSchema: [
      {
        name: 'target',
        label: 'Task id',
        kind: 'text',
        required: true,
        placeholder: 'Task the session belongs to',
      },
      {
        name: 'prompt',
        label: 'Prompt',
        kind: 'textarea',
        required: true,
        placeholder: 'What the session should do each time it runs.',
      },
    ],

    validate(config: unknown) {
      if (typeof config !== 'object' || config === null) {
        return { ok: false, error: 'config must be an object' };
      }
      const c = config as Record<string, unknown>;
      const target = typeof c.target === 'string' ? c.target.trim() : '';
      if (!target) return { ok: false, error: 'target (a task id) is required' };
      const prompt = typeof c.prompt === 'string' ? c.prompt.trim()
        : typeof c.instructions === 'string' ? c.instructions.trim() : '';
      if (!prompt) return { ok: false, error: 'prompt is required' };
      // `instructions` is written too, not as a duplicate but because the cron
      // engine's legacy pipeline (executeJobCore's non-empty check, the derived
      // payload) only knows that name — without it a plain scheduled `session`
      // routine would skip every run with "requires non-empty instructions".
      const placement = routinePlacementOf(c.placement);
      if (!placement.ok) return placement;
      return { ok: true, config: { target, prompt, instructions: prompt, ...(placement.placement ? { placement: placement.placement } : {}) } };
    },

    async run(job: CronJob, executor, message: string, ctx?: ExecutorRunContext) {
      const config = executor.config as unknown as SessionExecutorConfig;
      return await oneAtATime(config.target, () => deliver(job, config, message, ctx));
    },
  };

  async function deliver(job: CronJob, config: SessionExecutorConfig, message: string, ctx?: ExecutorRunContext): Promise<ExecutorRunResult> {
    // A task moved to another engine or host (task_transfer) completes and points
    // at the task that took the work over: the fire follows it there.
    let taskId = config.target;
    // A target is a task. One that names a session (an old or hand-made routine)
    // goes to that session's task; a session with no task never receives a routine.
    if (delivery.taskOfSession && !(await delivery.getTask(taskId).catch(() => null))) {
      const owner = await delivery.taskOfSession(taskId).catch(() => undefined);
      if (owner === '') {
        const error = `target ${taskId} is a session with no task; a routine delivers to a task, never to a bare session`;
        await delivery.notify({
          title: `Routine "${job.name}" has nowhere to deliver`,
          body: `${clause(error)}. Edit the routine to name the task it is for.`,
          dedupKey: `trigger-target:${job.id}:taskless`,
          userRoutine: !job.check,
        }).catch(() => { /* the run result already carries the error */ });
        log.cron.warn('routine target is a taskless session', { jobId: job.id, sessionId: taskId });
        return { status: 'error', error };
      }
      if (owner) taskId = owner;
    }
    for (let hop = 0; hop < 8; hop++) {
      const moved = await delivery.getTask(taskId).catch(() => null);
      if (!moved || moved.phase !== 'COMPLETE' || !moved.transferred_to) break;
      taskId = moved.transferred_to;
    }
    // The org is off (org/org-enabled.ts): a routine or trigger aimed at Main or a VP (its reflection,
    // a report it set up) is skipped, and stays as it is for when the org is on again.
    const aimed = await delivery.getTask(taskId).catch(() => null);
    if (aimed?.org_role === 'main' || aimed?.org_role === 'lead') {
      const { isOrgEnabled } = await import('../../org/org-enabled.js');
      if (!(await isOrgEnabled())) {
        log.cron.info('routine skipped: the org is off', { jobId: job.id, taskId });
        return { status: 'ok', summary: 'Skipped: the org is off (Settings → Org), so Main and the VPs run nothing.', ...(ctx?.inDoubt ? { setAside: true as const } : {}) };
      }
    }
    const envelope = envelopeFor(job, message, config.prompt);

    // A trigger fire taken once by its id (the leader switch's takeover on) launches under its own session ids
    // (routine-run-ids.ts triggerRunSessionIds). A session under one of them here means the fire went out already, by
    // this machine or the one before (session records ride the standby copy): nothing is sent or launched again. One
    // seeded and not started yet is waited for (the fire is tried again) until its start deadline, then its host is
    // asked; one that never ran gives its id up once its host confirms nothing runs it (run-start.ts judgeOnceSession).
    let onceSid: string | undefined;
    if (ctx?.onceById && ctx.messageId) {
      for (const sid of triggerRunSessionIds(ctx.messageId)) {
        const waiting = aimed?.start_queue?.routine_session_id === sid;
        const start = waiting ? null : await delivery.sessionStart?.(sid) ?? null;
        if (!waiting && start === null) { onceSid = sid; break; }
        if (waiting || start === 'started') {
          void ctx.markSent?.({ ...(waiting ? {} : { sessionId: sid }), summary: 'ran already' });
          log.cron.info('trigger fire ran already: its own session is here', { jobId: job.id, taskId, sessionId: sid, waiting });
          return waiting
            ? { status: 'ok', followed: true, summary: `This fire's session waits for a free slot on task ${taskId}: nothing was started again` }
            : { status: 'ok', ranAlready: true, summary: `This fire ran already: session ${sid} was started for it`, delivered: { sessionId: sid } };
        }
        if (start === 'pending') {
          return { status: 'error', retryable: true, error: `this fire's session ${sid} is recorded and has not confirmed its start yet: it is tried again, never launched twice` };
        }
        if (start === 'unsure') {
          return { status: 'error', error: `this fire's session ${sid} did not start and its host did not confirm it stopped: it is not launched again (a second start could run it twice)` };
        }
      }
      if (!onceSid) return { status: 'error', error: 'this fire\'s session did not start under any of its own session ids: it is not launched again' };
    }

    const sessions = await delivery.sessionsForTask(taskId);
    // A fire comes from its check host's daemon (or the host holding a clock
    // routine's clock), so that host is reachable now.
    const firedFrom = job.check?.host ?? job.state?.clockHost;
    const pickOpts: DeliveryPickOptions = firedFrom ? { reachableHost: firedFrom } : {};
    // Its task is moving to another host or changing its engine: the row is held on the session it leaves and goes on with
    // the task (switch-flight.ts), also once the new one has its row, which the pick below would take.
    const leaving = movingFrom({ taskId });
    const target = sessions.find((s) => s.claudeSessionId === leaving) ?? pickDeliverySession(sessions, pickOpts);
    if (target) {
      // A stopped session is resumed cold (7-14s before the CLI reads it); the
      // run history says so, so a slow landing is not mistaken for a lost one.
      const verb = isLiveSessionStatus(target.process_status) ? 'sent to' : 'resumed';
      // Held for a task on its way to another session, the record names that one once the row landed there (session-queue-transit.ts).
      const moving = movingFrom({ sessionId: target.claudeSessionId }) !== undefined;
      const summary = moving ? `held while task ${taskId} ${leavesHost(target.claudeSessionId) ? 'moves to another host' : 'changes to a new session'}; it goes to the task's new session`
        : `${verb} session ${sessionHandle(target.title, target.claudeSessionId)}`;
      // The run is sent the moment the row is on disk (cron/sent-run.ts): a restart or a sleep
      // after that records it instead of sending it again. Only the store says so: a send that
      // returned without storing a row (a notice held in memory) marks nothing. A scheduled run's
      // message has one id per slot, so a run of that slot again collapses onto the row while it
      // is still queued.
      const kept: { row?: StoredRow } = {};
      // A move that ended before the row was stored put it straight in the new session: that one waits for nothing.
      const heldAs = (row?: StoredRow) => (moving && row && (row.sessionId ?? target.claudeSessionId) === target.claudeSessionId ? { heldMessageId: row.id } : {});
      const onStored = (row?: StoredRow) => { if (row) kept.row = row; void ctx?.markSent?.({ sessionId: row?.sessionId ?? target.claudeSessionId, summary, ...heldAs(row) }); };
      // A trigger fire names its own id (the same on every try); a scheduled run is keyed by its slot.
      const messageId = ctx?.messageId ?? (ctx?.slotMs !== undefined ? routineRunIdsOf(job.id, ctx.slotMs).messageId : undefined);
      // A fire of a trigger this conversation already heard says so in one line (trigger-fire-text.ts).
      const chosen = ctx?.fire ? await chooseFireText(target.claudeSessionId, ctx.fire) : undefined;
      const text = chosen?.text ?? envelope;
      try {
        await delivery.sendToSession(target.claudeSessionId, text, taskId, {
          ...(messageId ? { messageId } : {}), onStored, ...(ctx?.stillWanted ? { stillWanted: ctx.stillWanted } : {}),
          ...(ctx?.onceById && messageId ? { onceById: true as const } : {}),
        });
      } finally {
        // Told once its row is stored, whatever failed after that; a send that stored nothing told nothing.
        // Awaited, so the next fire into this task reads it.
        if (kept.row) await chosen?.stored(kept.row);
      }
      // A send that waited for an engine switch went into the session that took over: the row says which.
      const into = kept.row?.sessionId ?? target.claudeSessionId;
      return {
        status: 'ok',
        summary: into === target.claudeSessionId ? summary : `sent to session ${into}, which took over while task ${taskId} switched`,
        // The audit trail's answer to "what got injected, and where":
        // the exact envelope, and the session that received it.
        delivered: { sessionId: into, text, ...heldAs(kept.row) },
      };
    }

    const task = await delivery.getTask(taskId);
    const state = !task ? 'gone' : task.phase === 'COMPLETE' ? 'complete' : null;
    if (state) {
      const error = `target task ${taskId} is ${state}; the trigger will not resurrect it`;
      await delivery.notify({
        title: `Trigger "${job.name}" has nowhere to deliver`,
        body: error,
        dedupKey: `trigger-target:${job.id}:${state}`,
        ...(task ? { taskId } : {}),
        userRoutine: !job.check,
      }).catch(() => { /* the run result already carries the error */ });
      log.cron.warn('trigger session target unusable', { jobId: job.id, taskId, state });
      return { status: 'error', error };
    }

    // A launch an engine gave its own id (no derived session to find): the id's record in the queue says it ran.
    if (onceSid && ctx?.messageId && await delivery.takenOnce?.(ctx.messageId)) {
      void ctx?.markSent?.({ summary: 'ran already' });
      log.cron.info('trigger fire ran already: the queue took its id once', { jobId: job.id, taskId, messageId: ctx.messageId });
      return { status: 'ok', ranAlready: true, summary: 'This fire ran already (its message id was taken once): nothing was started again' };
    }

    // No resumable session but the task is open: start a new conversation on
    // the task, where the old one lived. The trigger's own host is the guess only
    // when the task has none (that is where the check itself runs): task-start
    // continues a task's conversation and refuses a start naming another host
    // (refuseDifferentPlace), so the check's host would be refused once, then
    // delivered on a retry (2026-11-24 drill, L3: an errored session on the
    // leader's own machine and a trigger on a dev host).
    const lived = sessions.length
      ? sessions.reduce((a, b) => (Date.parse(b.lastActiveAt ?? '') > Date.parse(a.lastActiveAt ?? '') ? b : a))
      : null;
    const nonLocal = (h: string | undefined) => (h && h !== '__local__' && h !== 'local' ? h : undefined);
    // A task's folder recorded with its host (Task.cwd_place) goes with that host when no session lived;
    // a host not known (none recorded, another folder's, or gone from Settings) leaves the check's.
    const folderHost = !lived && task?.cwd ? await (await import('../../sessions/folder-host.js')).folderHostNow(task) : undefined;
    const host = lived ? nonLocal(lived.host) : folderHost ? nonLocal(folderHost) : nonLocal(job.check?.host);
    const cwd = task?.cwd || job.check?.cwd || WALNUT_HOME;
    let started: { sessionId?: string; queued?: true } | void;
    try {
      started = await delivery.startSession({
        message: envelope,
        taskId,
        cwd,
        title: `Trigger: ${job.name}`,
        jobId: job.id,
        ...(host ? { host } : {}),
        ...(onceSid ? { sessionId: onceSid } : {}),
      });
    } catch (err) {
      // The host gate refused: a terminal error RESULT (a throw is replayed, and
      // every replay meets the same refusal), told to the human once per problem.
      const refused = await noteHostGateRefusal({
        jobId: job.id, host, err, title: `Trigger "${job.name}" could not start a session`,
        notify: (n) => delivery.notify({ ...n, taskId, userRoutine: !job.check }),
      });
      if (refused === null) throw err;
      log.cron.warn('trigger session refused by the host gate', { jobId: job.id, taskId, host });
      return { status: 'error', error: refused };
    }
    clearHostGateNotices(job.id);
    // The launch is accepted (queued or starting): the run's work is out (cron/sent-run.ts). First, so a slow record
    // below never lets the delivery's deadline call a launched fire timed out.
    void ctx?.markSent?.({
      ...(started && started.sessionId ? { sessionId: started.sessionId } : {}),
      summary: started?.queued ? `task ${taskId} queued to start with the message` : `restarted session on task ${taskId}`,
    });
    // A launch keeps no row of the message's id: recorded now, so a replay of the fire (a takeover that found the launched
    // session, a restart) queues nothing into it. A failed record is an error in the log, never a failed run (that would
    // launch again); a replay may then deliver the fire into the launched session once more.
    if (ctx?.onceById && ctx.messageId && delivery.noteTakenOnce) {
      await delivery.noteTakenOnce(ctx.messageId).catch((err) => log.cron.error('trigger launch: its message id could not be recorded as taken once, so a replay may deliver it again', { jobId: job.id, messageId: ctx.messageId, error: err instanceof Error ? err.message : String(err) }));
    }
    if (started?.queued) return { status: 'ok', summary: `Task ${taskId} is waiting for a free slot; Walnut starts the original trigger message automatically when there is room` };
    // Held until the new session is visible on the task, so the delivery queued
    // behind this one sends to it instead of starting another.
    const sessionId = (started && started.sessionId) || await awaitLaunchedSession(taskId, pickOpts);
    return {
      status: 'ok',
      summary: `restarted session on task ${taskId}`,
      delivered: {
        ...(sessionId ? { sessionId } : {}),
        text: envelope,
      },
    };
  }
}
