/**
 * Session-domain event → hook point derivation.
 *
 * Moved VERBATIM from dispatcher.ts (mapEventToHookPoints) when the dispatcher
 * went domain-agnostic — every comment here is a shipped incident; do not
 * simplify. The per-session state map is owned by the dispatcher and passed in.
 */

import { EventNames } from '../../event-bus.js';
import type { BusEvent } from '../../event-bus.js';
import type { SessionMode } from '../../types.js';
import type {
  HookPoint,
  OnSessionStartPayload,
  OnMessageSendPayload,
  OnTurnStartPayload,
  OnToolUsePayload,
  OnPlanCompletePayload,
  OnModeChangePayload,
  OnTurnCompletePayload,
  OnTurnErrorPayload,
  OnToolResultPayload,
  OnCronFiredPayload,
  OnSessionWillReapPayload,
} from '../types.js';
import { isQuietTurn } from '../../sessions/quiet-turn.js';
import { isOwnEnd } from '../../sessions/turn-end-announcers.js';
import { log } from '../../../logging/index.js';
import { eventAt, markActive, markMessage, markTake, markWritten, windowOf, type TurnMarks } from './turn-marks.js';
import type { TurnWindow } from '../turn-window.js';
import { sessionErrorTellsPerson } from '../../sessions/session-error-told.js';

// ── Per-session derived state ──

export interface SessionState {
  awaitingFirstResponse: boolean;
  turnIndex: number;
  lastMode?: SessionMode;
  lastActivityAt: number;
  /** The main lane's visible messages of the turn so far, by message id (onTurnComplete `replies`). */
  replies?: Map<string, string>;
  /**
   * The id of every main-lane message of the turn, a message the reply-language check sent back
   * included (dropSentBackReplies leaves this): the turn's own chat messages, by which an answer the
   * Threads read filed from one of them is told from an earlier turn's (org/thread-answer-write.ts
   * earlierTurnAnswer; review M2 round 2, R2-1). At most REPLY_IDS_MAX, the oldest let go.
   */
  replyIds?: string[];
  /** The order of the turn's messages and the lines the CLI took during it (turn-marks.ts), emptied with `replies`. */
  marks?: TurnMarks;
  /** The turn's last main-lane line so far is the engine's own error reply (its `cliError` mark). */
  endedOnError?: boolean;
  /**
   * The words this turn's last end was read with (their length and hash: wordsKey), whether a
   * settle that read what had streamed read them (`seen`: a snapshot's, a reconcile's), and the
   * runner's turn they ended (`gen`, ClaudeCodeSession turnGen). Within one turn: the same words
   * heard again (a result after the settle that handed them, a follow-up end said twice) carry none,
   * and the same end's own other words (the result's fuller final text after such a settle read an
   * older message) are read again, in the place of the first (review round 1, S2). A follow-up end is
   * an end of its own: its other words are a new end's. An end of another turn, or of one no runner
   * named (an older host or server), is a new end: many turns start with no send here (a wakeup, a
   * cron in the CLI, a send the daemon wrote), so only the runner's own count tells one turn from the
   * next (review round 2, MF1).
   */
  handed?: { key: string; seen: boolean; gen?: number; ended?: true };
}

/** The words a turn end is read with (org/reply-card.ts turnEndWords): its own text, else its last message. */
function endWords(result: string, replies: readonly string[]): string {
  return result.trim() ? result : replies.at(-1) ?? '';
}

/** A short key of words (length and a 32-bit FNV-1a hash): equal words, equal keys. Pure. */
export function wordsKey(words: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < words.length; i++) h = Math.imul(h ^ words.charCodeAt(i), 0x01000193);
  return `${words.length}:${(h >>> 0).toString(16)}`;
}

/**
 * This end's words against what the turn's last end was read with, in the same turn of the runner
 * (`gen`; unknown is never the same turn): `heard`, the same words again (read none); `again`, the
 * same end's own other words after a settle that read what had streamed (read them, in the place of
 * the first); and the record moved on. `end`: how this end was said: a result, a follow-up's or a withheld result's own end (turn-end-announcers.ts ownEnd)
 * (an end of its own: never the same end as one read before), or a settle that read what had
 * streamed. A turn end with no words leaves it as it was.
 *
 * The last end's very words, at an end that streamed nothing of its own (`streamed` false), are
 * heard in any turn, a send between or not: words carried over, not a new reply (review round 3,
 * M1: a follow-up that only called tools completes the withheld turn with the earlier follow-up's
 * text, in a later turn of the runner, and its part went under a newer message of his the CLI had
 * read). The same words in a turn that streamed them are that turn's own, and read.
 */
function heardBefore(state: SessionState, words: string, end: 'result' | 'followup' | 'seen', gen: number | undefined, streamed: boolean): { heard?: true; again?: true } {
  if (!words.trim()) return {};
  const key = wordsKey(words);
  const was = state.handed;
  state.handed = { key, seen: end === 'seen', ...(gen !== undefined ? { gen } : {}) };
  // A result after the server's per-turn session:ended is a new turn's end, always: channel facts
  // come once, so only a settle of that turn can be its end heard again (review M2 round 2, R2-2).
  if (end === 'result' && was?.ended) return {};
  const out = sameEnd(was, key, end, gen, streamed);
  // The same end heard again by a settle after session:ended: still past that signal.
  if (out.heard && was?.ended) state.handed.ended = true;
  return out;
}

function sameEnd(was: SessionState['handed'], key: string, end: 'result' | 'followup' | 'seen', gen: number | undefined, streamed: boolean): { heard?: true; again?: true } {
  if (!streamed && was?.key === key) return { heard: true };
  if (gen === undefined || was?.gen !== gen) return {};
  if (was.key === key) return { heard: true };
  return was.seen && end !== 'followup' ? { again: true } : {};
}

/** The runner's turn an end names (ClaudeCodeSession turnGen), when it names one. */
function endGen(data: Record<string, unknown>): number | undefined {
  return typeof data.turnGen === 'number' ? data.turnGen : undefined;
}

/** The runner's turn an end names, for its hooks: part of that end's identity (org/turn-end-late.ts). */
function genOf(data: Record<string, unknown>): { turnGen?: number } {
  const gen = endGen(data);
  return gen !== undefined ? { turnGen: gen } : {};
}

/** How much of a turn's visible text is kept for its turn-end hooks. */
export const REPLIES_MAX = 12;
/**
 * One message whole: a reply's part (org/reply-part.ts REPLY_PART_MAX, 16,000) and the card lines
 * under it (a card with no words of its own takes its thread's
 * part from these messages, org/reply-card-earlier.ts). A longer message keeps its head and loses
 * its tail, so its lines, and its card gets no part: the safe side. At most about 12 x 18,000
 * characters per session, only for the turn in flight (tests/core/session-hooks/turn-replies.test.ts).
 */
export const REPLY_MAX_CHARS = 18_000;

/**
 * Keep one main-lane text delta of a turn in `replies`, by message (subagent lanes and replays are
 * not the user's reading): at most REPLIES_MAX messages, the oldest let go, each at most
 * REPLY_MAX_CHARS. The one window of a turn's messages: the turn-end hooks hand it on (noteReply), and
 * the runner tests a withheld end's card line over it (providers/claude-code-session.ts _turnTexts),
 * so both read the same messages. Answers the map, made when the first message comes.
 */
export function noteTurnReply(replies: Map<string, string> | undefined, data: { parentToolUseId?: unknown; replayed?: unknown; delta?: unknown; msgId?: unknown }): Map<string, string> | undefined {
  if (data.parentToolUseId || data.replayed === true || typeof data.delta !== 'string' || !data.delta) return replies;
  const out = replies ?? new Map<string, string>();
  const key = typeof data.msgId === 'string' && data.msgId ? data.msgId : '_';
  const cur = out.get(key);
  if (cur === undefined) {
    if (out.size >= REPLIES_MAX) out.delete(out.keys().next().value as string);
    out.set(key, data.delta.slice(0, REPLY_MAX_CHARS));
  } else if (cur.length < REPLY_MAX_CHARS) {
    out.set(key, (cur + data.delta).slice(0, REPLY_MAX_CHARS));
  }
  return out;
}

/** Messages the reply-language check sent back (sessions/reply-sent-back.ts) leave a turn's window: never what the user saw. */
export function dropSentBackReplies(replies: Map<string, string> | undefined, msgIds: unknown): void {
  if (!replies || !Array.isArray(msgIds)) return;
  for (const id of msgIds) if (typeof id === 'string') replies.delete(id);
}

/** Keep one main-lane text delta of the turn for its turn-end hooks (noteTurnReply). */
function noteReply(state: SessionState, data: Record<string, unknown>, at: number): void {
  state.replies = noteTurnReply(state.replies, data);
  const id = data.msgId;
  if (data.parentToolUseId || data.replayed === true) return;
  // Its place in the turn's order, against the lines the CLI took (turn-marks.ts): the window's key (noteTurnReply).
  const key = typeof id === 'string' && id ? id : '_';
  if (state.replies?.has(key)) state.marks = markMessage(state.marks, key, at);
  if (typeof id !== 'string' || !id) return;
  const ids = state.replyIds ?? (state.replyIds = []);
  if (ids.includes(id)) return;
  ids.push(id);
  if (ids.length > REPLY_IDS_MAX) ids.shift();
}

/** The most message ids a turn keeps (its window of messages twice over: sent-back ones too). */
const REPLY_IDS_MAX = REPLIES_MAX * 2;

function dropSentBack(state: SessionState | undefined, msgIds: unknown): void {
  dropSentBackReplies(state?.replies, msgIds);
}

/**
 * The turn's visible messages so far with their order against the lines the CLI took, read and never
 * taken: the check before the turn's end reads the lines of every message (org/reply-card-stop.ts),
 * and its end still gets them all (takeReplies).
 */
export function peekTurnWindow(state: SessionState | undefined): TurnWindow {
  return windowOf(state?.replies, state?.marks);
}

/** The turn's visible messages, handed to its turn-end hooks once, then forgotten. */
function takeReplies(state: SessionState): string[] {
  const out = [...(state.replies?.values() ?? [])].filter((t) => t.trim());
  state.replies = undefined;
  state.replyIds = undefined;
  state.marks = undefined;
  return out;
}

/**
 * `replies` with the last one as the turn's `result` has it, where the window holds only its end. An end of the turn before, heard a
 * second time as this one's first words came, took those words with it (takeReplies): what was left of a card line then read as words
 * of the reply, and a card held them as its answer. Pure.
 */
export function withWholeLast(replies: string[], result: unknown): string[] {
  const last = replies.at(-1)?.trimEnd(), whole = typeof result === 'string' ? result.trimEnd() : '';
  return last && whole.length > last.length && whole.length <= REPLY_MAX_CHARS && whole.endsWith(last) ? [...replies.slice(0, -1), whole] : replies;
}

/** The turn's message ids (replyIds), taken with its replies: call before takeReplies. */
function takeReplyIds(state: SessionState): string[] {
  return state.replyIds ? [...state.replyIds] : [];
}

/** The text a settle carries of its own (a follow-up turn's result, providers/claude-code-session.ts), within the cap of one message. */
function settledResult(data: Record<string, unknown>): string {
  return typeof data.result === 'string' ? data.result.slice(0, REPLY_MAX_CHARS) : '';
}

export function getOrCreateSessionState(states: Map<string, SessionState>, sessionId: string): SessionState {
  let state = states.get(sessionId);
  if (!state) {
    state = {
      awaitingFirstResponse: false,
      turnIndex: 0,
      lastActivityAt: Date.now(),
    };
    states.set(sessionId, state);
  }
  return state;
}

export interface DerivedHookPoint {
  hookPoint: HookPoint;
  extraPayload: Record<string, unknown>;
}

export function deriveSessionHookPoints(
  event: BusEvent,
  states: Map<string, SessionState>,
  onSessionEnded: (sessionId: string) => void,
): DerivedHookPoint[] {
  const data = event.data as Record<string, unknown>;
  const results: DerivedHookPoint[] = [];
  const sessionId = (data.sessionId ?? '') as string;

  switch (event.name) {
    case EventNames.SESSION_STARTED: {
      results.push({
        hookPoint: 'onSessionStart',
        extraPayload: {
          mode: (data.mode ?? data.provider) as string | undefined,
          host: data.host as string | undefined,
          project: data.project as string | undefined,
        } satisfies Partial<OnSessionStartPayload>,
      });
      // Init session state
      states.set(sessionId, {
        awaitingFirstResponse: false,
        turnIndex: 0,
        lastMode: data.mode as SessionMode | undefined,
        lastActivityAt: Date.now(),
      });
      break;
    }

    case EventNames.SESSION_SEND: {
      const state = getOrCreateSessionState(states, sessionId);
      state.awaitingFirstResponse = true;
      // `handed` stays: the runner's turn number tells this turn from the last, and words carried
      // over across a send (his message read mid-turn, then a tools-only follow-up) are still the
      // last end's (heardBefore; review round 3, M1).
      // Skip onMessageSend for automated sources (triage session_send, subagent-runner,
      // peer-session gateway sends, a program's own message into its run). User-initiated sources
      // (web-ui, cli, web-api) fire hooks normally.
      if (event.source !== 'agent' && event.source !== 'subagent-runner' && event.source !== 'peer' && event.source !== 'program-run' && !isQuietTurn(sessionId)) {
        results.push({
          hookPoint: 'onMessageSend',
          extraPayload: {
            message: data.message as string,
            isResume: state.turnIndex > 0,
            source: event.source,
          } satisfies Partial<OnMessageSendPayload>,
        });
      }
      break;
    }

    case EventNames.SESSION_USER_LINE: {
      // The CLI took a line (its command_lifecycle started; a replayed one is never announced): the turn's
      // messages before it never read it (turn-marks.ts; org/reply-card-stop.ts reads the order).
      const state = getOrCreateSessionState(states, sessionId);
      state.marks = markTake(state.marks, data.rowIds, eventAt(event));
      break;
    }

    case EventNames.SESSION_MESSAGES_DELIVERED: {
      // Rows written to the CLI: before anything of a turn was seen, the line that begins it (turn-marks.ts markWritten).
      const state = getOrCreateSessionState(states, sessionId);
      state.marks = markWritten(state.marks, data.messageIds);
      break;
    }

    case EventNames.SESSION_REPLY_SENT_BACK: {
      dropSentBack(states.get(sessionId), data.msgIds);
      break;
    }

    case EventNames.SESSION_REPLY_HELD: {
      // An older hook asked for the whole reply again: the card takes that one, never both (the chat keeps both).
      if (data.wholeAgain === true) dropSentBack(states.get(sessionId), [data.msgId]);
      break;
    }

    case EventNames.SESSION_TEXT_DELTA:
    case EventNames.SESSION_TOOL_USE: {
      const state = getOrCreateSessionState(states, sessionId);
      state.lastActivityAt = Date.now();
      // Any sign of the turn opens its window: a line written after it is mid-turn (turn-marks.ts).
      if (data.replayed !== true) state.marks = markActive(state.marks);
      if (event.name === EventNames.SESSION_TEXT_DELTA) noteReply(state, data, eventAt(event));
      // The turn went on after an error line: it no longer ends on it.
      if (!data.parentToolUseId && data.replayed !== true) state.endedOnError = false;

      // Derived: onTurnStart fires on first response after send
      if (state.awaitingFirstResponse && isQuietTurn(sessionId)) state.awaitingFirstResponse = false;
      if (state.awaitingFirstResponse) {
        state.awaitingFirstResponse = false;
        state.turnIndex++;
        results.push({
          hookPoint: 'onTurnStart',
          extraPayload: {
            turnIndex: state.turnIndex,
          } satisfies Partial<OnTurnStartPayload>,
        });
      }

      // Tool use events
      if (event.name === EventNames.SESSION_TOOL_USE) {
        const toolName = (data.toolName ?? data.name ?? '') as string;
        results.push({
          hookPoint: 'onToolUse',
          extraPayload: {
            toolName,
            toolUseId: data.toolUseId as string,
            input: data.input as Record<string, unknown> | undefined,
            ...(typeof data.lineAt === 'number' ? { lineAt: data.lineAt } : {}),
          } satisfies Partial<OnToolUsePayload>,
        });

        // Derived: onPlanComplete when ExitPlanMode is called
        if (toolName === 'ExitPlanMode') {
          results.push({
            hookPoint: 'onPlanComplete',
            extraPayload: {
              planFile: data.planContent as string | undefined,
            } satisfies Partial<OnPlanCompletePayload>,
          });
        }
      }
      break;
    }

    case EventNames.SESSION_TOOL_RESULT: {
      results.push({
        hookPoint: 'onToolResult',
        extraPayload: {
          toolUseId: data.toolUseId as string,
          result: data.result as string,
          ...(data.isError === true ? { isError: true } : {}),
          ...(data.replayed === true ? { replayed: true } : {}),
          ...(typeof data.lineAt === 'number' ? { lineAt: data.lineAt } : {}),
        } satisfies Partial<OnToolResultPayload>,
      });
      break;
    }

    case EventNames.SESSION_STATUS_CHANGED: {
      const state = getOrCreateSessionState(states, sessionId);
      // A process that died mid-turn sends no result: its lines are not the next turn's.
      if (data.process_status === 'stopped' || data.process_status === 'error') { state.replies = undefined; state.marks = undefined; }
      const newMode = data.mode as SessionMode | undefined;
      const oldMode = state.lastMode;

      // Derived: onModeChange when mode differs
      if (newMode && oldMode && newMode !== oldMode) {
        results.push({
          hookPoint: 'onModeChange',
          extraPayload: {
            previousMode: oldMode,
            newMode,
          } satisfies Partial<OnModeChangePayload>,
        });
        state.lastMode = newMode;
      }
      break;
    }

    case EventNames.SESSION_SYSTEM_EVENT: {
      // Claude Code's own error reply, as the runner marks it (claude-code-session.ts cliError).
      if (data.cliError === true) getOrCreateSessionState(states, sessionId).endedOnError = true;
      break;
    }

    case EventNames.SESSION_TURN_SETTLED: {
      // A quiet turn (sessions/quiet-turn.ts) runs no turn-end hook; its lines are not the next turn's.
      if (isQuietTurn(sessionId)) {
        const quiet = states.get(sessionId);
        if (quiet) { takeReplies(quiet); quiet.endedOnError = undefined; }
        break;
      }
      // A turn end no result announced: a snapshot or a reconcile saw the session go idle while no
      // live runner reported it (server restart, detach at the moment the CLI finished, an idle the
      // snapshot gate dropped), the CLI's own follow-up turn ended (a background task's notification
      // woke it: its runner sends no result, providers/claude-code-session.ts), or the sweep after a
      // restart. Same hook point as a real result, with the words this server holds of the turn: its
      // messages as they streamed, and the follow-up's own result text when it carries one. The
      // messages are handed once (takeReplies), and the words once (heardBefore): the same words
      // heard again read none. Every builtin on this point tolerates a repeat (the triage
      // debounce collapses a later real result into the same run, the title hook is
      // placeholder-guarded, the cwd check is idempotent), so a rare double fire is fine.
      // `withheld`: a follow-up end while its runner still holds work open (a helper, a detached
      // command, a team): its card lines only (the dispatcher runs only the hooks that read them,
      // types.ts firesWithheld); the turn's own end comes when that work is over (review round 1, S1).
      const state = getOrCreateSessionState(states, sessionId);
      const replyIds = takeReplyIds(state), window = peekTurnWindow(state);
      const result = settledResult(data);
      const replies = withWholeLast(takeReplies(state), result);
      const endedOnError = state.endedOnError === true;
      state.endedOnError = undefined;
      const seen = endedOnError ? {} : heardBefore(state, endWords(result, replies), isOwnEnd(data.source) ? 'followup' : 'seen', endGen(data), replies.length > 0);
      results.push({
        hookPoint: 'onTurnComplete',
        extraPayload: {
          result,
          replies,
          ...(replyIds.length ? { replyIds } : {}),
          window,
          turnIndex: state.turnIndex,
          isPlanSession: state.lastMode === 'plan',
          ...(endedOnError ? { endedOnError: true as const } : {}),
          ...(typeof data.source === 'string' ? { settledBy: data.source } : {}),
          ...(seen.heard ? { wordsHeard: true as const } : {}),
          ...(seen.again ? { reread: true as const } : {}),
          ...(data.withheld === true ? { withheld: true as const } : {}),
          ...genOf(data),
        } satisfies Partial<OnTurnCompletePayload>,
      });
      break;
    }

    case EventNames.SESSION_RESULT: {
      if (isQuietTurn(sessionId, data.turnGen)) {
        takeReplies(getOrCreateSessionState(states, sessionId));
        getOrCreateSessionState(states, sessionId).endedOnError = undefined;
        log.session.info('SESSION_RESULT skipped — quiet turn', { sessionId });
        break;
      }
      // Skip hooks entirely when team subagents OR background workflow tasks are
      // still active. The lead session emits intermediate `result` events while
      // polling for teammate messages, and a dynamic-workflow turn emits one result
      // per background subagent completion — neither should trigger triage
      // (onTurnComplete). The session manager already withholds the SESSION_RESULT
      // emit during background work; this is defense-in-depth on the flag.
      if (data.teamActive || data.backgroundActive) {
        log.session.info('SESSION_RESULT skipped — background work active', {
          sessionId, teamActive: data.teamActive, backgroundActive: data.backgroundActive,
        });
        break;
      }
      // The user stopped the turn: nothing finished and nothing failed, so neither
      // onTurnComplete (triage/summary) nor onTurnError has anything to react to.
      // The turn's own error mark, read once at its end: its last line was the engine's error reply,
      // or the engine stamped a refusal by the model's safeguards (sessions/safeguard-stop.ts).
      const turnState = getOrCreateSessionState(states, sessionId);
      const endedOnError = turnState.endedOnError === true || !!data.safeguardStop;
      turnState.endedOnError = undefined;
      if (data.interrupted) {
        takeReplies(getOrCreateSessionState(states, sessionId));
        log.session.info('SESSION_RESULT skipped — turn interrupted by user', { sessionId });
        break;
      }

      const isError = data.isError as boolean | undefined;
      const state = getOrCreateSessionState(states, sessionId);

      const replyIds = takeReplyIds(state), window = peekTurnWindow(state);
      const replies = withWholeLast(takeReplies(state), data.result);
      // The same words an earlier end of this turn was read with: this is that end heard again.
      const heard = endedOnError || isError ? {} : heardBefore(state, endWords(typeof data.result === 'string' ? data.result : '', replies), 'result', endGen(data), replies.length > 0);
      // The runner knows its withheld result said these words (its said line survives a restart, the
      // memory above does not): heard (review M1, 2026-12-04).
      const seen: { heard?: true; again?: true } = !endedOnError && !isError && data.wordsSaid === true ? { heard: true } : heard;
      if (isError) {
        results.push({
          hookPoint: 'onTurnError',
          extraPayload: {
            error: data.result as string ?? data.error as string ?? 'unknown error',
            isSessionError: false,
          } satisfies Partial<OnTurnErrorPayload>,
        });
      } else {
        results.push({
          hookPoint: 'onTurnComplete',
          extraPayload: {
            result: data.result as string ?? '',
            ...(Array.isArray(data.answerBefore) ? { answerBefore: data.answerBefore as string[] } : {}),
            replies,
          ...(replyIds.length ? { replyIds } : {}),
          window,
            totalCost: data.totalCost as number | undefined,
            duration: data.duration as number | undefined,
            turnIndex: state.turnIndex,
            isPlanSession: state.lastMode === 'plan',
            ...(endedOnError ? { endedOnError: true as const } : {}),
            ...(seen.heard ? { wordsHeard: true as const } : {}),
            ...(seen.again ? { reread: true as const } : {}),
            ...genOf(data),
          } satisfies Partial<OnTurnCompletePayload>,
        });
      }
      break;
    }

    case EventNames.SESSION_ERROR: {
      if (isQuietTurn(sessionId)) break;
      // delivery_failed = message never reached the CLI (SSH/daemon down) —
      // no turn ran, so onTurnError hooks (triage, notify, …) must not fire.
      // The batch is back in 'pending'; the UI was told via SESSION_BATCH_FAILED.
      if (data.errorKind === 'delivery_failed') break;
      // The exit of a process a person's Stop ended: a turn the user stops fires no turn-end hook.
      if (!sessionErrorTellsPerson(data)) break;
      results.push({
        hookPoint: 'onTurnError',
        extraPayload: {
          error: data.error as string ?? 'unknown error',
          isSessionError: true,
        } satisfies Partial<OnTurnErrorPayload>,
      });
      break;
    }

    case EventNames.SESSION_CRON_FIRED: {
      // A CLI scheduled task fired inside this session (daemon-detected marker,
      // re-emitted as a structured event by the session reader). domain:'cron'
      // rides the payload so cross-domain handlers can discriminate.
      results.push({
        hookPoint: 'onCronFired',
        extraPayload: {
          domain: 'cron',
          cronTaskId: data.cronTaskId as string | undefined,
          createdBySessionId: data.createdBySessionId as string | undefined,
          foreign: data.foreign === true,
        } satisfies Partial<OnCronFiredPayload> & { domain: 'cron' },
      });
      break;
    }

    case EventNames.SESSION_WILL_REAP: {
      // The idle reaper is about to kill this session's CLI. Unlike
      // session:ended (per-turn UI refresh, no hook point — see below), this
      // event comes from the reap decision itself and fires once per idle
      // episode, so a hook bound here runs once, before the process dies.
      // Session state is deliberately NOT cleared: the CLI is still alive and
      // the reap can still be averted by a fresh message.
      results.push({
        hookPoint: 'onSessionWillReap',
        extraPayload: {
          host: data.host as string | undefined,
          remainingMs: data.remainingMs as number,
          idleDurationMs: data.idleDurationMs as number,
          idleTimeoutMs: data.idleTimeoutMs as number,
          reason: (data.reason ?? 'idle_timeout') as 'idle_timeout',
          warnedAt: data.warnedAt as string,
        } satisfies Partial<OnSessionWillReapPayload>,
      });
      break;
    }

    case EventNames.SESSION_ENDED: {
      // No hook point maps here anymore. session:ended is a UI-refresh signal
      // emitted after EVERY turn (server.ts), NOT a real end-of-session — the
      // former 'onSessionEnd'/'onSessionIdle' hook points were removed because
      // that misnomer made hooks fire per-turn (the session-summary-gist bug).
      // Keep only the state cleanup: payload cache is rebuilt fresh next turn. The words its last end
      // was read with stay for a settle (heardBefore): server.ts says this after the result's own
      // work, so a settle of that turn heard after it is that end again, never a new one whose copy of
      // the queue lacks the line the next turn took (review 2026-12-05, M2 round 1). A result after it
      // is a new turn (round 2, R2-2).
      const handed = states.get(sessionId)?.handed;
      states.delete(sessionId);
      // Marked: past this signal only a settle reads it (heardBefore); a result is a new turn.
      if (handed) getOrCreateSessionState(states, sessionId).handed = { ...handed, ended: true };
      onSessionEnded(sessionId);
      break;
    }
  }

  return results;
}
