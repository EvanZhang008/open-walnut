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
 * nodes whose rows name the id are read first (its index on thread ids), then the rest, as before.
 * A filing still on its way (thread-filings.ts) may be about to write a thread its file does not
 * name yet: while one is pending, a node the text test passed over is read after all, as before.
 */
import fs from 'node:fs/promises'
import { movedAway, type OrgThread } from './threads-model.js'
import { pendingFilings } from './thread-filings.js'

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
  const store = await import('./threads-store.js')
  const { useThreadsDb, writeThreadsLeftovers } = await import('./threads-backend.js')
  const { flushNodeExport, threadsJsonFile } = await import('./threads-sync.js')
  const holds = async (node: string): Promise<ThreadHolder | null> => {
    const thread = (await store.readThreads(node)).threads.find((x) => x.id === id && !movedAway(x))
    return thread ? { node, thread } : null
  }
  const nodes = (await store.threadTaskIds()).filter((n) => n !== skip)
  const db = await useThreadsDb()
  // Asked first: the node the id was found on last, and in the database the nodes whose rows name it.
  const first = [...new Set([remembered.get(id), ...(db ? await dbNodesNaming(id) : [])])].filter((n): n is string => !!n && nodes.includes(n))
  for (const node of first) {
    const hit = await holds(node)
    if (hit) { remember(id, node); return hit }
  }
  // What the database holds and the files lack goes out to them first (once), as readThreads does.
  if (!db) await writeThreadsLeftovers()
  const parseAll = db || pendingFilings() > 0
  for (const node of nodes) {
    if (first.includes(node)) continue
    if (!parseAll) {
      // A database write of this node whose export still waits (the experiment just went off, its
      // flush not done) goes to the file before the text is asked, as readThreads' own read does.
      await flushNodeExport(node)
      if (!(await textNames(threadsJsonFile(node), id))) continue
    }
    const hit = await holds(node)
    if (hit) { remember(id, node); return hit }
  }
  if (!skip) remembered.delete(id)
  return null
}

/** The nodes whose stored rows hold a thread of this id (indexed: threads-db.ts threads_id). */
async function dbNodesNaming(id: string): Promise<string[]> {
  const { threadsDb } = await import('./threads-db.js')
  try {
    return threadsDb().prepare('SELECT DISTINCT node FROM threads WHERE id = ?').pluck().all(id) as string[]
  } catch {
    return []
  }
}

/** Whether a node's stored file names `id` at all (an unreadable file: read it the usual way). */
async function textNames(file: string, id: string): Promise<boolean> {
  try {
    return (await fs.readFile(file, 'utf8')).includes(id)
  } catch {
    return true
  }
}

export function _forgetThreadHoldersForTesting(): void {
  remembered.clear()
}
