/**
 * A host's own read of its Threads while the leader is away (thread_list, thread_get), or the companion's
 * for a session on its own machine (core/leader/backup-gateway.ts BOX_THREAD_READS): the leader's
 * route and view code run here over this host's copy (replication/kinds/threads-follower.ts), inside
 * threads-copy-scope.ts. Only a call this host's own `walnut` made (write-actor.ts isSelfCall): a phone
 * or a browser hears `primary_only`, as before. With no copy of the node, and for a thread no copied
 * node holds, the answer is what it was before there was a copy: `needs_leader {why: threads_need_leader}`,
 * never "no thread".
 *
 * Additive on an answer made here:
 *   `copy` { as_of, absent?, on_top?, pending_writes?, pending_writes_cut? }
 *                               when the copy was last whole on the leader's clock, the threads of this
 *                               node too large to be in it, how many writes of this host's sessions are
 *                               shown or listed on top of it, and what of them
 *                               that the threads shown cannot say exactly (replica/threads-overlay.ts),
 *                               on a list each with its first words (one thread's read has them whole)
 *                               `pending_writes_cut`: how many older ones are kept but not shown here
 *                               (the companion's own machine only, threads-overlay.ts holdRelayedThreadWrites)
 *   `pending: true` on a thread a held write shows on: the leader has not taken it yet
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { isFollower, isHostReplica } from '../../core/server-role.js'
import { CALLER_PROOF_HEADER } from '../../core/approvals/relay-proof.js'
import { NEEDS_LEADER_HEADERS, needsLeaderBody } from '../../core/replication/needs-leader.js'
import { withThreadsCopy, type ThreadsCopySource } from '../../core/org/threads-copy-scope.js'
import { isSelfCall } from '../../replica/write-actor.js'
import { heldThreadWrites, relayedThreadWrites, threadOf, withHeldThreadWrites, writesSig, type HeldThreadWrite, type PendingThreadWrite, type ThreadsOverlayResult } from '../../replica/threads-overlay.js'

const WHY = 'threads_need_leader'
const NOT_HERE = 'This host keeps a copy of the Threads of the tasks that run on it, and this is not among them; your Mac holds the rest and is not answering right now.'

/** The copy as the threads store reads it, with the writes this host still holds over it; `read` gets each node an answer was made from. */
async function copySource(writes: readonly HeldThreadWrite[], read: Map<string, ThreadsOverlayResult>): Promise<ThreadsCopySource> {
  const copy = await import('../../core/replication/kinds/threads-follower.js')
  return {
    ids: copy.copiedThreadNodes,
    file: async (id) => {
      const n = await copy.readCopiedNode(id)
      if (!n) return null
      const over = withHeldThreadWrites(n.file, writes)
      read.set(id, over)
      return over.file
    },
    version: async (id) => { const v = await copy.copiedThreadsVersion(id); return v && `copy:${v}:${writesSig(writes)}` },
  }
}

/** `unshown`: what is held for the threads asked for, so a caller that wrote away is not left to think it was lost. */
function needsLeader(res: Response, unshown: number): void {
  const held = unshown ? ` ${unshown} thread write${unshown === 1 ? '' : 's'} made here for it since ${unshown === 1 ? 'is' : 'are'} kept and run once your Mac is back.` : ''
  res.status(503).set(NEEDS_LEADER_HEADERS).json(needsLeaderBody(WHY, NOT_HERE + held))
}

/**
 * `body` with the mark on each thread a held write shows on. Its new words are filed as a reply only by the
 * leader, so its `unread` would name them "description", a part the leader's answer never has: left out.
 */
function marked(body: Record<string, unknown>, pending: ReadonlySet<string>): Record<string, unknown> {
  const mark = (t: unknown): unknown => (t && typeof t === 'object' && pending.has(String((t as { id?: unknown }).id)) ? { ...withoutFirstPost(t as { unread?: unknown }), pending: true } : t)
  return { ...body, ...(Array.isArray(body.threads) ? { threads: body.threads.map(mark) } : {}), ...(body.thread ? { thread: mark(body.thread) } : {}) }
}

function withoutFirstPost<T extends { unread?: unknown }>(t: T): T {
  return Array.isArray(t.unread) && t.unread.includes('description') ? { ...t, unread: t.unread.filter((x) => x !== 'description') } : t
}

/** A listed write's words on a list, at most: many held writes must not crowd the threads out of the answer. */
const LIST_WORDS_MAX = 200

/**
 * What the threads of an answer cannot say, over every node it was made from (a lead's read carries its
 * subtasks' threads): the asked node's own list, and of another node what is about a thread the answer
 * shows. A write on a thread the answer shows is told by the node that thread is on, never as missing by
 * its writer's; one on a thread it does not show stays in the asked node's list.
 */
function unshownOf(asked: ThreadsOverlayResult, read: ReadonlyMap<string, ThreadsOverlayResult>, shows: (thread: string) => boolean, thread: string | undefined): { list: PendingThreadWrite[]; onTop: number } {
  const all = [asked, ...[...read.values()].filter((r) => r !== asked)]
  const placed = new Set(all.flatMap((r) => [...r.placed.keys()]))
  const said = new Map<string, PendingThreadWrite>()
  for (const r of all) {
    for (const [write, item] of r.listed) {
      const here = !!item.thread && shows(item.thread)
      if (here ? placed.has(write) && !r.placed.has(write) : r !== asked) continue
      said.set(write, item)
    }
  }
  // Everything on a list, on one thread what names it or no thread at all.
  if (thread) for (const [write, w] of said) if (w.thread && w.thread !== thread) said.delete(write)
  const list = [...said.values()].map((w) => (!thread && w.words && w.words.length > LIST_WORDS_MAX ? { ...w, words: `${w.words.slice(0, LIST_WORDS_MAX)}…` } : w))
  const onThreads = all.flatMap((r) => [...r.placed].flatMap(([write, on]) => (on && shows(on) ? [write] : [])))
  return { list, onTop: new Set([...onThreads, ...said.keys()]).size }
}

/** The threads an answer shows: a list's, or its one. */
function threadIdsOf(body: Record<string, unknown>): Set<string> {
  return new Set([...(Array.isArray(body.threads) ? body.threads : []), body.thread].flatMap((t) => { const id = (t as { id?: unknown } | null | undefined)?.id; return typeof id === 'string' ? [id] : [] }))
}

/** The task the URL names, by the task copy; null: this host does not know it. */
async function taskIdOf(req: Request): Promise<string | null> {
  const { resolveTask } = await import('./board-v1.js')
  return resolveTask(String(req.params.id)).then((t) => t.id, () => null)
}

/** The held writes, each under its task's whole id: a call may name its task by a shorter one, read here as the routes read it. */
async function writesByTask(held: readonly HeldThreadWrite[]): Promise<HeldThreadWrite[]> {
  const { resolveTask } = await import('./board-v1.js')
  return Promise.all(held.map(async (w) => {
    if (!w.forTask || typeof w.args.task !== 'string') return w
    const named = w.forTask
    return { ...w, forTask: await resolveTask(named).then((t) => t.id, () => named) }
  }))
}

/** `otherwise`: what the route did here before there was a copy (org-threads-v1.ts leaderOnly). */
export function fromCopyOr(otherwise: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    // A host's copy answers the calls of that host. Any other follower's answers only a call its gateway made for a
    // session on its own machine, with what that machine holds.
    const relayed = isHostReplica() ? undefined : relayedThreadWrites(req.headers[CALLER_PROOF_HEADER])
    if (!isFollower() || !isSelfCall(req) || !(isHostReplica() || relayed)) { void otherwise(req, res, next); return }
    void (async () => {
      const copy = await import('../../core/replication/kinds/threads-follower.js')
      const id = await taskIdOf(req)
      const node = id ? await copy.readCopiedNode(id) : null
      const writes = await writesByTask(relayed?.writes ?? await heldThreadWrites())
      const cut = relayed?.cut
      const thread = req.params.thread === undefined ? undefined : String(req.params.thread)
      if (!node) { needsLeader(res, writes.filter((w) => (id && w.forTask === id) || (thread && threadOf(w) === thread)).length); return }
      const over = withHeldThreadWrites(node.file, writes)
      const read = new Map([[node.file.taskId, over]])
      // Which tasks keep Threads and how they are shown: the leader's status sync sets these, and none runs here.
      await (await import('../../core/sessions/prompt-inputs.js')).readSwitches({ ofLeader: true })
      const asOf = copy.threadsCopyAsOf()
      const said = ({ list: unshown, onTop }: ReturnType<typeof unshownOf>) => ({ copy: { ...(asOf ? { as_of: new Date(asOf).toISOString() } : {}), ...(node.absent.length ? { absent: node.absent } : {}), ...(onTop ? { on_top: onTop } : {}), ...(unshown.length ? { pending_writes: unshown } : {}), ...(cut ? { pending_writes_cut: cut } : {}) } })
      const sent = res.json.bind(res)
      res.json = (body: unknown) => {
        // A thread this copy does not hold may well be on the leader: another task's, or one opened since.
        if (res.statusCode === 404 && (body as { error?: { code?: unknown } } | null)?.error?.code === 'no_thread') {
          res.json = sent
          needsLeader(res, writes.filter((w) => threadOf(w) === thread).length)
          return res
        }
        if (res.statusCode >= 400 || !body || typeof body !== 'object') return sent(body)
        const answer = body as Record<string, unknown>
        const shown = threadIdsOf(answer)
        return sent({ ...marked(answer, new Set([...read.values()].flatMap((r) => [...r.pending]))), ...said(unshownOf(read.get(node.file.taskId) ?? over, read, (id) => shown.has(id), thread)) })
      }
      withThreadsCopy(await copySource(writes, read), () => next())
    })().catch(next)
  }
}
