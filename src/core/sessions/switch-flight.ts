/**
 * The engine switches and moves under way now, by task, and the session each replaces. Everything
 * that looks for "the session a message to this task goes to" reads it here: while a switch runs, the
 * old session is archived already and the new one is not up yet, so a pick by the records alone finds
 * nobody. A trigger that fired then started a second session for the task, queued behind a full host,
 * and that start (its message with it) was dropped once the move's own session came up.
 *
 * Kept small, with no import of the switch itself, so the pure session picks can read it.
 */
import type { EngineSwitchResult } from './engine-switch.js';
import { MOVE_HELD_REASON, SWITCH_HELD_REASON } from '../relay-fates.js';
import { matchIdRef } from '../../lib/id-ref.js';

/** The code of a move refused because part of the conversation would be lost (engine-switch-loss.ts): the same try again fares no better. */
export const CONVERSATION_LOSS_CODE = 'conversation_too_long';

export interface SwitchFlight {
  switchId: string;
  /** The session the switch replaces. */
  from: string;
  work: Promise<EngineSwitchResult>;
  maxMs: number;
  move: boolean;
  /** Not a move, but its old session writes a summary now: a message for it is held as a move's is. */
  holds?: boolean;
  /** It held messages at some point: one stored late is still carried after the take. */
  held?: boolean;
  /** A move took the old session's held rows; a message from then on waits for it and goes to the new session. */
  handedOver?: boolean;
}

/** taskId -> the switch this server runs now. Written by engine-switch.ts alone. */
export const inFlight = new Map<string, SwitchFlight>();

/**
 * taskId -> the session it leaves, for a move a restart cut: from the boot until the boot's resume
 * decided it (engine-switch-watch.ts), which runs once the hosts had a moment to come back.
 */
const cutMoves = new Map<string, string>();

/** The moves a restart cut (their tasks still say `switching`). Called at boot, before anything is delivered. */
export function noteCutMoves(tasks: readonly { id: string; engine_switch?: { state?: string; move?: boolean; from_session_id?: string } | null; start_move?: object | null }[]): number {
  for (const t of tasks) {
    const sw = t.engine_switch;
    if (sw?.state === 'switching' && sw.move && sw.from_session_id && !inFlight.has(t.id)) cutMoves.set(t.id, sw.from_session_id);
    // One with no session yet (transfer/move-unstarted.ts): no start of it begins before its files are there.
    else if (t.start_move && !inFlight.has(t.id)) cutMoves.set(t.id, '');
  }
  return cutMoves.size;
}

/** The boot's resume decided the cut move of `taskId`. */
export function cutMoveDecided(taskId: string): void { cutMoves.delete(taskId); }

/** A mark whose task is gone, or whose move ended some other way, holds nothing. */
export function dropSettledCutMoves(tasks: readonly { id: string; engine_switch?: { state?: string } | null; start_move?: object | null }[]): void {
  const cut = new Set(tasks.filter((t) => t.engine_switch?.state === 'switching' || t.start_move).map((t) => t.id));
  for (const id of cutMoves.keys()) if (!cut.has(id)) cutMoves.delete(id);
}

/** The switches this server holds in a line (engine-switch.ts runLine): a resume pass leaves them to it. */
export const inLine = new Set<string>();
/** The tasks with no session yet this server is to place (transfer/move-unstarted.ts), the copying one and those after it. */
export const placing = new Set<string>();

export function isSwitching(taskId: string): boolean {
  return inFlight.has(taskId) || cutMoves.has(taskId);
}

/** A move of a task with no session is copying its files (transfer/move-unstarted.ts): it has no session to hold words for it. */
export function isPlacing(idOrPrefix: string): boolean {
  const ids = new Set([...inFlight.keys(), ...cutMoves.keys()]);
  return matchIdRef(ids, idOrPrefix, (id) => id).some((id) => inFlight.get(id)?.from === '' || cutMoves.get(id) === '');
}

/** The task whose running switch replaces `sessionId`, if any: that session takes no new turn meanwhile. */
export function switchingFrom(sessionId: string): string | undefined {
  for (const [taskId, sw] of inFlight) if (sw.from === sessionId) return taskId;
  for (const [taskId, from] of cutMoves) if (from === sessionId) return taskId;
  return undefined;
}

/** Whether the switch that replaces `sessionId` takes its task to another host (a cut one always does: noteCutMoves). */
export function leavesHost(sessionId: string): boolean {
  for (const sw of inFlight.values()) if (sw.from === sessionId) return sw.move;
  for (const from of cutMoves.values()) if (from === sessionId) return true;
  return false;
}

/** Why a message for `sessionId` waits while a switch replaces it: read in its chat, so it names another host only when the task goes to one. */
export function switchHeldReason(sessionId: string): string {
  return leavesHost(sessionId) ? MOVE_HELD_REASON : SWITCH_HELD_REASON;
}

const heldFor = (sw: SwitchFlight): boolean => (sw.move || !!sw.holds) && !sw.handedOver;

/** The session a running MOVE (or a switch that `holds`) replaces, for `sessionId` or for its task: a message for it is held, never waited on. */
export function movingFrom(sessionIdOrTask: { sessionId?: string; taskId?: string }): string | undefined {
  const { sessionId, taskId } = sessionIdOrTask;
  if (taskId) {
    const sw = inFlight.get(taskId);
    if (sw) return heldFor(sw) ? sw.from : undefined;
    return cutMoves.get(taskId);
  }
  if (!sessionId) return undefined;
  for (const sw of inFlight.values()) if (heldFor(sw) && sw.from === sessionId) return sw.from;
  for (const from of cutMoves.values()) if (from === sessionId) return from;
  return undefined;
}

/**
 * Whether a message may be sent to this session: it is not archived, or it is archived only because
 * its task is on its way to another session now. Its queue then holds the message (a move) or the send
 * waits (a switch), and either way it reaches the session that takes over. The one test every pick of
 * a task's session uses (tests/core/sessions/task-session-pick-guard.test.ts).
 */
export function takesMessages(s: { claudeSessionId?: string; archived?: boolean }): boolean {
  return !s.archived || (!!s.claudeSessionId && switchingFrom(s.claudeSessionId) !== undefined);
}

/** Tests only. */
export function _resetSwitchFlightForTesting(): void { inFlight.clear(); cutMoves.clear(); inLine.clear(); }
