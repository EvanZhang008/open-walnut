/**
 * Compact (experiment threads_compact, core/org/thread-compact.ts): several replies of a node he has
 * not read, on one thread, combined into one. When he asks, from two replies.
 *
 *   POST /api/v1/org/threads-compact/run   { node, thread?, keep?, text? } -> { compacted: [{ thread, title, parts, model, at }], skipped: [{ thread, why }], apart? }
 *   POST /api/v1/org/threads-compact/undo  { node, thread, at? }  -> { undone: boolean }
 *
 * `node`: the task that keeps the threads (Main, a lead, a task with Threads on). `thread`: only that
 * one; left out, every thread of the node that has something to combine. The user and a session call
 * them alike; the record says who asked (`by`). A thread of a task below that the node lists (a
 * task's thread above it, threads_pop_up; one it handed on, threads_one_id) is combined on the one
 * record where it lives, as his reply and Acknowledge on that card are (org-threads-v1.ts
 * elsewhereThread): the page names the node whose list he reads, so a task below that keeps no
 * Threads of its own (a handed thread's holder) is never refused for it. One difference, and it is not a refusal: a compact he
 * undid stays undone for every caller but him asking for that one thread (`{ node, thread }` from a
 * person); a session, and any run of the whole node, combines only the replies outside the ones he
 * undid and skips a thread that has no others with `undone`. Each `compacted` row carries the `at`
 * of the record it wrote, which an undo of exactly that compact names. Nothing is marked read by either. `at` (optional): the
 * `at` of the record the caller saw drawn; when the thread's record is another one by now (Walnut
 * combined more replies since), the undo answers 409 `stale` and changes nothing. With the experiment
 * off both answer 409 `compact_off` naming the switches to turn on. Both answer 501 on a replica (it holds no
 * threads). Every handler runs under its caller's deadline (`route`): the model reads carry a cap, and
 * a run that is out of time answers with the threads it did not reach as `later`.
 *
 * `keep` (with `thread`; the node's answer to the note of thread-unseen-ask.ts, any caller may send it):
 * `latest` combines with the newest reply's own words, no model read; `combined` with `text`, the
 * caller's own words, checked against the replies: words that leave out a fact of the newest reply,
 * name one no reply gave or run too long are refused as `skipped: [{ thread, why: 'words', miss }]`
 * (miss: thread-compact-facts.ts CompactMiss, with the facts) and nothing is written; `combined` without `text` is the plain run;
 * `apart` keeps each unread reply a box of its own (thread-compact-run.ts keepApart) and answers
 * `{ compacted: [], skipped: [], apart: true|false }`; a combined reply he asked for himself stays
 * (skipped `his`). A node's `latest` or `combined` goes over a combined reply Walnut made by itself.
 */
import { Router, type Request } from 'express'
import { log } from '../../logging/index.js'
import { isFollower } from '../../core/server-role.js'
import { THREAD_ID_RE, threadIdNow } from '../../core/org/threads-model.js'
import { readThreads } from '../../core/org/threads-store.js'
import { COMPACT_ASKED_MIN } from '../../core/org/thread-compact.js'
import { compactNode, compactOffWhy, keepApart, undoCompact } from '../../core/org/thread-compact-run.js'
import { COMPACT_TEXT_MAX } from '../../core/org/thread-compact-facts.js'

const KEEPS = ['latest', 'combined', 'apart'] as const
import { body, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'
import { elsewhereThread, viewerIdsOf } from '../../core/org/thread-popup.js'
import { namedPlace } from '../../core/org/thread-id-place.js'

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
 * lists lives on that task (elsewhereThread, the same reading as a reply on its card), only one this
 * node handed on or one of a task below it, never another node's thread found elsewhere; else this
 * node's. Either is named as it is there now (a merged id names the thread it went into). 404 when
 * neither has it. `owner` names whose record it is (thread-id-place.ts namedPlace, the same reading as
 * the `:thread` routes); none named, as before. Guard: tests/e2e/thread-id-below-routes-guard.test.ts.
 */
async function threadOf(taskId: string, raw: unknown, owner?: unknown): Promise<{ node: string; id: string }> {
  if (typeof raw !== 'string' || !THREAD_ID_RE.test(raw)) throw new RouteError(400, 'bad_request', 'thread must be a thread id (th-...)')
  const named = await namedPlace(taskId, raw, owner)
  const there = named !== undefined ? named : await elsewhereThread(taskId, raw)
  if (there && (there.handed || (await viewerIdsOf(there.node)).includes(taskId))) {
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
  const keep = b.keep === undefined ? undefined : KEEPS.find((k) => k === b.keep)
  if (b.keep !== undefined && !keep) throw new RouteError(400, 'bad_request', 'keep must be "latest", "combined" or "apart"')
  if (keep && !only) throw new RouteError(400, 'bad_request', 'keep needs thread (the th-... it is for)')
  // `text` is read only with keep "combined" (a body that carried it before `keep` existed is answered as it was).
  if (keep === 'combined' && b.text !== undefined && (typeof b.text !== 'string' || !b.text.trim() || b.text.length > COMPACT_TEXT_MAX)) throw new RouteError(400, 'bad_request', `text must be your combined words, at most ${COMPACT_TEXT_MAX} characters`)
  const { by } = await callerOf(req)
  if (keep === 'apart') {
    // On the record where the thread lives, as a Compact of it is.
    const apart = await keepApart(only!.node, only!.id, by)
    log.task.info('org threads compact: kept apart', { taskId: task.id, ...(only!.node !== task.id ? { owner: only!.node } : {}), by, threadId: only!.id, apart })
    res.json({ compacted: [], skipped: apart === 'his' ? [{ thread: only!.id, why: 'his' }] : [], apart: apart === 'apart' })
    return
  }
  const words = keep === 'latest' ? { words: { text: null } } : keep === 'combined' && typeof b.text === 'string' ? { words: { text: b.text } } : {}
  // Only his own ask for one thread goes over a compact he undid: a session's ask and a run of the whole node leave those replies apart.
  const node = only?.node ?? task.id
  const out = await compactNode(node, { min: COMPACT_ASKED_MIN, by, ...(only ? { only: only.id, own: by === 'human' } : {}), ...words })
  log.task.info('org threads compact: asked', { taskId: task.id, ...(node !== task.id ? { owner: node } : {}), by, threadId: only?.id, compacted: out.compacted.length, skipped: out.skipped.length })
  res.json(out)
}))

orgThreadsCompactV1Router.post('/org/threads-compact/undo', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b)
  await ready()
  const { node, id } = await threadOf(task.id, b.thread, b.owner)
  if (b.at !== undefined && (typeof b.at !== 'string' || !Number.isFinite(Date.parse(b.at)))) throw new RouteError(400, 'bad_request', 'at must be the time of the combined reply to undo (its `at`), or left out')
  const { by } = await callerOf(req)
  const did = await undoCompact(node, id, by, typeof b.at === 'string' ? b.at : undefined)
  if (did === 'stale') throw new RouteError(409, 'stale', 'This combined reply was replaced by a newer one. Nothing was undone.')
  res.json({ undone: did === 'undone' })
}))
