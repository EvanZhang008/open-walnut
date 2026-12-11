/**
 * Wait until a session has finished what was sent to it, not only until its row reads idle.
 *
 * The bug this replaces (2026-12-11): e2e tests waited with
 * `vi.waitFor(() => expect(row.process_status).toMatch(/idle|stopped/))`. A send to an idle session
 * only queues the message; the row still reads `idle` from the turn before until the delivery
 * spawns or writes the CLI, so the wait returned at once and the next step (a task_start, the next
 * question) hit the session while its new turn was starting (409 session_exists). It failed only on
 * a loaded host, where the gap between the enqueue and the status flip is wide.
 *
 * Settled means all of:
 * - the row's process_status is `idle` or `stopped`;
 * - an idle row is not a start still in flight: `status_reason` `awaiting_spawn` with no live pid
 *   is a reserved spawn whose CLI is not confirmed yet (providers/claude-code-session.ts treats such
 *   a row as unconfirmed, and processNext holds deliveries until it is);
 * - its message queue (core/session-message-queue.ts) holds no `pending` row (waiting for its
 *   delivery) and no `processing` row (out to the CLI, waiting for its answer). A `parked` row is
 *   held on purpose (a dead letter, a cold hold, an agent wait) and is not delivered until something
 *   puts it back, so it is not work in flight.
 *
 * tests/core/e2e-session-settled-guard.test.ts keeps tests/e2e on this helper.
 */
import { expect, vi } from 'vitest'
import type { MessageStatus } from '../../src/core/session-message-queue.js'
import type { ProcessStatus } from '../../src/core/types.js'

/** Process statuses a settled session may read. */
export const SETTLED_PROCESS_STATUSES: readonly ProcessStatus[] = ['idle', 'stopped']
/** Queue row statuses that are work the session still has to answer. */
export const UNFINISHED_QUEUE_STATUSES: readonly MessageStatus[] = ['pending', 'processing']

interface SettledRow {
  process_status: ProcessStatus
  status_reason?: string
  pid?: number
}

/** Why a session with this row and these queue rows is not settled yet, or null when it is. */
export function unsettledReason(row: SettledRow | null | undefined, queue: ReadonlyArray<{ id: string; status: MessageStatus }>): string | null {
  if (!row) return 'no session row yet'
  if (!SETTLED_PROCESS_STATUSES.includes(row.process_status)) return `process_status is ${row.process_status}`
  if (row.process_status === 'idle' && row.status_reason === 'awaiting_spawn' && !(typeof row.pid === 'number' && row.pid > 1)) {
    return 'its start is still in flight (awaiting_spawn, no pid)'
  }
  const open = queue.filter((m) => UNFINISHED_QUEUE_STATUSES.includes(m.status))
  if (open.length > 0) return `its queue still holds ${open.map((m) => `${m.id} (${m.status})`).join(', ')}`
  return null
}

export interface SessionSettledOptions {
  /** How long to wait, ms (default 20 s, the e2e files' own wait). */
  timeout?: number
  /** How often to look, ms (default vi.waitFor's). */
  interval?: number
}

/** Wait until session `sid` is settled (see the file header); fails with the reason it is not. */
export async function untilSessionSettled(sid: string, opts: SessionSettledOptions = {}): Promise<void> {
  // Imported here, not at the top: a test file mocks constants and sets its env before Walnut's
  // modules load, and this helper must load the same instances the test does.
  const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
  const { getQueue } = await import('../../src/core/session-message-queue.js')
  await vi.waitFor(async () => {
    const why = unsettledReason(await getSessionByClaudeId(sid), await getQueue(sid))
    expect(why, `session ${sid} settled`).toBeNull()
  }, { timeout: opts.timeout ?? 20_000, ...(opts.interval !== undefined ? { interval: opts.interval } : {}) })
}
