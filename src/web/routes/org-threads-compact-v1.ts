/**
 * Compact (experiment threads_compact, core/org/thread-compact.ts): several replies of a node he has
 * not read, on one thread, combined into one.
 *
 *   POST /api/v1/org/threads-compact/run   { node, thread, keep, text? } -> { compacted: [{ thread, title, parts, model, at }], skipped: [{ thread, why }], apart? }
 *   POST /api/v1/org/threads-compact/run   { node, thread?, run? }       -> { compacted: [], skipped, asked?: AskSent }
 *   POST /api/v1/org/threads-compact/undo  { node, thread, at? }  -> { undone: boolean }
 *
 * With `keep` the caller says how the thread's unread replies show (the op thread_compact, whose caller
 * is the agent that keeps the thread; any caller may send it):
 *   `latest` combines with the newest reply's own words; `combined` with `text`, the caller's own words,
 *   as written; `apart` keeps each
 *   unread reply a box of its own (thread-compact-run.ts keepApart) and answers `apart: true|false`; a
 *   combined reply he asked for himself stays (skipped `his`). Each `compacted` row carries the `at` of
 *   the record it wrote, which an undo of exactly that compact names.
 *
 * Without `keep` it is a press of Compact: nothing is combined here. The agent that keeps the thread (left
 * out: each agent of the node's Threads with replies to combine) is asked once to do it
 * (core/org/organize/ask.ts: `asked` says who was, who could not be reached and what was asked within the
 * hour already), and until it answers the replies stay as they are. `run` is the press's own id; the same
 * id again asks nobody twice. A thread with nothing to combine is `skipped` with why. No model reads or
 * writes a reply here (one did until 2026-12-28).
 *
 * `node`: the task that keeps the threads (Main, a lead, a task with Threads on). The user and a session
 * call them alike; the record says who asked (`by`). A thread of a task below that the node lists (a
 * task's thread above it, threads_pop_up) is combined on the one record where it lives, as his reply and
 * Acknowledge on that card are (org-threads-v1.ts elsewhereThread): the page names the node whose list he
 * reads, so a task below that keeps no Threads of its own is never refused for it. One difference, and it
 * is not a refusal: a compact he undid stays undone for every caller but him asking for that one thread.
 * Nothing is marked read by either. `at` (optional): the `at` of the record the caller saw drawn; when
 * the thread's record is another one by now, the undo answers 409 `stale` and changes nothing. With the
 * experiment off both answer 409 `compact_off` naming the switches to turn on. Both answer 501 on a
 * replica (it holds no threads). Every handler runs under its caller's deadline (`route`).
 */
import { randomUUID } from 'node:crypto'
import { Router, type Request } from 'express'
import { log } from '../../logging/index.js'
import { isFollower } from '../../core/server-role.js'
import { THREAD_ID_RE, threadIdNow } from '../../core/org/threads-model.js'
import { readThreads } from '../../core/org/threads-store.js'
import { compactAskStay, compactOffWhy, compactThread, forgetUndo, keepApart, undoCompact } from '../../core/org/thread-compact-run.js'
import { COMPACT_TEXT_MAX } from '../../core/org/thread-compact.js'
import { body, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'
import { elsewhereThread, viewerIdsOf } from '../../core/org/thread-popup.js'
import { namedPlace } from '../../core/org/thread-id-place.js'
import { askAgents, AskError, runIdOf } from '../../core/org/organize/ask.js'
import { livesOnNode, refuseKept } from './thread-kept-gate.js'

const KEEPS = ['latest', 'combined', 'apart'] as const

export const orgThreadsCompactV1Router = Router()

/** The node the body names, as the threads routes resolve one (a task that keeps Threads, else their refusal). */
async function nodeOf(req: Request, b: Record<string, unknown>) {
  if (typeof b.node !== 'string' || !b.node.trim()) throw new RouteError(400, 'bad_request', 'node (the id of the task that keeps the threads) is required')
  // The threads routes read the node from the path: the same resolver, the same refusals.
  req.params.id = b.node.trim()
  return nodeTask(req)
}

/**
 * The thread the body names and the node whose record it is: a thread of a task below that this node
 * lists lives on that task (elsewhereThread, the same reading as a reply on its card), only one of a
 * task below it, never another node's thread found elsewhere; else this
 * node's. Either is named as it is there now (a merged id names the thread it went into). 404 when
 * neither has it. `owner` names whose record it is (thread-id-place.ts namedPlace, the same reading as
 * the `:thread` routes); none named, as before. Guard: tests/e2e/thread-id-below-routes-guard.test.ts.
 */
async function threadOf(taskId: string, raw: unknown, owner?: unknown): Promise<{ node: string; id: string }> {
  if (typeof raw !== 'string' || !THREAD_ID_RE.test(raw)) throw new RouteError(400, 'bad_request', 'thread must be a thread id (th-...)')
  const named = await namedPlace(taskId, raw, owner)
  const there = named !== undefined ? named : await elsewhereThread(taskId, raw)
  if (there && (await viewerIdsOf(there.node)).includes(taskId)) {
    const held = await readThreads(there.node)
    return { node: there.node, id: threadIdNow(held, there.thread.id) }
  }
  const file = await readThreads(taskId)
  const id = threadIdNow(file, raw)
  if (!file.threads.some((t) => t.id === id)) throw new RouteError(404, 'no_thread', `No thread ${raw} on this node.`)
  return { node: taskId, id }
}

async function ready(): Promise<void> {
  if (isFollower()) throw new RouteError(501, 'needs_leader', 'Threads are kept on the primary; this server holds no copy.')
  const off = await compactOffWhy()
  if (off) throw new RouteError(409, 'compact_off', off)
}

orgThreadsCompactV1Router.post('/org/threads-compact/run', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b)
  await ready()
  const only = b.thread === undefined ? undefined : await threadOf(task.id, b.thread, b.owner)
  // A Compact is no plain message: a task the thread is kept from makes or asks none (core/org/thread-kept-write.ts).
  if (only) await refuseKept(req, task.id, await livesOnNode(only.node, only.id), only.id, 'take')
  const keep = b.keep === undefined ? undefined : KEEPS.find((k) => k === b.keep)
  if (b.keep !== undefined && !keep) throw new RouteError(400, 'bad_request', 'keep must be "latest", "combined" or "apart"')
  if (keep && !only) throw new RouteError(400, 'bad_request', 'keep needs thread (the th-... it is for)')
  // `text` is read only with keep "combined".
  if (keep === 'combined' && (typeof b.text !== 'string' || !b.text.trim() || b.text.length > COMPACT_TEXT_MAX)) throw new RouteError(400, 'bad_request', `keep "combined" needs text: your one reply that stands for them, at most ${COMPACT_TEXT_MAX} characters`)
  const { by } = await callerOf(req)
  if (keep === 'apart') {
    // On the record where the thread lives, as a Compact of it is.
    const apart = await keepApart(only!.node, only!.id, by)
    log.task.info('org threads compact: kept apart', { taskId: task.id, ...(only!.node !== task.id ? { owner: only!.node } : {}), by, threadId: only!.id, apart })
    res.json({ compacted: [], skipped: apart === 'his' ? [{ thread: only!.id, why: 'his' }] : [], apart: apart === 'apart' })
    return
  }
  if (!keep) {
    res.json(await askToCompact(task.id, only, by, runIdOf(b.run)))
    return
  }
  // Only his own word on one thread goes over a compact he undid.
  const out = await compactThread(only!.node, only!.id, { by, own: by === 'human', text: keep === 'combined' ? b.text as string : null })
  log.task.info('org threads compact: written', { taskId: task.id, ...(only!.node !== task.id ? { owner: only!.node } : {}), by, threadId: only!.id, keep, compacted: out.compacted.length, skipped: out.skipped.length })
  res.json(out)
}))

/** A press of Compact: the agent that keeps the thread (or every agent of the node) is asked to combine; nothing is written here but an Undo of his taken off the thread he now asks for. */
async function askToCompact(taskId: string, only: { node: string; id: string } | undefined, by: string, run: string | null) {
  const own = by === 'human'
  if (only) {
    const why = await compactAskStay(only.node, only.id, own)
    if (why) return { compacted: [], skipped: [{ thread: only.id, why }] }
  }
  const id = run ?? `compact-${randomUUID()}`
  try {
    const asked = await askAgents(only?.node ?? taskId, 'compact', id, { by, ...(only ? { card: { task: only.node, thread: only.id, own } } : {}) })
    // His Undo is forgotten only once its agent was asked: a request that failed leaves the replies as he put them.
    if (only && own && asked.sent.length) await forgetUndo(only.node, only.id)
    return { compacted: [], skipped: [], asked }
  } catch (err) {
    if (err instanceof AskError) throw new RouteError(err.status, err.code, err.message)
    throw err
  }
}

orgThreadsCompactV1Router.post('/org/threads-compact/undo', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b)
  await ready()
  const { node, id } = await threadOf(task.id, b.thread, b.owner)
  await refuseKept(req, task.id, await livesOnNode(node, id), id, 'take')
  if (b.at !== undefined && (typeof b.at !== 'string' || !Number.isFinite(Date.parse(b.at)))) throw new RouteError(400, 'bad_request', 'at must be the time of the combined reply to undo (its `at`), or left out')
  const { by } = await callerOf(req)
  const did = await undoCompact(node, id, by, typeof b.at === 'string' ? b.at : undefined)
  if (did === 'stale') throw new RouteError(409, 'stale', 'This combined reply was replaced by a newer one. Nothing was undone.')
  res.json({ undone: did === 'undone' })
}))
