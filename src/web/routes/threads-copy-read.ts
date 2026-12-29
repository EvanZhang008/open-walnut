/**
 * A host's own read of its Threads while the leader is away (thread_list, thread_get): the leader's
 * route and view code run here over this host's copy (replication/kinds/threads-follower.ts), inside
 * threads-copy-scope.ts. Only a call this host's own `walnut` made (write-actor.ts isSelfCall): a phone
 * or a browser hears `primary_only`, as before. With no copy of the node, and for a thread no copied
 * node holds, the answer is what it was before there was a copy: `needs_leader {why: threads_need_leader}`,
 * never "no thread".
 *
 * Additive on an answer made here:
 *   `copy` { as_of, absent? }   when the copy was last whole on the leader's clock, and the threads of
 *                               this node too large to be in it
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { NEEDS_LEADER_HEADERS, needsLeaderBody } from '../../core/replication/needs-leader.js'
import { withThreadsCopy, type ThreadsCopySource } from '../../core/org/threads-copy-scope.js'
import { isSelfCall } from '../../replica/write-actor.js'

const WHY = 'threads_need_leader'
const NOT_HERE = 'This host keeps a copy of the Threads of the tasks that run on it, and this is not among them; your Mac holds the rest and is not answering right now.'

/** The copy as the threads store reads it. */
async function copySource(): Promise<ThreadsCopySource> {
  const copy = await import('../../core/replication/kinds/threads-follower.js')
  return {
    ids: copy.copiedThreadNodes,
    file: async (id) => (await copy.readCopiedNode(id))?.file ?? null,
    version: async (id) => { const v = await copy.copiedThreadsVersion(id); return v && `copy:${v}` },
  }
}

function needsLeader(res: Response): void {
  res.status(503).set(NEEDS_LEADER_HEADERS).json(needsLeaderBody(WHY, NOT_HERE))
}

/** The task the URL names, by the task copy; null: this host does not know it. */
async function taskIdOf(req: Request): Promise<string | null> {
  const { resolveTask } = await import('./board-v1.js')
  return resolveTask(String(req.params.id)).then((t) => t.id, () => null)
}

/** `otherwise`: what the route did here before there was a copy (org-threads-v1.ts leaderOnly). */
export function fromCopyOr(otherwise: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isFollower() || !isSelfCall(req)) { void otherwise(req, res, next); return }
    void (async () => {
      const copy = await import('../../core/replication/kinds/threads-follower.js')
      const id = await taskIdOf(req)
      const node = id ? await copy.readCopiedNode(id) : null
      if (!node) { needsLeader(res); return }
      // Which tasks keep Threads and how they are shown: the leader's status sync sets these, and none runs here.
      await (await import('../../core/sessions/prompt-inputs.js')).readSwitches()
      const asOf = copy.threadsCopyAsOf()
      const said = { copy: { ...(asOf ? { as_of: new Date(asOf).toISOString() } : {}), ...(node.absent.length ? { absent: node.absent } : {}) } }
      const sent = res.json.bind(res)
      res.json = (body: unknown) => {
        // A thread this copy does not hold may well be on the leader: another task's, or one opened since.
        if (res.statusCode === 404 && (body as { error?: { code?: unknown } } | null)?.error?.code === 'no_thread') {
          res.json = sent
          needsLeader(res)
          return res
        }
        return sent(res.statusCode < 400 && body && typeof body === 'object' ? { ...body, ...said } : body)
      }
      withThreadsCopy(await copySource(), () => next())
    })().catch(next)
  }
}
