/**
 * Where a thread lives, by its id alone: a thread id written in agent text (web/src/utils/id-links.ts,
 * experiment thread_id_links) names no task, and a click opens the Threads view of the task that
 * holds it (web/src/components/org/ThreadLinkOpener.tsx). Additive; no phone build calls it.
 *
 *   GET /api/v1/threads/:id/holder   200 { thread_id, task_id, title, closed,     the live record (a moved
 *             no_view? }             thread's new home, a closed one too: its view can show it); no_view
 *                                    true when nothing can show its Threads (a task that never had a chat
 *                                    and is no Org node), so the page says so instead of opening the task
 *                                    404 no_thread                                 no node holds it
 *                                    404 task_gone                                 its task was deleted (its
 *                                                                                  threads file stays behind)
 *                                    503 busy | primary_only                       past the deadline, or a replica
 *
 * Asked once per click, never per render. The lookup (core/org/thread-holder-find.ts) parses only the
 * nodes that can hold the id, all within HOLDER_DEADLINE_MS: past it the answer is 503 busy and the
 * read finishes on its own, never pinning the request. A thread whose task is gone is said so here
 * (2026-12-15: the page opened its task, met a 404 and showed nothing), so the page asks nothing more.
 */
import { Router, type Request, type Response } from 'express'
import { followerName, isFollower } from '../../core/server-role.js'
import { THREAD_ID_RE } from '../../core/org/threads-model.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { log } from '../../logging/index.js'
import { sendLinkFailure } from '../middleware/link-failure-answer.js'
import { sendV1Error } from './v1-control-relay.js'
import { keepsThreads } from '../../core/org/keeps-threads.js'
import { keptFromTask, keptWords } from '../../core/org/thread-kept-from.js'
import { callerSidOrOutside } from './changed-by.js'
import type { ThreadHolder } from '../../core/org/thread-holder-find.js'
import type { Task } from '../../core/types.js'

export const HOLDER_DEADLINE_MS = 3_000

type Hit = (ThreadHolder & { gone: boolean; noView: boolean }) | null

export const threadHolderV1Router = Router()

threadHolderV1Router.get('/threads/:id/holder', (req: Request, res: Response) => {
  const id = String(req.params.id ?? '')
  if (!THREAD_ID_RE.test(id)) { sendV1Error(res, 400, 'bad_request', `Not a thread id (th-...): ${id.slice(0, 40)}`); return }
  if (isFollower()) { sendV1Error(res, 503, 'primary_only', `${followerName()} could not reach your Mac just now.`); return }
  const started = Date.now()
  const lookup: Promise<Hit | 'late'> = holderOf(id)
  withDeadline(lookup, HOLDER_DEADLINE_MS, () => 'late' as const)
    .then((hit) => {
      if (hit === 'late') {
        log.web.warn('thread holder lookup past its deadline', { threadId: id, ms: HOLDER_DEADLINE_MS })
        sendV1Error(res, 503, 'busy', 'The thread lookup took too long; try again.')
        return
      }
      if (!hit) { sendV1Error(res, 404, 'no_thread', `No thread ${id}.`); return }
      if (hit.gone) { sendV1Error(res, 404, 'task_gone', `The task that kept thread ${id} no longer exists.`); return }
      log.web.info('thread holder found', { threadId: id, taskId: hit.node, ms: Date.now() - started })
      // An agent's ask for a thread kept from its task (thread-kept-gate.ts), or from any when its session names none: no title, no task.
      const shown = { thread_id: id, task_id: hit.node, title: hit.thread.title, closed: !!hit.thread.closed, ...(hit.noView ? { no_view: true } : {}) }
      return keptHolder(req, hit).then((kept) => { res.json(kept ? { thread_id: id, kept_private: keptWords(id) } : shown) })
    })
    .catch((err: unknown) => {
      // A host away (a read that met a link failure) is the 503 every host outage is, never a 500 card.
      if (sendLinkFailure(req, res, err)) return
      log.web.warn('thread holder lookup failed', { threadId: id, error: err instanceof Error ? err.message : String(err) })
      sendV1Error(res, 500, 'internal', err instanceof Error ? err.message : String(err))
    })
})

/** Whether the caller is kept from the holder's thread: as its session's task, or, a caller with none, as no task of the tree. */
async function keptHolder(req: Request, hit: NonNullable<Hit>): Promise<boolean> {
  const sid = callerSidOrOutside(req)
  if (sid === undefined) return false
  const viewer = await (await import('../../core/sessions/user-spoke.js')).callerTaskOf(sid)
  return keptFromTask(viewer ?? '', hit.node, hit.thread)
}

/** The thread's holder, whether that task still exists, and whether anything can show its Threads. */
async function holderOf(id: string): Promise<Hit> {
  const { findThreadHolder } = await import('../../core/org/thread-holder-find.js')
  const hit = await findThreadHolder(id)
  if (!hit) return null
  const { listTasksByIds } = await import('../../core/task-manager.js')
  const task = (await listTasksByIds([hit.node]))[0]
  return { ...hit, gone: !task, noView: !!task && !threadsViewOf(task) }
}

/**
 * Whether the page has a view of a task's Threads to open (web/src/components/org/open-thread.ts): Main's
 * and a lead's on the Org page, any other task's beside its chat, so only one that has a chat. 2026-12-16,
 * a walk on the deployed build: a thread of a task that never ran a session only selected the task.
 */
export function threadsViewOf(task: Pick<Task, 'org_role' | 'threads_on' | 'session_id' | 'exec_session_id' | 'plan_session_id' | 'session_ids'>): boolean {
  // A node's Threads are on the Org page (keepsThreads is false for any other org role).
  if (task.org_role && keepsThreads(task)) return true
  return !!(task.session_id || task.exec_session_id || task.plan_session_id || task.session_ids?.length)
}
