/**
 * What the post-compaction hook (open-items.ts, `open_items hook:"compact"`) records as told
 * counts only for a compaction of the session's own conversation.
 *
 * The hook restates the changed default instructions (instruction-notice.ts), the task's place
 * (place-notice.ts) and the message hints (hints/hint-send.ts), and each is recorded as told for
 * the boundary the hook answers. The server reads that boundary from the stream a few seconds
 * later and carries the statement onto it (place-notice.ts notePlaceCompaction). But the CLI also
 * runs the hook when a FORK of the conversation compacts: a side question (the turn-end report)
 * or a subagent, with the same session id and the same hook input. That compaction writes no
 * boundary to the session's own stream, so its statement stayed on the old boundary and counted
 * as told to a conversation that never read it (2026-10-30: a lead's turn-end report compacted,
 * and every changed rule, a new one included, was marked told to the lead's main session, which
 * never received them).
 *
 * The rule: a hook statement counts only when the server read a boundary within HOOK_BOUNDARY_MS
 * after it, or, in a race, at most HOOK_RACE_MS before it. One no boundary came near is void: the
 * next message tells those lines again. (2026-12-23: a boundary up to 5 minutes before counted too,
 * so a fork that compacted two minutes after its session vouched for what the session's hooks lost.)
 */
import type { SessionHintState, SessionHintTold } from '../types.js'

/** A hook statement and the boundary it answers are read this close together. */
export const HOOK_BOUNDARY_MS = 5 * 60_000

/**
 * A statement this soon after a boundary answered THAT one, read before its hooks were done (each
 * runs 20 s at most). Two compactions minutes apart are common in a long turn: the first one's
 * statement carried onto the second hid what the second one's hooks never gave.
 */
export const HOOK_RACE_MS = 30_000

/**
 * A statement measured against the launch prompt (running-prompt.ts, `onLaunch`) answers a boundary read
 * at most this long after it: the hooks run at once, 20 s at most each, and the server reads the boundary
 * seconds later. Nothing in a hook's call tells a fork's compaction from the session's own, and such a
 * statement names the prompt the row moves to, so within HOOK_BOUNDARY_MS a fork's could stand for real
 * hooks that failed minutes later. Too old only means told again.
 */
export const LAUNCH_STATEMENT_MS = 60_000

/** True when `byHookAt` is a hook statement no compaction boundary of this session came near. */
export function hookStatementVoid(byHookAt: string | undefined, record: { lastCompactAt?: string }): boolean {
  if (!byHookAt) return false
  const at = Date.parse(byHookAt)
  if (!Number.isFinite(at)) return false
  const read = record.lastCompactAt ? Date.parse(record.lastCompactAt) : NaN
  return !(Number.isFinite(read) && read - at < HOOK_BOUNDARY_MS && at - read <= HOOK_RACE_MS)
}

/**
 * The told record that counts for the session's own conversation. A hook statement replaces what
 * was told before it and keeps that as `prior`: when the statement turns out to be a fork's (void),
 * the conversation still holds the prior one, so only what came after it is told again, never
 * everything (2026-11-03: a side question compacted 15 minutes after a real compaction, and the
 * next message re-sent all 10.8 KB of changed instructions and the place note).
 */
export function heldStatement<T extends { byHookAt?: string; prior?: Omit<T, 'prior'> }>(
  noted: T | undefined, record: { lastCompactAt?: string },
): Omit<T, 'prior'> | undefined {
  if (!noted) return undefined
  if (hookStatementVoid(noted.byHookAt, record)) return noted.prior
  const { prior: _prior, ...rest } = noted
  return rest
}

/**
 * When this conversation was last told `noted` before the compaction going on now (ms), or undefined when
 * it never was, as far as the record says. The hooks of one compaction run side by side, and the last of
 * them records the statement: one made within HOOK_BOUNDARY_MS is taken for this compaction's own, so what
 * stood before it counts.
 */
export function lastStatedAt(noted: SessionHintTold | undefined, record: { lastCompactAt?: string }, nowMs: number): number | undefined {
  const fresh = (t: { byHookAt?: string }): boolean => !!t.byHookAt && nowMs - Date.parse(t.byHookAt) < HOOK_BOUNDARY_MS
  let held = heldStatement(noted, record)
  if (held && fresh(held)) held = held === noted?.prior ? undefined : noted?.prior
  if (!held || fresh(held)) return undefined
  const at = Date.parse(held.at)
  return Number.isFinite(at) ? at : undefined
}

/**
 * The boundary a hook statement answers, read under the record's lock. The hook's caller read the
 * record when its request came in; the server may have read the new boundary since (the race the
 * notes above name), and a statement on the old boundary then counted for none (2026-11-03).
 */
export function statementBoundary(current: { lastCompactUuid?: string }): { compactUuid?: string } {
  return current.lastCompactUuid ? { compactUuid: current.lastCompactUuid } : {}
}

/**
 * Whether a hook statement made at `atMs` answered a boundary read at `nowMs`: made after the
 * boundary read before it (`prevCompactAt`) and the hooks of that one, and within HOOK_BOUNDARY_MS of now
 * (LAUNCH_STATEMENT_MS for one on the launch prompt).
 */
export function answersBoundary(atMs: number, prevCompactAt: string | undefined, nowMs: number, onLaunch = false): boolean {
  return Number.isFinite(atMs) && nowMs - atMs < (onLaunch ? LAUNCH_STATEMENT_MS : HOOK_BOUNDARY_MS) && (!prevCompactAt || atMs - Date.parse(prevCompactAt) > HOOK_RACE_MS)
}

/**
 * A compaction boundary the server just read: a hint the post-compaction hook
 * stated after the previous boundary and within `answeredMs` answered THIS one, so
 * it is moved onto the new boundary instead of being sent again (pure; called from
 * place-notice.ts notePlaceCompaction, in the same guarded write, and for a host's row where the
 * leader applies its boundary, told-copies.ts leaderToldAtBoundary).
 */
export function hintStateAtBoundary(
  state: SessionHintState | undefined,
  boundaryUuid: string,
  answered: (atMs: number) => boolean,
): SessionHintState | undefined {
  if (!state) return undefined;
  let changed = false;
  const told: SessionHintState['told'] = {};
  for (const [kind, t] of Object.entries(state.told)) {
    if (t.byHookAt && answered(Date.parse(t.byHookAt))) {
      told[kind] = { ...t, compact: boundaryUuid };
      changed = true;
    } else told[kind] = t;
  }
  return changed ? { ...state, told } : undefined;
}
