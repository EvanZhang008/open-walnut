/**
 * Where a thread lives, by its id alone: the lookup behind GET /api/v1/threads/:id/holder
 * (src/web/routes/thread-holder-v1.ts), for a thread id link in text (experiment thread_id_links).
 *
 * Why not the walk thread-popup.ts locateThread made (2026-12-15, a walk on the deployed build: the
 * route answered 503 busy in 4 of 5 rounds for threads that exist; locateThread now calls this): that
 * walk parsed every node's threads in turn until one held the id. Each parse is kept only
 * VIEW_KEEP_MS (threads-sync.ts), so a click a minute after the last one parsed every node again,
 * and on a busy server (its other hosts all away, each one being dialled again) the walk passed the
 * route's 3 s deadline. Nothing in it asked a host: the Threads are this server's own files
 * (tests/web/routes/thread-holder-find.test.ts holds both).
 *
 * So the lookup reads each node only as far as it must: first the node an earlier lookup found the
 * id on, then, in the JSON store, only a node whose stored text names the id is parsed (a thread id
 * is written as it is, never escaped); the rest are passed over unparsed. In the database store the
 * nodes whose rows name the id are read (its index on thread ids), and an id it names on no node is
 * a miss with no walk.
 * A filing still on its way (thread-filings.ts) may be about to write a thread its file does not
 * name yet: while one is pending, a node the text test passed over is read after all, as before.
 */
import fs from 'node:fs/promises'
import { movedAway, type OrgThread } from './threads-model.js'
import { log } from '../../logging/index.js'
import { pendingFilings } from './thread-filings.js'
import { namingThreads } from './threads-named.js'

export interface ThreadHolder { node: string; thread: OrgThread }

/** The node each id was last found on; a few hundred ids at most. */
const REMEMBER_MAX = 500
const remembered = new Map<string, string>()

function remember(id: string, node: string): void {
  remembered.delete(id)
  remembered.set(id, node)
  if (remembered.size > REMEMBER_MAX) remembered.delete(remembered.keys().next().value!)
}

/**
 * The node that holds thread `id` now (never one it moved away from), or null. `skip`: a node not to
 * look on (the viewer's own, as thread-popup.ts locateThread takes it).
 */
export async function findThreadHolder(id: string, skip?: string): Promise<ThreadHolder | null> {
  return (await findThreadHolders([id], skip)).get(id) ?? null
}

/** How long an id no node holds is answered as a miss without a walk (a reply's lines read twice a turn: the Stop check, the turn's end). */
const MISS_KEEP_MS = 2 * 60_000
const misses = new Map<string, number>()
/** A miss counts only for the same node passed over: one that skipped the viewer's own node says nothing of that node. */
const missKey = (id: string, skip?: string): string => `${skip ?? ''}\u0000${id}`

/**
 * The holders of several ids in one pass (a turn's card lines for threads of other nodes): each node
 * is read at most once for all of them. In the database store an id its index names on no node is a
 * miss with no walk, unless a filing is still on its way; a miss is kept for MISS_KEEP_MS, while no
 * filing is pending, so the turn's end does not walk again for what its Stop check found missing.
 */
export function findThreadHolders(ids: readonly string[], skip?: string): Promise<Map<string, ThreadHolder | null>> {
  // One past its week is found as well (threads-named.ts).
  return namingThreads(ids, () => holdersOf(ids, skip))
}
async function holdersOf(ids: readonly string[], skip?: string): Promise<Map<string, ThreadHolder | null>> {
  const out = new Map<string, ThreadHolder | null>()
  const store = await import('./threads-store.js')
  const { useThreadsDb, writeThreadsLeftovers } = await import('./threads-backend.js')
  const { flushNodeExport, threadsJsonFile } = await import('./threads-sync.js')
  const pending = pendingFilings() > 0
  const now = Date.now()
  const left = new Set<string>()
  for (const id of new Set(ids)) {
    if (!pending && (misses.get(missKey(id, skip)) ?? 0) > now) out.set(id, null)
    else left.add(id)
  }
  if (!left.size) return out
  // One parse of a node answers every id it holds.
  const read = new Map<string, Promise<OrgThread[]>>()
  const threadsOf = (node: string): Promise<OrgThread[]> => {
    if (!read.has(node)) read.set(node, store.readThreads(node).then((f) => f.threads))
    return read.get(node)!
  }
  const take = async (node: string, wanted: readonly string[]): Promise<void> => {
    const threads = await threadsOf(node)
    for (const id of wanted) {
      // By its own id, else the thread a merge put it under (OrgThread.was: a merge across nodes leaves no other record there).
      const thread = threads.find((x) => x.id === id && !movedAway(x)) ?? threads.find((x) => !movedAway(x) && !!x.was?.includes(id))
      if (thread) { out.set(id, { node, thread }); left.delete(id); remember(id, node) }
    }
  }
  const nodes = (await store.threadTaskIds()).filter((n) => n !== skip)
  const db = await useThreadsDb()
  // Asked first: the node each id was found on last, and in the database the nodes whose rows name it.
  const indexed = new Map<string, string[]>()
  for (const id of [...left]) {
    const named = db ? await dbNodesHolding(id) : []
    indexed.set(id, named)
    const first = [...new Set([remembered.get(id), ...named])].filter((n): n is string => !!n && nodes.includes(n))
    for (const node of first) if (left.has(id)) await take(node, [id])
  }
  if (db) {
    // An id with a row somewhere and a thread nowhere was merged away: the thread it is under names it in its body.
    const merged = [...left].filter((id) => (indexed.get(id) ?? []).length)
    const naming = merged.length ? await dbNodesNaming(merged) : new Map<string, string[]>()
    for (const [id, found] of naming ?? []) for (const node of found) if (left.has(id) && nodes.includes(node)) await take(node, [id])
    // Bodies that could not be read rule nothing out: those ids stay for the walk over every node below.
    const unread = new Set(naming ? [] : merged)
    // The index names every node a row is on: an id it names on no other node is a miss, unless a filing may still write it.
    for (const id of [...left]) if (!pending && !unread.has(id) && !(indexed.get(id) ?? []).some((n) => n !== skip && !read.has(n))) left.delete(id)
  } else {
    // What the database holds and the files lack goes out to them first (once), as readThreads does.
    await writeThreadsLeftovers()
  }
  const parseAll = db || pending
  for (const node of nodes) {
    if (!left.size) break
    let wanted = [...left]
    if (!parseAll) {
      // A database write of this node whose export still waits (the experiment just went off, its
      // flush not done) goes to the file before the text is asked, as readThreads' own read does.
      await flushNodeExport(node)
      wanted = await textNaming(threadsJsonFile(node), wanted)
      if (!wanted.length) continue
    }
    await take(node, wanted)
  }
  for (const id of ids) {
    if (out.has(id)) continue
    out.set(id, null)
    if (!skip) remembered.delete(id)
    if (!pending) misses.set(missKey(id, skip), now + MISS_KEEP_MS)
  }
  return out
}

/** The nodes whose stored rows hold a thread of this id (indexed: threads-db.ts threads_id). */
async function dbNodesHolding(id: string): Promise<string[]> {
  const { threadsDb } = await import('./threads-db.js')
  try {
    return threadsDb().prepare('SELECT DISTINCT node FROM threads WHERE id = ?').pluck().all(id) as string[]
  } catch {
    return []
  }
}

/** For each id, the nodes whose stored rows name it in a thread's body (every row is read, on a worker thread), or null when that read failed. */
async function dbNodesNaming(ids: readonly string[]): Promise<Map<string, string[]> | null> {
  const { nodesNamingOffThread } = await import('./threads-db.js')
  return nodesNamingOffThread(ids).catch((error: unknown) => {
    log.task.warn('thread holder lookup: the read by body failed, every node is read instead', { ids: ids.length, error: error instanceof Error ? error.message : String(error) })
    return null
  })
}

/** The ids of `ids` a node's stored file names at all (an unreadable file: all of them, read the usual way). */
async function textNaming(file: string, ids: readonly string[]): Promise<string[]> {
  try {
    const text = await fs.readFile(file, 'utf8')
    return ids.filter((id) => text.includes(id))
  } catch {
    return [...ids]
  }
}

export function _forgetThreadHoldersForTesting(): void {
  remembered.clear()
  misses.clear()
}
