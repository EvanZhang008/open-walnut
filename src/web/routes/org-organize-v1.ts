/**
 * Organize (experiment threads_organize, core/org/organize/): the key at the top of a node's Threads
 * and its four actions (compact, close, merge, stale), each with a prompt he can read and change.
 *
 *   GET    /api/v1/org/organize/actions              -> { actions: [{ id, name, line, undo, never, prompt, default, overridden, at?, by? }] }
 *   PUT    /api/v1/org/organize/prompts/:id { text } -> { prompt }   (an empty text or the default restores the default)
 *   DELETE /api/v1/org/organize/prompts/:id          -> { prompt }   (reset to the default)
 *   GET    /api/v1/org/organize/preview?node=        -> { compact: { threads, replies }, close: { threads }, merge: { pairs }, stale: { agents, cards, unreached }, partial?,
 *                                                        who?: { stale: { agents: [{ title, cards }], more?, unreached: [{ title, cards, why }], moreUnreached? } } }
 *   POST   /api/v1/org/organize/run { node, action, run? } -> { action, result }
 *   POST   /api/v1/org/organize/describe { node | all: true, ids?, leave?, before?, again?, limit?, dry?, prompt?, model? } -> { run }
 *          (thread-describe.ts: Walnut writes the threads' descriptions, in the background; dry: only answers what it
 *          would write; 409 describe_running while a run goes on)
 *   GET    /api/v1/org/organize/describe             -> { run }   (the last run: counts, and its rows on named threads or a dry one)
 *   POST   /api/v1/org/organize/describe/undo { node, ids? } -> { restored, changed }
 *   GET    /api/v1/org/organize/merges?node=         -> { proposals, merged: [{ from, into, title, intoTitle, at }] }
 *   POST   /api/v1/org/organize/merges/apply | skip | split-back { node, from, into }
 *   POST   /api/v1/org/organize/reopen { node, thread, at } -> { thread }
 *          (takes back a close of the close action: `at` is the `at` of its `closed` row. Only while that
 *          close still stands, checked and reopened in one write under the node's lock; else 409
 *          `not_organize_close` with `now`: open, him, organize, walnut, session, merged or moved)
 *   POST   /api/v1/org/organize/outdated { node, thread, why, check?, closes? }   (why null or "" takes the flag off) -> { thread }
 *          (`check: true` writes nothing and answers { ok: true } when the same call would be taken: the op
 *          thread_update asks it before its other fields are written, so the two writes land together or not at
 *          all; `closes: true` says those other fields close the thread, and a flag with a close is refused)
 *
 * `node`: the task that keeps the threads (Main, a lead, a task with Threads on). One action per
 * `run` call: the page runs them in the registry's order and stops between calls, and only
 * `action: "stale"` ever sends anything to an agent; it needs `run`, the id of that press on that
 * node. The same id again sends nothing new (only its rows that failed are tried once more), and a
 * card asked within the hour is not asked again, by any press on any node; what was sent is kept on
 * disk, so a restart does not send it twice. The preview makes no model call, changes nothing and
 * sends nothing; it shares one read among its counts and answers by one deadline (`partial: true`
 * when a count was cut short).
 *
 * `merges/apply` takes ANY pair of the node's threads, a stored proposal or not: a session may ask
 * for a merge by itself. What holds it is the same check a proposal passes and the three rules
 * below, on the file as it is under the node's lock, never the list of proposals. `merged` lists
 * the node's merges an Undo still takes back (core/org/thread-undoable.ts, the card's own rule), newest
 * first; the page takes one back by the card's door (POST /tasks/:id/threads/:thread/undo). A run merges
 * the pairs it is sure of; `proposals` holds the ones it was not sure of, for a session to judge.
 *
 * A refusal's `message` is a sentence for a person: it names a thread by its title, never by id.
 * The id is in the error body's `thread` (and `rule`, which rule refused).
 *
 * The user and a session call them alike; every write records who asked. With the experiment off every
 * route answers 409 `organize_off`. All answer 501 on a replica (it holds no threads). A result the
 * server's own rules refuse (core/org/organize/guards.ts: nothing marked seen, no thread with unseen
 * words closed, no thread waiting on his decision merged) answers 409 `organize_refused`, nothing
 * written. Every handler runs under its caller's deadline (`route`): the model reads carry a cap.
 */
import { Router, type Request } from 'express'
import { log } from '../../logging/index.js'
import { isFollower } from '../../core/server-role.js'
import { THREAD_ID_RE, threadIdNow } from '../../core/org/threads-model.js'
import { patchThread, readThreads } from '../../core/org/threads-store.js'
import { inItsTree } from '../../core/org/thread-layers-served.js'
import { OrganizeGuardError } from '../../core/org/organize/guards.js'
import { actionList, isOrganizeActionId, ORGANIZE_ACTIONS, organizeAction } from '../../core/org/organize/registry.js'
import { effectivePrompt, OrganizePromptError, resetPrompt, savePrompt } from '../../core/org/organize/prompts.js'
import { applyMerge, listMerges, skipMerge } from '../../core/org/organize/merge.action.js'
import { splitBack } from '../../core/org/thread-merge-back.js'
import { describeJob, startDescribe, undescribeNode } from '../../core/org/thread-describe.js'
import { MODEL_CATALOG } from '../../model/providers/model-catalog.js'
import { organizePreview } from '../../core/org/organize/preview.js'
import { reopenOrganizeClose } from '../../core/org/organize/reopen.js'
import { notOrganizeCloseWords } from '../../core/org/organize/closed-words.js'
import { StaleRunError } from '../../core/org/organize/stale.action.js'
import { OUTDATED_WITH_CLOSE, outdatedWhyOf } from '../../core/org/organize/outdated.js'
import { organizeOffWhy, organizeOn } from '../../core/org/organize/switch.js'
import type { OrganizeActionId } from '../../core/org/organize/types.js'
import { body, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'

export const orgOrganizeV1Router = Router()

async function ready(): Promise<void> {
  if (isFollower()) throw new RouteError(501, 'needs_leader', 'Threads are kept on the primary; this server holds no copy.')
  if (!(await organizeOn())) throw new RouteError(409, 'organize_off', await organizeOffWhy())
}

/** The node a call names, as the threads routes resolve one (a task that keeps Threads, else their refusal). */
async function nodeOf(req: Request, raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim()) throw new RouteError(400, 'bad_request', 'node (the id of the task that keeps the threads) is required')
  // The threads routes read the node from the path: the same resolver, the same refusals.
  req.params.id = raw.trim()
  return nodeTask(req)
}

function actionOf(raw: unknown): OrganizeActionId {
  if (!isOrganizeActionId(raw)) throw new RouteError(404, 'no_action', `No Organize action "${String(raw)}": one of ${ORGANIZE_ACTIONS.map((a) => a.id).join(', ')}.`)
  return raw
}

function threadId(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || !THREAD_ID_RE.test(raw)) throw new RouteError(400, 'bad_request', `${field} must be a thread id (th-...)`)
  return raw
}

/** What the core refuses, as this route answers it: the server's rules 409, a bad prompt or a missing run id 400. */
async function refusals<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof OrganizeGuardError) throw new RouteError(err.status, err.code, err.message, { rule: err.rule, ...(err.where.thread ? { thread: err.where.thread } : {}), ...(err.where.messageId ? { message_id: err.where.messageId } : {}) })
    if (err instanceof OrganizePromptError) throw new RouteError(err.status, err.code, err.message)
    if (err instanceof StaleRunError) throw new RouteError(err.status, err.code, err.message)
    throw err
  }
}

orgOrganizeV1Router.get('/org/organize/actions', route(async (_req, res) => {
  await ready()
  const actions = await Promise.all(actionList().map(async (a) => {
    const p = await effectivePrompt(a.id)
    return { ...a, prompt: p.text, default: p.default, overridden: p.overridden, ...(p.at ? { at: p.at } : {}), ...(p.by ? { by: p.by } : {}) }
  }))
  res.json({ actions })
}))

orgOrganizeV1Router.put('/org/organize/prompts/:id', route(async (req, res) => {
  await ready()
  const id = actionOf(req.params.id)
  const { by } = await callerOf(req)
  const prompt = await refusals(() => savePrompt(id, body(req).text, by))
  log.task.info('organize: a prompt saved', { action: id, by, overridden: prompt.overridden })
  res.json({ prompt })
}))

orgOrganizeV1Router.delete('/org/organize/prompts/:id', route(async (req, res) => {
  await ready()
  const id = actionOf(req.params.id)
  const { by } = await callerOf(req)
  const prompt = await resetPrompt(id)
  log.task.info('organize: a prompt reset to its default', { action: id, by })
  res.json({ prompt })
}))

orgOrganizeV1Router.get('/org/organize/preview', route(async (req, res) => {
  const task = await nodeOf(req, req.query.node)
  await ready()
  // Counts, and for the action that asks agents their names: no model call, nothing written, nothing sent; one read shared, one deadline.
  res.json(await organizePreview(task.id))
}))

orgOrganizeV1Router.post('/org/organize/run', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await ready()
  const action = organizeAction(actionOf(b.action))!
  const { by } = await callerOf(req)
  const prompt = (await effectivePrompt(action.id)).text
  const result = await refusals(() => action.run(task.id, { by, prompt, ...(typeof b.run === 'string' ? { run: b.run } : {}) }))
  log.task.info('organize: an action ran', { taskId: task.id, action: action.id, by })
  res.json({ action: action.id, result })
}))

/** A list of thread ids a describe call names, or undefined when it names none. */
function idsOf(raw: unknown, field: string): string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new RouteError(400, 'bad_request', `${field} must be a list of thread ids (th-...)`)
  return raw.map((x) => threadId(x, field))
}

const isoOf = (raw: unknown, field: string): string | undefined => {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string' || !Number.isFinite(Date.parse(raw))) throw new RouteError(400, 'bad_request', `${field} must be an ISO time`)
  return raw
}

const DESCRIBE_FIELDS = ['node', 'all', 'ids', 'leave', 'before', 'again', 'limit', 'dry', 'prompt', 'model']

orgOrganizeV1Router.post('/org/organize/describe', route(async (req, res) => {
  const b = body(req)
  // A run writes unless told not to, so a word it does not know, or a dry that is no boolean, starts none.
  const unknown = Object.keys(b).filter((k) => !DESCRIBE_FIELDS.includes(k))
  if (unknown.length) throw new RouteError(400, 'bad_request', `No such field: ${unknown.join(', ')}. One of ${DESCRIBE_FIELDS.join(', ')}.`)
  for (const k of ['all', 'dry']) if (b[k] !== undefined && typeof b[k] !== 'boolean') throw new RouteError(400, 'bad_request', `${k} must be true or false`)
  const task = b.all === true ? null : await nodeOf(req, b.node)
  await ready()
  const [ids, leave, before, again] = [idsOf(b.ids, 'ids'), idsOf(b.leave, 'leave'), isoOf(b.before, 'before'), isoOf(b.again, 'again')]
  if (b.limit !== undefined && !(Number.isInteger(b.limit) && (b.limit as number) > 0)) throw new RouteError(400, 'bad_request', 'limit must be a whole number above 0')
  if (b.prompt !== undefined && (typeof b.prompt !== 'string' || b.prompt.length > 12_000)) throw new RouteError(400, 'bad_request', 'prompt must be text of at most 12000 characters')
  if (b.model !== undefined && !Object.values(MODEL_CATALOG).some((list) => list.some((m) => m.id === b.model))) throw new RouteError(400, 'bad_request', 'model must be the id of a model Walnut lists')
  const { by } = await callerOf(req)
  const run = startDescribe(task?.id ?? null, {
    by, ...(ids ? { ids } : {}), ...(leave ? { leave } : {}), ...(before ? { before } : {}), ...(again ? { again } : {}), ...(b.limit ? { limit: b.limit as number } : {}),
    ...(b.dry === true ? { dry: true } : {}), ...(b.prompt ? { prompt: b.prompt as string } : {}), ...(b.model ? { model: b.model as string } : {}),
  })
  if (!run) throw new RouteError(409, 'describe_running', 'A run is going on: GET /api/v1/org/organize/describe says how far it is.')
  res.json({ run })
}))

orgOrganizeV1Router.get('/org/organize/describe', route(async (_req, res) => {
  await ready()
  res.json({ run: describeJob() ?? null })
}))

orgOrganizeV1Router.post('/org/organize/describe/undo', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await ready()
  const ids = idsOf(b.ids, 'ids')
  const { by } = await callerOf(req)
  res.json(await undescribeNode(task.id, { by, ...(ids ? { ids } : {}) }))
}))

orgOrganizeV1Router.get('/org/organize/merges', route(async (req, res) => {
  const task = await nodeOf(req, req.query.node)
  await ready()
  res.json(await listMerges(task.id))
}))

/** The pair a merge call names: two different thread ids. */
function pairOf(b: Record<string, unknown>): { from: string; into: string } {
  const [from, into] = [threadId(b.from, 'from'), threadId(b.into, 'into')]
  if (from === into) throw new RouteError(400, 'bad_request', 'from and into must be two threads.')
  return { from, into }
}

orgOrganizeV1Router.post('/org/organize/merges/apply', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await ready()
  const { from, into } = pairOf(b)
  const { by } = await callerOf(req)
  const thread = await refusals(() => applyMerge(task.id, from, into, by))
  res.json({ merged: from, thread: await inItsTree(task.id, thread) })
}))

orgOrganizeV1Router.post('/org/organize/merges/skip', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await ready()
  const { from, into } = pairOf(b)
  const { by } = await callerOf(req)
  const skipped = await skipMerge(task.id, from, into, by)
  if (!skipped) throw new RouteError(404, 'no_thread', 'One of the two threads is not on this node.')
  res.json({ skipped })
}))

orgOrganizeV1Router.post('/org/organize/merges/split-back', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await ready()
  const { from, into } = pairOf(b)
  const { by } = await callerOf(req)
  const out = await refusals(() => splitBack(task.id, into, from, by))
  if (!out.thread) throw new RouteError(409, 'not_merged', 'That thread holds no message a merge of the other brought in: there is nothing to split back.', { thread: into, from })
  res.json({ thread: await inItsTree(out.node, out.thread), messages: out.messages })
}))

orgOrganizeV1Router.post('/org/organize/reopen', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await ready()
  // The thread as the caller names it, never followed through a merge: one merged away since is not reopened.
  const id = threadId(b.thread, 'thread')
  if (typeof b.at !== 'string' || !Number.isFinite(Date.parse(b.at))) throw new RouteError(400, 'bad_request', 'at must be the time of the close to take back: the `at` of its row in the close action\'s result.')
  const { by } = await callerOf(req)
  // The check and the reopen are one write under the node's lock (core/org/organize/reopen.ts).
  const at = b.at
  const out = await refusals(() => reopenOrganizeClose(task.id, id, at, by))
  if ('missing' in out) throw new RouteError(404, 'no_thread', 'That thread is not on this node.', { thread: id })
  if ('now' in out) throw new RouteError(409, 'not_organize_close', notOrganizeCloseWords(out.now), { thread: id, now: out.now, title: out.title })
  res.json({ thread: await inItsTree(task.id, out.thread) })
}))

orgOrganizeV1Router.post('/org/organize/outdated', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await ready()
  const raw = threadId(b.thread, 'thread')
  const why = outdatedWhyOf(b.why === undefined ? null : b.why)
  if (why === undefined) throw new RouteError(400, 'bad_request', 'why must be one line saying why the card\'s words no longer hold, or null to take the flag off.')
  const file = await readThreads(task.id)
  const id = threadIdNow(file, raw)
  if (b.check === true) {
    if (!file.threads.some((t) => t.id === id)) throw new RouteError(404, 'no_thread', 'That thread is not on this node.', { thread: raw })
    // The caller's other fields close the thread: the flag would then be refused on a closed thread, after the close landed.
    if (why && b.closes === true) throw new RouteError(400, 'bad_request', OUTDATED_WITH_CLOSE)
    res.json({ ok: true })
    return
  }
  const { by, source } = await callerOf(req)
  // The thread's own write, with the flag alone: nothing else of the card moves, nothing is marked read.
  const thread = await patchThread(task.id, id, { outdated: why }, by, source)
  log.task.info('organize: a card flagged outdated', { taskId: task.id, threadId: id, by, on: !!why })
  res.json({ thread: await inItsTree(task.id, thread) })
}))
