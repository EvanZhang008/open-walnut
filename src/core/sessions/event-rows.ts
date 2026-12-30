/**
 * Queue rows for news that can happen again: a watch's news on a change or pull request, a
 * subtask's stop. The caller names the kind of news with a key; each event goes out under its
 * own id, `<key>-<uuid>`, and the key finds one still waiting in the queue.
 *
 * Why not the key itself as the id: a caller id tells the queue "this is the same send again".
 * A row with it still queued is that row, and one that already ran hands its CLI uuid to the new
 * row (enqueueMessage, settledLineUuid; batch-uuid.ts lineUuidFor derives it from the id too).
 * Claude Code skips a uuid it already saw, so news that recurred under one id was dropped
 * unread or parked as not acknowledged (2026-11-20: a change's "3 checks failed", told again
 * seven hours later for a new revision). Ratchet: tests/core/sessions/stable-row-ids.test.ts.
 */

import { createHash, randomUUID } from 'node:crypto'
import type { QueuedMessage } from '../session-queue-store.js'
// Constants from relay-fates.ts alone (engine-switch-io.ts re-exports MOVE_HELD_REASON): the wake
// senders import this module at load, and a heavier import here closed a cycle that hung a server start.
import { AFTER_TURN_REASON, heldForNextSession, PERSON_STOP_REASON } from '../relay-fates.js'

/** The id one event of `key` goes out under: never the id of an earlier event. */
export function eventRowId(key: string): string {
  return `${key}-${randomUUID()}`
}

/** A row of `key`'s news: one sent under eventRowId, or under the bare key by an older Walnut. */
export function isEventRowOf(id: string, key: string): boolean {
  return id === key || id.startsWith(`${key}-`)
}

/**
 * The newest row of `key`'s news that no line carried yet: pending, or held by Walnut itself until
 * it can go (a task move, the running turn, a cold session, a person's Stop). Its text may still be replaced, and
 * the same news told again is not queued beside it. A row already written into the CLI is not
 * one: news told after it (a new revision failing again in the same turn) is new news. Nor is a
 * row parked as failed: the user sees that one, and new news goes out on its own.
 */
export async function queuedEventRow(sessionId: string, key: string): Promise<QueuedMessage | undefined> {
  const { getQueue } = await import('../session-message-queue.js')
  return unsentEventRow(await getQueue(sessionId), key)
}

/** queuedEventRow over a queue already in hand (enqueueMessage reads it under the queue's lock). Pure. */
export function unsentEventRow(queue: readonly QueuedMessage[], key: string): QueuedMessage | undefined {
  const heldByWalnut = (m: QueuedMessage) => m.status === 'parked'
    && (heldForNextSession(m.parkedReason) || m.parkedReason === AFTER_TURN_REASON || m.parkedReason === PERSON_STOP_REASON || !!m.waitsFor)
  for (let i = queue.length - 1; i >= 0; i--) {
    const m = queue[i]
    if (!isEventRowOf(m.id, key) || m.lineUuid || m.lineTries || m.lineInDoubt) continue
    if (m.status === 'pending' || heldByWalnut(m)) return m
  }
  return undefined
}

/** The wakeKey an id from wakeRowId was made of, or null for any other id. Pure. */
export function wakeKeyOfRowId(id: string): string | null {
  const key = WAKE_ROW_ID.exec(id)?.[1] ?? null
  // A topic wake carries the posts since its last one, never the same words: its own claim
  // (topics/topic-turn-live.ts topicWakeQueued) keeps it to one, and a newer one is not folded away.
  return key && !key.startsWith('qm-topic-') ? key : null
}
// eventRowId's uuid, or the router's 32-hex hash of its items and a nonce (router/wake.ts routerWakeMessageId).
const WAKE_ROW_ID = /^(qm-[a-z][a-z-]*-[0-9a-f]{12})-(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/

/**
 * `stored` with its envelope that `fresh` opens with (the same open tag) swapped for `fresh`, or
 * null when the stored row holds no such envelope whole. An envelope's body is escaped, so the
 * first close tag after its open tag is its own. Pure.
 */
export function withFreshEnvelope(stored: string, fresh: string): string | null {
  const head = fresh.slice(0, fresh.indexOf('>') + 1)
  const close = '</walnut-message>'
  const start = head ? stored.indexOf(head) : -1
  if (start === -1) return null
  const end = stored.indexOf(close, start)
  if (end === -1) return null
  return stored.slice(0, start) + fresh + stored.slice(end + close.length)
}

/**
 * The key of an automated wake (a timer, a sweep or a boot scan, nobody behind it): its kind and the
 * subject it wakes about, hashed short so `eventRowId` of it stays a queue id the routes accept
 * (`qm-` and at most 64 characters after it). The same subject is the same key.
 */
export function wakeKey(kind: string, ...subject: Array<string | number | undefined>): string {
  const h = createHash('sha256').update(subject.map((p) => p ?? '').join('\n')).digest('hex').slice(0, 12)
  return `qm-${kind}-${h}`
}

/**
 * The id an automated wake of `key` goes out under: the row of `key` still waiting in the queue,
 * so the send collapses onto it (enqueueMessage's dedupe by id, which still tells the runner to
 * deliver it), else a new event row. The queue collapses again under its lock (enqueueMessage, by
 * wakeKeyOfRowId), so a row this look missed (a send racing it, a host's own queue holding the leader's
 * row) still gets no copy beside it. 2026-12-14: one wake stacked 6 copies on a sleeping host,
 * each timer round queueing another beside the one not yet taken. Never the bare key: a wake told
 * again after its row ran must not take that line's CLI uuid (the CLI would skip it). Never throws.
 */
export async function wakeRowId(sessionId: string, key: string): Promise<string> {
  // A queue that cannot be read now: a new row, as before this existed (the send reads it again).
  const queued = await queuedEventRow(sessionId, key).catch(() => undefined)
  return queued?.id ?? eventRowId(key)
}
