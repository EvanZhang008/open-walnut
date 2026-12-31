/**
 * Session extras core — provider controls (GET/apply), settings snapshot,
 * side questions (list/ask/promote/delete), workflow reconstruction, plan
 * read, subagent-lane history, execute-compact, queued-message management,
 * and host directory listing for the path picker.
 *
 * Shared by the web routes (src/web/routes/sessions.ts), the /api/v1 mobile
 * routes (session-extras-v1.ts), and the daemon control relay (cloud
 * companion path) so there is exactly ONE implementation of each behavior —
 * the same contract session-lifecycle.ts established for Wave 1.
 *
 * Error contract: validation/lookup failures throw SessionControlError with
 * an HTTP-ish statusCode. Callers map it onto their own error shape.
 *
 * Provider/tracker imports are dynamic where a static import would risk a
 * load cycle (same convention as session-lifecycle.ts).
 */

import { credentialFreeText } from '../credential-text.js';
import { SessionControlError } from './session-controls.js';
import { CLAUDE_SESSION_MODES, changeSessionMode, persistSessionModeChange } from './session-lifecycle.js';
import { bus, EventNames } from '../event-bus.js';
import { log } from '../../logging/index.js';
import { withDeadline } from '../../lib/with-deadline.js';
import type { SessionEffort, SessionEngine, SessionMode, SessionRecord } from '../types.js';
import type { RowCaller } from './person-row-guard.js';
import { VALID_SESSION_EFFORT_IDS, SESSION_MODE_LABELS } from '../types.js';
import { listLocalDirs, listRemoteDirs } from './dir-listing.js';
import { classifyHostConnectError, describeConnectPhase, describeListingError } from './host-connect-hint.js';
import { engineCaps } from '../agents/engine-registry.js';
import { withoutAssistantRawText } from '../../lib/raw-reply.js';
import { isHostAwayError } from '../hosts/remote-read-error.js';

// ── Provider controls ────────────────────────────────────────────────────────

export interface SessionControlsPayload {
  engine: SessionEngine;
  controls: unknown[];
}

/** The Claude mode select. `modes` narrows the options (a session whose mode is
 *  fixed offers only its own). */
export function claudeModeControls(currentValue: string, modes: readonly SessionMode[] = CLAUDE_SESSION_MODES): unknown[] {
  return [{
    id: 'mode',
    name: 'Mode',
    type: 'select',
    currentValue,
    // Labels come from the registry, not from capitalizing the id — 'dontAsk'
    // would otherwise render as "DontAsk" on the phone and in the pill.
    options: modes.map((value) => ({
      value,
      name: SESSION_MODE_LABELS[value] ?? value,
    })),
  }];
}

/** Provider-neutral selectable session controls (mode for Claude, the adapter's own set for ACP). */
export async function getSessionControls(sessionId: string): Promise<SessionControlsPayload> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('session not found', 404);
  const caps = engineCaps(record.engine);
  if (caps.modeControl === 'config-options') {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    const session = await sessionRunner.findOrAttachAcpSession(sessionId).catch(() => undefined);
    if (!session) throw new SessionControlError(`${caps.displayName} ACP session is not available`, 409);
    return {
      // The record's OWN engine, not a literal: the field tells the client which
      // control vocabulary it is looking at.
      engine: caps.id,
      controls: session.sessionControls.filter((control) => control.id !== 'model'),
    };
  }
  return { engine: caps.id, controls: claudeModeControls(record.mode || 'default') };
}

/** Apply one provider-advertised control (mode for Claude; any ACP-advertised control). */
export async function applySessionControl(
  sessionId: string,
  id: unknown,
  value: unknown,
): Promise<SessionControlsPayload> {
  if (typeof id !== 'string' || typeof value !== 'string' || !id) {
    throw new SessionControlError('id must be non-empty and value must be a string', 400);
  }
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('session not found', 404);

  const caps = engineCaps(record.engine);
  if (caps.modeControl === 'config-options') {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    const session = await sessionRunner.findOrAttachAcpSession(sessionId).catch(() => undefined);
    if (!session) throw new SessionControlError(`${caps.displayName} ACP session is not available`, 409);
    const control = session.sessionControls.find((candidate) => candidate.id === id);
    if (!control || !control.options.some((option) => option.value === value)) {
      throw new SessionControlError('unknown control or value', 400);
    }
    if (!await session.setConfigOption(id, value)) {
      throw new SessionControlError(`${caps.displayName} ACP control change failed`, 409);
    }
    if (id === 'collaboration_mode') {
      // Mirror Codex's plan/exec split onto the record's mode field so the
      // rest of the app (badges, resume args) stays coherent. Harmless for
      // adapters that never advertise collaboration_mode.
      const mirroredMode: SessionMode = value === 'plan'
        ? 'plan'
        : record.mode === 'plan' ? 'default' : record.mode;
      // A mirror, not a permission choice, on the way in or out: marked as one, a session whose full
      // access came from a setting kept it on a host that says read-only (carried-permission.ts).
      await persistSessionModeChange(record, sessionId, mirroredMode, { modeChosen: record.modeChosen === true });
    }
    return {
      engine: caps.id,
      controls: session.sessionControls.filter((candidate) => candidate.id !== 'model'),
    };
  }

  if (id !== 'mode' || !CLAUDE_SESSION_MODES.includes(value as SessionMode)) {
    throw new SessionControlError('Claude sessions only support the mode control', 400);
  }
  let updated;
  try {
    updated = await changeSessionMode(record, sessionId, value as SessionMode);
  } catch (err) {
    if (err instanceof SessionControlError) throw err;
    // A live CLI that rejects the switch (or a dead transport) is a conflict,
    // matching the web route's historical 409-on-error behavior.
    throw new SessionControlError(err instanceof Error ? err.message : String(err), 409);
  }
  return { engine: caps.id, controls: claudeModeControls(updated.mode) };
}

// ── Settings snapshot ────────────────────────────────────────────────────────

export interface SessionSettingsPayload {
  live: boolean;
  requested: { model?: string; effort?: SessionEffort; mode?: SessionMode };
  applied: { model: string | null; effort: string | null; mode: string | null } | null;
  effective: { effortLevel: SessionEffort | null } | null;
  details?: {
    contextUsage: unknown | null;
    usage: Record<string, unknown> | null;
    binaryVersion: { version?: string; buildTime?: string } | null;
    /** The two windows Walnut resolved, so the panel can show the SAME
     *  denominator the badge uses. The CLI's own contextUsage.maxTokens is the
     *  auto-compact window, which is why the panel and the badge used to
     *  disagree (25% vs 10% on 2026-08-23). */
    windows: { modelMax: number | null; autoCompactAt: number | null } | null;
  };
}

/** Requested vs applied settings for the picker (+ optional usage details). */
export async function getSessionSettings(sessionId: string, wantDetails: boolean): Promise<SessionSettingsPayload> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('session not found', 404);
  const requested = {
    model: record.cliModel ?? record.model,
    effort: record.effort,
    mode: record.mode,
  };
  let applied: SessionSettingsPayload['applied'] = null;
  let effective: SessionSettingsPayload['effective'] = null;
  let details: SessionSettingsPayload['details'];
  // Attach-on-demand (same as /effort and /model) so a live-but-unmapped
  // session still answers. getSettingsSnapshot() resolves null on timeout/old
  // CLI — never throws.
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const session = await sessionRunner.getOrAttachLiveSession(sessionId).catch(() => undefined);
  if (session) {
    const [settingsSnapshot, contextUsage, usage, binaryVersion] = await Promise.all([
      session.getSettingsSnapshot().catch(() => null),
      wantDetails ? session.getContextUsage().catch(() => null) : Promise.resolve(null),
      wantDetails ? session.getUsage().catch(() => null) : Promise.resolve(null),
      wantDetails ? session.getBinaryVersion().catch(() => null) : Promise.resolve(null),
    ]);
    if (settingsSnapshot) {
      const settings = settingsSnapshot.applied;
      // Mode has no field in get_settings' applied block — the live session's
      // _mode IS the runtime truth (reconciled from the CLI's system/status
      // events, incl. our set_permission_mode echoes and in-CLI EnterPlanMode).
      applied = { model: settings.model ?? null, effort: settings.effort ?? null, mode: session.mode ?? null };
      const configuredEffort = settingsSnapshot.effective?.effortLevel;
      effective = {
        effortLevel: typeof configuredEffort === 'string' && VALID_SESSION_EFFORT_IDS.has(configuredEffort)
          ? configuredEffort as SessionEffort
          : null,
      };
      // Opportunistically reconcile record/badge state from this same read —
      // one round-trip serves both the picker and the persisted truth.
      void session.refreshAppliedSettings('picker-pull', settingsSnapshot.applied).catch(() => null);
    }
    if (wantDetails) {
      details = { contextUsage, usage, binaryVersion, windows: session.contextWindowsForUi() };
    }
  } else if (wantDetails) {
    details = { contextUsage: null, usage: null, binaryVersion: null, windows: null };
  }
  return { live: applied !== null, requested, applied, effective, ...(details !== undefined ? { details } : {}) };
}

// ── Side questions ───────────────────────────────────────────────────────────

/** History list for the side-question drawer. */
export async function listSessionSideQuestions(sessionId: string): Promise<{ sideQuestions: unknown[] }> {
  const { listSideQuestions } = await import('../side-questions.js');
  return { sideQuestions: await listSideQuestions(sessionId) };
}

/** Ask a side question on the live CLI, persist the Q&A, broadcast the result. */
export async function askSessionSideQuestion(sessionId: string, question: unknown): Promise<{ sideQuestion: unknown }> {
  if (!question || typeof question !== 'string' || !question.trim()) {
    throw new SessionControlError('question (non-empty string) is required', 400);
  }
  // Attach-on-demand: findByClaudeId only sees the in-memory map, so a
  // genuinely-alive session would falsely 404 here. getOrAttachLiveSession
  // rehydrates via attachToExisting — same resolution a send turn gets.
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  let session;
  try {
    session = await sessionRunner.getOrAttachLiveSession(sessionId);
  } catch (err) {
    session = undefined;
    log.session.warn('side question: attach failed', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
  if (!session) throw new SessionControlError('Live session not found', 404);
  try {
    const answer = await session.askSideQuestion(question.trim());
    const { addSideQuestion } = await import('../side-questions.js');
    const entry = await addSideQuestion(sessionId, question.trim(), answer);
    bus.emit(EventNames.SESSION_SIDE_QUESTION_DONE, {
      sessionId, id: entry.id, question: entry.question, answer: entry.answer, createdAt: entry.createdAt,
    }, ['*'], { source: 'session-runner' });
    return { sideQuestion: entry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.session.warn('side question failed', { sessionId, error: msg });
    bus.emit(EventNames.SESSION_SIDE_QUESTION_ERROR, {
      sessionId, question: question.trim(), error: msg,
    }, ['*'], { source: 'session-runner' });
    throw new SessionControlError(msg, 502);
  }
}

/** Turn a side-question Q&A into a task (subtask of the session's task when linked). */
export async function promoteSessionSideQuestion(
  sessionId: string,
  id: string,
  source = 'ui',
): Promise<{ taskId: string; parentTaskId?: string }> {
  const { getSideQuestion, markPromoted, isSideThreadEntry } = await import('../side-questions.js');
  const entry = await getSideQuestion(sessionId, id);
  if (!entry) throw new SessionControlError('Side question not found', 404);
  // Threads and legacy Q&As share one store + id space. A THREAD promoted
  // through this legacy path would link the PARENT session and stamp
  // promotedTaskId, making the real promote 409 forever after — refuse.
  if (isSideThreadEntry(entry)) {
    throw new SessionControlError(
      'This is a side thread — promote it via POST /side-threads/:threadId/promote', 409,
    );
  }
  // If this session is working on a task, file the promoted Q&A as a SUBTASK
  // of it (addTask inherits the parent's project/source). Ad-hoc sessions
  // fall back to a top-level task in Inbox.
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const sessionRecord = await getSessionByClaudeId(sessionId);
  const parentTaskId = sessionRecord?.taskId?.trim() || undefined;
  const { addTask } = await import('../task-manager.js');
  const { task } = await addTask({
    // A code or a password never names the task (credential-text.ts); the question stays whole in the side thread.
    title: credentialFreeText(entry.question),
    description: entry.answer,
    ...(parentTaskId ? { parent_task_id: parentTaskId } : {}),
    // A person clicked "promote this Q&A" — same board default as any other
    // hand-made task (Satellite = pinned, no stored tier).
    pinned: true,
  });
  await (await import('../recent-task-touch.js')).recordRecentTaskTouch(task.id, source, task.created_at);
  // No session link: the session belongs to its own task (one-session-per-task.ts).
  // The Q&A rides the description, and the parent link leads back to it.
  await markPromoted(sessionId, id, task.id);
  return { taskId: task.id, ...(task.parent_task_id ? { parentTaskId: task.parent_task_id } : {}) };
}

/** Remove a Q&A from the side-question history. */
export async function removeSessionSideQuestion(sessionId: string, id: string): Promise<{ status: 'deleted' }> {
  const { deleteSideQuestion } = await import('../side-questions.js');
  const ok = await deleteSideQuestion(sessionId, id);
  if (!ok) throw new SessionControlError('Side question not found', 404);
  return { status: 'deleted' };
}

// ── Workflow reconstruction ──────────────────────────────────────────────────

/**
 * Route-level deadline of a session here (a remote one: remoteWorkflowPayload):
 * every session panel mount fetches this, and a wedged daemon held this request for minutes (measured 382s worst case). Timing out
 * answers null ("no workflow to restore"); a live run is driven by the event
 * stream, not this read.
 */
const WORKFLOW_RECONSTRUCT_TIMEOUT_MS = 5_000;

/** Reconstruct the dynamic-workflow progress panel from the on-disk manifest (null = none ran). Throws HostReconnectingError when its host cannot say now. */
export async function getSessionWorkflowPayload(sessionId: string): Promise<Record<string, unknown> | null> {
  // A live process is the ledger's owner: plain background agents exist only
  // in its memory (no manifest is written for them), and a tab that opens after
  // the last task_progress heartbeat would otherwise show an empty panel while
  // the tab that watched the run still lists every agent. In-memory lookup only
  // (no attach-on-demand): a dead process has no ledger, and the manifest below
  // is the persisted answer for workflow runs.
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const live = sessionRunner.findByClaudeId(sessionId)?.backgroundTasksSnapshot(sessionId);
  if (live) return live as unknown as Record<string, unknown>;
  // No Claude Code runner here (an ACP session): its light subagents are the ledger.
  const { lightSubagentRows } = await import('../subagents/registry.js');
  const light = lightSubagentRows(sessionId);
  if (light.length > 0) return { sessionId, inFlight: 0, tasks: light, phases: [], agents: [] };
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  const { reconstructWorkflowProgress } = await import('../session-history.js');
  const [{ isRemoteHost }, { isSelfHost }] = await Promise.all([import('../hosts/remote-read-bound.js'), import('../../replica/self-host.js')]);
  const read = () => reconstructWorkflowProgress(sessionId, record?.cwd, record?.host) as Promise<unknown>;
  if (isRemoteHost(record?.host) && !isSelfHost(record.host)) return remoteWorkflowPayload(sessionId, record.host, read);
  // withDeadline clears its clock when the read settles: the warning means the
  // read really outran the deadline (a bare race logged it after every read).
  const payload = await withDeadline<unknown>(
    read(),
    WORKFLOW_RECONSTRUCT_TIMEOUT_MS,
    () => {
      log.web.warn('workflow reconstruct timed out — answering empty', { sessionId, host: record?.host });
      return null;
    },
  );
  return (payload as Record<string, unknown> | null) ?? null;
}

/**
 * A remote session's panel answers by here (our own number, under the 2 s this route is held to): its
 * read asks the host once, and a panel mount does not wait on a host that is out or a slow link.
 */
const WORKFLOW_REMOTE_ANSWER_MS = 1_500;

/**
 * The panel of a session on another host. Three answers, told apart: the payload, null (its host said no
 * workflow ran), and "not known yet" while the host is out or slow: the last panel it gave, marked
 * `stale`, else 503 host_reconnecting. The page asks again on both (web/src/hooks/useBackgroundTasks.ts).
 * What will never be known (its host left Settings, its run file is past the read's ceiling) is null too.
 *
 * 2026-12-31: every request over 2 s in two days (18 of 238) ended 7 to 11 s after a server start: each panel
 * waited up to 4 s for its host to report, and one still out by then was answered 204, "none".
 */
async function remoteWorkflowPayload(sessionId: string, host: string, read: () => Promise<unknown>): Promise<Record<string, unknown> | null> {
  const [{ boundSharedHostRead, hostAwayAnswer, HostReconnectingError }, { currentReadAsk, runWithReadAsk }, { historyChangeSeq }] = await Promise.all([
    import('../hosts/remote-read-bound.js'), import('../hosts/read-progress.js'), import('./host-history-inflight.js'),
  ]);
  try {
    const noHostWait = () => runWithReadAsk({ answerByAt: Infinity, preferCopy: true, ...currentReadAsk(), noHostWait: true }, read);
    // Shared: a read past the ceiling goes on, and the page's next ask takes it instead of starting over.
    const key = `workflow\u0000${sessionId}\u0000${historyChangeSeq(sessionId, host)}`;
    return ((await boundSharedHostRead(host, key, noHostWait, { answerByMs: WORKFLOW_REMOTE_ANSWER_MS, preferCopy: true })) as Record<string, unknown> | null) ?? null;
  } catch (err) {
    const { HistoryReadFailedError } = await import('../session-history.js');
    let away = await hostAwayAnswer(err, host);
    if (!away && err instanceof HistoryReadFailedError) {
      // Its host answered, but not with the panel (busy, say): not "none" either.
      away = new HostReconnectingError(host, await (await import('../hosts/host-display-name.js')).hostDisplayNameFor(host));
    }
    if (!away) throw err;
    const { copyWhileAway } = await import('./host-history-kept.js');
    const copy = (await copyWhileAway(host, sessionId, 'reconstructWorkflowProgress'))?.value as Record<string, unknown> | null | undefined;
    // Never to be known: a definite answer, so the page asks no more.
    if ((err instanceof HistoryReadFailedError && err.tooLarge) || await hostIsGone(host)) return copy ?? null;
    if (copy) return { ...copy, stale: true };
    throw away;
  }
}

/**
 * Whether `host` is no longer in Settings (a deleted pod's row is gone too). One only turned off is not, and a
 * config that could not be read says nothing of which hosts exist (config-manager.ts isFallbackConfig).
 */
async function hostIsGone(host: string): Promise<boolean> {
  const [{ refusalOf }, { getConfig, isFallbackConfig }] = await Promise.all([import('../hosts/link.js'), import('../config-manager.js')]);
  const config = await getConfig({ view: true });
  return !isFallbackConfig(config) && await refusalOf(host, config) === 'unknown';
}

// ── Plan read ────────────────────────────────────────────────────────────────

export interface SessionPlanPayload {
  content: string;
  planFile?: string;
  sourceSessionId?: string;
}

/** Read plan content for a plan session (or its source plan session, one hop). */
export async function getSessionPlanPayload(sessionId: string): Promise<SessionPlanPayload> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('Session not found', 404);

  // Exec sessions can re-enter plan mode via execute-continue, creating their
  // own plan; when that happened the session's own plan wins over the (now
  // stale) source plan. planCompleted alone is sufficient — plan content can
  // still be recovered from JSONL even without a planFile on disk.
  const hasOwnPlan = !!record.planCompleted;
  const planSessionId = hasOwnPlan ? sessionId : (record.fromPlanSessionId ?? sessionId);
  const isFollowedLink = planSessionId !== sessionId;

  // A remote session's plan is read on its host: within the host-read deadline
  // (remote-read-bound.ts), so a host that is not answering is the degraded 503,
  // never a 30s wait and then a 500.
  const { boundHostRead } = await import('../hosts/remote-read-bound.js');
  return boundHostRead(record.host, () => readPlanPayload(record, planSessionId, isFollowedLink));
}

async function readPlanPayload(
  record: SessionRecord,
  planSessionId: string,
  isFollowedLink: boolean,
): Promise<SessionPlanPayload> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  // Strategy 1: readPlanFromSession (planFile on disk, or JSONL slug → file).
  const { readPlanFromSession } = await import('../../utils/plan-message.js');
  const planResult = await readPlanFromSession(planSessionId);
  if (!('error' in planResult)) {
    return {
      content: planResult.content,
      planFile: planResult.planFile,
      ...(isFollowedLink ? { sourceSessionId: planSessionId } : {}),
    };
  }

  // Strategy 2: extractPlanContent from JSONL (Write to plans/ or ExitPlanMode.input.plan).
  const planRecord = isFollowedLink ? await getSessionByClaudeId(planSessionId) : record;
  if (planRecord) {
    const { extractPlanContent } = await import('../session-history.js');
    const extracted = await extractPlanContent(planSessionId, planRecord.cwd, planRecord.host);
    if (extracted) {
      return {
        content: extracted,
        ...(planRecord.planFile ? { planFile: planRecord.planFile } : {}),
        ...(isFollowedLink ? { sourceSessionId: planSessionId } : {}),
      };
    }
  }

  throw new SessionControlError('No plan content found for this session', 404);
}

// ── Subagent lane history ────────────────────────────────────────────────────

/** agentId format: hex strings (Task subagents) or name@team (Team agents). */
const SUBAGENT_ID_RE = /^[a-zA-Z0-9_@.-]+$/;

/** Read one subagent lane's history (Task/Team layout, or the workflow layout). */
export async function getSubagentHistoryPayload(
  sessionId: string,
  agentId: string,
  isWorkflow: boolean,
): Promise<{ messages: unknown[]; windowed?: true; total?: number; pending?: true }> {
  if (!SUBAGENT_ID_RE.test(agentId)) {
    throw new SessionControlError('Invalid agentId format', 400);
  }
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId);
  const { readSingleSubagentHistory, rewriteHistoryRemoteImages } = await import('../session-history.js');
  // Read on the session's host, within the host-read deadline (remote-read-bound.ts).
  const { boundHostRead } = await import('../hosts/remote-read-bound.js');
  return boundHostRead(record?.host, async () => {
    // The host builds the agent's newest rows next to its file; only those cross
    // (subagent-ready-view.ts). The whole-file read below is for a host without it.
    if (record && !isWorkflow) {
      const { fetchSubagentView } = await import('../subagent-ready-view.js');
      const outcome = await fetchSubagentView(record, agentId);
      if (outcome.kind === 'rows') {
        const { messages, windowed, total } = outcome.view;
        return { messages: withoutAssistantRawText(messages), ...(windowed ? { windowed: true as const, total } : {}) };
      }
      if (outcome.kind === 'pending') return { messages: [], pending: true as const };
      if (outcome.kind === 'failed') {
        // The link failed under the ask, or it never left: the host away, which the bound around
        // this read answers as "Reconnecting to <host>" (503 host_reconnecting), never a 502.
        if (outcome.cause && record.host && isHostAwayError(outcome.cause)) throw outcome.cause;
        log.session.warn('subagent view failed on its host', { sessionId, agentId, host: record.host, reason: outcome.reason });
        throw new SessionControlError(`The agent's transcript could not be read on its host (${outcome.reason})`, 502);
      }
      log.session.debug('subagent view unavailable, reading the whole file', { sessionId, agentId, reason: outcome.reason });
    }
    let messages = await readSingleSubagentHistory(sessionId, agentId, record?.cwd, record?.host, isWorkflow);
    // Rewrite remote image paths for remote sessions.
    if (record?.host && messages.length > 0) {
      messages = await rewriteHistoryRemoteImages(messages, record.host, sessionId, record.cwd);
    }
    return { messages: withoutAssistantRawText(messages) };
  });
}

// ── Execute-compact ──────────────────────────────────────────────────────────

export interface ExecuteCompactInput {
  task_id?: string;
  working_directory?: string;
  instructions?: string;
  mode?: string;
}

export interface ExecuteCompactResult {
  status: 'started';
  sessionId: string;
  strategy: 'compact';
  planSessionId: string;
  taskId?: string;
  mode: SessionMode;
  boundaryUuid: string;
}

/**
 * Execute a plan by injecting a compact boundary into the SAME session's JSONL
 * (clears the plan conversation but preserves session id, slug, and plan file)
 * then sending the plan-execution message. Avoids the "new session loses
 * codebase context" problem while clearing the 200+ plan messages. `source`: who asked for it
 * (send-sent-by.ts routeSource); its instructions are that caller's words.
 */
export async function executeCompactSession(
  sessionId: string,
  input: ExecuteCompactInput,
  source: string,
): Promise<ExecuteCompactResult> {
  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js');
  const sourceRecord = await getSessionByClaudeId(sessionId);
  if (!sourceRecord) throw new SessionControlError('Session not found', 404);
  await (await import('./cloud-chat-lane.js')).assertModeFree(sourceRecord);

  // Follow one hop to the source plan session.
  let actualPlanSessionId = sessionId;
  if (sourceRecord.fromPlanSessionId && !sourceRecord.planCompleted) {
    actualPlanSessionId = sourceRecord.fromPlanSessionId;
  }

  // Read plan content (file first, JSONL extraction fallback).
  const { readPlanFromSession, buildPlanExecutionMessage } = await import('../../utils/plan-message.js');
  let planResult = await readPlanFromSession(actualPlanSessionId);
  if ('error' in planResult) {
    const planRecord = actualPlanSessionId !== sessionId
      ? await getSessionByClaudeId(actualPlanSessionId)
      : sourceRecord;
    if (planRecord) {
      const { extractPlanContent } = await import('../session-history.js');
      const extracted = await extractPlanContent(actualPlanSessionId, planRecord.cwd, planRecord.host);
      if (extracted?.trim()) {
        planResult = { content: extracted, planFile: planRecord.planFile ?? `(extracted from session ${actualPlanSessionId} JSONL)` };
      }
    }
  }
  if ('error' in planResult) {
    throw new SessionControlError(planResult.error, planResult.error.includes('not found') ? 404 : 400);
  }

  const taskId = input.task_id ?? sourceRecord.taskId;
  const cwd = input.working_directory ?? sourceRecord.cwd;
  if (!cwd) throw new SessionControlError('working_directory is required', 400);

  if (input.mode && !CLAUDE_SESSION_MODES.includes(input.mode as SessionMode)) {
    throw new SessionControlError(`Invalid mode: ${input.mode}. Must be one of: ${CLAUDE_SESSION_MODES.join(', ')}`, 400);
  }
  const execMode = (input.mode ?? 'bypass') as SessionMode;

  // Find the session's JSONL file (local-only strategy — remote plans use /execute).
  const { findLocalJsonlPath } = await import('../session-file-reader.js');
  const jsonlPath = await findLocalJsonlPath(actualPlanSessionId, cwd);
  if (!jsonlPath) {
    log.web.warn('execute-compact: JSONL not found, use /execute instead', { planSessionId: actualPlanSessionId, cwd });
    throw new SessionControlError('Could not find session JSONL file. Use /execute instead.', 400);
  }

  // The boundary is added to the transcript itself and the session resumes from it, so an archived
  // one comes back plain first (the lookup answers an archived one's path with nothing restored).
  const { restoreArchivedAt, isArchivedAt } = await import('../../providers/transcript-archive.js');
  const projectDir = jsonlPath.slice(0, jsonlPath.lastIndexOf('/'));
  // False is also the answer for a session that was never archived: only one still archived afterwards failed.
  if (!(await restoreArchivedAt(projectDir, actualPlanSessionId, 'a compact before a resume')) && await isArchivedAt(projectDir, actualPlanSessionId)) {
    throw new SessionControlError('This session\'s history is archived and could not be brought back now. Try again, or use /execute instead.', 503);
  }

  // Stop the session process if alive (must stop before JSONL injection): a live CLI
  // keeps its history in memory and would never load the injected boundary.
  if (sourceRecord.process_status !== 'stopped') {
    log.web.info('execute-compact: stopping session process before injection', { planSessionId: actualPlanSessionId });
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    const liveSession = sessionRunner.findByClaudeId(actualPlanSessionId);
    if (liveSession) await liveSession.stopProcess({ by: 'walnut', why: 'history_rewritten' });
  }

  // Inject compact boundary + plan summary into the JSONL.
  const { injectCompactBoundary, buildCompactSummary } = await import('../../utils/compact-inject.js');
  const summary = buildCompactSummary(planResult.content, planResult.planFile);
  const injectResult = await injectCompactBoundary(jsonlPath, summary);
  if (!injectResult) {
    throw new SessionControlError('Failed to inject compact boundary into session JSONL', 500);
  }

  // Update session mode and send the execute message.
  const { pickedModeFields } = await import('./imported-mode.js');
  // Walnut sets the execution's mode here, chosen or not: an import's placeholder is gone (imported-mode.ts).
  // The injected boundary drops every trigger's prompt the session was told (routines/trigger-fire-text.ts).
  await updateSessionRecord(actualPlanSessionId, { mode: execMode, ...pickedModeFields(sourceRecord), ...(input.mode ? { modeChosen: true } : {}), triggerPromptsTold: undefined });
  // Nor does it hold a notice's fixed sentence any more (hints/standing-lines.ts).
  await (await import('../hints/standing-lines.js')).forgetStandingLines(actualPlanSessionId);
  (await import('../org/reply-card-again.js')).forgetRefusalsTold(actualPlanSessionId);
  const planMessage = buildPlanExecutionMessage(planResult.planFile, planResult.content, input.instructions);
  const { sendMessageToSession } = await import('../session-message-queue.js');
  await sendMessageToSession(actualPlanSessionId, planMessage, {
    source,
    taskId,
    mode: execMode,
  });

  log.web.info('execute-compact: injected boundary and sent execute message', {
    sessionId: actualPlanSessionId,
    boundaryUuid: injectResult.boundaryUuid,
    planFile: planResult.planFile,
  });

  return {
    status: 'started',
    sessionId: actualPlanSessionId,
    strategy: 'compact',
    planSessionId: actualPlanSessionId,
    taskId,
    mode: execMode,
    boundaryUuid: injectResult.boundaryUuid,
  };
}

// ── Queued-message management (WS session:get-queue/edit-queued/delete-queued twins) ──

/** List a session's pending/processing queued messages. */
/**
 * The queue rows a person's queue strip shows: Walnut's own quiet commands (its /compact) are no
 * message of his, and the phone's strip would draw one as his (sessions/walnut-commands.ts). A kept
 * quiet row (held notes, quiet-turn.ts) carries someone's words: shown like a Walnut notice, with
 * its Retry when a Stop sets it aside.
 */
export async function withoutWalnutRows<T extends { id: string; message: string }>(rows: T[]): Promise<T[]> {
  const { isKeptQuietRowId, isQuietRowId } = await import('./quiet-turn.js');
  const { walnutCommandNotice } = await import('./walnut-commands.js');
  return rows.filter((m) => !(isQuietRowId(m.id) && !isKeptQuietRowId(m.id)) && !walnutCommandNotice(m.message));
}

export async function getSessionQueuePayload(sessionId: string): Promise<{ messages: unknown[]; partial?: true }> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  if (!(await getSessionByClaudeId(sessionId))) throw new SessionControlError('session not found', 404);
  const { getQueue } = await import('../session-message-queue.js');
  // Each row says how far it got (waiting, written, taken by the CLI) and what it
  // carries (pictures, files), with the typed words alone as `words` (queue-row-view.ts).
  // The line state is read after the rows: a row taken and answered in between reads
  // waiting for this one read (liveLineWordsOf).
  const { liveLineWordsOf } = await import('./queue-row-view.js');
  // Rows not in the queue yet (a move, a host hand, the spool) still read as waiting here (session-queue-transit.ts).
  const { rowsOnTheWay } = await import('../session-queue-transit.js');
  // After this server's own rows, the ones the host that runs the session keeps parked there
  // (host-queue-rows.ts); `partial` when that host did not answer in time. A row held for the
  // end of a turn or a cold session's next wake reads as queued (presentQueueRows).
  const { withHostParkedRows, presentQueueRows } = await import('./host-queue-rows.js');
  const { rows, partial } = await withHostParkedRows(sessionId, [...await withoutWalnutRows(await getQueue(sessionId)), ...await withoutWalnutRows(await rowsOnTheWay(sessionId))]);
  const live = await liveLineWordsOf(sessionId);
  return {
    messages: await presentQueueRows(rows, sessionId, live),
    ...(partial ? { partial: true as const } : {}),
  };
}

/** Edit a still-pending queued message's text, on `caller`'s word (queued-change.ts editQueued). */
export async function editSessionQueuedMessage(
  sessionId: string,
  messageId: string,
  text: unknown,
  caller: RowCaller,
): Promise<{ ok: true }> {
  if (typeof text !== 'string' || !text.trim()) {
    throw new SessionControlError('text (non-empty string) is required', 400);
  }
  const { editQueued } = await import('./queued-change.js');
  const ok = await editQueued(sessionId, messageId, text, caller).catch(keptAnswer);
  if (!ok) throw new SessionControlError('Message not editable (already processing or not found)', 409);
  return { ok: true };
}

/** Delete a still-pending queued message, on `caller`'s word (host-queue-rows.ts discardQueued). */
export async function deleteSessionQueuedMessage(sessionId: string, messageId: string, caller: RowCaller): Promise<{ ok: true }> {
  // A row the host that runs the session keeps is discarded there (host-queue-rows.ts).
  const { discardQueued, HostUnreachableError } = await import('./host-queue-rows.js');
  const ok = await discardQueued(sessionId, messageId, caller).catch((err: unknown) => {
    // The row is the host's and the host could not be asked: it stays (api-v1.md host_reconnecting).
    if (err instanceof HostUnreachableError) throw new SessionControlError(err.message, 503, { code: 'host_reconnecting' });
    return keptAnswer(err);
  });
  if (!ok) throw new SessionControlError('Message not deletable (already processing or not found)', 409);
  return { ok: true };
}

/** A person's row any other caller asked to change stays as he wrote it: 409 person_words_kept, saying why (api-v1.md). */
async function keptAnswer(err: unknown): Promise<never> {
  const { PersonWordsKeptError, PERSON_WORDS_KEPT } = await import('./person-row-guard.js');
  if (err instanceof PersonWordsKeptError) throw new SessionControlError(err.message, 409, { code: PERSON_WORDS_KEPT });
  throw err;
}

// ── Host directory listing (path picker auto-complete) ──────────────────────

/** In-memory cache for SSH directory listings (avoid re-SSHing for 60s).
 *  `parent` is the daemon-RESOLVED dir (~ expanded): the client filters `dirs`
 *  by `parent`, so a cached hit that echoed the raw `~/` back made every dir
 *  fall out and the picker showed "No matches" only when the cache was warm. */
const dirCache = new Map<string, { dirs: string[]; parent: string; exists: boolean; ts: number }>();
const DIR_CACHE_TTL = 60_000;
const LIST_DIRS_TIMEOUT_MS = 15_000;
/** Default wait before a `pending`-mode caller gets a progress answer instead of dirs. */
export const LIST_DIRS_PENDING_WAIT_MS = 3_000;
const STILL_CONNECTING = Symbol('still-connecting');

export interface ListDirsPending {
  phase: string;
  /** Sentence for the UI ("Uploading the session daemon to X…"). */
  label: string;
  /** How long the current phase has been running (ms). */
  elapsedMs: number;
}

export interface ListDirsHostError {
  /** One-line failure summary (the greppable truth, e.g. "Permission denied (publickey)"). */
  message: string;
  kind: string;
  /** What to do next. */
  hint: string;
  /** ms until an automatic retry is allowed (the connect failure cache). */
  retryInMs?: number;
  /** A plain retry can work with nothing changed (host-connect-hint RETRYABLE). */
  retryable?: boolean;
}

export interface ListDirsResult {
  dirs: string[];
  parent: string;
  exists: boolean;
  cached?: boolean;
  /**
   * Set (with `dirs: []`) when the host is still connecting and the caller opted
   * into `pending` mode: the listing is not known yet, poll again shortly.
   */
  pending?: ListDirsPending;
  /** Set (with `dirs: []`) when the host connect failed and the caller opted into `pending` mode. */
  hostError?: ListDirsHostError;
  /** Some entries did not answer (a link into a hung mount): the list may be missing directories. */
  incomplete?: { unanswered: number; message: string };
}

export interface ListDirsOptions {
  /**
   * Answer a still-connecting host with `{ pending }` after `waitMs` (default
   * 3s) and a failed connect with `{ hostError }`, both HTTP 200, instead of
   * waiting the full 15s and throwing. Opt-in so the frozen mobile contract
   * (wait, then 400) is untouched.
   */
  pending?: boolean;
  waitMs?: number;
}

/**
 * List subdirectories on a host (local or daemon) for path auto-complete.
 * Remote hosts use DaemonConnection; results are cached briefly per host+dir.
 */
export async function listSessionDirs(
  rawPrefix: unknown,
  host: string | undefined,
  rawDepth: unknown,
  opts: ListDirsOptions = {},
): Promise<ListDirsResult> {
  const prefix = String(rawPrefix ?? '/');
  const depth = Math.min(Number(rawDepth) || 2, 4); // preload depth, default 2, max 4

  if (prefix.length > 4096) throw new SessionControlError('prefix too long', 400);
  if (prefix.includes('\0')) throw new SessionControlError('invalid characters in prefix', 400);

  // Expand ~ to home directory (local only — the daemon's fs.ls expands remotely).
  let expandedPrefix = prefix;
  if ((expandedPrefix === '~' || expandedPrefix.startsWith('~/')) && !host) {
    const os = await import('node:os');
    // Preserve trailing slash: ~/ → /Users/me/, ~/foo → /Users/me/foo
    expandedPrefix = os.homedir() + expandedPrefix.slice(1);
  }

  // Find the parent directory to list. Partial matching is the frontend's job.
  const path = await import('node:path');
  const dir = expandedPrefix.endsWith('/') ? expandedPrefix : path.dirname(expandedPrefix);

  if (!host) {
    const listing = await listLocalDirs(dir, depth);
    return { dirs: listing.dirs, parent: listing.parent, exists: listing.exists };
  }

  // Remote: resolve host from config and use DaemonConnection.
  const { getConfig } = await import('../config-manager.js');
  const config = await getConfig();
  const hosts = config.hosts ?? {};
  const hostDef = Object.hasOwn(hosts, host) ? hosts[host] : undefined;
  // Unknown or disabled: answered without dialling (the picker never offers it).
  if (!hostDef || hostDef.enabled === false) throw new SessionControlError('unknown host', 404);
  if (!hostDef.hostname) throw new SessionControlError(`Host "${host}" has no hostname`, 400);
  // Hosts this server must never dial from here: off on a test server, a
  // replica (relays to the primary), a fixture host (host-fixture.ts).
  const { listDirsRoute } = await import('../hosts/host-connect-action.js');
  const route = await listDirsRoute(host, { prefix, depth, pending: opts.pending, waitMs: opts.waitMs });
  if (route.kind === 'answer') return route.result;

  const cacheKey = `${host}::${dir}::${depth}`;
  const cached = dirCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < DIR_CACHE_TTL) {
    return { dirs: cached.dirs, parent: cached.parent, exists: cached.exists, cached: true };
  }

  const dc = await import('../../providers/daemon-connection.js');
  const getDaemonConnectState = route.kind === 'fixture' ? route.state : dc.getDaemonConnectState;
  const { hostDisplayName, inHostTerms } = await import('../hosts/host-display-name.js');
  const hostLabel = hostDisplayName(host, hostDef.label);
  const sshTargetText = hostDef.user ? `${hostDef.user}@${hostDef.hostname}` : hostDef.hostname;
  const hostNames = [host, hostDef.label ?? '', hostDef.hostname, hostDef.user ?? ''];
  const hostErrorResult = (hostError: ListDirsHostError): ListDirsResult =>
    ({ dirs: [], parent: dir, exists: true, hostError });
  // Race against a timeout to cap HTTP request wait time. The connect itself
  // keeps running after the race is lost (getDaemonConnection dedups callers on
  // one in-flight promise), so a later call picks it up where it is. In
  // `pending` mode the wait is short and the answer says which connect step is
  // running; otherwise the legacy 15s-then-400 contract holds. The failure
  // cache in daemon-connection.ts prevents retries for 60s after a failure.
  const requestedWait = opts.waitMs;
  const waitMs = opts.pending
    ? Math.min(Math.max(typeof requestedWait === 'number' && Number.isFinite(requestedWait) ? requestedWait : LIST_DIRS_PENDING_WAIT_MS, 0), LIST_DIRS_TIMEOUT_MS)
    : LIST_DIRS_TIMEOUT_MS;
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeoutPromise = new Promise<typeof STILL_CONNECTING>((resolve) => {
    timeoutId = setTimeout(() => resolve(STILL_CONNECTING), waitMs);
  });
  let conn;
  try {
    // Without `pending` the caller gets no progress answer, so the host-read
    // deadline applies (remote-read-bound.ts): a host already connecting answers
    // 503 host_reconnecting at once, and this request waits at most its cap.
    const [{ boundHostRead }, { link }] = await Promise.all([import('../hosts/remote-read-bound.js'), import('../hosts/link.js')]);
    const dial = () => (route.kind === 'fixture' ? route.connect() : link(host));
    const connecting = opts.pending || route.kind === 'fixture' ? dial() : boundHostRead(host, dial);
    const raced = await Promise.race([connecting, timeoutPromise])
      .finally(() => clearTimeout(timeoutId!));
    if (raced === STILL_CONNECTING) {
      if (!opts.pending) throw new SessionControlError(`Remote connection to ${hostLabel} timed out`, 400);
      const state = getDaemonConnectState(host);
      return {
        dirs: [], parent: dir, exists: true,
        pending: { phase: state.phase, label: describeConnectPhase(state.phase, hostLabel), elapsedMs: state.phaseElapsedMs },
      };
    }
    conn = raced;
  } catch (err) {
    if (err instanceof SessionControlError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    if (opts.pending) {
      const state = getDaemonConnectState(host);
      // Same target facts as the connect path: label, hostname and the port (host_key, C37).
      const { kind, hint, retryable } = classifyHostConnectError(message, sshTargetText, hostNames,
        { label: hostLabel, hostname: hostDef.hostname, user: hostDef.user, port: hostDef.port, net: hostDef.transport === 'net' });
      // The picker shows this under a headline for `kind`, with `hint` as the next
      // step. The message is the one plain sentence every host read says when the
      // last dial failed (remote-read-bound.ts); the dial's own words (an errno, a
      // URL, an ssh line) go to the log only (gate links P5).
      log.web.info('list-dirs: the host connect failed', { host, kind, why: state.error ?? message });
      return hostErrorResult({ message: `Can't reach ${hostLabel} right now.`, kind, hint, retryable, retryInMs: state.retryInMs });
    }
    // SSH failures are client-visible 400s (matches the web route's contract).
    throw new SessionControlError(inHostTerms(message, host, hostLabel), 400);
  }

  // BFS listing via daemon fs.ls. ENOENT → exists:false (success); other
  // daemon errors throw and map to 400. The host is connected at this point,
  // so a failure here is about the directory, never about SSH. The listing is
  // within the host-read deadline too: a connected link that stopped answering
  // held it for the daemon's 30s command timeout (remote-read-bound.ts).
  let listing;
  try {
    const { boundHostRead, HostReconnectingError } = await import('../hosts/remote-read-bound.js');
    try {
      listing = route.kind === 'fixture'
        ? await listRemoteDirs(conn, dir, depth)
        : await boundHostRead(host, () => listRemoteDirs(conn, dir, depth));
    } catch (err) {
      if (!(err instanceof HostReconnectingError)) throw err;
      if (!opts.pending) throw err;
      // The picker's progress shape while the host reconnects; a host that is
      // still connected but did not answer is a listing failure there.
      const state = getDaemonConnectState(host);
      if (!state.connected) {
        return {
          dirs: [], parent: dir, exists: true,
          pending: { phase: state.phase, label: describeConnectPhase(state.phase, hostLabel), elapsedMs: state.phaseElapsedMs },
        };
      }
      const { kind, hint, retryable } = describeListingError(hostLabel);
      return hostErrorResult({ message: err.message, kind, hint, retryable });
    }
  } catch (err) {
    if (err instanceof SessionControlError) throw err;
    const message = inHostTerms(err instanceof Error ? err.message : String(err), host, hostLabel);
    if (opts.pending) {
      const { kind, hint, retryable } = describeListingError(hostLabel);
      return hostErrorResult({ message, kind, hint, retryable });
    }
    throw new SessionControlError(message, 400);
  }

  // Cache results (also under the resolved path — the daemon may have expanded ~).
  // A partial listing is never cached: the entries that did not answer may be
  // directories, and the next ask may find the mount awake again.
  if (listing.unanswered) {
    const n = listing.unanswered;
    return {
      dirs: listing.dirs, parent: listing.parent, exists: listing.exists,
      incomplete: { unanswered: n, message: `listing incomplete: ${n} ${n === 1 ? 'entry' : 'entries'} did not answer` },
    };
  }
  const resolvedCacheKey = `${host}::${listing.parent}::${depth}`;
  const entry = { dirs: listing.dirs, parent: listing.parent, exists: listing.exists, ts: Date.now() };
  dirCache.set(cacheKey, entry);
  if (resolvedCacheKey !== cacheKey) dirCache.set(resolvedCacheKey, entry);
  return { dirs: listing.dirs, parent: listing.parent, exists: listing.exists };
}
