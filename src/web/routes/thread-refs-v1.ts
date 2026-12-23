/**
 * Where several threads live, in one request: a reply in a chat names threads of other tasks and the
 * chat draws each as a reference card (web/src/components/sessions/ChatThreadRefs.tsx, experiment
 * threads_ref_cards). Additive; no phone build calls it. One lookup pass for all the ids
 * (core/org/thread-holder-find.ts findThreadHolders), never one request per id.
 *
 *   GET /api/v1/thread-refs?ids=th-a,th-b&viewer=<task id>
 *     200 { refs: [ { id, task_id, thread_id, below? }    found: its task, the id it has there now (a
 *                                                          merged thread's: the one it went into), and
 *                                                          `below` when `viewer` lists that task's threads
 *                                                          (its reply then goes as a leader's does)
 *                   { id } | { id, gone: true } ] }        no thread has the id | its task was deleted
 *     400 bad_request                                      no ids, a bad id, or more than MAX_IDS
 *     503 busy | primary_only                              past the deadline, or a replica
 *
 * The thread's words are read where every card reads them (GET /api/v1/tasks/:id/threads of its task).
 */
import { Router, type Request, type Response } from 'express'
import { followerName, isFollower } from '../../core/server-role.js'
import { THREAD_ID_RE } from '../../core/org/threads-model.js'
import { log } from '../../logging/index.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { sendLinkFailure } from '../middleware/link-failure-answer.js'
import { sendV1Error } from './v1-control-relay.js'

export const REFS_DEADLINE_MS = 3_000
export const MAX_IDS = 40

export interface ThreadRefRow { id: string; task_id?: string; thread_id?: string; below?: boolean; gone?: boolean }

export const threadRefsV1Router = Router()

threadRefsV1Router.get('/thread-refs', (req: Request, res: Response) => {
  const ids = [...new Set(String(req.query.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean))]
  const viewer = typeof req.query.viewer === 'string' ? req.query.viewer : ''
  if (!ids.length || ids.length > MAX_IDS || ids.some((id) => !THREAD_ID_RE.test(id))) {
    sendV1Error(res, 400, 'bad_request', `ids: 1 to ${MAX_IDS} thread ids (th-...), comma separated.`)
    return
  }
  if (isFollower()) { sendV1Error(res, 503, 'primary_only', `${followerName()} could not reach your Mac just now.`); return }
  withDeadline(refsOf(ids, viewer), REFS_DEADLINE_MS, () => null)
    .then((refs) => {
      if (!refs) {
        log.web.warn('thread refs lookup past its deadline', { count: ids.length, ms: REFS_DEADLINE_MS })
        sendV1Error(res, 503, 'busy', 'The thread lookup took too long; try again.')
        return
      }
      res.json({ refs })
    })
    .catch((err: unknown) => {
      if (sendLinkFailure(req, res, err)) return
      log.web.warn('thread refs lookup failed', { count: ids.length, error: err instanceof Error ? err.message : String(err) })
      sendV1Error(res, 500, 'internal', 'Could not look up these threads.')
    })
})

async function refsOf(ids: readonly string[], viewer: string): Promise<ThreadRefRow[]> {
  const { findThreadHolders } = await import('../../core/org/thread-holder-find.js')
  const found = await findThreadHolders(ids)
  const nodes = [...new Set([...found.values()].flatMap((h) => (h ? [h.node] : [])))]
  const { listTasksByIds } = await import('../../core/task-manager.js')
  const alive = new Set((await listTasksByIds(nodes)).map((t) => t.id))
  const { readThreads } = await import('../../core/org/threads-store.js')
  const { threadIdNow } = await import('../../core/org/threads-model.js')
  const { viewerIdsOf } = await import('../../core/org/thread-popup.js')
  const below = new Set<string>()
  if (viewer) for (const node of nodes) if (alive.has(node) && (await viewerIdsOf(node)).includes(viewer)) below.add(node)
  const out: ThreadRefRow[] = []
  for (const id of ids) {
    const hit = found.get(id)
    if (!hit) { out.push({ id }); continue }
    if (!alive.has(hit.node)) { out.push({ id, gone: true }); continue }
    out.push({ id, task_id: hit.node, thread_id: threadIdNow(await readThreads(hit.node), id), ...(below.has(hit.node) ? { below: true } : {}) })
  }
  return out
}
