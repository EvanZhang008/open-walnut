/**
 * Session control core — model switch, effort switch, fork, and the picker's
 * model-options data. Shared by the web routes (src/web/routes/sessions.ts),
 * the /api/v1 mobile routes (session-control-v1.ts), and the daemon control
 * relay (cloud companion path) so there is exactly ONE implementation of each
 * behavior.
 *
 * Error contract: every validation/lookup failure throws SessionControlError
 * with an HTTP-ish statusCode (+ optional extra payload fields like
 * existing_session_id). Callers map it onto their own frozen error shape
 * (web: { error: string }, v1: { error: { code, message } }).
 *
 * All provider/tracker imports are dynamic — this module sits in core/ and a
 * static import of claude-code-session.ts (which itself imports half of core)
 * would risk a load cycle.
 */

import { randomUUID } from 'node:crypto';
import { FORK_FOCUS_NOTE, FORK_REQUEST_LINE } from '../../lib/history-injected-banner.js';
import { keepStoreWork } from '../../lib/kept-work.js';
import {
  VALID_SESSION_EFFORT_IDS,
  VALID_SESSION_MODEL_IDS,
  matchSessionModelCatalogEntry,
  migrateFocusTier,
  modelSupportsEffort,
  modelSupportsMaxEffort,
  modelSupportsXhighEffort,
  resolveModelSwitchValue,
  sessionModelsAsCatalog,
  type SessionEffort,
  type SessionModelCatalogEntry,
} from '../types.js';
import { bus, EventNames } from '../event-bus.js';
import { log } from '../../logging/index.js';
import type { SessionMode, SessionRecord, Task } from '../types.js';
import { projectOwnsHold } from '../private-tasks/hold-owner.js';
import { engineCaps } from '../agents/engine-registry.js';
import { rememberAskWalnutSessionPick } from './ask-walnut-launch.js';
import { parseCompanionFields } from '../offline-merge/companion-op.js';
import { readCarriedReport } from '../offline-merge/carried-report.js';
import { parseTaskWriter } from '../user-ask-park.js';
import { RemoteReadError, saysHostAway } from '../hosts/remote-read-error.js';
import { noteFinalAnswer } from '../hosts/repeat-answers.js';
import { isPersonSource } from './send-sent-by.js';
import { ambientStandIn, type StandInSource } from './stand-in-client.js';
import { markTemporary, tracksTemporaryModel, type ModelChoice } from './model-restore.js';
import { askerFrom } from './end-cause.js';
import { judgeOf } from './judge-of.js';
import { dropModelHeldForSpawn, holdModelForSpawn } from './model-held-for-spawn.js';
import { execHostOf } from './session-row-owner.js';
import { COPY_MOVED_ON, copySourceFor } from './copy-source.js';
import { inheritedMode, namedModeFields } from './imported-mode.js';
import { cutFields } from '../../providers/untouched-fork.js';
import { acpMenu, listsOwnModels } from './acp-model-rows.js';
import type { AcpModelCatalog } from '../../providers/acp-worker/protocol.js';

export class SessionControlError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'SessionControlError';
  }
}

/**
 * A control's door of the copy rule (copy-scope.ts): a copy of `source`'s conversation the session
 * runner would refuse is refused here, before a task is made for it, a row is seeded or a file is
 * restored. A row seeded for a refused copy stayed behind as a fork of the source (2026-12-23).
 */
export async function assertMayCopy(source: import('./copy-scope.js').CopySource): Promise<void> {
  // A copy of the companion's stand-in chat would run outside the limits that keep that chat closed.
  if ((await import('./cloud-chat-lane.js')).isCloudChatLaneKey(source.lane)) {
    throw new SessionControlError('The cloud companion answers this chat in a closed session, which cannot be copied', 409);
  }
  const scope = await (await import('./copy-scope.js')).copyScopeOf(source);
  if (scope.scope === 'scoped') {
    throw new SessionControlError('An area conversation cannot be copied into another task.', 409, { code: 'area_scoped' });
  }
  if (scope.scope === 'unreadable') {
    log.session.warn('no copy made: the scope of the session\'s task could not be read', { sessionId: source.claudeSessionId, taskId: source.taskId, why: scope.why.slice(0, 300) });
    throw new SessionControlError('This conversation was not copied: whether its task shares its conversations could not be read. Try again in a moment.', 409, { code: 'scope_unreadable' });
  }
}

// ── The live CLI, without letting an unreachable host hold the request ──────

type LiveSession = NonNullable<Awaited<ReturnType<
  typeof import('../../providers/claude-code-session.js')['sessionRunner']['getOrAttachLiveSession']
>>>;

/**
 * A control's view of the session's CLI. `session`: a CLI answered for it.
 * Neither field: no CLI runs. `hostError`: the session's host cannot be asked
 * right now, so whether a CLI runs there is UNKNOWN; the error names the host
 * (503 host_reconnecting).
 *
 * Why (2026-10-01): the phone's model menu on a stopped session waited on a
 * liveness probe over the Mac's link to the host. That link had gone silent
 * while still counted as connected, the probe rode the daemon command's 30s
 * timeout, the companion's 30s relay budget ran out first, and the phone said
 * "Can't reach your Mac right now" about a Mac that was answering. A stopped
 * session's model and effort live in its record, and only a live CLI needs the
 * host (a session its host runs apart: its record is that host's, so its pick
 * goes there whatever its status, host-judged-controls.ts pickOnHost, before
 * this is asked). So: no link now = unreachable at once (never wait on a dial this request
 * did not start); a link = the host-read bound (core/hosts/remote-read-bound.ts),
 * within the control's cap: CONTROL_READ_CAP_MS when the record says a CLI runs,
 * STOPPED_CHECK_CAP_MS when it does not (the host is only asked whether a CLI the
 * record does not know about runs there; past that the record answers).
 */
async function liveSessionForControl(
  sessionId: string,
  record: Pick<SessionRecord, 'host' | 'judge' | 'process_status'>,
): Promise<{ session?: LiveSession; hostError?: SessionControlError }> {
  // Where this server reaches the CLI, never the row's raw `host`: a row a host's own service owns
  // names that host's key, and its CLI runs right here (session-row-owner.ts execHostOf). Read raw,
  // the host asked its own key of a pool that holds its machine as '__local__' alone, found no
  // link, and refused every model or effort change of a live session it runs as an unreachable host.
  const host = execHostOf(record);
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const attach = () => sessionRunner.getOrAttachLiveSession(sessionId).catch(() => undefined);
  const bound = await import('../hosts/remote-read-bound.js');
  if (!bound.isRemoteHost(host)) return { session: await attach() };
  const { isDaemonConnected } = await import('../../providers/daemon-connection.js');
  if (!isDaemonConnected(host)) return { hostError: await hostUnreachableError(host) };
  try {
    const capMs = recordSaysLive(record) ? CONTROL_READ_CAP_MS : STOPPED_CHECK_CAP_MS;
    return { session: await cappedControlRead(host, attach, capMs) };
  } catch (err) {
    if (err instanceof bound.HostReconnectingError) return { hostError: err };
    throw err;
  }
}

/**
 * A control's whole budget for a read on a connected host, whatever the read
 * bound itself does (a quiet-link probe there answers sooner): under the
 * companion's 30s relay budget, so the phone hears the host's name, never a
 * relay timeout. Without it a link that is connected but silent held the
 * request for the daemon command's own 30s timeout.
 */
export const CONTROL_READ_CAP_MS = 20_000;
/**
 * The check for a CLI on a session whose record says none runs. A host that
 * answers does so in well under a second; a link that is connected but silent
 * (the Mac has not noticed yet) must not hold a stopped session's menu or pick,
 * which its record answers.
 */
export const STOPPED_CHECK_CAP_MS = 3_000;

async function cappedControlRead<T>(
  host: string | undefined, read: () => Promise<T>, capMs = CONTROL_READ_CAP_MS,
): Promise<T> {
  const bound = await import('../hosts/remote-read-bound.js');
  if (!bound.isRemoteHost(host)) return read();
  const work = bound.boundHostRead(host, read);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), capMs); });
  try {
    const first = await Promise.race([work.then((value) => ({ value })), late]);
    if (first !== 'late') return first.value;
  } finally {
    clearTimeout(timer);
  }
  work.catch(() => { /* answered degraded; the link's own timeout ends it */ });
  const { hostDisplayNameFor } = await import('../hosts/host-display-name.js');
  throw new bound.HostReconnectingError(host, await hostDisplayNameFor(host));
}

/** The pool has no link to `host` now: the answer, in the host's name. */
async function hostUnreachableError(host: string): Promise<SessionControlError> {
  const [{ HostReconnectingError }, { hostDisplayNameFor }] = await Promise.all([
    import('../hosts/remote-read-bound.js'), import('../hosts/host-display-name.js'),
  ]);
  const name = await hostDisplayNameFor(host);
  // No link at all (not a dial in progress, whose default sentence is "Reconnecting to <host>").
  const err = new HostReconnectingError(host, name);
  err.message = `Can't reach ${name} right now`;
  return err;
}

/** `read` (which needs the session's host) within the host-read bound. */
async function boundSessionHostRead<T>(sessionId: string, read: () => Promise<T>): Promise<T> {
  const [{ getSessionByClaudeId }, { boundHostRead }] = await Promise.all([
    import('../session-tracker.js'), import('../hosts/remote-read-bound.js'),
  ]);
  return boundHostRead((await getSessionByClaudeId(sessionId))?.host, read);
}

/** Does the record say a CLI is running? (The host is the authority; this is the fallback.) */
function recordSaysLive(record: { process_status?: string }): boolean {
  return record.process_status === 'running' || record.process_status === 'idle';
}

/** HTTP status → relay errorKind (same vocabulary as mobile-launch.ts). */
export function controlErrorKind(status: number): string {
  if (status === 404) return 'not_found';
  if (status === 405) return 'method_not_allowed';
  if (status === 409) return 'conflict';
  if (status === 413) return 'payload_too_large';
  if (status === 431) return 'headers_too_large';
  if (status === 502) return 'bad_gateway';
  if (status === 503) return 'unavailable';
  if (status === 504) return 'gateway_timeout';
  if (status >= 500) return 'internal';
  return 'bad_request';
}

// ── Effort ──────────────────────────────────────────────────────────────────

export interface EffortChangeResult {
  effort: SessionEffort;
  appliedLive: boolean;
  effectiveEffort?: string;
  overridden: boolean;
}

/**
 * Whether `model` takes `effort`. Authority, most to least trusted: (1) the
 * catalog row's explicit supportedEffortLevels list, (2) its supportsEffort
 * boolean (can veto but not grant xhigh/max: those need the static per-family
 * gate too), (3) the static model tables as last resort (no catalog row anywhere).
 */
export function effortSupportedBy(effort: SessionEffort, model: string | undefined, row: SessionModelCatalogEntry | null): boolean {
  const levels = row?.supportedEffortLevels;
  if (levels !== undefined) return levels.includes(effort);
  if (effort === 'xhigh') return row?.supportsEffort !== false && modelSupportsXhighEffort(model);
  if (effort === 'max') return row?.supportsEffort !== false && modelSupportsMaxEffort(model);
  return row?.supportsEffort ?? modelSupportsEffort(model);
}

/**
 * Change a session's reasoning effort. Persists record.effort (cold --resume
 * re-applies --effort) and, when the CLI is live, pushes apply_flag_settings +
 * reads back the CLI's true effort. Capability authority order (do not
 * simplify — see the web route's original comment): (1) the live/host catalog
 * row's supportedEffortLevels, (2) its supportsEffort boolean (veto only for
 * xhigh/max), (3) the static model-family tables.
 */
export async function applySessionEffortChange(
  sessionId: string,
  rawEffort: unknown,
  /** `remember: false`: asked by the leader of the host that runs the session (host-lifecycle.ts); the pick for the next Ask Walnut is the leader's to keep.
   *  `hostWaitMs`: how long a host that runs the session is waited for (host-judged-controls.ts; a pick that came through the companion has less time). */
  opts: { remember?: boolean; hostWaitMs?: number } = {},
): Promise<EffortChangeResult> {
  if (typeof rawEffort !== 'string' || !VALID_SESSION_EFFORT_IDS.has(rawEffort)) {
    throw new SessionControlError('effort must be one of low/medium/high/xhigh/max', 400);
  }
  const effort = rawEffort as SessionEffort;

  // A session its host runs: the pick is that host's to keep and apply (host-judged-controls.ts
  // pickOnHost). Null: a host from before it, which takes only the live apply below, as before.
  let olderHost = false;
  if (judgeOf(sessionId) === 'host') {
    const kept = await (await import('./host-judged-controls.js')).changeEffortOnHost(sessionId, effort, opts.hostWaitMs);
    if (kept) {
      if (opts.remember !== false) await rememberAskWalnutSessionPick(sessionId, { effort });
      return kept;
    }
    olderHost = true;
  }

  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js');
  const { sessionRunner, holdEffortForSpawn } = await import('../../providers/claude-code-session.js');
  const { getHostModelCatalog } = await import('../host-model-catalog.js');

  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('session not found', 404);

  const live = await liveSessionForControl(sessionId, record);
  // A live CLI needs its host. Unreachable while the record says a CLI runs: the
  // change could not reach it, so nothing changes (the error names the host). A
  // stopped session's pick is its record's, and applies at the next start.
  if (live.hostError && recordSaysLive(record)) throw live.hostError;
  const session = live.session;
  const recordModel = record.cliModel || record.model;
  let model = recordModel;
  let liveRow: SessionModelCatalogEntry | null = null;
  if (session) {
    const [settings, catalog] = await Promise.all([
      session.getSettingsSnapshot().catch(() => null),
      session.getModelCatalog().catch(() => null),
    ]);
    model = settings?.applied.model || recordModel;
    liveRow = matchSessionModelCatalogEntry(catalog?.models ?? [], model);
  }
  if (!liveRow) {
    // Live catalog unavailable (dead session / CLI timeout): consult the
    // persisted host catalog — the SAME source the picker renders from — so
    // a level the UI shows enabled can't 409 here on static-table grounds.
    const hostCatalog = await getHostModelCatalog(record.host).catch(() => null);
    liveRow = matchSessionModelCatalogEntry(hostCatalog?.models ?? [], model);
  }

  if (!effortSupportedBy(effort, model, liveRow)) {
    throw new SessionControlError(
      `Model "${model ?? 'unknown'}" does not support "${effort}" reasoning effort`, 409,
    );
  }

  // Persist first so the badge + cold-resume fallback reflect the choice even
  // if the session isn't live right now.
  await updateSessionRecord(sessionId, { effort });

  let applied = false;
  let applyError: unknown;
  let effectiveEffort: string | undefined;
  if (session) {
    try {
      applied = await session.applyEffort(effort);
      // The apply_flag_settings ACK returns success even when the CLI silently
      // overrides (env CLAUDE_CODE_EFFORT_LEVEL) or downgrades — read back the
      // CLI's true effort instead of trusting the ACK.
      if (applied) {
        effectiveEffort = (await session.refreshEffectiveEffort('effort-change').catch(() => null)) ?? undefined;
      }
    } catch (err) {
      applyError = err;
      // Non-fatal: the persisted effort still applies on the next (re)spawn.
      log.session.warn('applyEffort control_request failed — persisted for next spawn', {
        sessionId, effort, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // A host from before it kept picks, and its running CLI did not say it took this one: never answered as done.
  if (olderHost && !applied) throw await olderHostRefusal(sessionId, record, applyError ?? live.hostError);
  // No CLI took it (still spawning, or not running): the next spawn of this
  // session adopts it when it lands, so its first record write cannot undo it.
  if (!applied) holdEffortForSpawn(sessionId, effort);
  // An Ask Walnut session's pick is also the default for the NEXT Ask Walnut
  // (no-op for every other session; never throws). Awaited, not detached: a
  // stray task-store open after the caller has moved on is a leak.
  if (opts.remember !== false) await rememberAskWalnutSessionPick(sessionId, { effort });

  const overridden = effectiveEffort !== undefined && effectiveEffort !== effort;
  log.session.info('session effort changed', { sessionId, effort, appliedLive: applied, effectiveEffort, overridden });
  return { effort, appliedLive: applied, effectiveEffort, overridden };
}

// ── Model ───────────────────────────────────────────────────────────────────

export type ModelChangeResult =
  | { model: string; cliModel: string; appliedLive: boolean; effectiveModel?: string }
  /** Codex/ACP sessions answer this simpler shape (same as the web route). */
  | { applied: true; model: string };

/**
 * Change a session's model mid-session. Persists record.cliModel (cold
 * --resume respawns with the new --model) and pushes apply_flag_settings when
 * the CLI is live, verifying via a get_settings read-back.
 */
export async function applySessionModelChange(
  sessionId: string,
  rawModel: unknown,
  /** `remember: false`: Walnut's own switch (safeguard-switch.ts), never a pick for the next Ask Walnut.
   *  `choice`: who picked it (model-restore.ts modelChoiceOf): an agent's pick holds for one turn, a
   *  person's is the session's own. Absent (Walnut's own switches): the one-turn mark is left as it is.
   *  `hostWaitMs`: how long a host that runs the session is waited for (host-judged-controls.ts). */
  opts: { remember?: boolean; choice?: ModelChoice; hostWaitMs?: number } = {},
): Promise<ModelChangeResult> {
  if (typeof rawModel !== 'string' || !rawModel.trim()) {
    throw new SessionControlError('model must be a non-empty string', 400);
  }

  // A session its host runs: the pick and its one-turn mark are that host's to keep and apply
  // (host-judged-controls.ts pickOnHost). Null: a host from before it, which takes only the live
  // apply below, as before (an agent's one-turn pick is then not moved back until that host updates).
  let olderHost = false;
  if (judgeOf(sessionId) === 'host') {
    const kept = await (await import('./host-judged-controls.js')).changeModelOnHost(sessionId, rawModel, opts.choice, opts.hostWaitMs);
    if (kept) {
      // Not for a value the CLI just refused, nor an engine that keeps its own model (as below).
      if (opts.remember !== false && 'cliModel' in kept && !cliRefused(kept)) await rememberAskWalnutSessionPick(sessionId, { model: rawModel });
      return kept;
    }
    olderHost = true;
  }

  const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js');
  const { sessionRunner } = await import('../../providers/claude-code-session.js');

  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('session not found', 404);

  if (engineCaps(record.engine).modelSwitch === 'config-option') {
    const acpSession = await sessionRunner.findOrAttachAcpSession(sessionId).catch(() => undefined);
    const applied = acpSession
      ? await acpSession.setModel(rawModel).catch((err: unknown) => {
          log.session.warn('ACP session model switch failed', {
            sessionId, model: rawModel,
            error: err instanceof Error ? err.message : String(err),
          });
          return false;
        })
      : false;
    if (!applied) throw new SessionControlError('model switch failed', 409);
    log.session.info('ACP session model changed', { sessionId, model: rawModel });
    return { applied: true, model: rawModel };
  }

  const cliModel = resolveModelSwitchValue(rawModel);
  if (!cliModel) {
    throw new SessionControlError(
      `model must be a catalog value from the models endpoint or one of: ${[...VALID_SESSION_MODEL_IDS].join('/')}`, 400,
    );
  }

  // Which CLI the change is for, BEFORE anything is written: a live CLI whose
  // host can't be reached must not end up with a record that says a model it is
  // not running (same rule as effort above).
  const live = await liveSessionForControl(sessionId, record);
  if (live.hostError && recordSaysLive(record)) throw live.hostError;

  // Persist first — the durable cold-resume fallback (apply_flag_settings is
  // in-memory only).
  await updateSessionRecord(sessionId, { cliModel });

  let applied = false;
  let applyError: unknown;
  let effectiveModel: string | undefined;
  let rejectedByCli = false;
  const session = live.session;
  if (session) {
    try {
      applied = await session.applyModel(cliModel);
      // The ACK is success even for a silently-ignored value — read back
      // applied.model as the truth.
      if (applied) {
        effectiveModel = (await session.refreshAppliedSettings('model-change').catch(() => null))?.model ?? undefined;
        // Read-back disagrees ⇒ the CLI rejected or substituted it. The cached
        // catalog is evidently stale — drop it so the picker refetches, and
        // report the switch did NOT take.
        if (cliRefused({ cliModel, effectiveModel })) {
          applied = false;
          rejectedByCli = true;
          session.invalidateModelCatalog();
        }
      }
    } catch (err) {
      applyError = err;
      // Non-fatal: the persisted cliModel still applies on the next (re)spawn.
      log.session.warn('applyModel control_request failed — persisted for next spawn', {
        sessionId, model: cliModel, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  // A host from before it kept picks, and its running CLI did not say it took this one: never answered as done.
  if (olderHost && !applied && !rejectedByCli) throw await olderHostRefusal(sessionId, record, applyError ?? live.hostError);
  // No CLI answered for it (still spawning, not running, or a running one that did not answer in
  // time): the session is marked, and a spawn of it that lands reads the record's model then and
  // tells its CLI (model-held-for-spawn.ts), as an effort picked in that moment (holdEffortForSpawn).
  // A pick a CLI answered for owes a later spawn nothing: the mark of an earlier pick goes with it.
  if (!applied && !rejectedByCli) holdModelForSpawn(sessionId);
  else dropModelHeldForSpawn(sessionId);
  // Same memory the draft's walnut pill reads back: the RAW picker value, so
  // the pill re-selects this exact row next time (no-op off Ask Walnut). Not
  // for a value the CLI just refused — that must not become every future Ask
  // Walnut's default.
  if (!rejectedByCli && opts.remember !== false) await rememberAskWalnutSessionPick(sessionId, { model: rawModel });
  // An agent's pick holds for one turn (model-restore.ts puts the session back); a person's is its own.
  if (!rejectedByCli && opts.choice && tracksTemporaryModel(record)) {
    const mark = opts.choice === 'agent' ? markTemporary(record, cliModel, 'agent', new Date().toISOString()) : null;
    if (mark || record.modelTemporary) await updateSessionRecord(sessionId, { modelTemporary: mark });
  }

  log.session.info('session model changed', { sessionId, model: rawModel, cliModel, appliedLive: applied, effectiveModel });
  return { model: rawModel, cliModel, appliedLive: applied, effectiveModel };
}

/** A model change's answer says the CLI runs another model than the one asked for: it refused or replaced it. */
function cliRefused(r: { cliModel: string; effectiveModel?: string }): boolean {
  return !!r.effectiveModel && !modelReadBackMatches(r.cliModel, r.effectiveModel);
}

/**
 * A pick of a session whose host is on a Walnut from before the host kept picks (pickOnHost
 * answered null), which the live apply here did not take. This server always holds a handle on
 * such a session, running or not (host-judged-runner.ts hands its proxy to every lookup), so "a
 * CLI runs" is told by the apply itself, never by the handle. Written here, the pick is left out
 * as the host's (session-tracker.ts ownedPartOf), and it was answered as done: refused instead,
 * with nothing remembered, by what the apply said (host-judged-controls.ts olderHostPickRefusal).
 * A pick a running CLI took holds until that CLI ends.
 */
async function olderHostRefusal(sessionId: string, record: Pick<SessionRecord, 'host' | 'judge'>, failure: unknown): Promise<Error> {
  return (await import('./host-judged-controls.js')).olderHostPickRefusal(failure, { sessionId, host: execHostOf(record) });
}

/** Does the get_settings read-back string plausibly equal what we switched to?
 *  Tolerates decoration differences: 'global.anthropic.claude-opus-4-6-v1[1m]'
 *  vs 'claude-opus-4-6[1m]' vs 'opus[1m]' all describe the same runtime model.
 *  Aliases ('opus', 'sonnet[1m]') can't be compared literally — for those we
 *  only require family containment. 'default' can resolve to anything → always
 *  matches (the CLI decides what default means). */
export function modelReadBackMatches(requested: string, effective: string): boolean {
  if (requested === 'default') return true;
  const strip = (s: string) => s.toLowerCase().replace(/\[1m\]$/, '').replace(/[-_]v\d+(:\d+)?$/, '');
  const req = strip(requested);
  const eff = strip(effective);
  if (req === eff || eff.includes(req) || req.includes(eff)) return true;
  // Alias forms: compare family + [1m]-ness instead of the raw strings.
  const fam = (s: string) => ['haiku', 'sonnet', 'fable', 'opus', 'mythos'].find((f) => s.includes(f));
  const is1m = (s: string) => /\[1m\]$/.test(s.toLowerCase());
  return fam(req) !== undefined && fam(req) === fam(eff) && is1m(requested) === is1m(effective);
}

// ── Model options (mobile picker data) ──────────────────────────────────────

export interface ModelOption {
  id: string;
  label: string;
  /** Additive: the canonical model id this row resolves to, when the catalog
   *  knows it (alias rows like 'default'/'opus'/'haiku' name a real model only
   *  here). The phone derives its row labels from it with the web picker's own
   *  rule (`catalogRowLabel`). Absent = unknown (static fallback, old CLI). */
  resolvedModel?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: SessionEffort[];
}

export interface ModelOptionsResult {
  models: ModelOption[];
  /** Row id the picker should highlight (live applied model when readable,
   *  else the record's requested model). Null when unknown. */
  current: string | null;
  /** Effort level the picker should highlight. The CLI's TRUE applied effort when
   *  the live read succeeded, else the record's requested/last-known value. Must
   *  prefer live truth for the same reason the web pill does: the level often
   *  lives in the CLI's own settings.json, so `record.effort` is undefined and
   *  reading it alone made the sheet show a different level than the session runs. */
  currentEffort: string | null;
  /** Additive: the record says a CLI runs, but its host can't be asked now, so
   *  `current` is the record's and a change can't reach the CLI. The sentence
   *  names the host ("Can't reach <label> right now"). Absent when the host
   *  answered, or when no CLI runs: a stopped session's pick needs no host,
   *  but for a session its host runs, whose pick goes to that host whatever its
   *  status and answers `host_reconnecting` while it is away. */
  hostNote?: string;
}

/**
 * Picker data for the mobile model sheet. Catalog authority order mirrors
 * GET /api/sessions/:id/models: live CLI catalog → the host's last-known
 * catalog → the static SESSION_MODELS registry (first install).
 */
export async function computeModelOptions(sessionId: string): Promise<ModelOptionsResult> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const { getHostModelCatalog } = await import('../host-model-catalog.js');

  const record = await getSessionByClaudeId(sessionId);
  if (!record) throw new SessionControlError('session not found', 404);
  if (listsOwnModels(record.engine)) return acpModelOptions(sessionId, record);

  let entries: SessionModelCatalogEntry[] | null = null;
  let liveModel: string | null = null;
  let liveEffort: string | null = null;
  // The menu is the record's and the host catalog's to answer: an unreachable
  // host only means no live read-back (never a failed menu, see liveSessionForControl).
  const live = await liveSessionForControl(sessionId, record);
  let hostNote: string | undefined;
  if (live.hostError && recordSaysLive(record)) hostNote = live.hostError.message;
  const session = live.session;
  if (session) {
    const liveReads = () => Promise.all([
      session.getSettingsSnapshot().catch(() => null),
      session.getModelCatalog().catch(() => null),
    ]);
    // The reads ride the same link: bounded the same way, and a host that stops
    // answering halfway means no read-back rather than a held menu.
    const bound = await import('../hosts/remote-read-bound.js');
    const [settings, catalog] = await cappedControlRead(execHostOf(record), liveReads).catch((err: unknown) => {
      if (!(err instanceof bound.HostReconnectingError)) throw err;
      hostNote = err.message;
      return [null, null] as const;
    });
    liveModel = settings?.applied.model ?? null;
    // applied.effort is the CLI's runtime truth (already reflects env overrides
    // and unsupported-level downgrades). Validate before trusting it so an
    // unknown future level can't reach the client as a selectable id.
    const rawEffort = settings?.applied.effort;
    liveEffort = typeof rawEffort === 'string' && VALID_SESSION_EFFORT_IDS.has(rawEffort)
      ? rawEffort
      : null;
    if (catalog && catalog.models.length > 0) entries = catalog.models;
    // Same reconcile the web picker's live pull does: one round-trip serves both
    // the sheet and the persisted record, so effectiveEffort stops being stale
    // for every other reader too.
    if (settings) void session.refreshAppliedSettings('model-options-pull', settings.applied).catch(() => null);
  }
  if (!entries) {
    const hostCatalog = await getHostModelCatalog(record.host).catch(() => null);
    entries = hostCatalog?.models && hostCatalog.models.length > 0
      ? hostCatalog.models
      : sessionModelsAsCatalog();
  }

  // Live truth first (see the field's doc comment); the record is only the
  // fallback for a session the CLI couldn't answer for.
  const options = modelOptionsFromCatalog(
    entries,
    liveModel || record.cliModel || record.model || null,
    liveEffort ?? record.effectiveEffort ?? record.effort ?? null,
  );
  return hostNote ? { ...options, hostNote } : options;
}

/**
 * The menu of a session whose engine lists its own models (acp-model-rows.ts), never Claude Code's
 * host catalog. A session whose record says no CLI runs answers from what this server already holds
 * (its ACP object here, else its record): a menu read never starts a worker. A live one is read
 * within the control caps, on this machine too, so a slow read answers the record's model rather
 * than holding the request (the phone's relay has 30 s). Shared by the phone's sheet and
 * GET /api/sessions/:id/models.
 */
export async function acpMenuFor(sessionId: string, record: SessionRecord): Promise<{ rows: SessionModelCatalogEntry[]; current: string | null; live: boolean; hostNote?: string }> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const bound = await import('../hosts/remote-read-bound.js');
  let hostNote: string | undefined;
  let catalog: AcpModelCatalog | null = null;
  // Its place, not the row's raw host: a host's own replica runs its own rows here (session-row-owner.ts).
  const host = execHostOf(record);
  const remote = bound.isRemoteHost(host);
  if (!recordSaysLive(record)) {
    catalog = sessionRunner.findAcpSession(sessionId)?.modelCatalog ?? null;
  } else if (remote && !(await import('../../providers/daemon-connection.js')).isDaemonConnected(host!)) {
    hostNote = (await hostUnreachableError(host!)).message;
  } else {
    const read = async () => (await sessionRunner.findOrAttachAcpSession(sessionId).catch(() => undefined))?.modelCatalog ?? null;
    catalog = remote
      ? await cappedControlRead(host, read).catch((err: unknown) => {
          if (!(err instanceof bound.HostReconnectingError)) throw err;
          hostNote = err.message;
          return null;
        })
      : await readWithin(read, CONTROL_READ_CAP_MS);
  }
  const { rows, current } = acpMenu(catalog, record);
  return { rows, current, live: !!catalog && catalog.availableModels.length > 0, ...(hostNote ? { hostNote } : {}) };
}

/** `read`'s value, or null once `ms` pass first (the read goes on; nothing waits for it). */
async function readWithin<T>(read: () => Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); timer.unref?.(); });
  try {
    return await Promise.race([read().catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function acpModelOptions(sessionId: string, record: SessionRecord): Promise<ModelOptionsResult> {
  const { rows, current, hostNote } = await acpMenuFor(sessionId, record);
  const options = modelOptionsFromCatalog(rows, current, null);
  return hostNote ? { ...options, hostNote } : options;
}

/**
 * The picker data from a catalog and the session's runtime model and effort.
 * Shared by the live path above and the companion's copy while the Mac is away
 * (model-options-copy.ts), so both answer the same shape.
 */
export function modelOptionsFromCatalog(
  entries: SessionModelCatalogEntry[],
  runtimeModel: string | null,
  currentEffort: string | null,
): ModelOptionsResult {
  const models: ModelOption[] = entries
    .filter((e) => !e.disabled)
    .map((e) => ({
      id: e.value,
      label: e.displayName,
      ...(e.resolvedModel ? { resolvedModel: e.resolvedModel } : {}),
      ...(e.supportsEffort !== undefined ? { supportsEffort: e.supportsEffort } : {}),
      ...(e.supportedEffortLevels !== undefined ? { supportedEffortLevels: e.supportedEffortLevels } : {}),
    }));
  // Highlight the ACTIVE row: match the runtime model against the catalog so
  // `current` is a valid `id` from `models` whenever possible; fall back to
  // the raw model string so the client can at least display it.
  const activeRow = matchSessionModelCatalogEntry(entries, runtimeModel);
  return { models, current: activeRow?.value ?? runtimeModel, currentEffort };
}

// ── Fork ────────────────────────────────────────────────────────────────────

export interface ForkSessionInput {
  task_id?: string;
  create_child_task?: boolean;
  child_title?: string;
  message?: string;
  title?: string;
  model?: string;
  /** Pre-built image context block ("read these files" annotation) — the web
   *  route builds it from uploaded images; v1/relay callers pass nothing. */
  imageContext?: string;
  /** Internal (transfer, never an HTTP field): run the fork on another host or
   *  in another directory. The caller has already put the source transcript
   *  where the CLI looks for it there (~/.claude/projects/<encoded cwd>/). */
  placeOverride?: { host?: string; cwd: string };
  /** Internal (transfer): the message is sent as is, without the fork focus line. */
  rawMessage?: boolean;
  /** Internal (transfer): the fork's effort and permission mode, over the source's. */
  effort?: SessionEffort;
  permissionMode?: SessionMode;
  /** Internal (transfer): resume from this private stage file instead of the source's id. */
  resumeFile?: string;
  /** Internal (transfer): the attempt whose fork this is (TRANSFER_FORK_INIT carries it). */
  transferAttemptId?: string;
}

export interface ForkSessionResult {
  status: 'pending';
  sourceSessionId: string;
  sessionId: string;
  taskId: string;
  title: string;
  childTaskCreated?: boolean;
  host?: string;
}

export interface ForkSiblingTaskOptions {
  /** Explicit title (fork's `child_title`). Wins over everything, no refine. */
  childTitle?: string;
  /** Specific label already known (a side thread's derived title): title becomes
   *  `<titlePrefix> - fork of <sourceBaseTitle>` and NO background refine runs. */
  titlePrefix?: string;
  /** Text the background title refine summarizes (fork: the fork message;
   *  promote: the thread's first question). Only used when neither childTitle
   *  nor titlePrefix is given. */
  prompt?: string;
  /** Stored as the task description (promote passes the question). */
  description?: string;
  /** Bus `source` tag for TASK_CREATED / TASK_GROUPS_CHANGED emits ('fork' today).
   *  The background title refine tags its own emits `<source>-title`. */
  source: string;
}

/**
 * Create a SIBLING task of `sourceTaskId` and group the two together: the
 * shared core of "fork this session" and "promote a side thread". Both are a
 * person splitting live work off an existing task, so both want the same shape:
 * an independent task (NOT a subtask, the lifecycles are separate) that the
 * board shows next to its origin, inside the origin's folder when it has one.
 *
 * The new task inherits the source's project, source, pin tier and walnut_agent
 * flag. Grouping and the two background label refines are best-effort: the task
 * exists regardless, standalone if grouping failed.
 */
export async function createForkSiblingTask(
  sourceTaskId: string,
  opts: ForkSiblingTaskOptions,
): Promise<{ task: Task; groupId?: string }> {
  const { getTask, addTask, updateTask } = await import('../task-manager.js');

  let sourceTask: Task;
  try {
    sourceTask = await getTask(sourceTaskId);
  } catch {
    throw new SessionControlError(`Source task "${sourceTaskId}" not found`, 404);
  }

  // When the caller didn't supply a title (explicit, or a known label to prefix),
  // use a plain `Fork of <source>` placeholder now and (below, after addTask)
  // refine it asynchronously into `<2-4 word summary of the prompt> - fork of <source>`.
  //
  // Fork-of-a-fork: strip any existing fork decoration from the source title
  // first, otherwise titles compound without bound ("X - fork of Y - fork of
  // Z - …" reached 290+ chars in practice and permanently failed external
  // sync plugins with title-length limits).
  const { forkBaseTitle } = await import('../fork-base-title.js');
  const sourceBaseTitle = forkBaseTitle(sourceTask.title);
  const explicitTitle = opts.childTitle
    || (opts.titlePrefix ? `${opts.titlePrefix} - fork of ${sourceBaseTitle}` : undefined);
  const autoTitle = !explicitTitle;
  const newTitle = explicitTitle || `Fork of ${sourceBaseTitle}`;
  // Inherit the source's TIER in the SAME write as the pin, so a fork of a
  // Focus task is born in Focus (the old create → setFocusTier pair could
  // half-land and leave the fork in Satellite). A stored tier the registry no
  // longer knows is filtered out here rather than failing the fork: replaying
  // a stale value is exactly the lenient case addTask refuses, and a fork must
  // never die over the source's leftover tier id.
  let inheritedTier: string | undefined;
  if (sourceTask.pinned && sourceTask.focus_tier) {
    const { getCustomTiers } = await import('../task-manager.js');
    // A source row that still stores a retired name is read as its successor.
    const sourceTier = migrateFocusTier(sourceTask.focus_tier);
    const known = ['focus', 'wait'].includes(sourceTier)
      || (await getCustomTiers()).some((t) => t.id === sourceTier);
    if (known) inheritedTier = sourceTier;
    else {
      log.session.warn('fork: source tier is not registered, filing the fork in Satellite', {
        sourceTaskId: sourceTask.id, tier: sourceTask.focus_tier,
      });
    }
  }
  // No _skipPluginOps: a fork inherits the source's source (e.g. an external
  // sync plugin) and must pass the same content validation + push as any
  // other task. addTask throws on invalid content → surfaced to the caller.
  const { task: newFork } = await addTask({
    title: newTitle,
    project: sourceTask.project || '',
    source: sourceTask.source,
    // The fork holds the same conversation: a private task's fork is private, whatever its project.
    ...(sourceTask.sync_hold && !projectOwnsHold(sourceTask.sync_hold) ? { private_asked: true } : {}),
    ...(opts.description ? { description: opts.description } : {}),
    // A fork is a person splitting off live work, so it joins the board like
    // any other hand-made task (Satellite = pinned, no stored tier).
    pinned: true,
    ...(inheritedTier ? { focus_tier: inheritedTier } : {}),
    // Forking an Ask Walnut conversation yields another Ask Walnut
    // conversation: without the flag the fork loses the amber marker AND the
    // persona drift repair (both key on task.walnut_agent, never on project).
    ...(sourceTask.walnut_agent ? { walnut_agent: true } : {}),
    ...(sourceTask.walnut_agent && sourceTask.agent_id ? { agent_id: sourceTask.agent_id } : {}),
  });
  // Visually group the source task + fork: the source's folder when it has
  // one, otherwise a new folder holding both (label refined in the background).
  // Best-effort: a grouping failure leaves the fork standalone.
  const { joinOrCreateSiblingFolder } = await import('./caller-placement.js');
  const placed = await joinOrCreateSiblingFolder(sourceTask, newFork.id, {
    eventSource: opts.source, refineTitles: [sourceTask.title, newTitle],
  });
  const forkGroupId = placed.groupId;

  // Emit task:created with the FINAL persisted state, not the stale addTask()
  // reference: the grouping above mutated a store clone, so `newFork` still
  // says no group_id. (Pin + tier DO ride the create now, so the re-read is
  // only about grouping.)
  let task: Task;
  try {
    task = await getTask(newFork.id);
  } catch {
    task = newFork; // re-read is best-effort; stale beats no event
  }
  bus.emit(EventNames.TASK_CREATED, { task }, ['web-ui'], { source: opts.source });

  // Refine the auto-generated title in the background: summarize the fork's
  // new prompt into a few English words → `<words> - fork of <source>`.
  // Fire-and-forget; failures keep the `Fork of <source>` placeholder.
  if (autoTitle && opts.prompt?.trim()) {
    const forkId = newFork.id;
    const sourceTitle = sourceBaseTitle;
    const placeholderTitle = newTitle;
    const prompt = opts.prompt;
    const titleSource = `${opts.source}-title`;
    void keepStoreWork((async () => {
      try {
        const { summarizeForkPrompt } = await import('../fork-title.js');
        const label = await summarizeForkPrompt(prompt);
        if (!label) return;
        // Don't clobber a concurrent user rename: only refine if the title is
        // still the `Fork of <source>` placeholder we created moments ago.
        const current = await getTask(forkId);
        if (current.title !== placeholderTitle) {
          log.session.info('fork title refine skipped — title changed since fork', { taskId: forkId });
          return;
        }
        const refinedTitle = `${label} - fork of ${sourceTitle}`;
        const { task: updated } = await updateTask(forkId, { title: refinedTitle }, { source: titleSource });
        bus.emit(EventNames.TASK_UPDATED, { task: updated }, ['web-ui'], { source: titleSource });
        log.session.info('fork title refined', { taskId: forkId, title: refinedTitle });
        // The SESSION wearing the same placeholder follows the task, because the
        // session title is what becomes the `Title [8hex]` handle session_list
        // prints and session_send accepts (see fork-session-title.ts).
        const { adoptForkTaskTitle } = await import('./fork-session-title.js');
        await adoptForkTaskTitle(forkId, [placeholderTitle]);
      } catch (err) {
        log.session.warn('fork title refine failed', {
          taskId: forkId, error: err instanceof Error ? err.message : String(err),
        });
      }
    })());
  }

  return { task, ...(forkGroupId ? { groupId: forkGroupId } : {}) };
}

/**
 * Fork a session onto another task (or a freshly-created sibling task).
 * Emits SESSION_START with forkedFromSessionId — session-runner performs the
 * actual `--resume --fork-session` spawn asynchronously; the returned
 * sessionId is pre-assigned and its record pre-seeded.
 */
export async function forkSessionToTask(
  sourceSessionId: string,
  input: ForkSessionInput,
  source = 'web-api',
): Promise<ForkSessionResult> {
  const { task_id, create_child_task, child_title, message, title, model, imageContext, placeOverride, rawMessage, effort, permissionMode, resumeFile, transferAttemptId } = input;

  if (!task_id && !create_child_task) {
    throw new SessionControlError('Either task_id or create_child_task is required', 400);
  }
  if (task_id && create_child_task) {
    throw new SessionControlError('task_id and create_child_task are mutually exclusive', 400);
  }

  const { getSessionByClaudeId, getSessionsForTask, createSessionRecord } = await import('../session-tracker.js');
  const { getTask } = await import('../task-manager.js');

  const sourceRecord = await getSessionByClaudeId(sourceSessionId);
  if (!sourceRecord) throw new SessionControlError('Source session not found', 404);
  await assertMayCopy(sourceRecord);

  // Codex sessions run through ACP. The installed adapter does not advertise
  // ACP session.fork, and falling through to Claude's native --fork-session
  // creates an orphan task before failing to find the conversation. Fail
  // before validating or mutating any target task.
  if (!engineCaps(sourceRecord.engine).fork) {
    throw new SessionControlError('Fork is unavailable for this Codex session', 409, {
      code: 'ACP_FORK_UNSUPPORTED',
    });
  }

  // Validate source session has a working directory BEFORE creating any child tasks
  if (!sourceRecord.cwd) {
    throw new SessionControlError('Source session has no working directory — cannot fork', 400);
  }

  const forkCwd = placeOverride?.cwd ?? sourceRecord.cwd;
  const forkHost = placeOverride ? placeOverride.host : sourceRecord.host;

  // A source that holds no conversation (a copy nobody used yet) has none to copy, and a fork
  // that named it found none at its first start: the fork is made of what the source shows, its
  // own source cut where its rewind left it (copy-source.ts), and a source with nothing to copy
  // is refused before a task is made for it. A transfer copies the file it staged, whatever the
  // source holds.
  const copyOf = resumeFile || transferAttemptId ? null : await copySourceFor(sourceRecord);
  if (copyOf && 'no' in copyOf) {
    throw new SessionControlError(copyOf.no === 'moved_on' ? COPY_MOVED_ON : 'This session has no conversation yet — nothing to fork', 409);
  }
  const copyFromId = copyOf?.from ?? sourceSessionId;
  const copyCut = cutFields(copyOf?.cut);
  // The session whose conversation is copied passes the same check as the one asked for.
  if (copyOf?.row && copyOf.row.claudeSessionId !== sourceSessionId) await assertMayCopy(copyOf.row);

  let task: Task | undefined;
  let childTaskCreated = false;

  if (create_child_task) {
    // Fork = create a SIBLING task and visually group it with the source task
    // (NOT a parent/subtask — they have independent lifecycles). Shared with
    // side-thread promote: createForkSiblingTask owns the whole shape.
    if (!sourceRecord.taskId) {
      throw new SessionControlError('Source session has no task — cannot create fork task', 400);
    }
    const created = await createForkSiblingTask(sourceRecord.taskId, {
      childTitle: child_title,
      prompt: message,
      source: 'fork',
    });
    task = created.task;
    childTaskCreated = true;
  } else {
    // Look up target task by provided task_id
    try {
      task = await getTask(task_id!);
    } catch {
      task = undefined;
    }
    if (!task) {
      throw new SessionControlError(`Task "${task_id}" not found`, 404);
    }
  }

  // One session per task (one-session-per-task.ts): only a task with no
  // conversation, archived or not, can take the fork.
  const { conversationToContinue } = await import('./task-session-claim.js');
  const existing = (await conversationToContinue(task.id, { retire: true }))?.record;
  if (existing) {
    throw new SessionControlError('Target task already has its session; fork into a new task instead', 409, {
      existing_session_id: existing.claudeSessionId,
    });
  }

  // A fork inherits the full parent conversation via --resume, so the model
  // tends to keep grinding on the parent's task. Lead with a focus directive.
  const userRequest = message?.trim() || `Continue working on: ${task.title}`;
  // Hand-off: answers the SOURCE session is still owed can now arrive HERE
  // (reply-routing.ts rung ③ routes them to the live fork), and a fork that was
  // never told has no idea what an incoming `rq-…` refers to. Built only when
  // something is actually pending — a fork with no open asks says nothing.
  const { buildForkHandoffNotice, pendingRequestsFromSession } = await import('../session-requests.js');
  let handoffNotice = '';
  try {
    const pending = await pendingRequestsFromSession(sourceSessionId);
    const { senderTitleOf } = await import('../peers/sender-name.js');
    handoffNotice = buildForkHandoffNotice({
      title: await senderTitleOf(sourceRecord),
      sessionId: sourceSessionId,
      ...(sourceRecord.taskId ? { taskId: sourceRecord.taskId } : {}),
    }, pending);
    if (handoffNotice) handoffNotice = `${handoffNotice}\n\n`;
  } catch (err) {
    // A ledger read must never block a fork.
    log.session.warn('fork: pending-request hand-off notice skipped', {
      sourceSessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
  const forkMessage = rawMessage
    ? `${handoffNotice}${userRequest}`
    // The note is written from the words every chat reads it back by, so no bubble opens with it (lib/history-injected-banner.ts).
    : `${handoffNotice}${FORK_FOCUS_NOTE}\n\n${imageContext ?? ''}${FORK_REQUEST_LINE}\n${(await import('../hints/hint-format.js')).escapeHintTags(userRequest)}`;

  // Mint the fork's session id up front (--session-id composes with --resume
  // --fork-session). Returning it lets the client open the real forked panel
  // immediately instead of polling.
  const forkSessionId = randomUUID();
  // A transfer names the permission mode and effort; a plain fork keeps the source's mode.
  const forkMode = permissionMode ?? inheritedMode(sourceRecord);
  const forkEffort = effort;
  // The SESSION title is the fork TASK's title — never the fork's prompt. That
  // title is the `Title [8hex]` handle session_list prints and session_send
  // accepts, and the task's is the curated one (`Fork of <source>` now, refined
  // to `<label> - fork of <source>` moments later; see fork-session-title.ts).
  const forkTitle = title
    ?? (task.title?.trim() || (await import('../fork-base-title.js')).forkTitleOf(sourceRecord.title ?? sourceSessionId.slice(0, 16)));

  // Seed the record before the spawn — the client opens the panel on this
  // response, and its first session read must not 404.
  try {
    await createSessionRecord(forkSessionId, task.id, task.project ?? '', forkCwd, {
      title: forkTitle,
      ...namedModeFields(forkMode),
      ...(forkEffort ? { effort: forkEffort } : {}),
      host: forkHost,
      forkedFromSessionId: copyFromId,
      ...copyCut,
      initialProcessStatus: 'idle',
      initialStatusReason: 'awaiting_spawn',
    });
  } catch (err) {
    log.session.warn('fork: pre-spawn session record seed failed', {
      sessionId: forkSessionId, taskId: task.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Close the ordering gap with the background title refine: it may have already
  // rewritten the task title while this record was being seeded, in which case its
  // own sync found no session to rename. Re-reading the task makes the two orders
  // converge on the same answer. Skipped when the caller named the title itself.
  if (!title) {
    const { adoptForkTaskTitle } = await import('./fork-session-title.js');
    await adoptForkTaskTitle(task.id, [forkTitle]);
  }

  await (await import('../recent-task-touch.js')).recordRecentTaskTouch(task.id, source, childTaskCreated ? task.created_at : new Date().toISOString());

  // Emit SESSION_START with forkedFromSessionId — handleStart() uses Claude
  // Code's native --resume + --fork-session to transfer conversation context.
  bus.emit(EventNames.SESSION_START, {
    preassignedSessionId: forkSessionId,
    taskId: task.id,
    message: forkMessage,
    // A person's fork carries their words; a transfer or another task's fork is framed by the runner.
    ...(isPersonSource(source) ? { attributed: true as const } : {}),
    attributionSource: source,
    cwd: forkCwd,
    project: task.project ?? '',
    mode: forkMode,
    // The CLI does not carry effort over a --fork-session either.
    ...(forkEffort ? { effort: forkEffort } : {}),
    // Fork must resume on the EXACT same model as the parent — the CLI does
    // NOT inherit a session's model on --resume/--fork-session. `cliModel` is
    // the parent's original --model arg verbatim (incl. the [1m] marker);
    // never fall back to the reported `model` (a resolved id that LOST the
    // [1m] marker). An explicit request-body `model` still wins as override.
    model: model ?? sourceRecord.cliModel,
    title: forkTitle,
    host: forkHost,
    forkedFromSessionId: copyFromId,
    ...(copyCut.rewoundAtMessageUuid ? { resumeSessionAtMessageUuid: copyCut.rewoundAtMessageUuid } : {}),
    ...(copyCut.rewoundAtRowId ? { rewoundAtRowId: copyCut.rewoundAtRowId } : {}),
    ...(resumeFile ? { resumeFile } : {}),
    ...(transferAttemptId ? { transferAttemptId } : {}),
  }, ['session-runner'], { source });
  // His words in the conversation it copied, and the ones he forked it with (user-asks.ts).
  const { carryUserWords, fileLaunchWords } = await import('./user-asks.js');
  void keepStoreWork(carryUserWords(sourceRecord.taskId, task.id, { session: { id: sourceSessionId, startedAt: sourceRecord.startedAt } })
    .then(() => fileLaunchWords({ taskId: task.id, message: `${imageContext ?? ''}${message ?? ''}`, source, sid: forkSessionId })));

  return {
    status: 'pending',
    sourceSessionId,
    sessionId: forkSessionId,
    taskId: task.id,
    title: forkTitle,
    ...(childTaskCreated ? { childTaskCreated: true } : {}),
    ...(forkHost ? { host: forkHost } : {}),
  };
}

// ── Daemon control relay entry (cloud companion path) ───────────────────────

/**
 * Actions the `session.control` relay understands. The daemon forwards the
 * action string OPAQUELY (its allowlist gates the command name, not the
 * action), so extending this set needs no daemon protocol change — an OLD
 * PRIMARY simply answers `Unknown control action` (400) for actions it
 * predates, which the phone surfaces as a version-skew error.
 *
 * The `server.*` family are box-level requests (notifications feed) that ride
 * the same narrow relay; they ignore the sessionId (callers pass '__server__').
 */
export type SessionControlAction =
  | 'model' | 'effort' | 'fork' | 'model-options'
  // One background task of a session (core/sessions/background-task-stop.ts).
  | 'background-task.stop'
  // Wave 1 lifecycle family (2026-08):
  | 'patch' | 'terminate' | 'restart' | 'retry' | 'recheck' | 'interrupt' | 'permission'
  | 'execute-continue' | 'changes' | 'history' | 'detail'
  // One changed file's before/after, and the compare picker's branches and
  // commits (the phone's Changed page).
  | 'changes.file' | 'changes.refs'
  // One transcript page (cursors and all) for a phone on the replica, built here
  // because only the primary can page a session (web/routes/session-transcript-relay.ts).
  | 'transcript'
  // Wave 2 session-extras family (2026-08): provider controls, settings
  // snapshot, side questions, workflow/plan reads, subagent lanes,
  // execute-compact, and queued-message management.
  | 'controls' | 'controls.apply' | 'settings'
  // The phone's model sheet: what the session cost and its budget (usage/session-cost.ts).
  | 'cost'
  | 'side-questions' | 'side-question.ask' | 'side-question.promote' | 'side-question.delete'
  | 'workflow' | 'plan' | 'subagent-history' | 'execute-compact'
  | 'queue' | 'queue.edit' | 'queue.delete'
  // Saved messages (Save for later): the store is the leader's (sessions/saved-messages.ts, routes/session-saved-v1.ts).
  | 'saved' | 'saved.add' | 'saved.edit' | 'saved.delete' | 'saved.restore' | 'saved.claim' | 'saved.release'
  // The companion asks whether this Mac's queue holds a phone message it
  // relayed, removing a pending one (core/sessions/mobile-relay-ledger.ts).
  | 'message.withdraw'
  // And gives one back that no other way could deliver: this Mac takes its relay again.
  | 'message.retake'
  // Box-level family (sessionId ignored):
  | 'server.notifications' | 'server.notifications.mark-read' | 'server.notifications.dismiss'
  // Stage 4d: the companion console's mark-read (ids and dedupKeys, the console
  // route's rules; mark-read above takes ids only, so an older Mac given keys would
  // mark everything read), and the cards the companion writes about itself, which
  // reach this Mac's feed here instead of through git (notifications/companion-cards.ts).
  | 'server.notifications.mark' | 'server.notifications.cards'
  // Real use of the requests the companion answers itself (the phone's transcript reads among
  // them), counted on this Mac under each route's name (usage-watch/companion-uses.ts).
  | 'server.usage.rows'
  // Stage 4d: a layout change made in the companion's console, merged into this
  // Mac's ui-prefs.json (the companion reads the prefs copy).
  | 'server.ui-prefs.put'
  // Global search: the search index lives on the primary only, so a
  // replica relays the query here instead of refusing outright — the Mac
  // being reachable is exactly the common case for a phone on the replica.
  | 'server.search'
  // One agent's asks list (GET /api/v1/asks): the pushed projection lacks the
  // ask stamps, activity stamp and session ids, so only the primary can compute
  // the list the Mac's drawer shows.
  | 'server.asks'
  // Tag display rules and links (GET/PUT /api/v1/tasks/meta/tag-display): the user's live in
  // the primary's config.yaml and plugin defaults in its memory, so a replica asks here.
  | 'server.tag-display' | 'server.tag-display.set'
  // Wave 2 box-level family: routines CRUD/control (single-writer: the
  // PRIMARY's cron engine owns cron-jobs.json — replicas never write it
  // locally, avoiding the dual-engine blind-write storms), the launcher's
  // host directory listing, and the composer's slash-command palette.
  | 'server.routines' | 'server.routines.actions' | 'server.routines.status'
  | 'server.routines.executors' | 'server.routines.get' | 'server.routines.create'
  | 'server.routines.patch' | 'server.routines.delete' | 'server.routines.toggle'
  | 'server.routines.run' | 'server.routines.dismiss-missed'
  // Wave 3: NL routine draft — an LLM call, so it runs where the model
  // credentials live (the answering box); a REPLICA relays to the primary.
  | 'server.routines.draft'
  // walnut-trigger: a check runs on a DAEMON, and only the primary has daemons.
  | 'server.routines.check-test' | 'server.routines.trigger'
  | 'server.list-dirs' | 'server.slash-commands'
  // Check again from a replica: the primary re-runs the host's readiness probe.
  | 'server.host-readiness-refresh'
  // Human inbox (letters). Box-level: the letters live on the primary and
  // answering one has to reach the origin session's daemon, which only the
  // primary can do — a replica relays every route here.
  | 'server.human-inbox' | 'server.human-inbox.get' | 'server.human-inbox.body' | 'server.human-inbox.send'
  | 'server.human-inbox.reply' | 'server.human-inbox.read' | 'server.human-inbox.pin'
  | 'server.human-inbox.archive' | 'server.human-inbox.answer' | 'server.human-inbox.settle' | 'server.human-inbox.human-reply'
  | 'server.human-inbox.redact-credentials'
  | 'server.human-inbox.item-prepare' | 'server.human-inbox.item-execute' | 'server.human-inbox.item-execution'
  | 'server.human-inbox.item-tasks' | 'server.human-inbox.item-task'
  // Push registration. Box-level, and the reason is the same one that makes the
  // primary the only sender: the token rows live in `config.yaml` (machine-local,
  // never synced) and the APNs key sits on the primary, so a replica storing a
  // phone's token locally put it on the one box that can never push. A replica
  // relays every /api/push route here — see core/push/relay.ts.
  | 'server.push.register' | 'server.push.unregister' | 'server.push.preferences'
  | 'server.push.active' | 'server.push.status' | 'server.push.revoke-device' | 'server.push.take-back'
  | 'server.push.work-card' | 'server.push.work-card-state'
  // Device adoption: a phone paired with the replica gets its pairing copied
  // into the primary's registry (and removed again on revoke), so the same
  // token reaches the Mac directly. See core/devices/relay.ts.
  | 'server.devices.adopt' | 'server.devices.revoke-by-hash'
  // Wave 2 box-level family: file-explorer metadata (names/types only — file
  // CONTENT never rides the bridge; see files-v1.ts for the threat model).
  | 'server.files.list' | 'server.files.resolve' | 'server.files.locate'
  // Phase 4 box-level family: apply ONE cloud task op (create/update/delete/
  // reorder snapshot) on the primary's task store — the synchronous
  // replacement for the git outbox round trip. See core/task-outbox.ts
  // (applyTaskOp) + core/task-queue.ts (the cloud's dispatch + fallback).
  | 'server.tasks.apply'
  // Full-row task readback (additive 2026-08): the slim projection omits
  // description/note, so a REPLICA's GET /v1/tasks/:id relays here for the
  // primary's authoritative row when the bridge is up (local row = fallback).
  | 'server.tasks.get'
  // Native Web Plugin code and server contributions live on the primary.
  // A cloud replica relays the catalogue, module bytes, ops, HTTP, and lifecycle.
  | 'server.plugin-runtime' | 'server.plugin-web-module'
  | 'server.plugin-ops' | 'server.plugin-op' | 'server.plugin-http' | 'server.plugin-manage'
  // Any /api/v1 call a phone made to the cloud companion, run here as that
  // paired client while this box answers (web/v1-forward/: the companion is
  // this server plus a public address).
  | 'server.http'
  // Run ONE Personal AI chat turn on the answering box's OWN engine, so a
  // phone talking to a cloud replica gets the Mac's configured engine
  // (claude-code) instead of the replica's in-process fallback loop.
  // Accept-only + reverse-lane streaming: routes/chat-turn-relay.ts.
  | 'server.chat.turn'
  // Adopt ONE chat turn the cloud companion answered itself while the primary
  // was provably unreachable. The companion banks it in a non-git outbox (it
  // never writes the conversation file) and hands it over here once the bridge
  // is back; idempotent by turnId. See core/cloud-chat-outbox.ts.
  | 'server.chat.adopt'
  // The cloud companion holds writes it took while this box was away, in its journal
  // (core/companion-journal.ts): drain them now (core/companion-journal-drain.ts).
  | 'server.journal.due'
  // Read ONE page of a conversation's messages from the primary. Same reason as
  // the two actions below: a Personal AI turn sent from the web console runs in a
  // lane-bound CLI session, so the transcript lives in that session's JSONL on the
  // PRIMARY's disk. A replica has no record for that lane and no way to reach the
  // JSONL (the bridge transcript lane resolves a host through the session
  // projection, which excludes lane records), so it relays the read — otherwise a
  // phone paired to the replica opens every web-sent conversation empty.
  | 'server.chat.messages'
  // The FULL text behind one expanded activity row (a reasoning block, a tool's
  // input/result), read on the box that owns the session's JSONL. Same reason as
  // server.chat.messages, one layer down: the list reads carry excerpts, and the
  // text they cut only exists in the transcript on the primary's disk. Without
  // this, a phone paired to a replica opens every drawer on a clipped excerpt with
  // no way to see the rest.
  | 'server.activity.detail'
  // Which engine ANSWERS a relayed chat turn, and the lane session behind it.
  // The companion to server.chat.turn: since the turn runs on the primary, the
  // engine and model belong to the primary too — a replica answering from its
  // own config told the phone "in-process" about a turn the Mac was about to
  // answer on claude-code, so the model pill showed a fact that was not true of
  // any turn. `ensure: true` mints the lane (the explicit half of the
  // read-only-GET / minting-POST pair in routes/personal-ai-v1.ts).
  | 'server.chat.engine'
  // Set (or clear) a conversation's model/effort override on the answering box.
  // The companion WRITE to server.chat.engine's read: the override only means
  // anything to the box that runs the turn, so a replica must never store it
  // locally — the phone's pick would then live on the one box that never answers.
  | 'server.chat.model'
  // Bank one batch of human time-tracking samples on the primary. The store,
  // its rollup and its day files live there — and the day key is the LOCAL day
  // of each sample on the box that validates it, so only the primary (in the
  // user's own timezone) may turn a phone's samples into records.
  | 'server.time.heartbeats'
  // Apple Health (additive 2026-09): the phone's HealthKit uploads, the store's
  // status/settings, and the privacy delete. The primary is the only box with a
  // health store; a replica relays every call and keeps nothing. The result is a
  // `{ status, body }` envelope so a 409 store_mismatch keeps its storeId.
  | 'server.health.sync' | 'server.health.status' | 'server.health.settings' | 'server.health.delete'
  // Places (additive 2026-10): the visits the phone records once the user turns
  // Places on, its state, and the delete. Same primary-only store rule as health.
  | 'server.places.sync' | 'server.places.status' | 'server.places.delete'
  | 'server.voice.archive';

// ── Task op relay payload validation (server.tasks.apply) ───────────────────

/** A task op crossing the bridge is a FULL task snapshot; a fat description
 *  plus tags still fits well under this. The cap exists because one oversized
 *  frame (1009 close) kills every in-flight RPC on the shared bridge socket
 *  (2026-08-09 incident) — reject early instead of relaying garbage. */
const TASK_OP_MAX_BYTES = 256 * 1024;

/**
 * The send source of a control the companion relayed: who asked it, judged there by its own route rule
 * (`recentSource`, send-sent-by.ts routeSource). An older companion says nothing: its paired device's.
 */
function relayedSource(p: Record<string, unknown>, origin: string | undefined): 'mobile' | 'api-agent' | StandInSource {
  // A stand-in's own, never a task's: that one reopens a finished task (relayed-asker.ts put its scope here).
  const standIn = ambientStandIn();
  if (standIn) return standIn.source;
  return p.recentSource === 'mobile' || (p.recentSource === undefined && origin === 'remote-http') ? 'mobile' : 'api-agent';
}

/**
 * Who asked a relayed queue change: the companion names its caller (`by`, as its changedBy reads it).
 * An older companion names none: who it was is not known, but for the person's own row (person-row-guard.ts callerOn).
 */
function relayedRowCaller(p: Record<string, unknown>): import('./person-row-guard.js').RowCaller {
  return { by: askerFrom(typeof p.by === 'string' ? p.by.trim() : undefined), door: 'companion' };
}

/**
 * Validate the `server.tasks.apply` payload into a TaskOp, or throw a precise
 * SessionControlError. The op arrives from the cloud box (semi-trusted: it
 * holds no sync plugins and builds rows off the slim projection), so the shape
 * is checked here and the FIELD-level trust boundary stays where it already is
 * (applyTaskOp's UPDATE_WHITELIST).
 */
function parseTaskOpParams(p: Record<string, unknown>): import('../task-outbox.js').TaskOp {
  const raw = (p.op ?? p) as Record<string, unknown>;
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  } catch {
    throw new SessionControlError('op is not serializable', 400);
  }
  if (size > TASK_OP_MAX_BYTES) {
    throw new SessionControlError(`op too large (${size} > ${TASK_OP_MAX_BYTES} bytes)`, 400);
  }
  const opId = typeof raw.opId === 'string' ? raw.opId.trim() : '';
  if (!opId) throw new SessionControlError('op.opId is required', 400);
  const at = typeof raw.at === 'string' && raw.at ? raw.at : new Date().toISOString();
  if (raw.type === 'delete') {
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) throw new SessionControlError('delete op requires op.id', 400);
    const ended = Array.isArray(raw.ended) ? raw.ended.filter((x): x is string => typeof x === 'string' && x !== '') : [];
    return { opId, type: 'delete', at, id, ...(ended.length ? { ended } : {}) };
  }
  // Order ops (additive 2026-08): a whole-list ordering, no per-row LWW clock.
  if (raw.type === 'reorder' || raw.type === 'reorder-pins') {
    const taskIds = raw.taskIds;
    if (!Array.isArray(taskIds) || taskIds.length === 0 || !taskIds.every((v) => typeof v === 'string')) {
      throw new SessionControlError(`${raw.type} op requires op.taskIds (non-empty string array)`, 400);
    }
    if (taskIds.length > 2000) {
      throw new SessionControlError('reorder op too large (max 2000 ids)', 400);
    }
    if (raw.type === 'reorder-pins') return { opId, type: 'reorder-pins', at, taskIds: taskIds as string[] };
    const project = typeof raw.project === 'string' ? raw.project : null;
    if (project === null) throw new SessionControlError('reorder op requires op.project (string; "Inbox", or "", = the Inbox)', 400);
    return { opId, type: 'reorder', at, project, taskIds: taskIds as string[] };
  }
  if (raw.type !== 'create' && raw.type !== 'update') {
    throw new SessionControlError('op.type must be one of: create, update, delete, reorder, reorder-pins', 400);
  }
  const task = raw.task as Partial<Task> | undefined;
  if (!task || typeof task !== 'object' || Array.isArray(task)) {
    throw new SessionControlError(`${raw.type} op requires op.task`, 400);
  }
  if (typeof task.id !== 'string' || !task.id.trim()) {
    throw new SessionControlError('op.task.id is required', 400);
  }
  // updated_at is the LWW clock — an op without it could silently clobber a
  // newer primary edit (Date.parse(undefined) is NaN, and NaN <= x is false).
  if (typeof task.updated_at !== 'string' || Number.isNaN(Date.parse(task.updated_at))) {
    throw new SessionControlError('op.task.updated_at must be an ISO-8601 timestamp', 400);
  }
  if (raw.type === 'create') {
    // A worker's create on the companion names its session (additive): the Mac files it beside its leader.
    const callerSid = typeof raw.callerSid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(raw.callerSid) ? raw.callerSid : undefined;
    return { opId, type: 'create', at, task: task as Task, ...(callerSid ? { callerSid } : {}) };
  }
  // Update extras (additive): `touched` scopes the patch to fields the sender
  // actually set; `append.note` concatenates instead of replacing. Malformed
  // shapes degrade to the legacy full-snapshot semantics rather than erroring.
  const touched = Array.isArray(raw.touched) && raw.touched.every((v) => typeof v === 'string')
    ? (raw.touched as string[])
    : undefined;
  const appendNote = (raw.append as Record<string, unknown> | undefined)?.note;
  // Per-field bases (WP13): checked whole, a malformed map takes the old path.
  const fields = parseCompanionFields(raw.fields);
  const flush = typeof raw.flush === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.flush) ? raw.flush : undefined;
  const sentAt = typeof raw.sentAt === 'number' && Number.isFinite(raw.sentAt) ? raw.sentAt : undefined;
  // Who made the write (additive): only a person's park applies here (user-ask-park.ts).
  const by = parseTaskWriter(raw.by);
  // What a close said (offline-merge/carried-report.ts), read whole: a malformed one is left off.
  const report = readCarriedReport(raw.report);
  return {
    opId, type: 'update', at, task: task as Task,
    ...(touched?.length ? { touched } : {}),
    ...(typeof appendNote === 'string' && appendNote ? { append: { note: appendNote } } : {}),
    ...(fields ? { fields } : {}),
    ...(flush ? { flush } : {}),
    ...(sentAt !== undefined ? { sentAt } : {}),
    ...(by ? { by } : {}),
    ...(report ? { report } : {}),
  };
}

/**
 * Entry point for the daemon control relay (phone → cloud → bridge →
 * `control-request` event → here, on the PRIMARY box). Returns the reply
 * envelope for the `control-result` command — never throws, so a validation
 * failure travels back to the phone as a precise 4xx instead of killing the
 * daemon WS handler.
 */
export async function handleSessionControlRelay(
  action: string,
  sessionId: unknown,
  params: unknown,
  /** Who the relay acts for (control-host-policy controlRelayOrigin); ops it runs never rise above it. */
  origin?: string,
): Promise<ControlRelayAnswer> {
  // A test run or an automated browser behind it is named beside the params, never one of them (relayed-asker.ts).
  const { standIn, ...own } = (params && typeof params === 'object' && !Array.isArray(params) ? params : {}) as Record<string, unknown>;
  if (standIn === undefined) return runControlRelay(action, sessionId, params, origin);
  const { asRelayedStandIn } = await import('./relayed-asker.js');
  return asRelayedStandIn({ standIn }, () => runControlRelay(action, sessionId, own, origin));
}

type ControlRelayAnswer =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; error: string; errorKind: string; errorCode?: string };

async function runControlRelay(action: string, sessionId: unknown, params: unknown, origin?: string): Promise<ControlRelayAnswer> {
  try {
    if (typeof sessionId !== 'string' || !sessionId) {
      return { ok: false, error: 'sessionId is required', errorKind: 'bad_request' };
    }
    const p = (params ?? {}) as Record<string, unknown>;
    let result: Record<string, unknown>;
    switch (action) {
      case 'model':
        result = await applySessionModelChange(sessionId, p.model, {
          ...(p.choice === 'agent' || p.choice === 'person' ? { choice: p.choice } : {}),
          hostWaitMs: (await import('./host-judged-controls.js')).PICK_VIA_COMPANION_WAIT_MS,
        }) as unknown as Record<string, unknown>;
        break;
      case 'effort':
        result = await applySessionEffortChange(sessionId, p.effort, { hostWaitMs: (await import('./host-judged-controls.js')).PICK_VIA_COMPANION_WAIT_MS }) as unknown as Record<string, unknown>;
        break;
      case 'fork':
        result = await forkSessionToTask(sessionId, {
          task_id: typeof p.task_id === 'string' ? p.task_id : undefined,
          create_child_task: p.create_child_task === true,
          child_title: typeof p.child_title === 'string' ? p.child_title : undefined,
          message: typeof p.message === 'string' ? p.message : undefined,
          title: typeof p.title === 'string' ? p.title : undefined,
          model: typeof p.model === 'string' ? p.model : undefined,
        }, relayedSource(p, origin)) as unknown as Record<string, unknown>;
        break;
      case 'model-options':
        result = await computeModelOptions(sessionId) as unknown as Record<string, unknown>;
        break;
      case 'background-task.stop': {
        const { stopSessionBackgroundTask } = await import('./background-task-stop.js');
        result = await stopSessionBackgroundTask(sessionId, p.taskId) as unknown as Record<string, unknown>;
        break;
      }
      // ── Wave 1 lifecycle family — same shared core the web routes use ──
      case 'patch': {
        // `note_from`: a patch the companion kept while this Mac was away (control-queue.ts).
        const { note_from: noteFrom, ...patch } = p;
        let session: import('../types.js').SessionRecord;
        if (noteFrom !== undefined) {
          const { patchRelayedKeptSession } = await import('./kept-session-patch.js');
          session = await patchRelayedKeptSession(sessionId, patch, noteFrom);
        } else {
          const { patchSession } = await import('./session-lifecycle.js');
          session = await patchSession(sessionId, patch);
        }
        result = { session } as unknown as Record<string, unknown>;
        break;
      }
      case 'terminate': {
        const { terminateSession } = await import('./session-lifecycle.js');
        // A companion from before stops carried who asked says only whether a person did, or nothing.
        const by = askerFrom(p.by ?? (p.person === true ? 'human' : p.person === false ? 'agent' : undefined));
        result = await terminateSession(sessionId, { force: p.force === true, by, why: 'asked' }).catch(async (err: unknown) => {
          // No record here, and the companion lists it on its machine: that machine ends it (owner-stop.ts).
          if (p.on_companion !== true || !(err instanceof SessionControlError) || err.statusCode !== 404) throw err;
          return (await import('./owner-stop.js')).stopUnrecorded(sessionId, by === 'human' ? 'human' : 'automatic');
        }) as unknown as Record<string, unknown>;
        break;
      }
      case 'restart': {
        const { restartSession } = await import('./session-lifecycle.js');
        result = await restartSession(sessionId) as unknown as Record<string, unknown>;
        break;
      }
      case 'retry': {
        const { retrySession } = await import('./session-lifecycle.js');
        result = await retrySession(sessionId, { person: p.person !== false }) as unknown as Record<string, unknown>;
        break;
      }
      case 'recheck': {
        const { recheckSession } = await import('./session-lifecycle.js');
        result = await recheckSession(sessionId) as unknown as Record<string, unknown>;
        break;
      }
      case 'interrupt': {
        const { interruptSession } = await import('./session-lifecycle.js');
        result = await interruptSession(sessionId, 'mobile-control-bridge',
          // `false`: no Stop that keeps the session stopped (an Interrupt & send's), whoever asks: his own Stop stays.
          // Else a stand-in's is its own: named his, nothing the check sends next would end it.
          p.person === false ? 'agent' : ambientStandIn() ? 'stand-in' : 'person') as unknown as Record<string, unknown>;
        break;
      }
      case 'permission': {
        const { respondSessionPermission } = await import('./session-lifecycle.js');
        // `answers` = AskUserQuestion decision relayed from the cloud replica /
        // phone; validated (plain object of strings) inside respondSessionPermission.
        result = await respondSessionPermission(sessionId, p.requestId, p.allow, p.message, p.optionId, p.answers,
          { images: p.images, imageRefs: p.imageRefs, person: p.person !== false }) as unknown as Record<string, unknown>;
        break;
      }
      case 'execute-continue': {
        const { executeContinueSession } = await import('./session-lifecycle.js');
        result = await executeContinueSession(sessionId, relayedSource(p, origin)) as unknown as Record<string, unknown>;
        break;
      }
      // Reads that need the session's host ride the same bound as the primary's
      // own v1 routes (session-lifecycle-v1 boundSessionRead): a host that is not
      // answering is a 503 host_reconnecting in the host's name, never a relay
      // that outlives the companion's budget and reads as "the Mac is offline".
      case 'changes': {
        const { getSessionChanges } = await import('./session-lifecycle.js');
        result = await boundSessionHostRead(sessionId, () => getSessionChanges(sessionId, {
          base: p.base, scope: p.scope, ref: p.ref, commit: p.commit,
          light: p.light === true, refresh: p.refresh === true,
        }));
        break;
      }
      case 'changes.file': {
        const { getSessionFileChange, gitFileCompare } = await import('./session-lifecycle.js');
        if (typeof p.path !== 'string' || !p.path) throw new SessionControlError('path is required', 400);
        const filePath = p.path;
        const gitCompare = gitFileCompare(p);
        result = await boundSessionHostRead(sessionId, () => getSessionFileChange(sessionId, filePath, gitCompare));
        break;
      }
      case 'changes.refs': {
        const { getSessionGitRefs } = await import('./session-lifecycle.js');
        result = await boundSessionHostRead(sessionId, () => getSessionGitRefs(sessionId));
        break;
      }
      case 'history': {
        const { readSessionRichHistory } = await import('./session-lifecycle.js');
        const tail = typeof p.tail === 'number' && p.tail > 0 ? Math.floor(p.tail) : undefined;
        result = await boundSessionHostRead(sessionId, () => readSessionRichHistory(sessionId, tail)) as unknown as Record<string, unknown>;
        break;
      }
      case 'detail': {
        const { getSessionDetail } = await import('./session-lifecycle.js');
        result = await getSessionDetail(sessionId) as unknown as Record<string, unknown>;
        break;
      }
      case 'transcript': {
        const { handlePrimaryTranscriptRelay } = await import('../../web/routes/session-transcript-relay.js');
        result = await handlePrimaryTranscriptRelay(sessionId, p);
        break;
      }
      // ── Wave 2 session-extras family — same shared core the web routes use ──
      case 'controls': {
        const { getSessionControls } = await import('./session-extras.js');
        result = await getSessionControls(sessionId) as unknown as Record<string, unknown>;
        break;
      }
      case 'controls.apply': {
        const { applySessionControl } = await import('./session-extras.js');
        result = await applySessionControl(sessionId, p.id, p.value) as unknown as Record<string, unknown>;
        break;
      }
      case 'settings': {
        const { getSessionSettings } = await import('./session-extras.js');
        result = await getSessionSettings(sessionId, p.details === true) as unknown as Record<string, unknown>;
        break;
      }
      case 'cost': {
        const { getSessionCostFacts } = await import('../usage/session-cost.js');
        result = await getSessionCostFacts(sessionId) as unknown as Record<string, unknown>;
        break;
      }
      case 'side-questions': {
        const { listSessionSideQuestions } = await import('./session-extras.js');
        result = await listSessionSideQuestions(sessionId) as unknown as Record<string, unknown>;
        break;
      }
      case 'side-question.ask': {
        const { askSessionSideQuestion } = await import('./session-extras.js');
        result = await askSessionSideQuestion(sessionId, p.question) as unknown as Record<string, unknown>;
        break;
      }
      case 'side-question.promote': {
        const { promoteSessionSideQuestion } = await import('./session-extras.js');
        result = await promoteSessionSideQuestion(sessionId, String(p.id ?? ''), relayedSource(p, origin)) as unknown as Record<string, unknown>;
        break;
      }
      case 'side-question.delete': {
        const { removeSessionSideQuestion } = await import('./session-extras.js');
        result = await removeSessionSideQuestion(sessionId, String(p.id ?? '')) as unknown as Record<string, unknown>;
        break;
      }
      case 'workflow': {
        const { getSessionWorkflowPayload } = await import('./session-extras.js');
        // null (no workflow ran) rides the relay as { workflow: null } so the
        // ok/result envelope stays an object.
        result = { workflow: await getSessionWorkflowPayload(sessionId) };
        break;
      }
      case 'plan': {
        const { getSessionPlanPayload } = await import('./session-extras.js');
        result = await getSessionPlanPayload(sessionId) as unknown as Record<string, unknown>;
        break;
      }
      case 'subagent-history': {
        const { getSubagentHistoryPayload } = await import('./session-extras.js');
        result = await getSubagentHistoryPayload(
          sessionId, String(p.agentId ?? ''), p.workflow === true,
        ) as unknown as Record<string, unknown>;
        break;
      }
      case 'execute-compact': {
        const { executeCompactSession } = await import('./session-extras.js');
        result = await executeCompactSession(sessionId, {
          task_id: typeof p.task_id === 'string' ? p.task_id : undefined,
          working_directory: typeof p.working_directory === 'string' ? p.working_directory : undefined,
          instructions: typeof p.instructions === 'string' ? p.instructions : undefined,
          mode: typeof p.mode === 'string' ? p.mode : undefined,
        }, relayedSource(p, origin)) as unknown as Record<string, unknown>;
        break;
      }
      case 'queue': {
        const { getSessionQueuePayload } = await import('./session-extras.js');
        result = await getSessionQueuePayload(sessionId) as unknown as Record<string, unknown>;
        break;
      }
      case 'queue.edit': {
        const { editSessionQueuedMessage } = await import('./session-extras.js');
        result = await editSessionQueuedMessage(sessionId, String(p.messageId ?? ''), p.text, relayedRowCaller(p)) as unknown as Record<string, unknown>;
        break;
      }
      case 'message.withdraw': {
        const messageId = typeof p.messageId === 'string' ? p.messageId : '';
        if (!/^qm-[A-Za-z0-9-]{1,64}$/.test(messageId)) throw new SessionControlError('messageId is required', 400);
        const { withdrawMobileMessage } = await import('./mobile-relay-ledger.js');
        result = await withdrawMobileMessage(sessionId, messageId);
        break;
      }
      case 'message.retake': {
        const messageId = typeof p.messageId === 'string' ? p.messageId : '';
        if (!/^qm-[A-Za-z0-9-]{1,64}$/.test(messageId)) throw new SessionControlError('messageId is required', 400);
        const { retakeMobileMessage } = await import('./mobile-relay-ledger.js');
        result = await retakeMobileMessage(sessionId, messageId);
        break;
      }
      case 'saved': case 'saved.add': case 'saved.edit': case 'saved.delete':
      case 'saved.restore': case 'saved.claim': case 'saved.release': {
        const { runSavedAction } = await import('./saved-messages.js');
        try {
          result = await runSavedAction(action, sessionId, p);
        } catch (err) {
          const { SavedMessageInputError } = await import('./saved-messages.js');
          if (err instanceof SavedMessageInputError) throw new SessionControlError(err.message, 400);
          throw err;
        }
        break;
      }
      case 'queue.delete': {
        const { deleteSessionQueuedMessage } = await import('./session-extras.js');
        result = await deleteSessionQueuedMessage(sessionId, String(p.messageId ?? ''), relayedRowCaller(p)) as unknown as Record<string, unknown>;
        break;
      }
      // ── Box-level family (sessionId ignored — notifications live on the primary) ──
      case 'server.notifications': {
        const { listNotifications } = await import('../notifications/store.js');
        result = await listNotifications() as unknown as Record<string, unknown>;
        break;
      }
      case 'server.notifications.mark-read': {
        const { markRead } = await import('../notifications/store.js');
        const ids = Array.isArray(p.ids) && p.ids.every((v) => typeof v === 'string')
          ? p.ids as string[] : undefined;
        result = await markRead(ids) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.notifications.mark': {
        // The console route's rules (routes/notifications.ts): no filter marks all
        // but letters, an explicitly empty key list names nothing.
        const { markRead, listNotifications } = await import('../notifications/store.js');
        const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : undefined);
        const ids = strings(p.ids);
        const dedupKeys = strings(p.dedupKeys);
        result = dedupKeys && dedupKeys.length === 0 && !ids?.length
          ? { unreadCount: (await listNotifications()).unreadCount }
          : await markRead(ids, dedupKeys) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.notifications.cards': {
        const { applyCompanionCards, MAX_CARDS_PER_CALL } = await import('../notifications/apply-companion-cards.js');
        if (!Array.isArray(p.cards) || p.cards.length > MAX_CARDS_PER_CALL) {
          throw new SessionControlError(`cards must be an array of at most ${MAX_CARDS_PER_CALL}`, 400);
        }
        result = await applyCompanionCards(p.cards) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.usage.rows': {
        const { applyCompanionUses, CompanionUsesError } = await import('../usage-watch/companion-uses.js');
        try {
          result = await applyCompanionUses(p) as unknown as Record<string, unknown>;
        } catch (err) {
          if (err instanceof CompanionUsesError) throw new SessionControlError(err.message, 400);
          throw err;
        }
        break;
      }
      case 'server.ui-prefs.put': {
        const { mergeUiPrefs, UiPrefsInputError } = await import('../../web/routes/ui-prefs.js');
        try {
          result = await mergeUiPrefs(p.prefs) as unknown as Record<string, unknown>;
        } catch (err) {
          if (err instanceof UiPrefsInputError) throw new SessionControlError(err.message, 400);
          throw err;
        }
        break;
      }
      case 'server.notifications.dismiss': {
        const { dismissNotifications } = await import('../notifications/store.js');
        const ids = Array.isArray(p.ids) && p.ids.every((v) => typeof v === 'string')
          ? p.ids as string[] : undefined;
        const dedupKeys = Array.isArray(p.dedupKeys) && p.dedupKeys.every((v) => typeof v === 'string')
          ? p.dedupKeys as string[] : undefined;
        result = await dismissNotifications({ ids, dedupKeys }) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.search': {
        // Same validation surface as GET /api/v1/search — the relay must not
        // accept inputs the direct route would refuse.
        const q = typeof p.q === 'string' ? p.q.trim() : '';
        if (!q) throw new Error('q (non-empty string) is required');
        const VALID = ['task', 'memory', 'session', 'thread'];
        let types: Array<'task' | 'memory' | 'session' | 'thread'> | undefined;
        if (Array.isArray(p.types) && p.types.length > 0) {
          const requested = p.types.map(String);
          const invalid = requested.filter((t) => !VALID.includes(t));
          if (invalid.length > 0) throw new Error(`invalid types: ${invalid.join(', ')}`);
          types = [...new Set(requested)] as Array<'task' | 'memory' | 'session' | 'thread'>;
        }
        const limit = p.limit !== undefined
          ? Math.max(1, Math.min(100, Number(p.limit) || 20)) : undefined;
        const [{ search }, extras] = await Promise.all([
          import('../search.js'),
          import('../search-hit-tasks.js'),
        ]);
        const semanticDeadlineMs = extras.clampSemanticWaitMs(p.semanticWaitMs);
        const results = await search(q, { types, limit, semanticDeadlineMs });
        const tasks = extras.wantsHitTasks(p.tasks) ? await extras.searchHitTasks(results) : undefined;
        const { linksForSearch } = await import('../link-tags-apply.js');
        result = { ...(await linksForSearch(q)), results, ...(tasks ? { tasks } : {}) };
        break;
      }
      case 'server.asks': {
        // Same validation as the direct route (parseAsksQuery), then the same
        // computation the primary's own GET /api/v1/asks runs.
        const { parseAsksQuery, computeAgentAsks } = await import('../../web/routes/asks-v1.js');
        result = await computeAgentAsks(parseAsksQuery(p)) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.tag-display': {
        const { readTagDisplayState } = await import('../tag-display.js');
        result = await readTagDisplayState() as unknown as Record<string, unknown>;
        break;
      }
      case 'server.tag-display.set': {
        // Same function and the same 400s as the primary's own PUT route.
        const { applyUserTagChange, TagRuleInputError } = await import('../tag-display.js');
        try {
          result = await applyUserTagChange(p) as unknown as Record<string, unknown>;
        } catch (err) {
          if (err instanceof TagRuleInputError) throw new SessionControlError(err.message, 400);
          throw err;
        }
        break;
      }
      // ── Wave 2 box-level family: routines (PRIMARY's engine is the single writer) ──
      case 'server.routines':
      case 'server.routines.actions':
      case 'server.routines.status':
      case 'server.routines.executors':
      case 'server.routines.get':
      case 'server.routines.create':
      case 'server.routines.patch':
      case 'server.routines.delete':
      case 'server.routines.toggle':
      case 'server.routines.run':
      case 'server.routines.dismiss-missed':
      case 'server.routines.check-test':
      case 'server.routines.trigger':
      case 'server.routines.draft': {
        const { handleRoutinesRelayAction } = await import('../routines/routines-core.js');
        result = await handleRoutinesRelayAction(action.slice('server.routines'.length).replace(/^\./, '') || 'list', p, origin);
        break;
      }
      case 'server.list-dirs': {
        const { listSessionDirs } = await import('./session-extras.js');
        result = await listSessionDirs(
          p.prefix, typeof p.host === 'string' && p.host ? p.host : undefined, p.depth,
          // The picker's pending mode rides the relay too (a replica's list-dirs).
          p.pending === true ? { pending: true, ...(typeof p.waitMs === 'number' ? { waitMs: p.waitMs } : {}) } : {},
        ) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.host-readiness-refresh': {
        const host = typeof p.host === 'string' ? p.host.trim() : '';
        if (!host || host === '__local__') throw new SessionControlError('host is required', 400);
        const { checkHostNow, configHostDef, hostStatusFrame } = await import('../hosts/host-connect-action.js');
        const def = await configHostDef(host);
        if (!def || def.enabled === false) throw new SessionControlError('unknown host', 404);
        await checkHostNow(host, { force: true, deadlineMs: 15_000 });
        result = { status: hostStatusFrame(host, def) as unknown as Record<string, unknown> };
        break;
      }
      case 'server.slash-commands': {
        const { buildSlashCommandItems } = await import('../../web/routes/slash-commands.js');
        result = await buildSlashCommandItems({
          cwd: typeof p.cwd === 'string' ? p.cwd : undefined,
          host: typeof p.host === 'string' && p.host ? p.host : undefined,
          fresh: p.fresh === true,
        }) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.files.list': {
        const { listSessionFiles, FilesOpError } = await import('../../web/routes/files.js');
        try {
          result = await listSessionFiles(
            p.path, typeof p.host === 'string' && p.host ? p.host : undefined, p.showHidden === true,
            {
              cwd: typeof p.cwd === 'string' && p.cwd ? p.cwd : undefined,
              sessionId: typeof p.sessionId === 'string' && p.sessionId ? p.sessionId : undefined,
            },
          ) as unknown as Record<string, unknown>;
        } catch (err) {
          if (err instanceof FilesOpError) throw new SessionControlError(err.message, err.statusCode);
          throw err;
        }
        break;
      }
      case 'server.files.resolve': {
        const { resolveSessionPath, FilesOpError } = await import('../../web/routes/files.js');
        try {
          result = await resolveSessionPath(
            p.rel, p.cwd, typeof p.host === 'string' && p.host ? p.host : undefined,
            typeof p.sessionId === 'string' && p.sessionId ? p.sessionId : undefined,
          ) as unknown as Record<string, unknown>;
        } catch (err) {
          if (err instanceof FilesOpError) throw new SessionControlError(err.message, err.statusCode);
          throw err;
        }
        break;
      }
      case 'server.files.locate': {
        // Where a clicked path lives, on any of the primary's hosts (files-locate.ts).
        const [{ locateClickedPath, locateRequestOf }, { FilesOpError }] = await Promise.all([
          import('../../web/routes/files-locate.js'), import('../../web/routes/files.js'),
        ]);
        try {
          result = await locateClickedPath(locateRequestOf(p)) as unknown as Record<string, unknown>;
        } catch (err) {
          if (err instanceof FilesOpError) throw new SessionControlError(err.message, err.statusCode);
          throw err;
        }
        break;
      }
      case 'server.plugin-runtime': {
        const [{ registry }, { getPluginLifecycleRecords, isPluginCatalogueLoading }, { listPluginWebModules }] = await Promise.all([
          import('../integration-registry.js'),
          import('../integration-loader.js'),
          import('../plugins/plugin-web-module.js'),
        ]);
        result = {
          ...await listPluginWebModules(
            registry,
            getPluginLifecycleRecords(registry),
          ),
          plugins: getPluginLifecycleRecords(registry),
          tombstones: registry.getTombstones(),
          // A replica's windows must not unload a plugin over the primary's half-walked list.
          ...(isPluginCatalogueLoading(registry) ? { loading: true } : {}),
        } as unknown as Record<string, unknown>;
        break;
      }
      case 'server.plugin-web-module': {
        const rawPluginId = typeof p.pluginId === 'string' ? p.pluginId : '';
        let pluginId: string;
        try {
          const { validatePluginId } = await import('../plugins/ids.js');
          pluginId = validatePluginId(rawPluginId);
        } catch (err) {
          throw new SessionControlError(err instanceof Error ? err.message : String(err), 400);
        }
        const expectedHash = p.expectedHash;
        if (expectedHash !== undefined && (
          typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)
        )) {
          throw new SessionControlError('Invalid Plugin module hash', 400);
        }
        const [{ registry }, { getPluginLifecycleRecords }, { readPluginWebModule }, { PLUGIN_RELAY_WAIT_MS, findAfterBoot, pluginBootWaitDeps, pluginStartingMessage }] = await Promise.all([
          import('../integration-registry.js'),
          import('../integration-loader.js'),
          import('../plugins/plugin-web-module.js'),
          import('../plugins/plugin-boot-wait.js'),
        ]);
        // A plugin not active because of a restart is coming back, never "not found" (plugin-boot-wait.ts).
        const { found: plugin, starting } = await findAfterBoot(() => {
          const active = getPluginLifecycleRecords(registry)
            .some((p) => p.id === pluginId && p.state === 'active');
          return active ? registry.get(pluginId) : undefined;
        }, pluginBootWaitDeps(registry), PLUGIN_RELAY_WAIT_MS);
        if (!plugin && starting) throw new SessionControlError(pluginStartingMessage(pluginId), 503);
        if (!plugin || plugin.apiVersion !== 1 || !plugin.webEntry) {
          throw new SessionControlError(`Active native Web Plugin "${pluginId}" was not found`, 404);
        }
        const module = await readPluginWebModule(plugin);
        if (expectedHash && module.hash !== expectedHash) {
          throw new SessionControlError('Plugin module changed; refresh the Plugin catalogue', 409);
        }
        result = {
          id: module.id,
          name: module.name,
          ...(module.version ? { version: module.version } : {}),
          hash: module.hash,
          size: module.size,
          data: module.content.toString('base64'),
        };
        break;
      }
      case 'server.plugin-ops':
      case 'server.plugin-op':
      case 'server.plugin-http':
      case 'server.plugin-manage': {
        const { handlePluginControlRelay } = await import('../plugins/plugin-control-relay.js');
        const outcome = await handlePluginControlRelay(action, p, origin);
        if (!outcome.ok) throw new SessionControlError(outcome.error, outcome.status);
        result = outcome.result;
        break;
      }
      case 'server.http': {
        const { runForwardedCall, ForwardError } = await import('../../web/v1-forward/target.js');
        try {
          result = await runForwardedCall(p, origin) as unknown as Record<string, unknown>;
        } catch (err) {
          if (err instanceof ForwardError) throw new SessionControlError(err.message, err.status, { code: err.code });
          throw err;
        }
        break;
      }
      // ── Phase 4 box-level family: one cloud task op, applied synchronously ──
      // Replaces the git outbox round trip (3 git hops, 1-3 min) with a ~100ms
      // RPC. Idempotent by construction — absolute snapshots + LWW + a bounded
      // recently-applied opId set — so a replayed op (lost response, or the
      // same op also arriving as a legacy git file) is safe.
      case 'server.tasks.apply': {
        const op = parseTaskOpParams(p);
        // The companion's clock, read off the op as it arrives (its field times are shifted by it).
        if (op.type === 'update' && op.sentAt !== undefined) (await import('../offline-merge/companion-op.js')).measureCompanionClock(op.sentAt);
        const { applyTaskOp } = await import('../task-outbox.js');
        const outcome = await applyTaskOp(op);
        result = { ...outcome, opId: op.opId };
        break;
      }
      // ── Chat-turn relay: run the phone's chat turn on THIS box's engine ──
      // A cloud replica has no session runner and no `claude` CLI, so a chat
      // turn sent to it silently ran its in-process walnut-agent loop instead
      // of the Mac's configured claude-code engine. This action moves the turn
      // to the box that owns the lane. Accept-only: the daemon's 45s relay
      // budget cannot cover a minutes-long turn, so the answer and its deltas
      // ride the reverse `mobile-event` lane (see routes/chat-turn-relay.ts).
      case 'server.chat.turn': {
        const { handlePrimaryChatTurnRelay } = await import('../../web/routes/chat-turn-relay.js');
        result = await handlePrimaryChatTurnRelay(p) as unknown as Record<string, unknown>;
        break;
      }
      // A turn the cloud companion answered while this box was unreachable:
      // written into this box's history exactly once (by turnId).
      case 'server.chat.adopt': {
        const { handlePrimaryChatAdopt, CloudTurnAdoptError } = await import('../cloud-chat-outbox.js');
        try {
          result = await handlePrimaryChatAdopt(p);
        } catch (err) {
          if (err instanceof CloudTurnAdoptError) throw new SessionControlError(err.message, err.statusCode);
          throw err;
        }
        break;
      }
      // The companion's journal has records: the handover runs (joined when one does),
      // and this answers at once; the companion's next sweep asks again if it failed.
      case 'server.journal.due': {
        const { drainCompanionJournalNow } = await import('../companion-journal-drain.js');
        void drainCompanionJournalNow();
        result = { started: true };
        break;
      }
      // One page of a conversation's messages, read on the box that owns the
      // lane session's transcript. Read-only, and deliberately the SAME code the
      // primary's own GET /api/v1/conversations/:id/messages runs — a second
      // implementation of "which source does this conversation read from" is how
      // the two boxes would drift into showing different histories.
      case 'server.chat.messages': {
        const { handlePrimaryChatMessagesRelay } = await import('../../web/routes/api-v1.js');
        result = await handlePrimaryChatMessagesRelay(p);
        break;
      }
      // The full text behind ONE activity row, resolved where the JSONL lives.
      // Read-only, and the same function the primary's own
      // GET /api/v1/activity/detail runs — a second resolver is how the two boxes
      // would start disagreeing about what a row's full text is.
      case 'server.activity.detail': {
        const { handlePrimaryActivityDetailRelay } = await import('../../web/routes/api-v1.js');
        result = await handlePrimaryActivityDetailRelay(p);
        break;
      }
      // Report (and optionally mint) the lane behind a relayed conversation, so
      // the phone's model pill describes the box that actually answers.
      case 'server.chat.engine': {
        const { handlePrimaryChatEngineRelay } = await import('../../web/routes/chat-turn-relay.js');
        result = await handlePrimaryChatEngineRelay(p);
        break;
      }
      // Write the conversation's model/effort override HERE, where the turn runs.
      // Same function the primary's own PUT /api/v1/chat/model calls, so the lane
      // refusal and the catalog check are identical on both surfaces.
      case 'server.chat.model': {
        const { handlePrimaryChatModelRelay } = await import('../../web/routes/personal-ai-v1.js');
        result = await handlePrimaryChatModelRelay(p);
        break;
      }
      // ── Time tracking: bank a replica-forwarded heartbeat batch here ──
      // It never throws: a batch of junk is `banked: 0, durable: true`, which the
      // replica reports to the phone as 204 (telemetry must not ask a client to
      // retry samples that can never be accepted). `durable: false` means the fold
      // landed but the day file did not — the replica turns that into a 503 so the
      // phone retries, and the ingest ledger dedupes the resend by sample id.
      case 'server.time.heartbeats': {
        const { bankHeartbeatSamples } = await import('../time-tracking/ingest.js');
        result = await bankHeartbeatSamples(p.samples) as unknown as Record<string, unknown>;
        break;
      }
      // ── Apple Health: the same function the primary's own v1 routes call ──
      case 'server.health.sync':
      case 'server.health.status':
      case 'server.health.settings':
      case 'server.health.delete': {
        const { runHealthAction, isHealthAction } = await import('../health/relay.js');
        const sub = action.slice('server.health.'.length);
        if (!isHealthAction(sub)) throw new SessionControlError(`Unknown health action: ${sub}`, 400);
        result = await runHealthAction(sub, p) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.voice.archive': {
        const { runVoiceArchiveAction } = await import('../../web/routes/voice-archive-v1.js');
        result = await runVoiceArchiveAction(p) as unknown as Record<string, unknown>;
        break;
      }
      case 'server.places.sync':
      case 'server.places.status':
      case 'server.places.delete': {
        const { runPlacesAction, isPlacesAction } = await import('../places/relay.js');
        const sub = action.slice('server.places.'.length);
        if (!isPlacesAction(sub)) throw new SessionControlError(`Unknown places action: ${sub}`, 400);
        result = await runPlacesAction(sub, p) as unknown as Record<string, unknown>;
        break;
      }
      // ── Human inbox family: one handler, same functions the routes call ──
      case 'server.human-inbox':
      case 'server.human-inbox.get':
      case 'server.human-inbox.body':
      case 'server.human-inbox.send':
      case 'server.human-inbox.reply':
      case 'server.human-inbox.read':
      case 'server.human-inbox.pin':
      case 'server.human-inbox.archive':
      case 'server.human-inbox.answer':
      case 'server.human-inbox.settle':
      case 'server.human-inbox.redact-credentials':
      case 'server.human-inbox.item-prepare':
      case 'server.human-inbox.item-execute':
      case 'server.human-inbox.item-execution':
      case 'server.human-inbox.item-tasks':
      case 'server.human-inbox.item-task':
      case 'server.human-inbox.human-reply': {
        const { handleHumanInboxRelayAction, LetterError } = await import('../human-inbox/relay.js');
        const sub = action.slice('server.human-inbox'.length).replace(/^\./, '') || 'list';
        try {
          result = await handleHumanInboxRelayAction(sub, p);
        } catch (err) {
          if (err instanceof LetterError) throw new SessionControlError(err.message, err.status);
          const { ItemActionError } = await import('../human-inbox/item-ledger.js');
          if (err instanceof ItemActionError) { result = { itemError: { code: err.code, message: err.message, status: err.status } }; break; }
          throw err;
        }
        break;
      }
      // ── Push registration family: the primary owns the token rows ──
      // A replica cannot keep a token (config.yaml never syncs) and cannot send
      // one (the APNs key is here), so registration/unregistration/preferences/
      // the foreground lease/status all land here. `keyName` in the params is the
      // DEVICE identity the replica authenticated, forwarded as provenance for
      // row scoping — the authenticated party on this hop is the bridge socket.
      case 'server.push.register':
      case 'server.push.unregister':
      case 'server.push.preferences':
      case 'server.push.active':
      case 'server.push.status':
      case 'server.push.revoke-device':
      case 'server.push.take-back':
      case 'server.push.work-card':
      case 'server.push.work-card-state': {
        const { handlePushRelayAction, PushRegistryError } = await import('../push/relay.js');
        const sub = action.slice('server.push.'.length);
        try {
          result = await handlePushRelayAction(sub, p);
        } catch (err) {
          // `code` rides in `extra` so the machine-readable reason survives the
          // bridge: the replica turns `device_not_registered` back into the same
          // 404 code the local path returns, which is the signal a client uses to
          // notice its token never landed and register again.
          if (err instanceof PushRegistryError) {
            throw new SessionControlError(err.message, err.status, { code: err.code });
          }
          throw err;
        }
        break;
      }
      // ── Device adoption family: the primary's registry, same rules as its routes ──
      case 'server.devices.adopt':
      case 'server.devices.revoke-by-hash': {
        const { handleDevicesRelayAction, DevicesRelayError } = await import('../devices/relay.js');
        const sub = action.slice('server.devices.'.length);
        try {
          result = await handleDevicesRelayAction(sub, p);
        } catch (err) {
          if (err instanceof DevicesRelayError) {
            throw new SessionControlError(err.message, err.status, { code: err.code });
          }
          throw err;
        }
        break;
      }
      case 'server.tasks.get': {
        const id = typeof p.id === 'string' ? p.id.trim() : '';
        if (!id) throw new SessionControlError('id is required', 400);
        const tm = await import('../task-manager.js');
        try {
          result = { task: await tm.getTask(id) as unknown as Record<string, unknown> };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/No task found/i.test(msg)) throw new SessionControlError(msg, 404);
          if (/Ambiguous ID prefix/i.test(msg)) throw new SessionControlError(msg, 400);
          throw err;
        }
        break;
      }
      default:
        return { ok: false, error: `Unknown control action: ${action}`, errorKind: 'bad_request' };
    }
    return { ok: true, result };
  } catch (err) {
    if (err instanceof SessionControlError) {
      // Domain error codes (e.g. terminate's 'cron_owner') ride along so the
      // cloud route can surface the same v1 error code as the local path.
      const errorCode = typeof err.extra?.code === 'string' ? err.extra.code : undefined;
      return {
        ok: false, error: err.message, errorKind: controlErrorKind(err.statusCode),
        ...(errorCode ? { errorCode } : {}),
      };
    }
    const message = err instanceof Error ? err.message : String(err);
    // A host that did not answer a read is the host's condition, not a relay
    // fault: answered 503 like the primary's own transcript route, logged at
    // warn like the web history route, with the alias so it groups by host.
    if (saysHostAway(err)) {
      const host = err instanceof RemoteReadError ? err.host : undefined;
      // A reader paging a session whose host is away asks again and again: one warn an hour for each session.
      const repeats = noteFinalAnswer(`relay-host-away\u0000${action}\u0000${sessionId}`);
      log.session[repeats > 0 ? 'info' : 'warn']('session control relay: the host did not answer a read', {
        action, host, error: err instanceof RemoteReadError ? err.detail : message, ...(repeats > 0 ? { repeats } : {}),
      });
      // In the host's name, with the code the primary's own routes answer: the companion must not
      // tell the phone that this machine is the one away.
      const { sessionHostAway } = await import('../../web/routes/session-read-failed.js');
      const away = typeof sessionId === 'string' ? await sessionHostAway(sessionId, err).catch(() => null) : null;
      return { ok: false, error: away?.message ?? message, errorKind: 'unavailable', ...(typeof away?.extra?.code === 'string' ? { errorCode: away.extra.code } : {}) };
    }
    log.session.error('session control relay failed', { action, error: message });
    return { ok: false, error: message, errorKind: 'internal' };
  }
}
