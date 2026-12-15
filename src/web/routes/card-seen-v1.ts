/**
 * His Acknowledge of one thread card (core/org/card-seen.ts: a card named by its thread and its chat
 * row; kept by core/org/card-seen-store.ts). A mark only says a card was seen: it never closes the
 * thread, never changes its state and never reads a box of it.
 *
 *   GET    /api/v1/tasks/:id/card-seen                       -> { task_id, marks: SeenMark[] }
 *   POST   /api/v1/tasks/:id/card-seen   { thread, row, how? } -> 201 { task_id, mark }
 *   DELETE /api/v1/tasks/:id/card-seen?thread=&row=          -> { task_id, mark }   (his Undo)
 *
 * `thread` may be an id merged into one of the node's threads: the mark is stored, and read, under
 * the thread it lives in now (card-seen-store.ts). `how` is absent or "acknowledged": his choice and
 * his reply are read from their own stores, never written here. The person and a session call them
 * alike (agent parity); each mark records its writer as `by`, and only his own greys his card.
 *
 * Refusals: 400 bad_request (a card not named whole, another `how`), 404 unknown_thread (no thread of
 * that id on this node, nor in one's `was`), 404 no_mark (an Undo of a card with no mark), 409
 * undo_gone (an Undo after SEEN_UNDO_MS by the server's clock: the mark stays; the thread Undo's own
 * code), the node's own (nodeTask: an unknown task, a task that keeps no Threads), and 503
 * primary_only on every replica for reads and writes alike (core/server-role.ts isFollower), as the
 * Threads routes answer (org-threads-v1.ts primaryOnly): the marks are kept beside the Threads.
 */
import { Router, type Request } from 'express'
import { log } from '../../logging/index.js'
import { followerName, isFollower } from '../../core/server-role.js'
import { readThreads } from '../../core/org/threads-store.js'
import { cardRefOf, type CardRef } from '../../core/org/card-seen.js'
import { cardSeenOf, markCardSeen, threadKnownOn, unmarkCardSeen } from '../../core/org/card-seen-store.js'
import { body, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'

export const cardSeenV1Router = Router()

function cardOf(v: unknown): CardRef {
  const card = cardRefOf(v)
  if (!card) throw new RouteError(400, 'bad_request', 'Name the card whole: thread (th-...) and row (the chat row\'s message id)')
  return card
}

function primaryOnly(): void {
  if (isFollower()) throw new RouteError(503, 'primary_only', `${followerName()} could not reach your Mac just now.`)
}

cardSeenV1Router.get('/tasks/:id/card-seen', route(async (req, res) => {
  primaryOnly()
  const task = await nodeTask(req)
  const { threads } = await readThreads(task.id)
  res.json({ task_id: task.id, marks: await cardSeenOf(task.id, threads) })
}))

cardSeenV1Router.post('/tasks/:id/card-seen', route(async (req, res) => {
  primaryOnly()
  const task = await nodeTask(req)
  const b = body(req)
  const card = cardOf(b)
  if (b.how !== undefined && b.how !== 'acknowledged') throw new RouteError(400, 'bad_request', 'how is "acknowledged" or left out: his choice and his reply are kept by their own stores')
  const { threads } = await readThreads(task.id)
  if (!threadKnownOn(threads, card.thread)) throw new RouteError(404, 'unknown_thread', `No thread ${card.thread} on this task`)
  const { by } = await callerOf(req)
  const mark = await markCardSeen(task.id, card, by, threads)
  log.task.info('card marked seen', { taskId: task.id, threadId: mark.thread, posted: card.thread, row: card.row, by })
  res.status(201).json({ task_id: task.id, mark })
}))

cardSeenV1Router.delete('/tasks/:id/card-seen', route(async (req: Request, res) => {
  primaryOnly()
  const task = await nodeTask(req)
  const card = cardOf(req.query)
  const { by } = await callerOf(req)
  const { threads } = await readThreads(task.id)
  const r = await unmarkCardSeen(task.id, card, threads)
  if ('refused' in r && r.refused === 'no_mark') throw new RouteError(404, 'no_mark', 'This card has no seen mark')
  if ('refused' in r) throw new RouteError(409, 'undo_gone', 'Too late to undo: this card\'s Acknowledge can no longer be taken back (its time ran out).')
  log.task.info('card seen mark taken off', { taskId: task.id, threadId: r.mark.thread, row: card.row, by })
  res.json({ task_id: task.id, mark: r.mark })
}))
