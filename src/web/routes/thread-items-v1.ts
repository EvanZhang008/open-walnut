/**
 * The fields of one thread's messages a door sets by id (experiment threads_requests; stage 1 of his
 * thread design, core/org/thread-message-numbers.ts): a reply's TL;DR, reply-to or snooze, a message
 * of his reply-to, the thread's artifacts. Written by the requests layer in the thread's one write
 * (threads-store.ts mutateThreads, `items`), under the node's lock; nothing else of the card moves.
 *
 *   POST /api/v1/org/thread-items { node, thread, check?, artifacts?, replies?, messages? } -> { thread }
 *     artifacts: [{ kind: 'link'|'file'|'cr', ref, title? }] (at most THREAD_ARTIFACTS_MAX), null takes them off
 *     replies:   [{ id: 'rp-...', tldr?, reply_to?: { thread, id }, snooze?: '<ISO time or 10m, 4h, 3d>' }], null takes one off
 *     messages:  [{ id: 'tm-...', reply_to?: { thread, id } | null }]
 *     check: true checks it all and writes nothing (thread_update asks it before its own write).
 *
 * The fields are set where the thread lives now (thread-id-place.ts livesOn: a thread moved to another
 * node, or merged into another, is written there, 2026-12-21). 409 requests_off while threads_requests
 * is off (nothing is written); 409 thread_changed when it moved or merged under the write (naming
 * where); 404 when the thread or a
 * named message is not on that node. The check runs under the node's lock, inside the write
 * (thread-message-fields.ts itemsRefusal), and the answer is 200 only when the stored thread holds
 * what was set (stampsHeld).
 */
import { Router, type Request } from 'express'
import { log } from '../../logging/index.js'
import { isFollower } from '../../core/server-role.js'
import { THREAD_ID_RE, THREAD_MESSAGE_ID_RE, ThreadError, parseSnoozeUntil, threadIdNow, type OrgThread } from '../../core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../core/org/threads-store.js'
import { livesOn } from '../../core/org/thread-id-place.js'
import { threadsRequestsNow, threadsRequestsOn } from '../../core/org/thread-requests-switch.js'
import { ITEM_TLDR_MAX, REPLY_ID_RE, THREAD_ARTIFACTS_MAX, artifactsOf, itemsRefusal, stampsHeld, validItemRef, validTldr, type ItemRef, type ItemStamps } from '../../core/org/thread-message-fields.js'
import { inItsTree } from '../../core/org/thread-layers-served.js'
import { body, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'

export const threadItemsV1Router = Router()

/** At most this many messages one call names. */
const ITEMS_MAX = 50

const refOf = (v: unknown, field: string): ItemRef | null | undefined => {
  if (v === undefined || v === null) return v
  if (!validItemRef(v)) throw new RouteError(400, 'bad_request', `${field} must be { "thread": "th-...", "id": "tm-..." or "rp-..." }, or null to take it off.`)
  return { thread: v.thread, id: v.id }
}

function listOf(v: unknown, field: string): unknown[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v) || !v.length || v.length > ITEMS_MAX) throw new RouteError(400, 'bad_request', `${field} must be 1 to ${ITEMS_MAX} items.`)
  return v
}

/** The call's fields as the requests layer takes them; a malformed one is refused, naming it (`field`: what the caller called its replies). */
function stampsOf(b: Record<string, unknown>, thread: string, by: ItemStamps['by'], at: string, field = 'replies'): ItemStamps {
  const out: ItemStamps = { thread, by }
  if (b.artifacts !== undefined) {
    const list = b.artifacts === null ? null : artifactsOf(b.artifacts)
    if (b.artifacts !== null && (!list || !Array.isArray(b.artifacts) || b.artifacts.length > THREAD_ARTIFACTS_MAX || list.length !== b.artifacts.length)) {
      throw new RouteError(400, 'bad_request', `artifacts must be at most ${THREAD_ARTIFACTS_MAX} items, each { "kind": "link" | "file" | "cr", "ref": "<the URL, path or review>", "title"?: "<a few words>" }, or null.`)
    }
    out.artifacts = list
  }
  const replies = listOf(b.replies, field)
  if (replies) out.replies = replies.map((r, i) => {
    const x = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    if (typeof x.id !== 'string' || !REPLY_ID_RE.test(x.id)) throw new RouteError(400, 'bad_request', `${field}[${i}].id must be a reply id (rp-...): thread_get shows each reply's id.`)
    if (x.tldr !== undefined && x.tldr !== null && !validTldr(x.tldr)) throw new RouteError(400, 'bad_request', `${field}[${i}].tldr must be one line (no line break) of at most ${ITEM_TLDR_MAX} characters, or null to take it off.`)
    if (x.snooze !== undefined && x.snooze !== null && typeof x.snooze !== 'string') throw new RouteError(400, 'bad_request', `${field}[${i}].snooze must be an ISO time or a duration ("10m", "4h"), or null.`)
    if (x.words !== undefined && typeof x.words !== 'string') throw new RouteError(400, 'bad_request', `${field}[${i}].words must be the message's words as the card drew them.`)
    const replyTo = refOf(x.reply_to, `${field}[${i}].reply_to`)
    return {
      id: x.id,
      ...(x.words !== undefined ? { words: x.words } : {}),
      ...(x.tldr !== undefined ? { tldr: x.tldr as string | null } : {}),
      ...(replyTo !== undefined ? { replyTo } : {}),
      ...(x.snooze !== undefined ? { snooze: x.snooze === null ? null : { until: parseSnoozeUntil(x.snooze as string, at) } } : {}),
    }
  })
  const messages = listOf(b.messages, 'messages')
  if (messages) out.messages = messages.map((m, i) => {
    const x = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>
    if (typeof x.id !== 'string' || !THREAD_MESSAGE_ID_RE.test(x.id)) throw new RouteError(400, 'bad_request', `messages[${i}].id must be a message id (tm-...).`)
    const replyTo = refOf(x.reply_to, `messages[${i}].reply_to`)
    return { id: x.id, ...(replyTo !== undefined ? { replyTo } : {}) }
  })
  if (out.artifacts === undefined && !out.replies && !out.messages) throw new RouteError(400, 'bad_request', 'Name at least one of artifacts, replies, messages.')
  onceEach(field, out.replies)
  onceEach('messages', out.messages)
  return out
}

/** One entry per message: a second would be stored over the first, and the answer could not say which held. */
function onceEach(key: string, list: ReadonlyArray<{ id: string }> | undefined): void {
  const seen = new Set<string>()
  for (const x of list ?? []) {
    if (seen.has(x.id)) throw new RouteError(400, 'bad_request', `${key} names ${x.id} twice: name each message once, with every field for it in that one entry.`)
    seen.add(x.id)
  }
}

/**
 * The thread PATCH's `snooze_replies` (threads_conversation_status: his Snooze of the node's messages,
 * thread-status5.ts reads each as Wait until then) as this door's stamps of thread `thread`: 1 to
 * ITEMS_MAX items, each `{ id: 'rp-...', for }`, `for` a duration ("10m", "4h", "3d") or an ISO time, or
 * null to take the snooze off, and `words`, the message as his card drew it (other words now: 409
 * thread_changed, nothing written): read as `replies[].snooze` is (stampsOf), so both doors refuse alike.
 */
export function snoozeStampsOf(v: unknown, thread: string, by: ItemStamps['by'], at: string): ItemStamps & { replies: NonNullable<ItemStamps['replies']> } {
  const replies = listOf(v, 'snooze_replies')!.map((r, i) => {
    const x = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    if (!('for' in x)) throw new RouteError(400, 'bad_request', `snooze_replies[${i}].for is required: a duration ("10m", "4h") or an ISO time, or null to take the snooze off.`)
    return { id: x.id, snooze: x.for, ...(x.words !== undefined ? { words: x.words } : {}) }
  })
  return stampsOf({ replies }, thread, by, at, 'snooze_replies') as ItemStamps & { replies: NonNullable<ItemStamps['replies']> }
}

/** Refuse `stamps` on `threads` (a node's file, read now or under its lock) as both doors refuse them: 409 naming where the thread went, 404 for a message it does not hold. */
export function refuseItems(threads: readonly OrgThread[], stamps: ItemStamps): void {
  const r = itemsRefusal(threads, stamps)
  if (r) throw new ThreadError(r.code, r.status, r.message)
}

/** The node a call names, as the threads routes resolve one (a task that keeps Threads, else their refusal). */
async function nodeOf(req: Request, raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim()) throw new RouteError(400, 'bad_request', 'node (the id of the task that keeps the threads) is required')
  req.params.id = raw.trim()
  return nodeTask(req)
}

/** The switch both readings agree on (the config now, and the one the write funnel goes by: threads-store.ts mutateThreads), else refused. */
export async function itemsWritable(): Promise<void> {
  if (!(await threadsRequestsOn()) || !threadsRequestsNow()) throw new RouteError(409, 'requests_off', 'Message fields (a reply\'s TL;DR, reply-to or snooze, a thread\'s artifacts) are kept only with numbered requests on (experiment threads_requests); nothing was written.')
}

/**
 * Write `stamps` on node `taskId`'s thread, checked again under the node's lock on the file the write
 * holds (a move, a merge or a reply gone since refuses it, nothing written), and answered only when the
 * stored thread holds what was set. The one write of both doors that set a message's fields by id:
 * this route and the thread PATCH's `snooze_replies` (org-threads-v1.ts).
 */
export async function writeItemStamps(taskId: string, stamps: ItemStamps): Promise<OrgThread> {
  const refuse = (threads: readonly OrgThread[]) => refuseItems(threads, stamps)
  const thread = await writeThreadsFor(taskId, (cur) => {
    refuse(cur.threads)
    return { file: cur, out: cur.threads.find((x) => x.id === stamps.thread) as OrgThread, changed: { kind: 'updated', threadId: stamps.thread } }
  }, { items: stamps })
  heldOrRefused(thread, stamps)
  return thread
}

/** The answer is 200 only when the stored thread holds what was set (stampsHeld): else 409, naming the thread. */
export function heldOrRefused(thread: OrgThread | undefined, stamps: ItemStamps): void {
  if (!stampsHeld(thread, stamps)) throw new RouteError(409, 'not_stored', `The fields named for thread ${stamps.thread} were not stored (the thread changed under the write): read it again with thread_get and send them once more.`)
}

threadItemsV1Router.post('/org/thread-items', route(async (req, res) => {
  if (isFollower()) throw new RouteError(501, 'needs_leader', 'Threads are kept on the primary; this server holds no copy.')
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await itemsWritable()
  if (typeof b.thread !== 'string' || !THREAD_ID_RE.test(b.thread)) throw new RouteError(400, 'bad_request', 'thread must be a thread id (th-...)')
  // Where the thread lives now: a thread moved to another node, or merged into another, is set there.
  const node = await livesOn(task.id, b.thread)
  const id = threadIdNow(await readThreads(node), b.thread)
  const { by } = await callerOf(req)
  const stamps = stampsOf(b, id, by, new Date().toISOString())
  if (b.check === true) { refuseItems((await readThreads(node)).threads, stamps); res.json({ ok: true }); return }
  const thread = await writeItemStamps(node, stamps)
  log.task.info('org thread items set', { taskId: node, threadId: id, by, artifacts: stamps.artifacts === undefined ? undefined : stamps.artifacts?.length ?? 0, replies: stamps.replies?.length ?? 0, messages: stamps.messages?.length ?? 0 })
  res.json({ thread: await inItsTree(node, thread) })
}))
