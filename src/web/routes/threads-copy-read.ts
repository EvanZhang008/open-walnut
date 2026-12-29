/**
 * A host's own read of its Threads while the leader is away (thread_list, thread_get): the leader's
 * route and view code run here over this host's copy (replication/kinds/threads-follower.ts), inside
 * threads-copy-scope.ts. Only a call this host's own `walnut` made (write-actor.ts isSelfCall): a phone
 * or a browser hears `primary_only`, as before. With no copy of the node, and for a thread no copied
 * node holds, the answer is what it was before there was a copy: `needs_leader {why: threads_need_leader}`,
 * never "no thread".
 *
 * Additive on an answer made here:
 *   `copy` { as_of, absent?, pending_writes? }
 *                               when the copy was last whole on the leader's clock, the threads of this
 *                               node too large to be in it, and what this host's sessions wrote since
 *                               that the threads shown cannot say exactly (replica/threads-overlay.ts)
 *   `pending: true` on a thread a held write shows on: the leader has not taken it yet
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { NEEDS_LEADER_HEADERS, needsLeaderBody } from '../../core/replication/needs-leader.js'
import { withThreadsCopy, type ThreadsCopySource } from '../../core/org/threads-copy-scope.js'
import { isSelfCall } from '../../replica/write-actor.js'
import { heldThreadWrites, withHeldThreadWrites, writesSig, type HeldThreadWrite, type PendingThreadWrite } from '../../replica/threads-overlay.js'

const WHY = 'threads_need_leader'
const NOT_HERE = 'This host keeps a copy of the Threads of the tasks that run on it, and this is not among them; your Mac holds the rest and is not answering right now.'

/** The copy as the threads store reads it, with the writes this host still holds over it. */
async function copySource(writes: readonly HeldThreadWrite[]): Promise<ThreadsCopySource> {
  const copy = await import('../../core/replication/kinds/threads-follower.js')
  return {
    ids: copy.copiedThreadNodes,
    file: async (id) => { const n = await copy.readCopiedNode(id); return n && withHeldThreadWrites(n.file, writes).file },
    version: async (id) => { const v = await copy.copiedThreadsVersion(id); return v && `copy:${v}:${writesSig(writes)}` },
  }
}

/** `unshown`: what is held for the threads asked for, so a caller that wrote away is not left to think it was lost. */
function needsLeader(res: Response, unshown: number): void {
  const held = unshown ? ` ${unshown} thread write${unshown === 1 ? '' : 's'} made here for it since ${unshown === 1 ? 'is' : 'are'} kept and run once your Mac is back.` : ''
  res.status(503).set(NEEDS_LEADER_HEADERS).json(needsLeaderBody(WHY, NOT_HERE + held))
}

/** `body` with the mark on each thread a held write shows on. */
function marked(body: Record<string, unknown>, pending: ReadonlySet<string>): Record<string, unknown> {
  const mark = (t: unknown): unknown => (t && typeof t === 'object' && pending.has(String((t as { id?: unknown }).id)) ? { ...t, pending: true } : t)
  return { ...body, ...(Array.isArray(body.threads) ? { threads: body.threads.map(mark) } : {}), ...(body.thread ? { thread: mark(body.thread) } : {}) }
}

/** What of the list this read says: everything on a list, on one thread what names it or no thread at all. */
const saidOf = (unshown: readonly PendingThreadWrite[], thread: string | undefined): PendingThreadWrite[] =>
  unshown.filter((w) => !thread || !w.thread || w.thread === thread)

/** The task the URL names, by the task copy; null: this host does not know it. */
async function taskIdOf(req: Request): Promise<string | null> {
  const { resolveTask } = await import('./board-v1.js')
  return resolveTask(String(req.params.id)).then((t) => t.id, () => null)
}

/** The held writes, each under its task's whole id: a call may name its task by a shorter one, read here as the routes read it. */
async function writesByTask(): Promise<HeldThreadWrite[]> {
  const { resolveTask } = await import('./board-v1.js')
  return Promise.all((await heldThreadWrites()).map(async (w) => {
    if (!w.forTask || typeof w.args.task !== 'string') return w
    const named = w.forTask
    return { ...w, forTask: await resolveTask(named).then((t) => t.id, () => named) }
  }))
}

/** `otherwise`: what the route did here before there was a copy (org-threads-v1.ts leaderOnly). */
export function fromCopyOr(otherwise: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isFollower() || !isSelfCall(req)) { void otherwise(req, res, next); return }
    void (async () => {
      const copy = await import('../../core/replication/kinds/threads-follower.js')
      const id = await taskIdOf(req)
      const node = id ? await copy.readCopiedNode(id) : null
      const writes = await writesByTask()
      const thread = req.params.thread === undefined ? undefined : String(req.params.thread)
      if (!node) { needsLeader(res, writes.filter((w) => (id && w.forTask === id) || (thread && w.args.id === thread)).length); return }
      const over = withHeldThreadWrites(node.file, writes)
      const unshown = saidOf(over.unshown, thread)
      // Which tasks keep Threads and how they are shown: the leader's status sync sets these, and none runs here.
      await (await import('../../core/sessions/prompt-inputs.js')).readSwitches()
      const asOf = copy.threadsCopyAsOf()
      const said = { copy: { ...(asOf ? { as_of: new Date(asOf).toISOString() } : {}), ...(node.absent.length ? { absent: node.absent } : {}), ...(unshown.length ? { pending_writes: unshown } : {}) } }
      const sent = res.json.bind(res)
      res.json = (body: unknown) => {
        // A thread this copy does not hold may well be on the leader: another task's, or one opened since.
        if (res.statusCode === 404 && (body as { error?: { code?: unknown } } | null)?.error?.code === 'no_thread') {
          res.json = sent
          needsLeader(res, unshown.filter((w) => w.thread === thread).length)
          return res
        }
        return sent(res.statusCode < 400 && body && typeof body === 'object' ? { ...marked(body as Record<string, unknown>, over.pending), ...said } : body)
      }
      withThreadsCopy(await copySource(writes), () => next())
    })().catch(next)
  }
}
