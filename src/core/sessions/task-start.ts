import { randomUUID } from 'node:crypto';
import { thisMachine } from '../own-machine.js';
import { projectOrInbox } from '../inbox-project.js';
import { requireFrozenWorkspaceReady, resolveTaskLaunchReadOnly, validateLaunchChoices } from './task-launch-plan.js';
import path from 'node:path';
import { getTask, linkSession, updateTaskRaw } from '../task-manager.js';
import { createSessionRecord, getSessionsForTask, updateSessionRecord } from '../session-tracker.js';
import { QuickStartError } from './quick-start.js';
import { continueTaskConversation, detachTaskSession, taskConversation } from './task-session-claim.js';
import { sessionExistsWords } from './one-session-per-task.js';
import { stableJson } from '../task-create-idempotency.js';
import type { HostsFullError, ReleaseSlot } from './host-admission.js';
import type { Task, EngineFallbackNote, SessionEffort, SessionEngine, SessionMode, SessionProfile, SessionRecord } from '../types.js';
import type { FallbackDecision } from '../agents/fallback-engine.js';
import type { RouterArea } from '../router/areas.js';
import type { VouchedJob } from '../plugin-jobs/job-caller.js';
import { isRouterAreaSession, routerAreaProfile, runsAreaProfile } from '../router/session-policy.js';
import { inheritedEnginePick, projectLaunchDefaultsOf, type LaunchSourceRecord, type LaunchValueSource, type ProjectLaunchDefaults } from './project-launch-defaults.js';
import { engineCaps, isAcpEngine, normalizeEngine, resolveEngine } from '../agents/engine-registry.js';
import { classifyDeliveryFailure, engineSignInOf, isDaemonCommandOutcomeUnknown, SIGN_IN_REQUIRED } from '../../providers/delivery-failure.js';
import { log } from '../../logging/index.js';
import { PROGRAM_RUN_SEND_SOURCE } from '../phase.js';
import { withInboxStartAuthorization } from '../human-inbox/item-ledger.js';
import { ownerOf } from '../program-owner.js';
import { deferTaskStart, requestTaskStartWorkspace, willDeferStart, workspaceCwdOf } from '../workspaces/launch.js';
import { isLaunchReady } from '../workspaces/decisions.js';
import { keepStoreWork } from '../../lib/kept-work.js';
import { cliHostOf } from './session-row-owner.js';
import { clause } from '../../utils/format.js';
import { folderHostNow } from './folder-host.js';
import { nodeRecord } from './folder-record.js';
import { namedModeFields } from './imported-mode.js';
import { keptStartFields, usedUpStart, withKeptStart } from './kept-start.js';
import { keptStartSid } from '../offline-merge/companion-start-wait.js';

export interface SessionStartParams {
  taskIdPrefix: string;
  /** Original human action time, preserved across workspace replay. */
  requestedAt?: string;
  message?: string;
  /** `message` as a draft's start built it already (cards, hints and images beside the escaped words): sent as it is (draft-start-wait.ts). */
  builtMessage?: string;
  /** The uuid the first message's user line goes out under (a client's own send id, v4): the same
   *  send again after a restart finds the line under it (send-once.ts) and is never sent twice. */
  firstLineUuid?: string;
  /** Start with no first message and run no turn (an engine switch with nothing to say): never the
   *  task's description or a "Working on task" line, which would start its work again. */
  idle?: boolean;
  cwd?: string;
  /** The person picked `cwd` for this start (the draft's folder picker): a VP or lead keeps it
   *  instead of its own task directory (org-own-folder.ts). A cwd without it is no choice. */
  cwdChosen?: boolean;
  host?: string;
  model?: string;
  mode?: string;
  /** Reasoning effort for the spawn (Claude Code's --effort). */
  effort?: SessionEffort;
  /** The user's own words asking for this start: it starts at once even on a full host (host-admission.ts). */
  userRequest?: string;
  /** The overloaded host this task is to relieve (host-relief.ts): it starts at once, elsewhere or in that host's one reserved slot. */
  fixesHost?: string;
  /** "Create folder & start": make `cwd` on its host first (ensureCwd, as quick-start's createCwd). */
  createCwd?: boolean;
  /** With `host: 'pod:…'`: the folder the draft named and the machine it is on (core/pods/start.ts). */
  podFrom?: { host: string; cwd: string };
  /** An isolated workspace for the start (core/workspaces), as the draft's workspace row. */
  workspace?: { provider: string; inputs?: unknown };
  /** Opt out of the code task's default workspace (task_start `workspace: false`): run in the folder itself. */
  noWorkspace?: boolean;
  engine?: SessionEngine;
  expectReply?: boolean;
  replyTimeoutSecs?: number;
  /** rq-… id of a request the caller owes and hands to this task (session-requests.ts linkHandoffs). */
  handsOn?: string;
  callerSid?: string;
  /** The plugin job a caller `external` is, as its host's daemon vouched (plugin-jobs/job-caller.ts): the mode ceiling's caller. */
  callerJob?: VouchedJob;
  /** An outside program's sender key (core/program-owner.ts): a start of a task it created reads as its own. Never a gate. */
  callerProgram?: import('../program-owner.js').ProgramCaller;
  /** Its host's daemon could not prove `callerSid` (lib/caller-unproven.ts): the ceiling reads an outside caller. */
  callerUnproven?: boolean;
  startAttemptId?: string;
  /** The id this start's words go into the task's running conversation under, once ever (continueTaskConversation). */
  messageId?: string;
  /** This start is the one of the keyed create that just made the task (ops/tasks.ts): a session the task has by now was
   *  made by that very create, by its host while this server was cut in it, and has these words already. */
  withCreate?: boolean;
  source: string;
  /** Answer only once the session really started or failed (an engine switch must know the new id). */
  awaitStart?: boolean;
  /**
   * How long the answer waits for the session to come up (default START_RESPONSE_BUDGET_MS): an
   * agent's start answers once it really started or failed (a start is a sync call, so one
   * that did not start must answer with an error). Counted from the start's first
   * step, placement included, so the caller's own op timeout never ends the call first.
   */
  answerWithinMs?: number;
  /** Walnut's own move of the task's work (an engine switch): never waits for a host slot. */
  ownMove?: boolean;
  /**
   * A move's second tier (engine-switch.ts, source 'engine-switch' only): the new session forks this Claude Code
   * session's transcript, which the move placed under the new folder (`--resume <it> --fork-session`).
   */
  forkedFromSessionId?: string;
  /** A switch's or a move's own start (source 'engine-switch' only): the preset the Codex session starts in (carried-permission.ts). */
  codexPreset?: import('../../providers/codex-launch-mode.js').CodexPreset;
  /** A switch's or a move's own start: the default model of the old session's subagents (takeover-settings.ts). */
  subagentModel?: string;
  /** With forkedFromSessionId: the point that session went back to with no line written since; the fork starts there. */
  forkCut?: import('../../providers/untouched-fork.js').RewindCut;
  /** A person's click through an automatic path (the Org page's Retry, Start now on a queued start): never waits. */
  byPerson?: boolean;
  /**
   * The queued entry this start runs (its `at`): the start is recorded only while that entry is
   * still queued, and takes it off the queue in the same write, so a cancel either comes first
   * (nothing starts) or finds it already starting.
   */
  queuedAt?: string;
}

/** Restart recovery holds this session's start: it sends its first line again by itself. */
async function recoveryHolds(sessionId: string): Promise<boolean> {
  const { getSessionAutoRecover } = await import('../session-auto-recover.js');
  return !!getSessionAutoRecover()?.ownsStartDeath(sessionId);
}

export interface SessionStartResult {
  taskId: string;
  title: string;
  sessionId?: string;
  requestId?: string;
  /** The requests this start handed on (`hands_on`), and the ones it could not, with why. */
  handedOn?: string[];
  handOnRefused?: { id: string; reason: string }[];
  started: boolean;
  /**
   * The start was accepted and its session is still spawning when this answer
   * went out (an ACP engine's provider takes longer than the response budget):
   * not a failure. `started` stays false until the process is up; read the task
   * again to see it. 2026-10-30: a bare `started: false` on an OpenCode start
   * read as "did not start" while the session was running.
   */
  starting?: boolean;
  /** The task's isolated workspace is being made; the session starts in it once it is ready. */
  preparing?: boolean;
  /** Nobody asked for that workspace: the task is a code task, so it gets one by default (default-isolation.ts). */
  isolation?: { provider: string; displayName: string; byDefault: true };
  /** The task already had its one session: the message continued it (one-session-per-task.ts). */
  continued?: boolean;
  /** `continued`, and a person stopped that session: the message waits there for their next words (person-stop.ts). */
  personStoppedAt?: string;
  /** It started on the fallback engine: the default engine was out of usage (agents/fallback-engine.ts). */
  fallback?: EngineFallbackNote;
  /**
   * The launch settings this start honoured, by request field name (effort,
   * create_cwd, workspace, ...). Absent on a server older than the field, which
   * is how a newer op tells the caller what an older Walnut ignored.
   */
  applied?: string[];
  /** This start named no place and took the one kept for the task (kept-start.ts). */
  keptPlace?: { host: string; cwd?: string };
  /** Where placement by load put this first start, and why (start-placement.ts). */
  placement?: import('./start-placement.js').StartPlacement;
  /**
   * The start waits for a free slot (host-admission.ts, start-queue.ts): its place in the
   * queue, the host it will run on, and why it waits. Walnut starts it by itself.
   */
  queued?: { position: number; host: string; reason: string; running: string[]; cap?: number; since?: string; ahead?: number };
  /** `continued`, and its message waits for room on its host (resume-pace.ts): since when, why, how many go before it. */
  waits?: import('./resume-pace.js').SentWait;
  /** The task's session host could not be reached: the start moved the task (host-lost.ts). */
  hostLost?: { from: string; fromSessionId: string; error: string };
  /** The engine split chose this start's engine (core/agents/engine-split.ts), with the recent shares it saw. */
  enginePick?: import('../agents/engine-split.js').EnginePick;
}

export class SessionExistsError extends QuickStartError {
  constructor(
    message: string,
    public existingSessionId: string,
    /** The task, and the refusal's first sentence without the advice (a route adds its own: session-exists-hint.ts). */
    public taskId?: string,
    public head?: string,
  ) {
    super(message, 409);
    this.name = 'SessionExistsError';
  }
}

/** A queued start the user cancelled while it was being placed: nothing started (start-queue.ts drops it quietly). */
export class QueuedStartGoneError extends QuickStartError {
  constructor(message: string) {
    super(message, 409);
    this.name = 'QueuedStartGoneError';
  }
}

const pendingStarts = new Map<string, string>();
const LIVE_STATUSES = new Set(['running', 'idle']);
const START_RESPONSE_BUDGET_MS = 5_000;

export function isTaskStarting(taskId: string): boolean {
  return pendingStarts.has(taskId);
}

/** How long a started session's slot stays held after its start settled (host-admission.ts). */
const SLOT_HOLD_MS = 60_000;
/** How long a start's slot is kept while its default workspace is made: without it one free slot let a
 *  whole queue go and make workspaces (2026-12-30: five tasks for one slot). */
const WORKSPACE_SLOT_HOLD_MS = 3 * 60_000;

function alreadyStarted(task: Task, sid: string): SessionExistsError {
  const { head, message } = sessionExistsWords(task);
  return new SessionExistsError(message, sid, task.id, head);
}

/**
 * `user_request` must be the user's own words: a token shorter than that is refused. It lets an
 * automatic start go ahead on a full host (sessions/host-admission.ts), as a person's own start does.
 */
export async function checkUserRequest(task: Task, callerSid: string | undefined, userRequest?: string): Promise<void> {
  const quoted = (userRequest ?? '').trim();
  if (!quoted || !callerSid) return;
  const { MIN_USER_REQUEST_CHARS } = await import('./subtask-limits.js');
  if (quoted.length < MIN_USER_REQUEST_CHARS) {
    throw new QuickStartError(`user_request must quote the user's own words asking for this start (${MIN_USER_REQUEST_CHARS} characters or more)`, 400);
  }
  log.session.info('start as the user asked', { taskId: task.id, callerSid, userRequest: quoted.slice(0, 300) });
}

/**
 * A session's start of a lead that handed its project over is refused with the pointer, as a
 * message to it is (session-send-core.ts): a start would continue its one conversation, or begin
 * one, outside the send's check. The human, and the lead that took over, may start it.
 */
async function refuseStartOfRetiredLead(task: Task, callerSid: string | undefined): Promise<void> {
  if (task.org_role !== 'lead' || !callerSid?.trim()) return;
  const { resolveCaller } = await import('./session-send-core.js');
  const caller = await resolveCaller(callerSid);
  if (caller.kind !== 'session') return;
  const { retiredLeadRefusal } = await import('../org/retired-lead.js');
  const refusal = await retiredLeadRefusal(caller.record.taskId, task.id);
  if (refusal) throw new QuickStartError(refusal.message, 409, { code: 'lead_handed_over', ...refusal.detail });
}

/**
 * The source a start's continued conversation goes with: the start's own when it names a message,
 * else 'task-description' (Walnut sends the task's text). The program's own start of its run
 * (sessions/plugin-run.ts programStartSource) keeps its source either way, so it never adopts the run.
 */
function keptStartSource(params: { message?: string; source: string }): string {
  return params.message?.trim() || params.source === PROGRAM_RUN_SEND_SOURCE ? params.source : 'task-description';
}

/**
 * The org is off (org/org-enabled.ts): Main or a VP is started only by a person's own start
 * (the user's first message in its chat). Walnut's and every agent's starts are refused.
 */
export async function refuseOrgStartWhileOff(task: Pick<Task, 'org_role'>, source: string | undefined, callerSid?: string): Promise<void> {
  const { isOrgNode, isOrgEnabled, ORG_OFF_MESSAGE } = await import('../org/org-enabled.js');
  if (!isOrgNode(task) || await isOrgEnabled()) return;
  // An engine switch only moves a conversation that already runs to another engine.
  if (source === 'engine-switch') return;
  const { isPersonSource } = await import('./send-sent-by.js');
  if (!callerSid?.trim() && isPersonSource(source)) return;
  throw new QuickStartError(ORG_OFF_MESSAGE, 409, { code: 'org_off' });
}

/**
 * The engine a start that named none runs on: the ONE default engine
 * (Settings > Engines), as every other Walnut launch inherits it
 * (default-engine.ts). A task_start once always ran Claude here, so a Main on a
 * local model started leads that needed Claude Code. The host matters (an ACP
 * engine runs locally only), so the launch place is read first, but only when
 * the default is not Claude; a place that does not resolve leaves the default
 * engine and prepareLaunch reports the real error.
 */
async function inheritedEngine(task: Task, params: SessionStartParams, defaults: ProjectLaunchDefaults): Promise<{ engine: SessionEngine | undefined; model?: string; fallback?: FallbackDecision; from: LaunchValueSource }> {
  const { getConfig } = await import('../config-manager.js');
  const { resolveDefaultEngine } = await import('../agents/default-engine.js');
  // Effort and a model are Claude choices (validateLaunchChoices takes only Claude
  // model ids): a start that names either asked for Claude.
  if (params.model && params.model !== 'default') return { engine: undefined, from: 'task' };
  if (params.effort) {
    // An effort alone tunes a Claude Code project's own model (the native engine's, which takes
    // Walnut's effort); over another engine it asks for Claude.
    return defaults.engine !== undefined && !isAcpEngine(defaults.engine)
      ? { engine: undefined, ...(defaults.model ? { model: defaults.model } : {}), from: 'project' }
      : { engine: undefined, from: 'task' };
  }
  const config = await getConfig();
  const { fallbackSetting, resolveFallbackLaunch } = await import('../agents/fallback-engine.js');
  // The place is read only when it can change the answer: a default that is not Claude (the
  // project's or the global one), or a fallback whose use depends on the host's limit.
  if (!defaults.engine && normalizeEngine(resolveDefaultEngine(config)) === undefined && !fallbackSetting(config)) return { engine: undefined, from: 'global' };
  const host = await resolveTaskLaunchReadOnly(task, params).then((l) => l.host, () => undefined);
  // The project's default engine (and its model) when it set one, else the global one.
  const pick = await inheritedEnginePick(config, defaults, host);
  // A task that already has its conversation continues it on its own engine: nothing falls back.
  const fallback = await taskConversation(task.id).then((c) => c ? null : resolveFallbackLaunch(config, pick.engine, host || undefined), () => null);
  return fallback
    ? { engine: normalizeEngine(fallback.engine), fallback, from: 'fallback' }
    : { engine: normalizeEngine(pick.engine), ...(pick.model ? { model: pick.model } : {}), from: pick.from };
}

/** The task's note of why its session runs on the fallback engine: written at the start, and an
 *  older one taken off when this start runs on the default engine. */
async function noteEngineFallback(task: Task, note: EngineFallbackNote | undefined): Promise<void> {
  if (!note && !task.engine_fallback) return;
  try {
    await updateTaskRaw(task.id, { engine_fallback: note ?? null }, { source: 'task-start', emitEvent: true });
  } catch (error) {
    log.session.warn('fallback engine: the task note was not written', { taskId: task.id, error: String(error) });
  }
}

/** A pick kept on the task, as a replayed start reuses it: the model and subagent model are the entry's, as the config lists it now. */
function reusedPick(kept: NonNullable<Task['engine_pick']>, entry?: { engine: SessionEngine; model?: string; subagent_model?: string }) {
  const { model: _model, subagent_model: _sub, ...rest } = kept;
  const src = entry ?? kept;
  return { ...rest, engine: src.engine, ...(src.model ? { model: src.model } : {}), ...(src.subagent_model ? { subagent_model: src.subagent_model } : {}), reused: true };
}

/**
 * The engine split's pick for this start, or null when it is off or does not apply. The pick
 * is kept on the task and counted at once, so a start that waits (the running-subtask queue,
 * a workspace being made) runs on it when it replays, and a retry after a failed start too.
 */
async function splitPick(task: Task, params: SessionStartParams) {
  // A task that holds a conversation continues it on the engine it has. A session whose spawn
  // failed before a turn is no conversation: its retry keeps the split's pick.
  if ((task.session_id || task.exec_session_id || task.session_ids?.length) && await taskConversation(task.id)) return null;
  const { splitApplies, splitBuildersFor, pickSplitEngine, recordPick, releaseSplitReservation } = await import('../agents/engine-split.js');
  const named = params.engine !== undefined || !!params.effort || (!!params.model && params.model !== 'default');
  // A second start of a task already starting is refused just after this (alreadyStarted): it never picks.
  if (pendingStarts.has(task.id)) return null;
  const { getConfig } = await import('../config-manager.js');
  // A task in a project the split does not share gets no entries, so a pick it kept earlier is not reused either.
  const builders = splitBuildersFor(await getConfig(), task);
  // Reused while the split still lists it: an entry since removed from the config (one that kept
  // failing, say) is not tried again on every retry.
  const kept = task.engine_pick && !named ? builders.find((b) => b.key === task.engine_pick!.key) : undefined;
  if (kept) return reusedPick(task.engine_pick!, kept);
  if (!splitApplies(task, params)) return null;
  if (builders.length < 2) return null;
  // Asked of the host this start would use; placement later moves only to a host that runs the engine.
  const host = await resolveTaskLaunchReadOnly(task, params).then((l) => l.host, () => undefined);
  const { hostEnginesAvailability } = await import('../agents/host-engines.js');
  let answer: Awaited<ReturnType<typeof hostEnginesAvailability>> | undefined;
  const pick = await pickSplitEngine(builders, async (id) => {
    // Dialed (still bounded by its 4 s deadline, then cached): a remote host with no cached answer would
    // otherwise leave every ACP entry out of the split.
    answer ??= await hostEnginesAvailability(host || '__local__');
    const row = answer[id];
    return row ? row.installed : null;
  }, Date.now(), task.id);
  if (!pick) return null;
  const keptPick = { key: pick.key, engine: pick.engine, ...(pick.model ? { model: pick.model } : {}), ...(pick.subagent_model ? { subagent_model: pick.subagent_model } : {}), at: pick.at };
  try {
    // Written only while the task still holds the pick this start read: of two starts at once, the first pick stands.
    const stale = task.engine_pick?.key;
    const wrote = await updateTaskRaw(task.id, { engine_pick: keptPick }, { source: 'task-start', shouldUpdate: (current) => current.engine_pick?.key === stale });
    if (!wrote.changed) {
      const current = await getTask(task.id);
      if (current.engine_pick) {
        // Another start of this task kept its pick first: this one's turn is not taken.
        if (current.engine_pick.key !== pick.key) releaseSplitReservation(task.id, pick.key);
        return reusedPick(current.engine_pick, builders.find((b) => b.key === current.engine_pick!.key));
      }
    }
    await recordPick(pick.key, task.id, pick.at);
  } catch (err) {
    log.session.warn('engine split: could not keep the pick', { taskId: task.id, error: String(err) });
  }
  return pick;
}

/**
 * Start or explicitly wait for capacity. Unpinned automatic starts keep their original request
 * when no host can admit them; named host/folder starts return hosts_full. A person's start
 * remains immediate. The queue is cleared only once a start actually takes over.
 */
const automaticStartFlights = new Map<string, Promise<SessionStartResult>>();

export async function startSessionForTask(params: SessionStartParams): Promise<SessionStartResult> {
  // A person's start from a browser under automation goes on as an agent's (automated-client.ts).
  const { sendSourceOf } = await import('./send-sent-by.js');
  if (params.source && sendSourceOf(params.source) !== params.source) params = { ...params, source: sendSourceOf(params.source) };
  if (params.fixesHost !== undefined && !params.queuedAt) {
    const { checkFixesHost } = await import('./host-relief.js');
    params = { ...params, fixesHost: await checkFixesHost(params.fixesHost, params) };
  }
  const { isAutomaticStart } = await import('./host-admission.js');
  if (params.host !== undefined || params.cwd !== undefined || params.queuedAt || !await isAutomaticStart(params)) return startOrWait(params);
  const task = await getTask(params.taskIdPrefix);
  if (task.session_id || task.exec_session_id || task.session_ids?.length) return startOrWait(params);
  const id = task.id;
  const current = automaticStartFlights.get(id);
  if (current) return current;
  const run = startOrWait({ ...params, taskIdPrefix: id }).finally(() => { if (automaticStartFlights.get(id) === run) automaticStartFlights.delete(id); });
  automaticStartFlights.set(id, run);
  return run;
}

async function startOrWait(params: SessionStartParams): Promise<SessionStartResult> {
  const modeNamed = params.mode !== undefined;
  if (params.callerSid || params.callerUnproven) {
    const { capStartMode } = await import('./delegated-mode.js');
    params = { ...params, mode: await capStartMode(params.callerSid, params.mode, { job: params.callerJob, unproven: params.callerUnproven }) };
  }
  let result: SessionStartResult;
  const picked: StartFacts = { modeNamed };
  // The person's action time, kept through a workspace's replay of this start.
  params = { ...params, requestedAt: params.requestedAt ?? new Date().toISOString() };
  try {
    result = await startSessionForTaskNow(params, picked);
  } catch (err) {
    // A queued start that still waits for the companion's machine: its entry holds all it named.
    if (params.queuedAt && (err as Error | null)?.name === 'CompanionUnreadError') throw err;
    const { HostsFullError, SERVER_STOPPING_REASON } = await import('./host-admission.js');
    if (err instanceof HostsFullError) {
      const d = err.detail;
      // Only an unpinned agent start waits. A replay keeps the original entry when still full. One
      // whose workspace was made meanwhile waits too: it was accepted, and the replay runs there
      // (2026-12-30: it was recorded as failed, and nobody was told).
      const waitingTask = await getTask(d.taskId);
      if (params.host === undefined && params.cwd === undefined && !params.workspace && !params.startAttemptId && !params.queuedAt) {
        const { isAutomaticStart } = await import('./host-admission.js');
        if (await isAutomaticStart(params)) {
          const { waitForHostSlot } = await import('./start-queue.js');
          // A mode kept from an earlier start waits with it, not the caller's own.
          if (picked.asked?.mode) params = { ...params, mode: picked.asked.mode };
          return waitForHostSlot(params, d);
        }
      }
      if (params.queuedAt && waitingTask.start_queue?.wait_for_slot) throw err;
      if (params.queuedAt && waitingTask.start_queue?.wait_for_host) throw err;
      await keepWhatItNamed(picked, d.host, err);
      if (d.reason === SERVER_STOPPING_REASON) {
        const { ServerStoppingError } = await import('../server-stopping.js');
        throw new ServerStoppingError(`Walnut is restarting, so task ${d.taskId} did not start. Retry task_start with this id in a minute.`);
      }
      const why = `${d.label ?? d.host} has no room (${d.reason})`;
      // On the task, where task_get, the Board and its lead read it (review round 6: the reason
      // reached only the caller, and the task sat in To do saying nothing).
      await recordStartRefused(d.taskId, `Did not start: ${clause(why)}.`, d.host);
      const where = d.placement ? ` ${d.placement.charAt(0).toUpperCase()}${d.placement.slice(1)}.` : '';
      throw new HostsFullError(`Task ${d.taskId} did not start: ${clause(why)}.${where} Retry task_start with this id once one of your running `
        + `tasks ends (it keeps the host, folder and settings this start named); when the user asked for it now, pass user_request with their words, which starts it at once.`, d);
    }
    // Work that needs a Mac's tools, with every Mac that could take it out of reach
    // (start-placement.ts): an automatic first start waits for one (capable-host-wait.ts).
    const noMac = err as { forMac?: unknown; outOfReach?: unknown; macWhy?: unknown } | null;
    if (noMac?.forMac === true && Array.isArray(noMac.outOfReach) && noMac.outOfReach.length) {
      const { waitForMac } = await import('./capable-host-wait.js');
      const waiting = await waitForMac(params, noMac.outOfReach as string[], typeof noMac.macWhy === 'string' ? noMac.macWhy : '');
      if (waiting) {
        log.session.info('a start that needs a Mac waits for one', { taskId: waiting.taskId, outOfReach: noMac.outOfReach });
        return waiting;
      }
    }
    await keepWhatItNamed(picked, undefined, err);
    if (picked.split) await nameSplitPickInFailure(err, picked.split);
    throw err;
  }
  if (!result.queued) await (await import('./start-queue.js')).queuedStartOvertaken(result.taskId, params);
  if (!result.queued && picked.companionUnread) (await import('../offline-merge/companion-start-wait.js')).tellRanUnread(result.taskId);
  if (!params.callerSid?.trim()) await (await import('../recent-task-touch.js')).recordRecentTaskTouch(result.taskId, params.source, params.requestedAt);
  return result;
}

/**
 * A start that the split put on an engine and that failed says so, and how to pick another: a
 * retry reuses the pick, so an engine that keeps failing would otherwise be retried forever.
 * Only a start whose engine this call took from the split (never a refusal before that).
 */
async function nameSplitPickInFailure(err: unknown, pick: { engine: SessionEngine; model?: string; subagent_model?: string }): Promise<void> {
  if (!(err instanceof Error) || err.message.includes('engine split')) return;
  const { builderLabel, splitBuilders } = await import('../agents/engine-split.js');
  const { getConfig } = await import('../config-manager.js');
  // Name an engine other than the one that failed: the split's next other entry, else Claude Code.
  const failed = resolveEngine(pick.engine);
  const other = splitBuilders(await getConfig().catch(() => undefined)).map((b) => resolveEngine(b.engine)).find((e) => e !== failed)
    ?? (failed === 'claude' ? undefined : 'claude');
  // Every entry on the same engine (Claude Code on two models): another model is the way out.
  const hint = other ? `retry with engine "${other}" (or another) to choose a different one`
    : 'retry with model, for example "opus", or with another engine, to run it differently';
  try { err.message += ` (This start ran on ${builderLabel(pick)}, the engine split's pick for this task, and a retry uses it again: if that engine is what failed, ${hint}.)`; } catch { /* a read-only message */ }
}

/** A start no host had room for, as the task's last start (unless another start is under way). */
async function recordStartRefused(taskId: string, error: string, host: string): Promise<void> {
  await updateTaskRaw(taskId, (cur) => (cur.last_start?.state === 'starting' || pendingStarts.has(taskId) ? null : {
    last_start: { id: randomUUID(), at: new Date().toISOString(), state: 'failed' as const, error, host },
  }), { source: 'task-start' }).catch(() => null);
}

/** What a start learned on its way, read by startOrWait when it fails. */
interface StartFacts {
  /** The engine split's pick it ran on. */
  split?: { key: string; engine: SessionEngine; model?: string };
  /** The start named its permission mode (the caller's ceiling may have lowered it); false: any mode it has is only the ceiling's. */
  modeNamed: boolean;
  /** The start as asked, once it is a task's own first start whose values are valid (kept-start.ts). */
  asked?: SessionStartParams;
  taskId?: string;
  /** It ran though the companion's machine, which may have started the task, was not read in time. */
  companionUnread?: boolean;
}

/**
 * A start that did not run leaves what it named on the task, so a retry by the task's id runs where
 * this one was to run, as it was to run (kept-start.ts). `host`: the host that refused it, for a
 * start that named only its folder. Never over another start under way.
 */
async function keepWhatItNamed(facts: StartFacts, host: string | undefined, err: unknown): Promise<void> {
  const { asked, taskId } = facts;
  if (!asked || !taskId || err instanceof SessionExistsError || err instanceof QueuedStartGoneError) return;
  try {
    if (host === undefined && asked.host === undefined && asked.cwd !== undefined) {
      host = await resolveTaskLaunchReadOnly(await getTask(taskId), asked, { preview: true }).then((l) => l.host, () => undefined);
    }
    await updateTaskRaw(taskId, (cur) => (cur.last_start?.state === 'starting' || pendingStarts.has(taskId) ? null
      : keptStartFields(cur, asked, host, facts.modeNamed)), { source: 'task-start', emitEvent: true });
  } catch (error) {
    log.session.warn('task start: what the start named was not kept', { taskId, error: String(error) });
  }
}

async function startSessionForTaskNow(params: SessionStartParams, picked: StartFacts = { modeNamed: params.mode !== undefined }): Promise<SessionStartResult> {
  const answerBy = params.answerWithinMs !== undefined ? Date.now() + params.answerWithinMs : undefined;
  // `host: "@ios"` asks for what a host has (host-select.ts): resolved to one host before anything else reads it.
  // One that may wait for a machine that is away keeps its selector through the checks below.
  const selected = await resolveHostSelector(params);
  params = selected.params;
  let task: Task;
  try {
    task = await getTask(params.taskIdPrefix);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('No task found matching')) throw new QuickStartError(message, 404);
    if (message.includes('Ambiguous ID prefix')) throw new QuickStartError(message, 400);
    throw err;
  }
  await refuseStartOfRetiredLead(task, params.callerSid);
  await refuseOrgStartWhileOff(task, params.source, params.callerSid);
  // A router area task runs only in its isolated profile, on this machine, in its own directory.
  const area = await routerAreaStart(task, params);
  if (area) params = area.params;
  // It names no place: it waits in line as such, whatever place is kept for the task.
  const unnamedPlace = params.host === undefined && params.cwd === undefined;
  // A move, a transfer and a confirmed plan bring their own settings; a task that has its conversation continues it.
  const ownStart = !area && !params.ownMove && !params.startAttemptId && params.source !== 'engine-switch' && params.source !== 'transfer'
    && !((task.session_id || task.exec_session_id || task.session_ids?.length) && await taskConversation(task.id));
  if (ownStart) {
    // A mode it did not name is only the caller's own (startOrWait), which a kept one comes before;
    // one looser than the caller's ceiling comes down to it, never a refusal of a mode it did not name.
    const kept = await withKeptStart(task, picked.modeNamed ? params : { ...params, mode: undefined });
    if (kept.mode !== undefined && !picked.modeNamed) {
      const { capStartMode } = await import('./delegated-mode.js');
      kept.mode = await capStartMode(params.callerSid, kept.mode, { implied: true, job: params.callerJob, unproven: params.callerUnproven });
      picked.modeNamed = true;
    }
    params = { ...kept, mode: kept.mode ?? params.mode };
  }
  const keptPlace = unnamedPlace && params.host !== undefined ? { host: params.host, ...(params.cwd !== undefined ? { cwd: params.cwd } : {}) } : undefined;
  if (params.callerSid) {
    const { resolveCaller } = await import('./session-send-core.js');
    const caller = await resolveCaller(params.callerSid);
    if (caller.kind === 'session' && caller.record.taskId) {
      const { mayShareTaskContext } = await import('../router/context-sharing.js');
      if (!await mayShareTaskContext(caller.record.taskId, task.id)) throw areaRefusal('cross_area', 'A router starts no other task, and no other task starts a router. Nothing was started.');
    }
  }
  if (params.source !== 'engine-switch') {
    const { isSwitching } = await import('./engine-switch.js');
    if (isSwitching(task.id)) {
      throw new QuickStartError(`Task ${task.id} is switching engines right now. Continue it with task_send {"to":"${task.id}","text":"..."} in a moment.`, 409);
    }
  }
  // A start for a machine that is away (capable-host-wait.ts), past every check a start answers at
  // once: it waits only when nothing else would refuse it now.
  if (selected.wait) {
    const pending = pendingStarts.get(task.id);
    if (pending !== undefined) throw alreadyStarted(task, pending);
    if (task.phase === 'COMPLETE' || task.last_start?.state === 'starting') throw selected.wait.refusal;
    validateLaunchChoices(params);
    const { waitForCapableHost } = await import('./capable-host-wait.js');
    const waiting = await waitForCapableHost({ ...params, taskIdPrefix: task.id }, selected.wait.outOfReach);
    if (!waiting) throw selected.wait.refusal;
    log.session.info('host selector start waits for a capable host', { selector: params.host, outOfReach: selected.wait.outOfReach, taskId: task.id });
    return waiting;
  }
  // A start on another host for a task whose session's host cannot be reached: the move does it
  // (host-lost.ts), instead of a refusal that names a host nobody can reach.
  if (params.host !== undefined && !params.ownMove && !params.startAttemptId && params.source !== 'engine-switch') {
    const moved = await moveFromLostHost(task, params);
    if (moved) return moved;
  }
  let recovery: { previousStartId: string } | undefined;
  if (params.startAttemptId) {
    if (task.phase === 'COMPLETE') throw new QuickStartError('This task changed. Review the action again.', 409);
    const { validateInboxStartBoundary } = await import('../human-inbox/item-execution.js');
    recovery = await validateInboxStartBoundary(task.id, params.startAttemptId);
    if (task.last_start && ['starting', 'unconfirmed'].includes(task.last_start.state) && recovery?.previousStartId !== task.last_start.id) {
      throw new QuickStartError('This task changed. Review the action again.', 409);
    }
  }
  // Resolved before the duplicate check: on the normal path nothing awaits between
  // that check and taking the slot below, or two concurrent starts both get through.
  // The task's project's launch defaults (project-launch-defaults.ts): a switch or a transfer moves
  // a conversation with its own settings, and an area task is always Claude Code: they take none.
  const defaults = area || params.source === 'engine-switch' || params.source === 'transfer' ? {} : await projectLaunchDefaultsOf(task.project);
  const callerNamedModel = !!params.model && params.model !== 'default';
  // An area task is always Claude Code: neither the engine split nor the install's default engine applies to it.
  // The order: a named engine, the project's default engine, the engine split (engine-split.ts), the default engine.
  const split = !area && params.engine === undefined && !defaults.engine ? await splitPick(task, params) : null;
  // The start as asked, before the split's model is put in: a start that waits for its workspace or a slot replays
  // this, so the replay reuses the kept pick (its model and subagent model) instead of reading a named model.
  const asked = params;
  if (split?.model) params = { ...params, model: split.model };
  // A pick that is the default engine itself (no model of its own) still falls back while that
  // engine is out of usage, as every other new task does (fallback-engine.ts).
  const splitFallback = split && !split.model
    ? await inheritedEngine(task, params, defaults).then((i) => i.fallback && normalizeEngine(i.fallback.note.from) === normalizeEngine(split.engine) ? i : undefined)
    : undefined;
  const inherited = area ? undefined : split ? splitFallback
    : params.engine !== undefined ? undefined : await inheritedEngine(task, params, defaults);
  const engine = params.engine !== undefined ? normalizeEngine(params.engine)
    : inherited?.fallback ? inherited.engine : split ? normalizeEngine(split.engine) : inherited?.engine;
  // The fallback's model rides only this launch (prepareLaunch below): a start that waits for its
  // workspace or a slot replays the start as asked, and decides again then. So do the project's
  // model and mode: the replay reads the project again.
  const fallback = inherited?.fallback;
  // The split's subagent model rides only the split's own Claude Code launch: a fallback (a usage limit changed the
  // leader's model or engine) and another engine leave it behind.
  const subagentModel = params.source === 'engine-switch' ? params.subagentModel : split?.subagent_model && !fallback && !isAcpEngine(resolveEngine(engine)) ? split.subagent_model : undefined;
  const inheritedModel = fallback?.model ?? inherited?.model;
  const projectMode = params.mode === undefined ? defaults.mode : undefined;
  const launchSource: LaunchSourceRecord = {
    // The split's pick and an area task's Claude Code are the global settings', as the default engine is.
    engine: inherited?.from ?? (params.engine !== undefined ? 'task' : 'global'),
    // An engine named alone runs its own default model: no one picked that.
    model: !inherited || inherited.from === 'task' ? (callerNamedModel ? 'task' : 'global')
      : fallback ? 'fallback' : inherited.model ? 'project' : 'global',
    mode: params.mode !== undefined ? 'task' : projectMode ? 'project' : 'global',
  };
  const usedProject = Object.values(launchSource).includes('project');
  if (usedProject && task.project) launchSource.project = task.project;
  const pending = pendingStarts.get(task.id);
  if (pending !== undefined) throw alreadyStarted(task, pending);
  // Declared to relieve a host now: what waited in the queue as an ordinary start need not.
  if (task.start_queue?.wait_for_slot && !params.queuedAt && unnamedPlace && params.fixesHost === undefined) {
    const { isAutomaticStart } = await import('./host-admission.js');
    if (await isAutomaticStart(params, task)) {
      const { queuedStartResult } = await import('./start-queue.js');
      return queuedStartResult(task);
    }
  }
  // A frozen human plan cannot authorize a later workspace launch with different settings.
  if (params.startAttemptId) requireFrozenWorkspaceReady(task, params);
  // A start that waits for a workspace replays these later; a bad one fails now.
  validateLaunchChoices(params);
  if (ownStart) { picked.asked = asked; picked.taskId = task.id; }
  // Work to relieve an overloaded host starts at once (host-relief.ts): on another host with room, else in
  // that host's one reserved slot. In no workspace: it is not made on a host with no room.
  const relief = await import('./host-relief.js');
  if (params.fixesHost !== undefined) await relief.recordFixesHost(task, params.fixesHost);
  // The cloud companion's machine may have started it while this Mac was away: its journal first (offline-merge/companion-start-wait.ts).
  if (!area && !params.ownMove && !(params.byPerson && params.queuedAt)) {
    const { CompanionUnreadError, INLINE_WAIT_MS, companionStartWait } = await import('../offline-merge/companion-start-wait.js');
    const step = await companionStartWait(task, params.queuedAt ? 0 : INLINE_WAIT_MS);
    if (step === 'wait') {
      const unread = new CompanionUnreadError(task.id);
      if (params.queuedAt) throw unread;
      if (params.startAttemptId) throw new QuickStartError(unread.message, 503);
      const { queueStart } = await import('./start-queue.js');
      return queueStart(asked, task.id, { ...unread.on, wait: 'companion' });
    }
    picked.companionUnread = step === 'go-unread';
  }
  const reliefPlan = ownStart ? await relief.reliefPlanFor(task, params, engine, !unnamedPlace) : undefined;
  if (reliefPlan && reliefPlan.how !== 'usual') {
    params = { ...params, host: reliefPlan.host, noWorkspace: true, workspace: undefined, ...(unnamedPlace ? { cwd: undefined } : {}) };
  }
  // A pod of its own (core/pods/start.ts), before a workspace or placement by load is thought of.
  let podNote: string | undefined;
  if (!area) {
    const { podStart } = await import('../pods/start.js');
    const pod = await podStart(task, params, engine);
    if (pod.how === 'wait') {
      const { queueStart } = await import('./start-queue.js');
      return queueStart(asked, task.id, { host: pod.host, reason: pod.reason, wait: 'pod' });
    }
    if (pod.how === 'place') params = { ...params, host: pod.host, cwd: pod.cwd, noWorkspace: true, workspace: undefined };
    else if (params.host?.startsWith('pod:')) params = { ...params, host: undefined };
    if (pod.how === 'none') podNote = pod.lead;
  }
  const workspaceFull: { refusal?: HostsFullError } = {};
  if (params.workspace) {
    const made = await startInNewWorkspace(task, asked, params.workspace);
    if (made) return made;
  } else if (!area && !(reliefPlan && reliefPlan.how !== 'usual')) {
    const made = await startInDefaultWorkspace(task, asked, (refusal) => { workspaceFull.refusal = refusal; });
    if (made) return made;
    // The host was asked meanwhile: read the task again, another start may have changed it.
    if (made === null) task = await getTask(task.id);
  }
  if (!area && willDeferStart(task, params)) {
    // Its host's slot is taken when the workspace is ready and the start runs (manager.ts).
    await checkUserRequest(task, params.callerSid, params.userRequest);
    const deferred = await deferTaskStart(task, asked);
    if (deferred) return { ...deferred, applied: pendingApplied(asked) };
  }
  // A start the cloud companion owes has its id from there (offline-merge/companion-start-wait.ts keptStartSid).
  const sid = engineCaps(engine).idProvisioning === 'provider-issued' ? undefined : keptStartSid(task.id) ?? randomUUID();
  const runtimeId = sid ?? `acp-${randomUUID()}`;
  // Take the slot as soon as the task id is normalized; waiting on the disk or the runner must not allow a duplicate start.
  pendingStarts.set(task.id, sid ?? '');
  let releaseOnReturn = true;
  // The start's host slot (host-admission.ts): `holdMs` keeps it counted that long after.
  let releaseAdmission: (holdMs?: number) => void = () => {};
  // A spawn whose confirmation timed out still runs on: its slot is held until it settles.
  let spawnStill: Promise<unknown> | undefined;
  let spawnFailed = false;
  try {
    await checkUserRequest(task, params.callerSid, params.userRequest);
    const records = await getSessionsForTask(task.id);
    // Before anything below may cancel, retire, unarchive or resume one of them.
    if (area) refuseForeignAreaSessions(task, area.area, records);
    const live = records.find((s) => !s.archived && LIVE_STATUSES.has(s.process_status));
    const previous = records.find((s) => s.claudeSessionId === task.last_start?.session_id);
    const interrupted = (record: typeof previous) => !!record && record.claudeSessionId === task.last_start?.session_id
      && ['awaiting_spawn', 'spawn_outcome_unknown'].includes(record.status_reason ?? '');
    if (live && (recovery ? !interrupted(live) : live.status_reason !== 'awaiting_spawn')) {
      throw alreadyStarted(task, live.claudeSessionId);
    }
    if (recovery) {
      const conversation = await taskConversation(task.id);
      if (conversation && !interrupted(conversation)) throw alreadyStarted(task, conversation.claudeSessionId);
      const { validateInboxStartBoundary } = await import('../human-inbox/item-execution.js');
      const authorized = await validateInboxStartBoundary(task.id, params.startAttemptId!);
      if (authorized?.previousStartId !== task.last_start?.id) throw new QuickStartError('This task changed. Review the action again.', 409);
      // Only a confirmed recovery may cancel the old host's pending start. Keep
      // its row unchanged until the final frozen-plan check and task CAS.
      await cancelUnconfirmedStart(task, previous, true);
    } else {
      const previousConfirmed = previous && (previous.pid || previous.outputFile);
      if (live || (!previousConfirmed && (task.last_start?.state === 'unconfirmed' || task.last_start?.state === 'starting'))) {
        if (params.startAttemptId || params.source === 'human-inbox') throw new QuickStartError('The previous start needs an explicitly confirmed recovery.', 409);
        await cancelUnconfirmedStart(task, live ?? previous);
      }
    }
    // One session per task: a task that already holds a conversation continues it.
    const conversation = recovery ? undefined : await taskConversation(task.id, { retire: true });
    if (conversation) {
      if (params.startAttemptId) throw new QuickStartError('This task changed. Review the action again.', 409);
      if (params.withCreate) {
        log.session.info('task start: the create this start belongs to started the task already', { taskId: task.id, sessionId: conversation.claudeSessionId });
        return { taskId: task.id, title: task.title, sessionId: conversation.claudeSessionId, started: true, applied: [] };
      }
      refuseDifferentPlace(task, conversation, params);
      // A conversation with no live session resumes into a new process: an automatic one takes a
      // slot on its host like a first start, and fails when that host is full.
      let resumeSlot: ((holdMs?: number) => void) | undefined;
      if (!LIVE_STATUSES.has(conversation.process_status)) {
        const { admitHostStart, isAutomaticStart, meansHost } = await import('./host-admission.js');
        if (await isAutomaticStart(params, task)) {
          const host = conversation.host || '__local__';
          // Work that relieves this very host takes its one reserve when it is full (host-relief.ts).
          if (meansHost(task.relief?.host, host)) resumeSlot = await (await import('./host-relief.js')).takeReliefSlot(task.id, host, { automatic: true });
          else resumeSlot = await admitHostStart(task.id, conversation.host, { automatic: true,
            respectWaiting: !params.queuedAt && unnamedPlace });
        } else if (params.userRequest?.trim() || params.byPerson || params.ownMove || (await import('./send-sent-by.js')).isPersonSource(params.source)) {
          // The user's own start waits for no room, its message included (resume-pace.ts).
          await (await import('./resume-pace.js')).personLetsGo(conversation.claudeSessionId);
        }
      }
      const sent = await continueTaskConversation(conversation, {
        text: params.message?.trim() || task.description || `Working on task: ${task.title}`,
        ...(params.messageId ? { messageId: params.messageId } : {}),
        callerSid: params.callerSid, ...(params.callerJob ? { callerJob: params.callerJob } : {}),
        ...(params.callerProgram ? { callerProgram: params.callerProgram } : {}),
        source: keptStartSource(params), startSource: params.source, expectReply: params.expectReply, replyTimeoutSecs: params.replyTimeoutSecs,
        ...(params.handsOn ? { handsOn: params.handsOn } : {}),
      }).then((r) => { resumeSlot?.(SLOT_HOLD_MS); return r; }, (e: unknown) => { resumeSlot?.(0); throw e; });
      return {
        taskId: task.id, title: task.title, sessionId: sent.sessionId, requestId: sent.requestId, started: true, continued: true, applied: [],
        ...(sent.waits ? { waits: sent.waits } : {}),
        ...(sent.personStoppedAt ? { personStoppedAt: sent.personStoppedAt } : {}), ...(sent.handedOn ? { handedOn: sent.handedOn } : {}), ...(sent.handOnRefused ? { handOnRefused: sent.handOnRefused } : {}),
      };
    }
    // The start's own checks first: nothing is placed or set up on a host for a start refused here.
    let callerSessionId: string | undefined;
    // Its task: what that task still owes is handed on with this start's request.
    let callerTaskId: string | undefined;
    let requestId: string | undefined;
    if (params.handsOn !== undefined && !/^rq-[a-f0-9]{6,}$/.test(params.handsOn)) throw new QuickStartError('hands_on must be an rq-… id', 400);
    if (params.handsOn && params.expectReply === false) throw new QuickStartError('hands_on needs a reply request: leave expect_reply on', 400);
    // Resolved once: the reply request needs the caller, and so does the team's note of an ask.
    // A fire-and-forget start that names no caller resolves nothing.
    const { resolveCaller } = await import('./session-send-core.js');
    const caller = params.expectReply !== false || params.callerSid ? await resolveCaller(params.callerSid) : undefined;
    if (params.expectReply !== false) {
      if (!caller || caller.kind !== 'session') {
        if (params.expectReply === true || params.handsOn) throw new QuickStartError('expect_reply needs a session caller', 400);
      } else {
        callerSessionId = caller.record.claudeSessionId;
        callerTaskId = caller.record.taskId || undefined;
        // A start up the org reports, as a send does (reply-direction.ts): no request unless asked.
        if (params.expectReply === undefined && !params.handsOn) {
          const { goesUp } = await import('./reply-direction.js');
          if (await goesUp(callerTaskId, task.id).catch(() => false)) callerSessionId = undefined;
        }
      }
    }
    const launch = await prepareLaunch(task, {
      ...params, engine, ...(inheritedModel ? { model: inheritedModel } : {}), ...(projectMode ? { mode: projectMode } : {}),
    }, area);
    if (reliefPlan?.full && (launch.host || '__local__') !== reliefPlan.fixes && launch.message.trim()) {
      launch.message = `${await relief.reliefLine(reliefPlan.fixes, launch.host || '__local__', reliefPlan.full)}\n\n${launch.message}`;
    }
    // Moved here before it started (transfer/move-unstarted.ts): what went along and what did not leads its first message.
    if (params.source !== 'engine-switch' && launch.message.trim()) {
      const { movedHereNote } = await import('../transfer/start-host.js');
      launch.message = movedHereNote(task, launch.host) + launch.message;
    }
    launchSource.started = {
      engine: resolveEngine(engine), ...(launch.model ? { model: launch.model } : {}), ...(launch.mode ? { mode: launch.mode as SessionMode } : {}),
    };
    // An engine switch's own start leaves the note to the switch: it clears it once it is done.
    if (params.source !== 'engine-switch') await noteEngineFallback(task, fallback?.note);
    // A first start that names no host goes where there is room (start-placement.ts); an area task
    // stays here. One that runs on the fallback stays where the default engine is out of usage: the
    // decision was its. Both still ask the Mac rule (start-placement.ts PLACEMENT_SKIPS).
    // A slot on the host it runs on; an automatic start fails when that host is full (its caller
    // reads why). A move takes its slot on the target before anything is set up there (review
    // round 3: a refused start left a new clone behind on every try). Nothing waits here, so
    // nothing holds the task while a person's own start goes at once (review round 5).
    const { admitHostStart, isAutomaticStart, HostsFullError } = await import('./host-admission.js');
    const automatic = await isAutomaticStart(params, task);
    const slotOpts = { automatic, respectWaiting: automatic && (!reliefPlan || reliefPlan.how === 'usual') && !params.queuedAt && unnamedPlace && !params.workspace && !(task.workspace && !task.workspace.left) && !params.startAttemptId };
    let moveSlot: ((holdMs?: number) => void) | undefined;
    const { placeStartByLoad } = await import('./start-placement.js');
    // Placement keeps its own deadline (a start never hangs), inside a move's link wait too.
    const { noLinkWait } = await import('../transfer/link-wait.js');
    const placement = await noLinkWait(() => placeStartByLoad(task, params, launch, engine, {
      admit: async (host) => (moveSlot = await admitHostStart(task.id, host, slotOpts)),
      ...(area ? { skip: 'router-area' as const } : fallback ? { skip: 'engine-fallback' as const } : {}),
    }));
    if (placement?.moved && moveSlot) releaseAdmission = moveSlot;
    else {
      moveSlot?.(0);
      try {
        releaseAdmission = reliefPlan?.how === 'here' ? await relief.takeReliefSlot(task.id, reliefPlan.host, slotOpts)
          : await admitHostStart(task.id, launch.host, slotOpts);
        // Room came only after its own workspace was refused for none: it asks again and gets both,
        // never a start in the shared folder (2026-12-30: two seconds apart).
        if (workspaceFull.refusal?.detail.host === (launch.host || '__local__')) {
          releaseAdmission(0);
          throw workspaceFull.refusal;
        }
      } catch (err) {
        // Why no other host took it, in placement's words (review round 6: the answer said every
        // host was full when one had room but no checkout, or none was looked at).
        if (err instanceof HostsFullError) {
          err.detail.placement = placement && !placement.moved ? placement.reason
            : 'Walnut did not look for another host: this start keeps its host (it names its host or folder, or what it needs is only there)';
        }
        throw err;
      }
    }
    const attempt: NonNullable<Task['last_start']> = {
      id: params.startAttemptId ?? randomUUID(), at: new Date().toISOString(), state: 'starting',
      session_id: sid, runtime_id: runtimeId, host: launch.host || '__local__', engine,
    };
    if (params.startAttemptId) {
      const { validateInboxStartBoundary } = await import('../human-inbox/item-execution.js');
      await validateInboxStartBoundary(task.id, params.startAttemptId);
    }
    // A VP, lead or router runs where this start puts it: its next start that names no host goes there too.
    // Main or an ask records it once it runs, or ran, on another host than the data folder's.
    const { hasFolderRule, runsInOwnFolder } = await import('./org-own-folder.js');
    const nodePlace = runsInOwnFolder(task) || (hasFolderRule(task) && (launch.host || task.node_place)) ? nodeRecord(launch.host || '__local__') : {};
    // What it named goes with the claim: a spawn that fails, or a server that dies under it, leaves it for the retry.
    const claimed = await withInboxStartAuthorization(task.id, params.startAttemptId, () => updateTaskRaw(task.id, {
      ...(ownStart ? keptStartFields(task, asked, launch.host || '__local__', picked.modeNamed) : {}), last_start: attempt, launch_source: launchSource, ...nodePlace, ...(params.queuedAt ? { start_queue: null as never } : {}), }, {
      source: 'task-start', shouldUpdate: (current) => current.last_start?.id === task.last_start?.id
        && (!params.queuedAt || current.start_queue?.at === params.queuedAt)
        && (!params.startAttemptId || stableJson(current.last_start) === stableJson(task.last_start)
          && current.phase !== 'COMPLETE' && current.phase === task.phase && current.cwd === task.cwd && stableJson(current.cwd_place ?? null) === stableJson(task.cwd_place ?? null) && current.project === task.project),
    }));
    if (!claimed.changed) {
      if (params.queuedAt && !(await getTask(task.id).catch(() => null))?.start_queue) {
        throw new QueuedStartGoneError(`Task ${task.id}'s queued start was cancelled before it began; nothing started.`);
      }
      throw new QuickStartError(`Task ${task.id} changed before its start could be recorded. Read task_get before retrying.`, 409);
    }
    picked.asked = undefined; // the claim holds it
    const settle = async (updates: Partial<NonNullable<Task['last_start']>>) => {
      try {
        // A failed start is counted for good: a later start replaces last_start, and the comparison
        // (engine-compare.ts) must still see that this task's engine once failed to start.
        await updateTaskRaw(task.id, (current) => ({ last_start: { ...attempt, ...updates },
          // It has its session now: what was kept for its start is done.
          ...(updates.state === 'started' ? usedUpStart(current) : {}),
          // Once per attempt: a failure is settled both where the launch rejects and in the outer catch.
          ...(updates.state === 'failed' && current.last_start?.state !== 'failed' ? { start_failures: (current.start_failures ?? 0) + 1 } : {}) }),
          { source: 'task-start', shouldUpdate: (current) => current.last_start?.id === attempt.id });
      } catch (error) {
        log.session.error('Failed to persist task start outcome', { taskId: task.id, attemptId: attempt.id, error: String(error) });
      }
    };
    let seeded = false;
    // Until the session starts on the message, no edge of the task speaks for its request.
    let delivered: (() => void) | undefined;
    // A start is an ask too: one from outside the task's team is its VP's to know, as a message is
    // (team-asks.ts; org_send `task` starts a team task that has no session), and a leader's
    // direction is the worker's leader's (org/direction-notice.ts). Told once the start is under
    // way, under the id it got (an engine may assign it only then): never for a start that failed.
    let toldTeam = false;
    // What he typed to start it is his words in the task like every later message (user-asks.ts), once the
    // session has them: started, its answer late, or its first line sent again by restart recovery.
    let filedHisStart = false;
    const fileHisStart = (startedSid: string | null | undefined): void => {
      if (filedHisStart || area || !params.message?.trim()) return;
      filedHisStart = true;
      const message = params.message;
      void keepStoreWork(import('./user-asks.js').then((m) => m.fileLaunchWords({
        taskId: task.id, message, source: params.source, callerSid: params.callerSid, key: `start:${runtimeId}`, ...(startedSid ? { sid: startedSid } : {}),
      })));
    };
    const tellTeam = (startedSid: string | null | undefined): void => {
      if (toldTeam || !startedSid || area || caller?.kind !== 'session' || !launch.message) return;
      toldTeam = true;
      const words = launch.message;
      void (async () => {
        const { buildPeerWrapper } = await import('../peers/peer-wrapper.js');
        const { senderTitleOf } = await import('../peers/sender-name.js');
        const envelope = buildPeerWrapper(words, {
          title: await senderTitleOf(caller.record), shortId: caller.record.claudeSessionId.slice(0, 8),
          sessionId: caller.record.claudeSessionId, taskId: caller.record.taskId, host: 'local',
          ...(requestId ? { requestId } : {}),
        });
        const { noteTeamAsk } = await import('../org/team-asks.js');
        await noteTeamAsk(startedSid, words, envelope, 'peer', `qm-start-${attempt.id}`, undefined, task.id);
      })().catch(() => {});
    };
    const result: SessionStartResult = { taskId: task.id, title: task.title, sessionId: sid, requestId, started: false,
      applied: appliedLaunchFields(task, params, launch), ...(reliefPlan?.how === 'elsewhere' ? { placement: { host: launch.host ?? '', from: reliefPlan.fixes, moved: true, reason: `the host it relieves is overloaded (${reliefPlan.full})`, cwd: launch.cwd } } : placement ? { placement } : {}), ...(keptPlace ? { keptPlace } : {}),
      ...(fallback ? { fallback: fallback.note } : {}),
    ...(split ? { enginePick: split } : {}) };
    // From here the start is the engine's to make: a failure from now on may be the engine's own.
    if (split) picked.split = split;
    const work = (async (): Promise<SessionStartResult> => {
      try {
        if (recovery && previous) {
          await updateSessionRecord(previous.claudeSessionId, { process_status: 'error', status_reason: 'api_error', status_changed_by: 'session-runner' });
          await detachTaskSession(task.id, previous.claudeSessionId, 'confirmed recovery cancelled the previous pending start');
        }
        // The words as the starter wrote them: the session's first line frames them (send-frame.ts).
        const startBody = launch.message;
        let replyTrailer = '';
        if (callerSessionId) {
          const { createSessionRequest, buildReplyTrailer, sameAskerOpen } = await import('../session-requests.js');
          const request = await createSessionRequest({
            fromSessionId: callerSessionId, ...(callerTaskId ? { fromTaskId: callerTaskId } : {}), ...(sid ? { toSessionId: sid } : {}),
            toTaskId: task.id, text: launch.message, replyTimeoutSecs: params.replyTimeoutSecs,
            implicit: params.expectReply === undefined, kind: 'start',
            ...(params.handsOn ? { handsOn: [params.handsOn] } : {}),
          });
          const { noteRequestDelivering } = await import('./undelivered-requests.js');
          delivered = noteRequestDelivering(request.id);
          if (request.carries?.length) result.handedOn = request.carries;
          if (request.handOnRefused?.length) result.handOnRefused = request.handOnRefused;
          requestId = request.id;
          result.requestId = request.id;
          replyTrailer = buildReplyTrailer(request, await sameAskerOpen(request));
          launch.message += `\n${replyTrailer}`;
        }
        if (sid) {
          await createSessionRecord(sid, task.id, task.project ?? '', launch.cwd, {
            title: task.title, host: launch.host, ...namedModeFields(launch.mode as SessionMode | undefined),
            ...(launch.effort ? { effort: launch.effort } : {}),
            ...(subagentModel ? { subagentModel } : {}),
            ...(launch.profile ? { profile: launch.profile } : {}),
            engine, initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn',
            ...(startBody.trim() ? {} : { startedIdle: true }),
          });
          // A person named this VP's or lead's folder: its later spawns keep it (org-own-folder.ts).
          if ('cwdByPerson' in launch && launch.cwdByPerson) await updateSessionRecord(sid, { cwdByPerson: launch.cwdByPerson });
          seeded = true;
          await linkSession(task.id, sid);
        }
        const { sessionRunner } = await import('../../providers/claude-code-session.js');
        // The first line says who started the task: a session's peer note, or Walnut's, never a person's typing.
        const { frameStartText } = await import('./send-frame.js');
        const { frameAsWalnut, readsAsPerson, framingCallerOf } = await import('./send-frame.js');
        // An engine switch attributes its own first line (engine-switch.ts prepare): the person's words as
        // theirs, an agent's framed, and Walnut's carried context as a hint block a display takes off.
        // The outside program that created this task, proved by its sender key, named as its stamp names
        // it (core/program-owner.ts ownerOf). Never for a session, an App or a vouched job, whatever the route read.
        const programStarter = caller?.kind === 'session' || (caller?.kind === 'external' && caller.app) || params.callerJob
          ? undefined : await ownerOf(task, params.callerProgram);
        // Escaped as a queued send is (hints/hint-format.ts): a pasted Walnut block stays plain words.
        const { escapeHintTags } = await import('../hints/hint-format.js');
        const framedStart = params.source === 'engine-switch' ? startBody : frameStartText(params.builtMessage ?? escapeHintTags(startBody), {
          source: params.message?.trim() ? params.source : 'task-description', ...(params.callerSid ? { callerSid: params.callerSid } : {}),
          // A plugin job its host vouched for: its App's job starts the task (send-frame.ts), never "Walnut (caller:external)".
          ...(caller?.kind === 'external' && !caller.app && params.callerJob ? { job: params.callerJob } : {}),
          ...(programStarter ? { program: programStarter } : {}),
          ...(caller?.kind === 'session' ? { caller: await framingCallerOf(caller.record) } : {}), ...(requestId ? { requestId } : {}),
        });
        let firstMessage = framedStart + (replyTrailer ? `\n${replyTrailer}` : '');
        // The reply trailer after an envelope that is not the request's own reads as typed words: it is
        // framed on its own, and an envelope already there is never wrapped a second time (send-frame.ts).
        if (replyTrailer && readsAsPerson(firstMessage)) {
          firstMessage = readsAsPerson(framedStart) ? frameAsWalnut(firstMessage, params.source) : `${framedStart}\n\n${frameAsWalnut(replyTrailer, params.source)}`;
        }
        // The first message carries what an App gave the task (its state, an AI-only brief) as every
        // later one does: it does not pass the queue (app-state.ts; the brief leads the line). A
        // provider-issued id (an ACP engine) is known only once it started: told under it then. A
        // start with no message (an idle engine switch) runs no turn: the next message carries it.
        const { pendingAppState } = await import('./app-state.js');
        const appState = !area && firstMessage.trim() ? await pendingAppState(runtimeId, firstMessage, Date.now(), { taskId: task.id }) : null;
        // The briefs lead; the App's notes follow a person's words, as on every send (person-words-first.ts).
        if (appState) {
          const person = (await import('./send-sent-by.js')).isPersonSource(params.source);
          firstMessage = person
            ? [appState.briefs, firstMessage, appState.notes].filter(Boolean).join('\n\n')
            : `${appState.text}\n\n${firstMessage}`;
        }
        // Why it runs here and not in the pod it asked for: Walnut's words, after the message and apart from it.
        if (podNote && firstMessage.trim()) firstMessage = `${firstMessage}\n\n${frameAsWalnut(podNote, 'task-start')}`;
        const starting = spawnStill = sessionRunner.startSession({ ...launch, ...(subagentModel ? { subagentModel } : {}), message: firstMessage, namingMessage: startBody, attributed: true, attributionSource: params.source, preassignedSessionId: sid, runtimeId: sid ? undefined : runtimeId, waitForSpawn: true, ...(params.firstLineUuid && firstMessage.trim() ? { firstLineUuid: params.firstLineUuid } : {}), ...(params.codexPreset && params.source === 'engine-switch' ? { codexPreset: params.codexPreset } : {}), ...(params.forkedFromSessionId && params.source === 'engine-switch' ? { forkedFromSessionId: params.forkedFromSessionId, ...(params.forkCut?.rewoundAtMessageUuid ? { resumeSessionAtMessageUuid: params.forkCut.rewoundAtMessageUuid, ...(params.forkCut.rewoundAtRowId ? { rewoundAtRowId: params.forkCut.rewoundAtRowId } : {}) } : {}) } : {}) }).then(async (ready) => {
          appState?.markTold(ready.claudeSessionId);
          tellTeam(ready.claudeSessionId);
          fileHisStart(ready.claudeSessionId);
          await settle({ state: 'started', session_id: ready.claudeSessionId });
          return { ...result, sessionId: ready.claudeSessionId, started: true };
        }, async (error) => {
          appState?.release();
          const instead = await startedElsewhere(task, sid, params, requestId);
          if (instead) return { ...result, ...instead };
          await settle({ state: isDaemonCommandOutcomeUnknown(error) ? 'unconfirmed' : 'failed', error: String(error) });
          throw error;
        });
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([starting, new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error('daemon command timeout: task start confirmation (120000ms)')), 120_000);
          })]);
        } finally {
          if (deadline) clearTimeout(deadline);
          delivered?.();
        }
      } catch (err) {
        delivered?.();
        const message = err instanceof Error ? err.message : String(err);
        // A timeout does not prove the process never started; keep the start record and let the normal state reconciliation path confirm it.
        const uncertain = isDaemonCommandOutcomeUnknown(err);
        // Its host could not be reached and restart recovery sends the first line again
        // once it answers (sessions/start-recovery.ts): a start under way, not a failure
        // for its caller or its asker. The runner took it on before it reported the failure.
        const recovering = !uncertain && !!sid && await recoveryHolds(sid);
        if (recovering) {
          tellTeam(sid); // under way: recovery sends its first line again
          fileHisStart(sid);
          log.session.info('task start: its host could not be reached; restart recovery starts it again', { taskId: task.id, sessionId: sid, error: message.slice(0, 200) });
          await settle({ state: 'unconfirmed', error: message });
          // Not left at awaiting_spawn: the session did not start, and its host is the reason.
          if (seeded) {
            await updateSessionRecord(sid, {
              process_status: 'error', errorMessage: message,
              status_reason: 'remote_unreachable', status_changed_by: 'session-runner', errorKind: 'infra' as const,
            }).catch(() => {});
          }
          return { ...result, sessionId: sid, started: false, starting: true };
        }
        if (!uncertain) spawnFailed = true;
        // Its answer timed out: the process may well be running (and is told once if it answers late).
        else { tellTeam(sid); fileHisStart(sid); }
        await settle({ state: uncertain ? 'unconfirmed' : 'failed', error: message });
        if (seeded && sid) {
          await updateSessionRecord(sid, {
            process_status: 'error', errorMessage: message,
            status_reason: uncertain ? 'spawn_outcome_unknown' : 'api_error', status_changed_by: 'session-runner',
            ...(uncertain ? { errorKind: 'infra' as const } : {}),
          }).catch(() => {});
        }
        if (requestId && !uncertain) {
          const { getSessionRequest } = await import('../session-requests.js');
          const { notifyRequesterFallback } = await import('./session-request-notify.js');
          const request = await getSessionRequest(requestId);
          if (request) await notifyRequesterFallback(request, 'error');
        }
        // Taken on: its machine is asked, and given the start again if it never had it.
        if (uncertain) return sid && await recoveryHolds(sid) ? { ...result, starting: true } : result;
        // A setting refused it (engines.codex, say): a retry fails the same way until the setting is changed.
        if (classifyDeliveryFailure(err).code === 'engine_config') {
          // The setting's own error rides as the cause: an engine switch says it in its own words (engine-switch-setting.ts).
          throw Object.assign(new QuickStartError(`Task ${task.id} could not start: ${clause(message)}. A setting stops it, so a retry fails the same way until that setting is changed; then retry task_start with the same id.`, 422, { code: 'engine_config' }), { cause: err });
        }
        // An engine's CLI that is not signed in keeps its kind and facts (the body, and the cause):
        // the caller (an engine switch, a route) says it as the sign-in it is.
        const signIn = engineSignInOf(err);
        const failure = new QuickStartError(`Task ${task.id} could not start: ${clause(message)}. Fix the cause and retry task_start with the same id.`,
          502, signIn ? { code: SIGN_IN_REQUIRED, signIn: signIn.signIn } : undefined);
        throw Object.assign(failure, { cause: err });
      } finally {
        delivered?.();
        pendingStarts.delete(task.id);
        // A started session is counted by its record from now on, and its
        // slot stays held a minute so a record not yet marked running is never counted as none;
        // a failed spawn gives it back now; one whose answer timed out keeps it until the spawn
        // settles (at most 10 minutes), as the process may still come up.
        if (spawnFailed || !spawnStill) releaseAdmission(0);
        else {
          const release = releaseAdmission;
          const cap = setTimeout(() => release(0), 10 * 60_000);
          cap.unref?.();
          // A spawn whose own answer was lost (the link dropped, the daemon's reply timed out)
          // may still come up: it keeps the slot until the cap.
          void spawnStill.then(() => { clearTimeout(cap); release(SLOT_HOLD_MS); }, (e: unknown) => {
            if (isDaemonCommandOutcomeUnknown(e)) return;
            clearTimeout(cap);
            release(0);
          });
        }
      }
    })();
    releaseOnReturn = false;
    if (params.awaitStart) return await work;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<SessionStartResult>((resolve) => {
          timer = setTimeout(() => resolve({ ...result, starting: true }), answerBy !== undefined ? Math.max(0, answerBy - Date.now()) : START_RESPONSE_BUDGET_MS);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } finally {
    if (releaseOnReturn) {
      pendingStarts.delete(task.id);
      releaseAdmission();
    }
  }
}

const LOCAL_ALIASES = new Set(['', 'local', '__local__']);

/**
 * The task's session (a live one, else its conversation) runs on another host than the start
 * names, and that host is gone (host-lost.ts hostGone): task_move's path carries the task
 * there, the old session stopped here, and the start's own message then goes to the new
 * session the usual way (a reply request, hands_on, the task's description when it names no
 * message). Null when there is no such session, its host is not gone, or it runs on an ACP
 * engine (whose worker could not be stopped once its host is back): the usual refusal.
 */
export async function moveFromLostHost(task: Task, params: SessionStartParams): Promise<SessionStartResult | null> {
  const records = await getSessionsForTask(task.id);
  const anchor = records.find((s) => !s.archived && LIVE_STATUSES.has(s.process_status)) ?? await taskConversation(task.id).catch(() => undefined);
  if (!anchor || sameHost(params.host, anchor.host) || isAcpEngine(anchor.engine)) return null;
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  if (getConnectedDaemonConnection(anchor.host || '__local__')) return null;
  const { hostGone } = await import('./host-lost.js');
  const gone = await hostGone(anchor.host, { target: params.host });
  if (!gone.gone) {
    if (!gone.unreachable) return null;
    log.session.info('task start: the session host does not answer, but it is not gone', { taskId: task.id, from: anchor.host, why: gone.why });
    throw new QuickStartError(`This task's session runs on ${anchor.host}, which does not answer, and it cannot move to ${params.host || thisMachine()} yet: ${clause(gone.why)}.`, 409, { code: 'host_unreachable', host: anchor.host });
  }
  if (params.callerSid || params.callerUnproven) {
    const { PRIVATE_NEEDS_OK, refusePrivateMove } = await import('../transfer/private-consent.js');
    const { normalizeHost } = await import('../transfer/planner.js');
    const refusal = await refusePrivateMove(task, normalizeHost(params.host), params.userRequest);
    if (refusal) throw new QuickStartError(refusal, 403, { error: refusal, code: PRIVATE_NEEDS_OK });
  }
  log.session.warn('task start: the task\'s session host is gone; moving it instead', { taskId: task.id, from: anchor.host, to: params.host, error: gone.error });
  const { requestEngineSwitch, EngineSwitchError } = await import('./engine-switch.js');
  let moved: Awaited<ReturnType<typeof requestEngineSwitch>>;
  try {
    // No message: the carried context waits for the start's message, sent below.
    moved = await requestEngineSwitch({
      taskId: task.id, engine: (params.engine !== undefined ? normalizeEngine(params.engine) : undefined) ?? resolveEngine(anchor.engine),
      host: params.host, message: '', source: params.source,
      ...(params.callerSid ? { callerSid: params.callerSid } : {}), callerUnproven: params.callerUnproven, ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { effort: params.effort } : {}), ...(params.userRequest ? { userWords: params.userRequest } : {}),
    });
  } catch (err) {
    if (err instanceof EngineSwitchError) throw new QuickStartError(err.message, err.status, { error: err.message, code: err.code });
    throw err;
  }
  const hostLost = { from: anchor.host || '__local__', fromSessionId: anchor.claudeSessionId, error: gone.error };
  const record = moved.state === 'done' && moved.sessionId ? (await getSessionsForTask(task.id)).find((s) => s.claudeSessionId === moved.sessionId) : undefined;
  if (!record) {
    // The host answered after all (the move went the usual way and waits on its turn there), or
    // another move was under way: the message has nowhere to go yet, so it is refused, never dropped.
    throw new QuickStartError(`The task is moving off ${anchor.host} (${moved.state}); this start's message was not sent. Send it once the move is done (task_get shows it).`, 409, { code: 'move_under_way' });
  }
  const sent = await continueTaskConversation(record, {
    text: params.message?.trim() || task.description || `Working on task: ${task.title}`,
    ...(params.messageId ? { messageId: params.messageId } : {}),
    callerSid: params.callerSid, ...(params.callerJob ? { callerJob: params.callerJob } : {}),
    ...(params.callerProgram ? { callerProgram: params.callerProgram } : {}),
    source: keptStartSource(params), startSource: params.source, expectReply: params.expectReply, replyTimeoutSecs: params.replyTimeoutSecs,
    ...(params.handsOn ? { handsOn: params.handsOn } : {}),
  });
  return {
    taskId: task.id, title: task.title, sessionId: sent.sessionId, requestId: sent.requestId, started: true, continued: true, applied: [], hostLost,
    ...(sent.waits ? { waits: sent.waits } : {}),
    ...(sent.personStoppedAt ? { personStoppedAt: sent.personStoppedAt } : {}), ...(sent.handedOn ? { handedOn: sent.handedOn } : {}), ...(sent.handOnRefused ? { handOnRefused: sent.handOnRefused } : {}),
  };
}
/**
 * The answer of a start that gave way to the session its host made of the task while this server was away
 * (offline-merge/own-start-cut.ts): that session, which has the words of a create's own start and is given any
 * others. Null: it failed for a reason of its own.
 */
async function startedElsewhere(task: Task, sid: string | undefined, params: SessionStartParams, requestId: string | undefined): Promise<Partial<SessionStartResult> | null> {
  const { gaveWay, startIsTheHosts, takenOver } = await import('../offline-merge/own-start-cut.js');
  const to = await gaveWay(task.id, sid);
  if (!to) return null;
  // Its reply request names a session that never ran; the words that go on below ask under one of their own.
  if (requestId) await (await import('../session-requests.js')).deletePendingRequest(requestId);
  const row = await takenOver(task.id, to);
  log.session.info('task start: the host started the task while this server was away; that session is the task\'s', { taskId: task.id, sessionId: to, own: sid, taken: !!row });
  if (!params.withCreate) {
    if (!row) throw new QuickStartError(`Task ${task.id} was started on its host while this server was away (session ${to}), and that session is not taken over here yet. Nothing was sent. Start it again in a minute: the words go into that session.`, 409, { code: 'session_exists' });
    const sent = await continueTaskConversation(row, {
      text: params.message?.trim() || task.description || `Working on task: ${task.title}`, ...(params.messageId ? { messageId: params.messageId } : {}),
      callerSid: params.callerSid, ...(params.callerJob ? { callerJob: params.callerJob } : {}), ...(params.callerProgram ? { callerProgram: params.callerProgram } : {}),
      source: keptStartSource(params), startSource: params.source, expectReply: params.expectReply, replyTimeoutSecs: params.replyTimeoutSecs,
      ...(params.handsOn ? { handsOn: params.handsOn } : {}),
    });
    return { sessionId: to, requestId: sent.requestId, started: true, continued: true };
  }
  if (!row) await startIsTheHosts(task.id, to, task.last_start?.host ?? '', Date.now());
  return { sessionId: to, requestId: undefined, started: true };
}
const sameHost = (a?: string, b?: string) => (LOCAL_ALIASES.has(a ?? '') && LOCAL_ALIASES.has(b ?? '')) || a === b;

/**
 * The start with a `@tag` host resolved to a host; a refusal is a 409 that says which hosts have it.
 * `wait`: every host that has it is out of reach and this start may wait for one (capable-host-wait.ts):
 * its host stays the selector, and the start queues it after its other checks (or throws `refusal`).
 */
async function resolveHostSelector(params: SessionStartParams): Promise<{ params: SessionStartParams; wait?: { outOfReach: string[]; refusal: QuickStartError } }> {
  const { parseHostSelector, resolveHostParam, HostSelectorError } = await import('../hosts/host-select.js');
  try {
    if (!parseHostSelector(params.host)) return { params };
    const prefer: Array<{ host: string; why: string }> = [];
    // The task's own conversation first: a start on another host would be refused as a move.
    const task = await getTask(params.taskIdPrefix).catch(() => null);
    const conversation = task ? await taskConversation(task.id).catch(() => undefined) : undefined;
    if (conversation) prefer.push({ host: conversation.host || '__local__', why: 'is where this task already runs' });
    if (params.callerSid) {
      const { resolveCaller } = await import('./session-send-core.js');
      const caller = await resolveCaller(params.callerSid).catch(() => null);
      if (caller?.kind === 'session') prefer.push({ host: caller.record.host || '__local__', why: 'is where the caller runs' });
    }
    const { host, pick } = await resolveHostParam(params.host, { prefer });
    log.session.info('host selector resolved', { selector: params.host, host, reason: pick?.reason, taskId: params.taskIdPrefix });
    return { params: { ...params, host } };
  } catch (err) {
    if (!(err instanceof HostSelectorError)) throw err;
    // `outOfReach` rides the error, not its answer: the queue's replay reads it (capable-host-wait.ts).
    const refusal = Object.assign(new QuickStartError(err.message, err.code === 'bad_selector' ? 400 : 409, { code: err.code }), { outOfReach: err.outOfReach });
    if (err.code === 'no_capable_host' && err.outOfReach.length) {
      const { mayWaitForCapableHost } = await import('./capable-host-wait.js');
      if (await mayWaitForCapableHost(params)) return { params, wait: { outOfReach: err.outOfReach, refusal } };
    }
    throw refusal;
  }
}

/** A start that names another engine, host or directory than the task's active
 *  conversation is refused: the engine changes inside the task (task_switch_engine),
 *  the host with task_move, the directory with task_transfer (all keep the task). */
export function refuseDifferentPlace(
  task: Task,
  conversation: Awaited<ReturnType<typeof getSessionsForTask>>[number],
  params: Pick<SessionStartParams, 'host' | 'cwd' | 'engine'>,
): void {
  const differs: string[] = [];
  if (params.host !== undefined && !sameHost(params.host, conversation.host)) differs.push(`host ${conversation.host || 'local'}`);
  if (params.cwd !== undefined && conversation.cwd && params.cwd !== conversation.cwd) differs.push(`directory ${conversation.cwd}`);
  if (params.engine !== undefined && resolveEngine(params.engine) !== resolveEngine(conversation.engine)) {
    differs.push(`engine ${resolveEngine(conversation.engine)}`);
  }
  if (differs.length === 0) return;
  const engineOnly = differs.length === 1 && differs[0].startsWith('engine ');
  throw new QuickStartError(
    `Task ${task.id} already has its active session (${differs.join(', ')}). `
    + (engineOnly
      ? `Continue it with task_send, or change its engine inside the task with task_switch_engine {"id":"${task.id}","engine":"${resolveEngine(params.engine)}","text":"..."}.`
      : params.host !== undefined && !sameHost(params.host, conversation.host)
        ? `Continue it with task_send, or move it there in one step (same task, its conversation and its own work): task_move {"id":"${task.id}","host":"${params.host || 'local'}"}.`
        : `Continue it with task_send, or move its session to that directory in the same task: task_transfer ${JSON.stringify({ id: task.id, cwd: params.cwd ?? '' })}.`), 409);
}

/** The start's host is gone (host-lost.ts hostGone), and the start's session was stopped here as lost. */
async function stoppedAsLost(record: { claudeSessionId: string }, host: string): Promise<boolean> {
  const { hostGone } = await import('./host-lost.js');
  if (!(await hostGone(host)).gone) return false;
  const { terminateSession } = await import('./session-lifecycle.js');
  const stopped = await terminateSession(record.claudeSessionId, { force: true, by: 'walnut', why: 'start_failed' }).catch(() => null);
  return !!stopped?.hostLost;
}

async function cancelUnconfirmedStart(task: Task, record?: Awaited<ReturnType<typeof getSessionsForTask>>[number], keepRecord = false): Promise<void> {
  const attempt = task.last_start;
  const runtimeId = attempt?.runtime_id || attempt?.session_id || record?.claudeSessionId;
  if (!runtimeId) throw new QuickStartError(`Task ${task.id} has an unconfirmed start without a runtime identity. Read task_get; another start cannot be safely issued.`, 409);
  const host = attempt?.host || cliHostOf(record);
  const { cancelPendingStartOf } = await import('./cancel-pending-start.js');
  const reconcile = () => cancelPendingStartOf({ sid: runtimeId, sessionId: record?.claudeSessionId || attempt?.session_id, host, dial: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([reconcile(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The execution host has not confirmed the previous start outcome')), 8_000);
    })]);
    if (result.alive) throw alreadyStarted(task, record?.claudeSessionId || '');
    if (!result.ok || result.cancelled !== true || result.alive !== false) throw new Error(String(result.error || 'Previous start could not be cancelled'));
    if (record && !keepRecord) await updateSessionRecord(record.claudeSessionId, { process_status: 'error', status_reason: 'api_error', status_changed_by: 'session-runner' });
  } catch (error) {
    if (error instanceof SessionExistsError) throw error;
    // The host does not answer: that start is stopped here, and its host ends it if it ever
    // came up (host-lost.ts), so this start goes ahead instead of waiting for a host that is gone.
    if (record && !keepRecord && await stoppedAsLost(record, host)) {
      await updateSessionRecord(record.claudeSessionId, { process_status: 'error', status_reason: 'api_error', status_changed_by: 'session-runner' });
      return;
    }
    throw new QuickStartError(`Task ${task.id} still has an unconfirmed start: ${clause(String(error))}. Retry task_start with this id after the host reconnects; do not create another task.`, 409);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The cwd a task has on record for a start that names none: its own, else the
 * nearest ancestor's, walking the parent chain only while it stays in the task's
 * project. An older row stores a cwd with no host (Task.cwd_place), read as a folder
 * on its project's default host; a parent in another project recorded a path on THAT
 * project's host, and handing it down would pair it with this project's host
 * (2026-10-02: a leader on a remote host filed a task into a project whose
 * default host is the local box, and the first start died on a path that only
 * exists remotely).
 */
export async function recordedCwd(task: Pick<Task, 'id' | 'project' | 'cwd' | 'cwd_place' | 'parent_task_id' | 'workspace'>): Promise<string | undefined> {
  return (await recordedPlace(task))?.cwd;
}

/**
 * recordedCwd with the task that recorded it, and the host when the record names one: a ready
 * workspace (`workspace: true`), or a folder recorded with its host (Task.cwd_place, while still
 * bound to that folder and the host configured: folder-host.ts). Which host a
 * folder recorded with none lives on (an older row): launch-place.ts.
 */
export async function recordedPlace(task: Pick<Task, 'id' | 'project' | 'cwd' | 'cwd_place' | 'parent_task_id' | 'workspace'>): Promise<{ cwd: string; ownerId: string; host?: string; workspace?: true } | undefined> {
  const project = projectOrInbox(task.project).toLowerCase();
  let current: Pick<Task, 'id' | 'project' | 'cwd' | 'cwd_place' | 'parent_task_id' | 'workspace'> | undefined = task;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    if (projectOrInbox(current.project).toLowerCase() !== project) return undefined;
    // A ready isolated workspace is where the task's work lives (core/workspaces).
    const ws = workspaceCwdOf(current);
    if (ws) return { cwd: ws, ownerId: current.id, host: current.workspace!.host, workspace: true };
    if (current.cwd) {
      const host = await folderHostNow(current);
      return { cwd: current.cwd, ownerId: current.id, ...(host ? { host } : {}) };
    }
    seen.add(current.id);
    current = current.parent_task_id ? await getTask(current.parent_task_id).catch(() => undefined) : undefined;
  }
  return undefined;
}

/** The new-in-this-contract launch fields a fresh start honoured (SessionStartResult.applied). */
function appliedLaunchFields(task: Task, params: SessionStartParams, launch: { cwd: string; effort?: SessionEffort }): string[] {
  return [
    ...(launch.effort ? ['effort'] : []),
    ...(params.createCwd ? ['create_cwd'] : []),
    ...(params.fixesHost ? ['fixes_host'] : []),
    // Only when the session really runs in the task's workspace (a cwd outside it starts elsewhere).
    ...(params.workspace && workspaceCwdOf(task) && insideWorkspaceRoot(task.workspace!.root, launch.cwd) ? ['workspace'] : []),
  ];
}

function insideWorkspaceRoot(root: string | undefined, cwd: string): boolean {
  const r = (root ?? '').replace(/\/+$/, '');
  return !!r && (cwd === r || cwd.startsWith(`${r}/`));
}

/** What a start waiting for its workspace carries into the replay. */
function pendingApplied(params: SessionStartParams): string[] {
  return [...(params.workspace ? ['workspace'] : []), ...(params.effort ? ['effort'] : []), ...(params.fixesHost ? ['fixes_host'] : [])];
}

/**
 * task_start asking for an isolated workspace the task does not have yet: check
 * now everything the fresh start would check (the user's words, the task's one
 * session, a place a workspace can copy), then ask the host for it and leave the
 * start waiting in it. Null = the task already has a ready workspace or one on
 * the way, and the ordinary paths take the start.
 */
async function startInNewWorkspace(
  task: Task, params: SessionStartParams, workspace: NonNullable<SessionStartParams['workspace']> & { byDefault?: boolean },
): Promise<SessionStartResult | null> {
  if (!workspace.provider) throw new QuickStartError('workspace needs a provider (workspace_providers lists them)', 400);
  if (task.workspace && !task.workspace.left && (isLaunchReady(task.workspace) || task.workspace.state === 'creating')) return null;
  if (task.phase === 'COMPLETE') throw new QuickStartError(`Task ${task.id} is complete; a workspace start needs open work.`, 409);
  const records = await getSessionsForTask(task.id);
  const live = records.find((s) => !s.archived && LIVE_STATUSES.has(s.process_status));
  if (live) throw alreadyStarted(task, live.claudeSessionId);
  // One session per task: its conversation stays where it ran.
  const conversation = await taskConversation(task.id);
  if (conversation) {
    throw new QuickStartError(`Task ${task.id} already has its one session in ${conversation.cwd || 'its folder'}. `
      + 'A workspace is for new work: task_create with workspace.', 409);
  }
  const place = await resolveTaskLaunchReadOnly(task, { ...params, workspace: undefined });
  // Nor a workspace made there first (revoked-reach.ts `op:task_start`).
  (await import('../session-channel/revoked-hosts.js')).assertHostNotRevoked(place.host, 'The workspace was not made');
  if (place.createTaskDir) {
    throw new QuickStartError(`Task ${task.id} has no folder of its own for a workspace to copy (only its task directory): pass cwd (an existing folder, usually a repository).`, 400);
  }
  await checkUserRequest(task, params.callerSid, params.userRequest);
  const made = await requestTaskStartWorkspace(task, params, workspace, place);
  return made ? { ...made, applied: pendingApplied(params) } : null;
}

/** The task as a new one when every session it has is a start that never reached its host: this start is its first. */
async function withoutUnsentStarts(task: Task): Promise<Task> {
  if (!task.session_id && !task.exec_session_id && !task.session_ids?.length) return task;
  const { startNeverReachedHost } = await import('./one-session-per-task.js');
  const records = await getSessionsForTask(task.id);
  if (!records.length || !records.every(startNeverReachedHost) || await taskConversation(task.id)) return task;
  return { ...task, session_id: undefined, exec_session_id: undefined, session_ids: [] };
}

/**
 * A code task's first session starts in its own workspace by default (workspaces/default-isolation.ts).
 * Null: it starts as before, in its folder (undefined: nothing was asked, the task is as read).
 * The start's slot is held while the host is asked, so a second start meanwhile reads this one
 * as under way. An automatic start on a host with no room makes nothing: the ordinary path
 * places it by load, queues it or says the host is full, as before.
 */
async function startInDefaultWorkspace(task: Task, params: SessionStartParams, noRoom: (refusal: HostsFullError) => void): Promise<SessionStartResult | null | undefined> {
  task = await withoutUnsentStarts(task);
  const { defaultWorkspaceFor, notACodeTaskStart } = await import('../workspaces/default-isolation.js');
  if (notACodeTaskStart(task, params)) return undefined;
  if (pendingStarts.has(task.id)) return undefined;
  pendingStarts.set(task.id, '');
  let slot: ReleaseSlot | undefined;
  let making = false;
  try {
    const auto = await defaultWorkspaceFor(task, params, () => resolveTaskLaunchReadOnly(task, params));
    if (!auto) return null;
    const { admitHostStart, isAutomaticStart, HostsFullError } = await import('./host-admission.js');
    if (await isAutomaticStart(params, task)) {
      try {
        slot = await admitHostStart(task.id, auto.host, { automatic: true });
      } catch (err) {
        if (!(err instanceof HostsFullError)) throw err;
        log.session.info('default workspace skipped: its host has no room now', { taskId: task.id, host: auto.host });
        noRoom(err);
        return null;
      }
    }
    const fresh = await withoutUnsentStarts(await getTask(task.id));
    if (notACodeTaskStart(fresh, params)) return null;
    // A project's code source names the folder the workspace is made from, and its host.
    const at = auto.anchor ? { ...params, cwd: auto.anchor, host: auto.host === '__local__' ? '' : auto.host } : params;
    const made = await startInNewWorkspace(fresh, at, { provider: auto.provider, inputs: auto.inputs, byDefault: true }).catch((err) => {
      // A default never blocks the start: it goes on in the folder, as before.
      log.session.warn('default workspace not made', { taskId: task.id, provider: auto.provider, error: err instanceof Error ? err.message : String(err) });
      return null;
    });
    making = !!made;
    return made ? { ...made, isolation: { provider: auto.provider, displayName: auto.displayName, byDefault: true } } : null;
  } finally {
    slot?.(making ? WORKSPACE_SLOT_HOLD_MS : 0, true);
    if (pendingStarts.get(task.id) === '') pendingStarts.delete(task.id);
  }
}

/** A start of a task in a router area: the area, the isolated profile, and the start pinned to its place. */
interface RouterAreaStart {
  area: RouterArea;
  profile: SessionProfile;
  cwd: string;
  params: SessionStartParams;
}

const areaRefusal = (code: string, message: string, status = 409) => new QuickStartError(message, status, { code, error: message });

/**
 * Router areas (router/areas.ts) keep Personal and Work apart: their tasks read outside content the
 * ordinary global toolbelt must never see. Such a task starts only on Claude Code, in dontAsk mode,
 * with the area's own profile (router/session-policy.ts), on this machine (a slim profile is local
 * only), in its own task directory; any other engine, mode, host, folder or workspace is refused,
 * never silently replaced. Null for a task in no area: its start is unchanged.
 */
async function routerAreaStart(task: Task, params: SessionStartParams): Promise<RouterAreaStart | null> {
  const { readRouterAreas, taskArea } = await import('../router/areas.js');
  const { WALNUT_HOME } = await import('../../constants.js');
  let file: Awaited<ReturnType<typeof readRouterAreas>>;
  try {
    file = await readRouterAreas(WALNUT_HOME);
  } catch (err) {
    if (task.org_role !== 'router') return null;
    throw areaRefusal('router_areas_unreadable', `This task's router area could not be read: ${err instanceof Error ? err.message : String(err)}`, 503);
  }
  // Only a router runs isolated; a mark an older build left on routed work is ignored (2026-11-14).
  const area = taskArea(file, task.id);
  if (task.org_role === 'router' && task.router_area_id && task.router_area_id !== area?.id) throw areaRefusal('router_area_mismatch', 'The task and its configured area disagree. Nothing was started.');
  if (!area && task.org_role === 'router' && task.router_area_id) throw areaRefusal('router_unassigned', 'This scoped task has no matching area. Finish its router setup before starting it.');
  if (!area) return null;
  if (task.router_area_id !== area.id || task.source !== 'local'
    || file.routers.some((router) => router.taskId === task.id) !== (task.org_role === 'router')) {
    throw areaRefusal('router_area_mismatch', 'The task does not match its configured local area role. Nothing was started.');
  }
  if (area.host !== '__local__') {
    throw areaRefusal('area_host_unsupported', `Task ${task.id} belongs to router area ${area.id} on host "${area.host}"; an isolated area session runs only on this machine for now.`);
  }
  if (params.engine !== undefined && !runsAreaProfile(params.engine)) {
    throw areaRefusal('area_engine_unsupported', `Task ${task.id} belongs to router area ${area.id}, whose sessions run only on Claude Code.`);
  }
  if (params.mode !== undefined && params.mode !== 'dontAsk') {
    throw areaRefusal('area_mode_unsupported', `Task ${task.id} belongs to router area ${area.id}, whose sessions run only in dontAsk mode.`);
  }
  if (params.host !== undefined && !LOCAL_ALIASES.has(params.host)) {
    throw areaRefusal('area_host_unsupported', `Task ${task.id} belongs to router area ${area.id} and runs only on this machine, not on "${params.host}".`);
  }
  if (params.workspace || params.createCwd) {
    throw areaRefusal('area_place_fixed', `Task ${task.id} belongs to router area ${area.id} and runs only in its own task directory.`);
  }
  const { link } = await import('../hosts/link.js');
  if (!(await link('__local__')).hasCapability('walnut-mcp-v1')) {
    throw areaRefusal('area_tools_unavailable', 'This Walnut server cannot serve isolated routing tools. Update Walnut before starting this area conversation.');
  }
  const { taskDirForHost } = await import('./task-dir-place.js');
  const cwd = await taskDirForHost(task.id, '__local__');
  if (!cwd) throw areaRefusal('area_place_fixed', `Task ${task.id} has no task directory on this machine.`, 500);
  if (params.cwd !== undefined && path.resolve(params.cwd) !== path.resolve(cwd)) {
    throw areaRefusal('area_place_fixed', `Task ${task.id} belongs to router area ${area.id} and runs only in its own task directory, not in ${params.cwd}.`);
  }
  return {
    area, profile: routerAreaProfile(area.id), cwd,
    params: { ...params, engine: undefined, mode: 'dontAsk', host: '__local__', cwd },
  };
}

/**
 * An area task's sessions must all carry its isolated profile. One that does not (made before the
 * task joined the area, or with another profile) has seen context outside the area: it is never
 * continued, resumed, retired or replaced by a start; the refusal leaves it as it is.
 */
function refuseForeignAreaSessions(task: Task, area: RouterArea, records: SessionRecord[]): void {
  const foreign = records.find((r) => !isRouterAreaSession(r, area));
  if (!foreign) return;
  throw new QuickStartError(
    `Task ${task.id} belongs to router area ${area.id}, but its session ${foreign.claudeSessionId} was not started isolated in that area. `
    + 'It is left untouched; route the area\'s work through a new task in the area.', 409,
    { code: 'area_session_not_isolated', error: 'area_session_not_isolated', sessionId: foreign.claudeSessionId, areaId: area.id });
}

async function prepareLaunch(task: Task, params: SessionStartParams, area?: RouterAreaStart | null) {
  if (area) {
    // Its own task directory on this machine and its profile, whatever the task or project recorded.
    const { taskId, project, model, effort, message } = await resolveTaskLaunchReadOnly(task, { ...params, workspace: undefined });
    const { ensureTaskDirOnHost } = await import('./task-dir-place.js');
    const made = await ensureTaskDirOnHost(task.id, '__local__');
    if ('error' in made) throw new QuickStartError(`Task ${task.id} could not make its task directory (${made.error}).`, made.status);
    if (path.resolve(made.path) !== path.resolve(area.cwd)) throw areaRefusal('area_place_fixed', `Task ${task.id}'s task directory moved while it started; retry.`);
    return {
      taskId, project, cwd: area.cwd, host: '', model, mode: 'dontAsk' as const, ...(effort ? { effort } : {}),
      engine: undefined, message, profile: area.profile,
    };
  }
  const launch = await resolveTaskLaunchReadOnly(task, params);
  // A revoked host gets nothing, before its folder or task directory is made there (session-channel/revoked-reach.ts `op:task_start`).
  (await import('../session-channel/revoked-hosts.js')).assertHostNotRevoked(launch.host, 'The session was not started');
  if (params.createCwd && !launch.createTaskDir) {
    // Same sanitize rule as the quick-start route: this path may ride a daemon RPC.
    if (/[;&|`$(){}!<>]/.test(launch.cwd)) throw new QuickStartError('invalid characters in cwd', 400);
    const { ensureCwd } = await import('./ensure-cwd.js');
    await ensureCwd(launch.cwd, launch.host || undefined);
  }
  if (launch.createTaskDir) {
    // A named host with no folder of its own for this task: its task directory there.
    const { ensureTaskDirOnHost } = await import('./task-dir-place.js');
    const made = await ensureTaskDirOnHost(task.id, launch.host || undefined);
    if ('error' in made) throw new QuickStartError(`Task ${task.id} needs a cwd on host "${launch.host}": its task directory there could not be made (${made.error}). Pass cwd.`, made.status);
  }
  const { createTaskDir, cwdByPerson, ...resolved } = launch;
  // Main or an ask speaks as its Walnut agent in every session it gets: the one a move, an engine
  // switch or a fresh start makes, not only the one its first launch made (quick-start.ts).
  const { agentProfileForStart } = await import('./personal-ai-lane.js');
  const profile: SessionProfile | undefined = await agentProfileForStart(task, launch.host || undefined);
  return { ...resolved, profile, ...(cwdByPerson ? { cwdByPerson: resolved.cwd } : {}) };
}
