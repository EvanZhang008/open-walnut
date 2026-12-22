/**
 * A queue row parked from its first write, the way a failed delivery or an older Walnut left it.
 *
 * Never enqueue a row and park it in a second step where a session runner is live: in between, the
 * row is pending, and any drain (a turn end, the drain after a spawn, a reconnect's redelivery) may
 * hand it to the CLI. parkMessages then puts the delivered row back as parked, so the queue shows a
 * row the agent already read. 2026-12-22: tests/e2e/host-judge-folder-back-e2e.test.ts F2 found its
 * "older park" delivered once in about half its runs on a busy host; with a 1 s pause between the
 * two steps it failed every time the row was gone by the park. Guard:
 * tests/core/e2e-park-at-birth-guard.test.ts.
 */
import { enqueueMessage, type QueuedMessage } from '../../src/core/session-message-queue.js'
import type { ParkCause } from '../../src/core/session-queue-park.js'
import { mutateStore } from '../../src/core/session-queue-store.js'
import { folderWaitMark } from '../../src/core/sessions/folder-wait.js'

/**
 * Enqueue `text` already parked under `cause`, with the fields parkMessages would give it (its
 * code, what it waits for, the gone folder's mark). `unmarked`: as an older Walnut parked it on a
 * gone folder, the same words and code, no mark.
 */
export async function enqueueParked(
  sessionId: string,
  text: string,
  cause: ParkCause,
  opts: { sentBy?: 'person' | 'agent'; unmarked?: boolean } = {},
): Promise<QueuedMessage> {
  const reason = typeof cause === 'string' ? cause : cause.reason
  const waitsFor = typeof cause === 'string' ? undefined : cause.waitsFor
  const code = typeof cause === 'string' ? undefined : cause.code
  const row = await enqueueMessage(sessionId, text, {
    ...(opts.sentBy ? { sentBy: opts.sentBy } : {}),
    heldReason: reason,
    ...(waitsFor ? { waitsFor } : {}),
  })
  const mark = opts.unmarked ? undefined : folderWaitMark(reason)
  if (!code && !mark) return row
  // The row is parked on disk already: these fields only finish the park (queue-held-spans.ts parkRow).
  return mutateStore((s) => {
    const stored = s.queues[sessionId]?.find((m) => m.id === row.id)
    if (!stored) throw new Error(`enqueueParked: row ${row.id} left the queue of ${sessionId} before its park was finished`)
    if (code) stored.parkedCode = code
    if (mark) stored.folderWait = true
    return { ...stored }
  })
}
