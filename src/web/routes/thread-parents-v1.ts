/**
 * Named parents of a node's Threads (experiment threads_layers, core/org/thread-parents.ts): a name
 * given to sibling threads of one matter, which hang under it: a thread that only groups (thread-layers.ts groupThread).
 *
 *   POST  /api/v1/tasks/:id/thread-parents             { name, threads: [th-...] } -> 201 { task_id, parent: { id, name }, threads }
 *   PATCH /api/v1/tasks/:id/thread-parents/:parent     { name } -> { task_id, parent, threads }
 *
 * The user and a session call them alike (op thread_parent); each write records its writer as `by`
 * on every branch. Moving one thread under a parent or out of one is PATCH .../threads/:thread
 * { branch_of }. Writes answer 501 on every replica (the store refuses them).
 */
import { Router } from 'express'
import { log } from '../../logging/index.js'
import { THREAD_ID_RE } from '../../core/org/threads-model.js'
import { isParentId } from '../../core/org/thread-layers-view.js'
import { inTheirTree } from '../../core/org/thread-layers-served.js'
import { nameThreadParent, renameThreadParent } from '../../core/org/thread-parents.js'
import { body, param, RouteError } from './board-v1.js'
import { callerOf, nodeTask, route } from './org-threads-v1.js'
import { askerOf } from './thread-kept-gate.js'

export const threadParentsV1Router = Router()

function nameOf(b: Record<string, unknown>): string {
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  if (!name) throw new RouteError(400, 'bad_request', 'name (a few words) is required')
  return name
}

threadParentsV1Router.post('/tasks/:id/thread-parents', route(async (req, res) => {
  const task = await nodeTask(req)
  const b = body(req)
  const name = nameOf(b)
  const ids = Array.isArray(b.threads) ? b.threads : []
  if (!ids.length || ids.some((x) => typeof x !== 'string' || !THREAD_ID_RE.test(x))) throw new RouteError(400, 'bad_request', 'threads must list one or more thread ids (th-...)')
  const { by } = await callerOf(req)
  const out = await nameThreadParent(task.id, name, ids as string[], by, await askerOf(req, task.id))
  log.task.info('org thread parent named', { taskId: task.id, parentId: out.parent.id, threads: out.threads.map((t) => t.id), by })
  res.status(201).json({ task_id: task.id, ...out, threads: await inTheirTree(task.id, out.threads) })
}))

threadParentsV1Router.patch('/tasks/:id/thread-parents/:parent', route(async (req, res) => {
  const task = await nodeTask(req)
  const parentId = param(req.params.parent)
  if (!isParentId(parentId)) throw new RouteError(400, 'bad_request', `Not a parent id (th-..., or tp-... from before): ${parentId}`)
  const { by } = await callerOf(req)
  const out = await renameThreadParent(task.id, parentId, nameOf(body(req)), by, await askerOf(req, task.id))
  log.task.info('org thread parent renamed', { taskId: task.id, parentId, by })
  res.json({ task_id: task.id, ...out, threads: await inTheirTree(task.id, out.threads) })
}))
