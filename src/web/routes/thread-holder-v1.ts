/**
 * Where a thread lives, by its id alone: a thread id written in agent text (web/src/utils/id-links.ts,
 * experiment thread_id_links) names no task, and a click opens the Threads view of the task that
 * holds it (web/src/components/org/ThreadLinkOpener.tsx). Additive; no phone build calls it.
 *
 *   GET /api/v1/threads/:id/holder   200 { thread_id, task_id, title, closed }   the live record (a moved
 *                                    thread's new home, a closed one too: its view can show it)
 *                                    404 no_thread                                 no node holds it
 *                                    503 busy | primary_only                       past the deadline, or a replica
 *
 * Asked once per click, never per render. It reads each node's threads through the shared parse
 * (threads-store.ts readThreads: one parse per node per version), all within HOLDER_DEADLINE_MS:
 * past it the answer is 503 busy and the read finishes on its own, never pinning the request.
 */
import { Router, type Request, type Response } from 'express'
import { followerName, isFollower } from '../../core/server-role.js'
import { THREAD_ID_RE } from '../../core/org/threads-model.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { log } from '../../logging/index.js'
import { sendLinkFailure } from '../middleware/link-failure-answer.js'
import { sendV1Error } from './v1-control-relay.js'

export const HOLDER_DEADLINE_MS = 3_000

type Hit = Awaited<ReturnType<typeof import('../../core/org/thread-popup.js')['locateThread']>>

export const threadHolderV1Router = Router()

threadHolderV1Router.get('/threads/:id/holder', (req: Request, res: Response) => {
  const id = String(req.params.id ?? '')
  if (!THREAD_ID_RE.test(id)) { sendV1Error(res, 400, 'bad_request', `Not a thread id (th-...): ${id.slice(0, 40)}`); return }
  if (isFollower()) { sendV1Error(res, 503, 'primary_only', `${followerName()} could not reach your Mac just now.`); return }
  const started = Date.now()
  const lookup: Promise<Hit | 'late'> = import('../../core/org/thread-popup.js').then((m) => m.locateThread(id))
  withDeadline(lookup, HOLDER_DEADLINE_MS, () => 'late' as const)
    .then((hit) => {
      if (hit === 'late') {
        log.web.warn('thread holder lookup past its deadline', { threadId: id, ms: HOLDER_DEADLINE_MS })
        sendV1Error(res, 503, 'busy', 'The thread lookup took too long; try again.')
        return
      }
      if (!hit) { sendV1Error(res, 404, 'no_thread', `No thread ${id}.`); return }
      log.web.info('thread holder found', { threadId: id, taskId: hit.node, ms: Date.now() - started })
      res.json({ thread_id: id, task_id: hit.node, title: hit.thread.title, closed: !!hit.thread.closed })
    })
    .catch((err: unknown) => {
      // A host away (a read that met a link failure) is the 503 every host outage is, never a 500 card.
      if (sendLinkFailure(req, res, err)) return
      log.web.warn('thread holder lookup failed', { threadId: id, error: err instanceof Error ? err.message : String(err) })
      sendV1Error(res, 500, 'internal', err instanceof Error ? err.message : String(err))
    })
})
