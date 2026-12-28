/**
 * Organize (experiment threads_organize, core/org/organize/): the key at the top of a node's Threads
 * and its four actions (compact, close, merge, stale), each with a prompt he can read and change.
 *
 *   GET    /api/v1/org/organize/actions              -> { actions: [{ id, name, line, never, prompt, default, overridden, at?, by? }] }
 *   PUT    /api/v1/org/organize/prompts/:id { text } -> { prompt }   (an empty text or the default restores the default)
 *   DELETE /api/v1/org/organize/prompts/:id          -> { prompt }   (reset to the default)
 *   GET    /api/v1/org/organize/preview?node=        -> { all, compact, close, merge, stale: { agents, cards, unreached }, partial?,
 *                                                        who: { [all or an action]: { agents: [{ title, cards }], more?, unreached: [{ title, cards, why }], moreUnreached? } } }
 *   POST   /api/v1/org/organize/run { node, action, run } -> { action, result }   (`action`: one of the four, or "all"; result: ask.ts AskSent)
 *   GET    /api/v1/org/organize/merges?node=         -> { merged: [{ from, into, title, intoTitle, at }] }
 *   POST   /api/v1/org/organize/merges/split-back { node, from, into }
 *   POST   /api/v1/org/organize/outdated { node, thread, why, check?, closes? }   (why null or "" takes the flag off) -> { thread }
 *          (`check: true` writes nothing and answers { ok: true } when the same call would be taken: the op
 *          thread_update asks it before its other fields are written, so the two writes land together or not at
 *          all; `closes: true` says those other fields close the thread, and a flag with a close is refused)
 *
 * `node`: the task that keeps the threads (Main, a lead, a task with Threads on). A run changes no card:
 * it sends one message to each agent that keeps cards the action asks about (core/org/organize/ask.ts),
 * and `all` is the four in that one message. What the agent then does goes through its own ops
 * (thread_compact, thread_update), whose rules and Undo hold it. No model reads a card for Walnut here
 * (one closed, merged and combined them until 2026-12-28 without having seen the work). `run` is the id of
 * that press on that node: the same id again sends nothing new (only its rows that failed are tried once
 * more), and a card asked the same within the hour is not asked again, by any press on any node; what was
 * sent is kept on disk, so a restart does not send it twice. The preview changes nothing and sends
 * nothing; it answers by one deadline (`partial: true` when a count was cut short).
 *
 * `merged` lists the node's merges an Undo still takes back (core/org/thread-undoable.ts, the card's own
 * rule), newest first; the page takes one back by the card's door (POST /tasks/:id/threads/:thread/undo).
 *
 * A refusal's `message` is a sentence for a person: it names a thread by its title, never by id.
 * The id is in the error body's `thread` (and `rule`, which rule refused).
 *
 * The user and a session call them alike; every write records who asked. With the experiment off every
 * route answers 409 `organize_off`. All answer 501 on a replica (it holds no threads). A split-back the
 * server's own rules refuse (core/org/organize/guards.ts) answers 409 `organize_refused`, nothing written.
 * Every handler runs under its caller's deadline (`route`).
 */
import { Router, type Request } from 'express'
import { log } from '../../logging/index.js'
import { isFollower } from '../../core/server-role.js'
import { THREAD_ID_RE, threadIdNow } from '../../core/org/threads-model.js'
import { patchThread, readThreads } from '../../core/org/threads-store.js'
import { inItsTree } from '../../core/org/thread-layers-served.js'
import { OrganizeGuardError } from '../../core/org/organize/guards.js'
import { actionList, isOrganizeActionId, ORGANIZE_ACTIONS } from '../../core/org/organize/registry.js'
import { effectivePrompt, OrganizePromptError, resetPrompt, savePrompt } from '../../core/org/organize/prompts.js'
import { mergedPairs } from '../../core/org/organize/merge.action.js'
import { splitBack } from '../../core/org/thread-merge-back.js'
import { askAgents, AskError, organizePreview, runIdOf } from '../../core/org/organize/ask.js'
import { compactOn } from '../../core/org/thread-compact-run.js'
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
    if (err instanceof AskError) throw new RouteError(err.status, err.code, err.message)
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
  // Counts and names: nothing written, nothing sent; one read, one deadline.
  res.json(await organizePreview(task.id))
}))

orgOrganizeV1Router.post('/org/organize/run', route(async (req, res) => {
  const b = body(req)
  const task = await nodeOf(req, b.node)
  await ready()
  const action = b.action === 'all' ? 'all' as const : actionOf(b.action)
  const run = runIdOf(b.run)
  if (!run) throw new RouteError(400, 'bad_request', 'run is required: an id of this press (letters, digits, . _ : -), the same one again to try it again. A run asks agents, so it must not be sent twice.')
  if (action === 'compact' && !(await compactOn())) {
    res.json({ action, result: { off: 'threads_compact' } })
    return
  }
  const { by } = await callerOf(req)
  const result = await refusals(() => askAgents(task.id, action, run, { by }))
  res.json({ action, result })
}))

orgOrganizeV1Router.get('/org/organize/merges', route(async (req, res) => {
  const task = await nodeOf(req, req.query.node)
  await ready()
  res.json({ merged: mergedPairs(await readThreads(task.id), Date.now()) })
}))

/** The pair a merge call names: two different thread ids. */
function pairOf(b: Record<string, unknown>): { from: string; into: string } {
  const [from, into] = [threadId(b.from, 'from'), threadId(b.into, 'into')]
  if (from === into) throw new RouteError(400, 'bad_request', 'from and into must be two threads.')
  return { from, into }
}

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
