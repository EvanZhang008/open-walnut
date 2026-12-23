/**
 * Wait until a session has finished what was sent to it, not only until its row reads idle.
 *
 * The bug this replaces (2026-12-11): e2e tests waited for the row's process_status to read idle
 * or stopped. A send to an idle session only queues the message; the row still reads `idle` from
 * the turn before until the delivery spawns or writes the CLI, so the wait returned at once and the
 * next step (a task_start, the next question) hit the session while its new turn was starting (409
 * session_exists). It failed only on a loaded host, where the gap between the enqueue and the status
 * flip is wide.
 *
 * Settled means all of:
 * - the row's process_status is one of `statuses` (default `idle` or `stopped`);
 * - an idle row is not a start still in flight: `status_reason` `awaiting_spawn` with no live pid
 *   is a reserved spawn whose CLI is not confirmed yet (providers/claude-code-session.ts treats such
 *   a row as unconfirmed, and processNext holds deliveries until it is);
 * - its message queue (core/session-message-queue.ts) holds no `pending` row (waiting for its
 *   delivery), no `processing` row (out to the CLI, waiting for its answer) and no row parked for
 *   the end of the running turn (relay-fates.ts AFTER_TURN_REASON: it goes by itself once the turn
 *   ends). Any other `parked` row is held on purpose (a dead letter, a cold hold, an agent wait) and
 *   is not delivered until something puts it back, so it is not work in flight; `queueEmpty` asks
 *   for no row at all, for a test whose every message must have been answered;
 * - `also`, when given, holds for the same row at the same moment.
 *
 * tests/core/e2e-session-settled-guard.test.ts keeps tests/e2e on this helper.
 */
import { expect, vi } from 'vitest'
import type { MessageStatus } from '../../src/core/session-message-queue.js'
import type { ProcessStatus, SessionRecord } from '../../src/core/types.js'

/** Process statuses a settled session may read by default. */
export const SETTLED_PROCESS_STATUSES: readonly ProcessStatus[] = ['idle', 'stopped']
/** Queue row statuses that are work the session still has to answer. */
export const UNFINISHED_QUEUE_STATUSES: readonly MessageStatus[] = ['pending', 'processing']

interface SettledRow {
  process_status: ProcessStatus
  status_reason?: string
  pid?: number
}

interface QueueRow { id: string; status: MessageStatus; parkedReason?: string }

/**
 * Why a session with this row and these queue rows is not settled yet, or null when it is.
 * `afterTurnReason` is relay-fates.ts AFTER_TURN_REASON (passed in: this file loads no Walnut module
 * at its top).
 */
export function unsettledReason(
  row: SettledRow | null | undefined,
  queue: readonly QueueRow[],
  opts: { statuses?: readonly ProcessStatus[]; afterTurnReason?: string; queueEmpty?: boolean } = {},
): string | null {
  const statuses = opts.statuses ?? SETTLED_PROCESS_STATUSES
  if (!row) return 'no session row yet'
  if (!statuses.includes(row.process_status)) return `process_status is ${row.process_status}, not ${statuses.join(' or ')}`
  if (row.process_status === 'idle' && row.status_reason === 'awaiting_spawn' && !(typeof row.pid === 'number' && row.pid > 1)) {
    return 'its start is still in flight (awaiting_spawn, no pid)'
  }
  const open = queue.filter((m) => opts.queueEmpty || UNFINISHED_QUEUE_STATUSES.includes(m.status)
    || (m.status === 'parked' && !!opts.afterTurnReason && m.parkedReason === opts.afterTurnReason))
  if (open.length > 0) return `its queue still holds ${open.map((m) => `${m.id} (${m.status}${m.parkedReason ? `: ${m.parkedReason}` : ''})`).join(', ')}`
  return null
}

export interface SessionSettledOptions {
  /** How long to wait, ms (default 20 s). */
  timeout?: number
  /** How often to look, ms (default vi.waitFor's). */
  interval?: number
  /** The process statuses that count (default idle or stopped); `['idle']` where the session must stay live. */
  statuses?: readonly ProcessStatus[]
  /** More the settled row must show at the same moment (a field its turn end writes). */
  also?: (row: SessionRecord) => boolean
  /** No queue row at all, parked ones included: every message the test sent was answered. */
  queueEmpty?: boolean
  /** What is awaited, for the failure message. */
  what?: string
}

/** Wait until session `sid` is settled (see the file header) and return its row; fails with the reason it is not. */
export async function untilSessionSettled(sid: string, opts: SessionSettledOptions = {}): Promise<SessionRecord> {
  // Imported here, not at the top: a test file mocks constants and sets its env before Walnut's
  // modules load, and this helper must load the same instances the test does.
  const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
  const { getQueue } = await import('../../src/core/session-message-queue.js')
  const { AFTER_TURN_REASON } = await import('../../src/core/relay-fates.js')
  return vi.waitFor(async () => {
    const row = await getSessionByClaudeId(sid)
    let why = unsettledReason(row, await getQueue(sid), { statuses: opts.statuses, afterTurnReason: AFTER_TURN_REASON, queueEmpty: opts.queueEmpty })
    if (!why && opts.also && !opts.also(row!)) why = 'its row does not show the rest yet'
    expect(why, `session ${sid} settled${opts.what ? ` (${opts.what})` : ''}`).toBeNull()
    return row!
  }, { timeout: opts.timeout ?? 20_000, ...(opts.interval !== undefined ? { interval: opts.interval } : {}) })
}

/**
 * Write a live status on a session whose CLI leaves after its answer (the mock CLI). The turn's end reads idle
 * while that CLI is still there; its exit then writes `stopped` over whatever a test wrote meanwhile
 * (2026-12-23, session-undelivered-e2e: the lead read stopped, and a stopped lead is told nothing). So the exit first.
 */
export async function liveOnceCliGone(sid: string, status: 'idle' | 'running'): Promise<void> {
  await untilSessionSettled(sid, { statuses: ['stopped'], what: 'its CLI gone' })
  const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
  await updateSessionRecord(sid, { process_status: status })
}
