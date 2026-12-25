/**
 * Side threads — "ask a question off to the side of this coding session".
 *
 * A side thread is a HIDDEN lightweight fork of a parent coding session: a real
 * `claude` session (so the answer streams, and follow-ups ride the ordinary send
 * path with an incremental prompt cache) that carries NO task row and never shows
 * up in a session list. The hiding is the `lane` field, the same mechanism
 * Personal AI chat lanes use (`isLaneSession` / `isListableSession` in
 * session-tracker.ts) — here namespaced `side:<parentSid>:<threadId>`.
 *
 * The spawn is emitted HERE, at fork time, exactly as lane-fork.ts does it: the
 * forked id exists in no CLI JSONL until `--resume <parent> --fork-session` runs,
 * so deferring the spawn to a later send would cold-`--resume` an id the CLI has
 * never seen and die with "No conversation found".
 */

import crypto from 'node:crypto';
import { bus, EventNames } from '../event-bus.js';
import { getSessionByClaudeId, createSessionRecord, updateSessionRecord } from '../session-tracker.js';
import { engineCaps } from '../agents/engine-registry.js';
import { SessionControlError, assertMayCopy } from './session-controls.js';
import { log } from '../../logging/index.js';
import type { SessionEffort, SessionMode, SessionOutputMode } from '../types.js';
import { attributedUnlessAutomated } from './send-frame.js';
import { cutFields } from '../../providers/untouched-fork.js';
import { COPY_MOVED_ON, copySourceFor } from './copy-source.js';
import { inheritedMode, namedModeFields } from './imported-mode.js';

/** Lane namespace for every side-thread session. */
export const SIDE_LANE_PREFIX = 'side:';

/** The slice of a live session the fork prefix needs. */
export interface LiveSettingsSource {
  cachedAppliedSettings(): { model: string | null; effort: SessionEffort | null; atMs: number } | null;
  refreshAppliedSettings(reason: string): Promise<unknown>;
}

/**
 * Zero-RPC applied-settings reader for the fork prefix. Answers from the
 * session's in-memory read-back snapshot ONLY — get_settings answers serially
 * on the CLI's stdin loop and can queue behind a 16s get_context_usage, and
 * nothing on a fork's critical path may wait on that. The snapshot is at most
 * one in-flight turn stale (refreshed at session-start, turn-end and every
 * switch); a background refresh is kicked off so the NEXT fork and the record
 * stay current. No snapshot yet (or no live session) → null → the record,
 * which Walnut persists BEFORE every switch is applied.
 */
export function cachedSettingsReader(
  find: (sid: string) => LiveSettingsSource | undefined,
): (sid: string) => Promise<{ model: string | null; effort: SessionEffort | null; atMs?: number } | null> {
  return async (sid) => {
    const session = find(sid);
    if (!session) return null;
    const cached = session.cachedAppliedSettings();
    // Promise.resolve().then(...) contains a synchronously-throwing refresh too.
    void Promise.resolve()
      .then(() => session.refreshAppliedSettings('fork-prefix'))
      .catch(() => null);
    return cached ? { model: cached.model, effort: cached.effort, atMs: cached.atMs } : null;
  };
}

/** Thread id of the prewarmed, not-yet-consumed standby fork of a parent. */
export const STANDBY_THREAD_ID = 'standby';

export function sideThreadLaneKey(parentSid: string, threadId: string): string {
  return `${SIDE_LANE_PREFIX}${parentSid}:${threadId}`;
}

/**
 * Inverse of `sideThreadLaneKey`. Returns null for anything that is not a side
 * lane (a chat lane, a hand-edited record, an empty string) — every caller
 * null-guards, the same contract `parseLaneKey` has for `chat:` lanes.
 *
 * Both components are colon-free by construction (a CLI session id is a UUID,
 * thread ids are minted below), so the first separator splits them.
 */
export function parseSideLaneKey(
  lane: string | undefined | null,
): { parentSid: string; threadId: string } | null {
  if (!lane || !lane.startsWith(SIDE_LANE_PREFIX)) return null;
  const rest = lane.slice(SIDE_LANE_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  const parentSid = rest.slice(0, sep);
  const threadId = rest.slice(sep + 1);
  if (!parentSid || !threadId) return null;
  return { parentSid, threadId };
}

/** True for a session hidden as a side thread (standby forks included). */
export function isSideThreadLane(lane: string | undefined | null): boolean {
  return parseSideLaneKey(lane) !== null;
}

/** Mint a thread id. Doubles as the side-questions store entry id, so one id
 *  addresses the lane, the store row and the HTTP route. */
export function mintSideThreadId(): string {
  return `sth-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

export interface SideThreadForkResult {
  /** The hidden fork's session id (pre-assigned, so callers can use it at once). */
  sessionId: string;
  /** Which id the spawn's `--resume` targets (parent, or its ancestor). */
  resumeFromSessionId: string;
}

/**
 * Fork `parentSid` into a hidden side-thread session.
 *
 * `opts.message` empty (the default) makes this an INIT-ONLY spawn: the CLI boots,
 * adopts the pre-assigned id, runs no turn and parks on its FIFO — that is the
 * standby prewarm. A non-empty message rides the spawn as the first turn, which
 * is the only race-free way to ask immediately (a send issued right after
 * SESSION_START can lose the race and cold-`--resume` an id that does not exist
 * yet — see the note on LaneSession.created in personal-ai-lane.ts).
 *
 * `opts.model` / `opts.effort` / `opts.outputMode` are the drawer's control row
 * asking for something OTHER than what the parent runs. All three are optional
 * and absent means inherit (see the override comment below for what a model or
 * effort override costs).
 */
export async function forkSideThreadSession(
  parentSid: string,
  threadId: string,
  opts?: {
    message?: string;
    title?: string;
    /** Verbatim `--model` arg to spawn with instead of the parent's. */
    model?: string;
    effort?: SessionEffort;
    /** Seeds the new record's `output_mode`; absent = inherit the parent's. */
    outputMode?: SessionOutputMode;
    /** The mode its ask picked, which its caller capped (the create route); absent = the parent's. */
    mode?: SessionMode;
    /** Who asked `message` (send-sent-by.ts routeSource); absent only with no message (a standby). */
    source?: string;
  },
): Promise<SideThreadForkResult> {
  const parent = await getSessionByClaudeId(parentSid);
  if (!parent) throw new SessionControlError('Parent session not found', 404);
  if (!engineCaps(parent.engine).fork) {
    throw new SessionControlError('Side threads need a forkable session', 409, {
      code: 'ACP_FORK_UNSUPPORTED',
    });
  }
  if (!parent.cwd) {
    throw new SessionControlError('Parent session has no working directory — cannot fork', 400);
  }

  // A parent that holds no conversation (it never started, or it is a copy nobody used yet): the
  // thread is a copy of what it SHOWS, its own source cut where its rewind left it (copy-source.ts).
  const source = await copySourceFor(parent);
  if ('no' in source) {
    throw new SessionControlError(source.no === 'moved_on' ? COPY_MOVED_ON : 'This session has no conversation yet — nothing to fork', 409);
  }
  const resumeFrom = source.from;
  const cut = cutFields(source.cut);
  // A copy the session runner would refuse is refused here, before a row is seeded for it
  // (copy-scope.ts): the session asked for, and the one whose conversation is copied.
  await assertMayCopy(parent);
  if (source.row && source.row.claudeSessionId !== parent.claudeSessionId) await assertMayCopy(source.row);

  const title = (opts?.title ?? `Side: ${parent.title ?? parentSid.slice(0, 8)}`).slice(0, 60);
  const sessionId = crypto.randomUUID();
  const lane = sideThreadLaneKey(parentSid, threadId);

  // The permission mode rides the spawn argv and shapes the CLI's system
  // prompt/tool surface — a mismatch there busts the parent's cache prefix.
  // Same inheritance rule as forkSessionToTask. A mode the ask picked rides the same argv: set
  // after the start instead, it reached a CLI that was not up yet, the start's own record of its
  // mode then replaced it, and the thread ran in its parent's mode under a pill that showed the
  // pick (2026-12-25, on a host: picked Plan, ran Default for every turn).
  const mode = opts?.mode ?? inheritedMode(parent);

  // The rest of the prefix (append prompt, model, effort) is copied from the
  // parent's LIVE process argv when the daemon can tell us, else from the
  // record. Never rebuilt: see spawn-prefix.ts for the measured cost.
  const { readParentSpawnPrefix } = await import('./spawn-prefix.js');
  const prefix = await readParentSpawnPrefix(parent, {
    // The live CLI outranks the record for model/effort: the record is written
    // optimistically before the CLI acknowledges a switch, so a refused switch
    // would otherwise send the thread off under a model the parent isn't using.
    // Read the in-memory snapshot, never a fresh get_settings (see
    // cachedSettingsReader — a fork must not wait on the CLI's stdin loop).
    liveAppliedSettings: async (sid) => {
      const { sessionRunner } = await import('../../providers/claude-code-session.js');
      return cachedSettingsReader((s) => sessionRunner.findSessionByClaudeId(s))(sid);
    },
  });
  // An explicit pick OVERRIDES the copied prefix, and the cost is real: the model
  // and the effort are both part of the prompt-cache key, so an override forfeits
  // the parent's cache and this thread's FIRST turn pays a full prefix write
  // (measured in spawn-prefix.ts: 195K tokens re-written, 47s to first text on a
  // 300K-token parent). That is the caller's deliberate choice — inheriting, the
  // default, is exactly what makes a side thread cheap.
  const modelOverride = opts?.model?.trim() || undefined;
  const effortOverride = opts?.effort || undefined;
  // `prefix.model`/`prefix.effort` are the parent's CURRENT applied settings, not
  // its spawn argv (spawn-prefix.ts explains why that distinction is the whole
  // ballgame for cache reuse). The record is the fallback for a dead parent.
  const cliModel = modelOverride ?? prefix.model ?? parent.cliModel;
  const effort = effortOverride ?? prefix.effort ?? parent.effort;
  // Reply style is per-record and applied per send, so it costs the cache nothing.
  // Absent ⇒ inherit the parent's (undefined included: that means "follow the
  // config default", which is a live preference, not a value to freeze).
  const outputMode = opts?.outputMode ?? parent.output_mode;

  // Seed the record BEFORE the spawn — the client gets this id in its HTTP
  // response and its first read must not 404 (same contract as every fork).
  // taskId '' is the repo-wide "no task" sentinel and is LOAD-BEARING here: a
  // real id would trigger triage, auto-title and the one-session-per-task guard.
  await createSessionRecord(sessionId, '', parent.project ?? '', parent.cwd, {
    title,
    ...namedModeFields(mode),
    ...(parent.host ? { host: parent.host } : {}),
    // The thread inherits the parent's launch bundle verbatim, re-applied from
    // the record on every cold resume.
    ...(parent.profile ? { profile: parent.profile } : {}),
    ...(effort ? { effort } : {}),
    ...(parent.subagentModel ? { subagentModel: parent.subagentModel } : {}),
    ...(cliModel ? { cliModel } : {}),
    // '' = the parent runs without an append prompt, and so does the thread.
    appliedAppendSystemPrompt: prefix.appendSystemPrompt ?? '',
    lane,
    forkedFromSessionId: resumeFrom,
    ...cut,
    initialProcessStatus: 'idle',
    initialStatusReason: 'awaiting_spawn',
  });

  // `createSessionRecord`'s creation bundle has no output_mode field, so the seed
  // is a follow-up write. Deliberately carries `output_mode` ONLY: the parent's
  // `output_mode_injected` is NOT inherited, because a brand-new CLI process has
  // never been told the mode and still owes the full instruction — copying the
  // marker would silently skip it and the thread would answer in plain markdown.
  if (outputMode) await updateSessionRecord(sessionId, { output_mode: outputMode });

  bus.emit(EventNames.SESSION_START, {
    preassignedSessionId: sessionId,
    taskId: '',
    message: opts?.message ?? '',
    // The person's side question, unless its route says another asked it: that one is framed already
    // (side-thread-manager.ts framedAsk), and the runner's net frames any that is not.
    ...attributedUnlessAutomated('side-thread:typed-message', opts?.message ? opts.source ?? 'side-thread-fork' : undefined),
    cwd: parent.cwd,
    project: parent.project ?? '',
    title,
    ...(mode ? { mode } : {}),
    ...(parent.host ? { host: parent.host } : {}),
    ...(parent.profile ? { profile: parent.profile } : {}),
    ...(effort ? { effort } : {}),
    ...(parent.subagentModel ? { subagentModel: parent.subagentModel } : {}),
    // Must be `cliModel` (the parent's verbatim --model arg, [1m] marker
    // included): the CLI does NOT inherit a model across --fork-session, and
    // the reported `model` has lost the marker.
    ...(cliModel ? { model: cliModel } : {}),
    appendSystemPromptExact: prefix.appendSystemPrompt,
    lane,
    forkedFromSessionId: resumeFrom,
    ...(cut.rewoundAtMessageUuid ? { resumeSessionAtMessageUuid: cut.rewoundAtMessageUuid } : {}),
    ...(cut.rewoundAtRowId ? { rewoundAtRowId: cut.rewoundAtRowId } : {}),
  }, ['session-runner'], { source: 'side-thread-fork' });

  log.session.info('side thread: forked', {
    parentSid, threadId, sessionId, resumeFrom, initOnly: !opts?.message,
    prefixSource: prefix.source, prefixPromptLength: prefix.appendSystemPrompt?.length ?? 0,
    // Overrides are worth a field each: they explain a first turn that paid a
    // full prefix write instead of hitting the parent's cache.
    modelOverride: !!modelOverride, effortOverride: !!effortOverride,
    outputModeOverride: !!opts?.outputMode, ...(outputMode ? { outputMode } : {}),
  });

  return { sessionId, resumeFromSessionId: resumeFrom };
}
