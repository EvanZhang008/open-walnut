/**
 * His Acknowledge of one thread card (core/org/card-seen.ts: a card named by its thread and its chat
 * row; kept by core/org/card-seen-store.ts). A mark only says a card was seen: it never closes the
 * thread, never changes its state and never reads a box of it.
 *
 *   GET    /api/v1/tasks/:id/card-seen                       -> { task_id, marks: SeenMark[], since }
 *   POST   /api/v1/tasks/:id/card-seen   { thread, row, how?, reply? } -> 201 { task_id, mark }
 *   DELETE /api/v1/tasks/:id/card-seen?thread=&row=          -> { task_id, mark }   (his Undo)
 *
 * `thread` is the id the card named, which may since be merged into one of the node's threads: the mark
 * is stored and read under that id (card-seen-store.ts). `since`: when the store began (a card with no
 * box to read drawn before it counts as seen "Earlier"). `how` is absent or "acknowledged": his choice and
 * his reply are read from their own stores, never written here. The person and a session call them
 * alike (agent parity); each mark records its writer as `by`, a card keeps one per writer, an Undo
 * takes off only the caller's own, and only his own greys his card.
 *
 * Refusals: 400 bad_request (a card not named whole, another `how`), 404 unknown_thread (no thread of
 * that id on this node, nor in one's `was`), 404 no_mark (an Undo of a card with no mark), 409
 * undo_gone (an Undo after SEEN_UNDO_MS by the server's clock: the mark stays; the thread Undo's own
 * code), 409 newer_store (the store was written by a newer release: left untouched), the node's own (nodeTask: an unknown task, a task that keeps no Threads), and 503
 * primary_only on every replica for reads and writes alike (core/server-role.ts isFollower), as the
 * Threads routes answer (org-threads-v1.ts primaryOnly): the marks are kept beside the Threads.
 */
import { Router, type Request } from 'express'
import { log } from '../../logging/index.js'
import { followerName, isFollower } from '../../core/server-role.js'
import { readThreads } from '../../core/org/threads-store.js'
import { cardRefOf, type CardRef } from '../../core/org/card-seen.js'
import { CardSeenNewer, cardSeenRead, markCardSeen, unmarkCardSeen } from '../../core/org/card-seen-store.js'
import { body, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'

export const cardSeenV1Router = Router()

function cardOf(v: unknown): CardRef {
  const card = cardRefOf(v)
  if (!card) throw new RouteError(400, 'bad_request', 'Name the card whole: thread (th-...) and row (the chat row\'s message id)')
  return card
}

/** A store a newer release wrote is refused clearly and left as it is. */
async function storeWrite<T>(write: () => Promise<T>): Promise<T> {
  try { return await write() } catch (err) {
    if (err instanceof CardSeenNewer) throw new RouteError(409, 'newer_store', err.message)
    throw err
  }
}

function primaryOnly(): void {
  if (isFollower()) throw new RouteError(503, 'primary_only', `${followerName()} could not reach your Mac just now.`)
}

cardSeenV1Router.get('/tasks/:id/card-seen', route(async (req, res) => {
  primaryOnly()
  const task = await nodeTask(req)
  const { threads } = await readThreads(task.id)
  const { marks, since } = await cardSeenRead(task.id, threads)
  res.json({ task_id: task.id, marks, since })
}))

cardSeenV1Router.post('/tasks/:id/card-seen', route(async (req, res) => {
  primaryOnly()
  const task = await nodeTask(req)
  const b = body(req)
  const card = cardOf(b)
  if (b.how !== undefined && b.how !== 'acknowledged') throw new RouteError(400, 'bad_request', 'how is "acknowledged" or left out: his choice and his reply are kept by their own stores')
  const { by } = await callerOf(req)
  // The threads are read inside the store's lock (card-seen-store.ts), so a thread made meanwhile is known.
  const r = await storeWrite(() => markCardSeen(task.id, card, by, async () => (await readThreads(task.id)).threads, undefined, b.reply === true))
  if ('refused' in r) throw new RouteError(404, 'unknown_thread', `No thread ${card.thread} on this task`)
  const { mark } = r
  log.task.info('card marked seen', { taskId: task.id, threadId: mark.thread, row: card.row, by })
  res.status(201).json({ task_id: task.id, mark })
}))

cardSeenV1Router.delete('/tasks/:id/card-seen', route(async (req: Request, res) => {
  primaryOnly()
  const task = await nodeTask(req)
  const card = cardOf(req.query)
  const { by } = await callerOf(req)
  const r = await storeWrite(() => unmarkCardSeen(task.id, card, by, async () => (await readThreads(task.id)).threads))
  if ('refused' in r && r.refused === 'no_mark') throw new RouteError(404, 'no_mark', 'This card has no seen mark of yours')
  if ('refused' in r) throw new RouteError(409, 'undo_gone', 'Too late to undo: this card\'s Acknowledge can no longer be taken back (its time ran out).')
  log.task.info('card seen mark taken off', { taskId: task.id, threadId: r.mark.thread, row: card.row, by })
  res.json({ task_id: task.id, mark: r.mark })
}))
