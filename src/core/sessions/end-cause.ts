/**
 * Who ended a session, and why, on its record.
 *
 * Every stop of a whole session goes through one path (session-lifecycle.ts terminateSession, or the
 * stop coordinator it asks), whoever asked for it: a person's Stop, another task, or Walnut itself
 * (the task completed, an engine switch, a side thread that went idle). That path used to write
 * `user_terminated` by `user` for all of them, so a session Walnut ended after its task completed read
 * exactly as one a person stopped (2026-12-29).
 *
 *   a person   status_reason 'user_terminated', status_changed_by 'user', no endCause
 *   any other  status_reason 'expected_teardown', status_changed_by 'system', endCause { by, why }
 *
 * `expected_teardown` and not a reason per cause: every version of Walnut, on every host and phone,
 * already reads it as an end that was meant (never auto-resumed, never an error). The cause is a field
 * of its own, which a version that does not know it ignores.
 *
 * Pure and import-free (type-only imports vanish), as ended-since.ts is.
 */
import type { SessionRecord } from '../types.js'
import { endedOnPurpose } from './ended-since.js'
import { isSwitchStop, type AskedStop } from './switch-stop.js'

/** Why a session was ended. A person or a task that presses or calls Stop is 'asked'. */
export type EndWhy =
  | 'asked'
  | 'team_stopped'
  | 'task_completed'
  | 'task_deleted'
  /** Another session took its place, its messages with it (switch-stop.ts): an engine switch, a move. */
  | 'session_replaced'
  /** A start that did not come through, ended so no second CLI shares the work. */
  | 'start_failed'
  /** The running turn was stopped, and its process had to end for that. */
  | 'turn_stopped'
  /** Its conversation is rewritten on disk, which a live process would not read, or goes on in a new session from an earlier point. */
  | 'history_rewritten'
  /** A person cleared the chat it answered. */
  | 'chat_cleared'
  | 'side_thread_ended'
  | 'subagent_ended'
  /** A one-shot AI run that is over. */
  | 'ai_run_ended'
  | 'archived'
  /** The host's Walnut server takes the session's process over under another service. */
  | 'service_moved'
  /** The asker named no cause (an older Walnut on the other side). */
  | 'unknown'

/**
 * A person who stopped the session's team. Theirs as much as a Stop of the session, but the team's
 * resume lets it go on, so it is not 'human': a host from before causes reads that word as a Stop that
 * waits for a person's message (person-stop.ts), which no resume ends.
 */
export const PERSON_BY_TEAM = 'team:human'

/** `by`: 'human' (a person), PERSON_BY_TEAM, 'task:<id>', 'session:<id>', 'agent', or 'walnut'. */
export interface EndCause { by: string; why: EndWhy }

/** The cause a stop names; one an older Walnut asked for names its author only ('task_completed' for that), or nothing. */
export function endCauseOf(asked: { by?: string; why?: EndWhy } | undefined): EndCause {
  const by = asked?.by || 'walnut'
  if (asked?.why) return { by, why: asked.why }
  if (by === 'task_completed') return { by: 'walnut', why: 'task_completed' }
  return { by, why: /^(?:human$|agent|task:|session:)/.test(by) ? 'asked' : 'unknown' }
}

/** The end is a person's: they asked for this session, or its team, to stop. */
export const isPersonsEnd = (cause: EndCause): boolean => cause.by === 'human' || cause.by === PERSON_BY_TEAM

/** A stop that is only a switch's (switch-stop.ts): one a person asked for too, before the switch or after, is never the switch's to withdraw. */
export const onlySwitchStop = (stop: AskedStop & { by?: string; why?: EndWhy }): boolean => isSwitchStop(stop) && !isPersonsEnd(endCauseOf(stop))

/** Whose word an end is: a person's outranks another task's, which outranks Walnut's own reasons. */
const rankOf = (cause: EndCause): number => (isPersonsEnd(cause) ? 2 : cause.why === 'asked' || cause.why === 'team_stopped' ? 1 : 0)

/** `next` takes the place of `held`, the cause of a stop still on its way or of an end already made. */
export const outranks = (next: EndCause, held: EndCause): boolean => rankOf(next) > rankOf(held)

type EndStamp = Partial<Pick<SessionRecord, 'status_reason' | 'status_changed_by' | 'endCause'>>

/**
 * The reason and author a stop writes on `row` with its 'stopped'. `cause` undefined: a stop recorded
 * by a Walnut from before causes, which could be a person's and is kept as theirs. Empty: the end the
 * row has stands (one already made on purpose, unless this one outranks it), and an archive ends
 * nothing in a session that had stopped.
 */
export function endStamp(row: SessionRecord, cause: EndCause | undefined, personReason: 'user_terminated' | 'user_stopped' = 'user_terminated'): EndStamp {
  if (!cause || isPersonsEnd(cause)) return { status_reason: personReason, status_changed_by: 'user', endCause: undefined }
  if (endedOnPurpose(row) && !(row.endCause && outranks(cause, row.endCause))) return {}
  if (cause.why === 'archived' && row.process_status === 'stopped') return {}
  return { status_reason: 'expected_teardown', status_changed_by: 'system', endCause: { by: cause.by, why: cause.why } }
}

/** endStamp for the stop `row` itself holds (stopRequest). One from before stops kept their asker reads as a person's. */
export function stopRequestStamp(row: SessionRecord): EndStamp {
  const asked = row.stopRequest
  return endStamp(row, asked?.by ? { by: asked.by, why: asked.why ?? 'unknown' } : undefined)
}

/** The words on a row that say its end was a person's (never with a person's word since: person-stop.ts holds that). */
type EndWords = { status_reason?: string; status_changed_by?: string; endCause?: EndCause }

/** The row's last status is a person's: the one reading of these words, for whoever must not undo it. */
export const endReadsAsPersons = (row: EndWords): boolean =>
  row.status_changed_by === 'user' || row.status_reason === 'user_stopped' || row.status_reason === 'user_terminated'

/**
 * Someone asked for this session to stop, a person or another task, and nothing started it since: no
 * reminder or clock of Walnut's own brings it back. A session Walnut ended for a reason of its own is
 * not one: a message or a reminder wakes it as it wakes any stopped session.
 */
export function stopWasAsked(row: EndWords): boolean {
  if (endReadsAsPersons(row)) return true
  return row.status_reason === 'expected_teardown' && (row.endCause?.why === 'asked' || row.endCause?.why === 'team_stopped')
}
