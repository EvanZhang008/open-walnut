/**
 * The `threads` copy kind: the Threads of the tasks that live on a host, on that host (2026-12-29: in
 * one absence of 51 minutes 69 reads of a session's own Threads were refused on its host, and what it
 * wrote there could not be read back). A task lives on a host when one of its own sessions runs there,
 * and so does every task under it but a held one that runs elsewhere: host-private.ts tasksLivingOn,
 * the one kind that asks what a host may hold instead of what it must not (`livesHereOnly`).
 *
 * Hosts only. The companion keeps no Threads (gate.ts COMPANION_COPY_KINDS): it is never sent the kind,
 * and refuses it. It goes with a host's choice of the sessions copy: a host that keeps no sessions of
 * the leader's keeps none of their Threads.
 *
 * Rows: threads-wire.ts. A round reads a node again only when its version moved (threads-store.ts
 * threadsVersion), a turn of the event loop between threads, and only a node of a task that lives on
 * some host. An open task there with no threads yet has an empty node row, so its host can say "none"
 * and show the first one made while the leader is away. A node that could not be read rides in `keep`.
 *
 * `window` names how many nodes the leader holds in all: a host's rows go at once when their task moved
 * away or the leader names it no more, and the half rule holds only for a leader that has fewer nodes
 * than the host has copies of (it lost its store).
 */
import { bus, EventNames } from '../../event-bus.js'
import { log } from '../../../logging/index.js'
import { sha12 } from '../kind.js'
import { normalizeHostKey } from '../../host-key.js'
import { tasksLivingOn } from '../host-private.js'
import type { CopyKind } from './copy-kind.js'
import {
  COPIED_TASK_ID_RE, THREADS_KIND_NAME, THREADS_SCHEMA_VERSION, isPartRow, threadParts, threadsRowKey, type ThreadNodeRow, type ThreadPartRow, type ThreadsRow,
} from './threads-wire.js'

/** Part rows kept from the read that made them, for the round's puts; past it a put reads its node again. */
const KEPT_PART_BYTES = 32 * 1024 * 1024

/** A node as last read: its rows as the manifest names them (a part without its words), and their hashes. */
interface CachedNode { version: string | null; rows: ThreadsRow[] }
const cache = new Map<string, CachedNode>()
const hashOf = new WeakMap<object, string>()
/** The parts read in the last round, by key: what its puts most likely carry. */
let fresh = new Map<string, ThreadPartRow>()
let freshBytes = 0
const unreadOf = new WeakMap<object, string[]>()
const warned = new Set<string>()
let reads = 0

const nextTurn = (): Promise<void> => new Promise((r) => setImmediate(r))

/** A node's rows, read from the store now. A turn of the loop between threads: one may take a few ms. */
async function readNode(taskId: string): Promise<ThreadsRow[]> {
  const { threadsForCopy } = await import('../../org/threads-store.js')
  reads++
  const file = await threadsForCopy(taskId)
  const rows: ThreadsRow[] = []
  const node: ThreadNodeRow = { t: taskId, threads: [] }
  for (const thread of file.threads) {
    const parts = threadParts(taskId, thread)
    if (!parts) (node.absent ??= []).push(thread.id)
    else {
      node.threads.push([thread.id, parts.map((p) => p.hash)])
      for (const p of parts) {
        const stub: ThreadPartRow = { t: taskId, th: thread.id, i: p.row.i, messages: [] }
        hashOf.set(stub, p.hash)
        rows.push(stub)
        if (freshBytes + p.bytes <= KEPT_PART_BYTES) { fresh.set(threadsRowKey(p.row), p.row); hashOf.set(p.row, p.hash); freshBytes += p.bytes }
      }
    }
    await nextTurn()
  }
  hashOf.set(node, sha12(JSON.stringify(node)))
  rows.push(node)
  if (node.absent && !warned.has(taskId)) {
    warned.add(taskId)
    log.session.warn('threads copy: a thread is too large to copy, its host reads it from the leader', { taskId, threadIds: node.absent })
  }
  return rows
}

/** The tasks that live on any host (host-private.ts says which of them each host gets), the open ones among them, and a mark that moves with either. */
async function tasksOnHosts(): Promise<{ all: ReadonlySet<string>; open: string[]; sig: string }> {
  const [tm, st] = await Promise.all([import('../../task-manager.js'), import('../../session-tracker.js')])
  const tasks = (await tm.taskStoreForReplica()).tasks
  const sessions = await st.sessionRowsForReplica()
  const hosts = [...new Set(sessions.map((s) => normalizeHostKey(s.host)))].filter((h) => h !== '__local__')
  const all = new Set<string>()
  const parts: string[] = []
  for (const h of hosts.sort()) {
    const here = [...tasksLivingOn(tasks, sessions, [h], { tasks: new Set() })]
    for (const id of here) all.add(id)
    parts.push(h, ...here.sort())
    await nextTurn()
  }
  const open = tasks.filter((t) => all.has(t.id) && t.phase !== 'COMPLETE').map((t) => t.id)
  return { all, open, sig: sha12([...parts, '--', ...open].join('\n')) }
}

/** A session that moved, started or was archived, and a task made, completed or put under another, are read this long after (a burst is one read). */
const PLACES_WATCH_MS = 2_000

/** `soon` when a task lives on another host than before: no write of a thread says so, and an ordinary task is in no other watch. */
function watchPlaces(soon: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let last: string | null = null
  const look = async (): Promise<void> => {
    const { sig } = await tasksOnHosts()
    if (last !== null && sig !== last && !stopped) soon()
    last = sig
  }
  const later = (): void => {
    if (timer || stopped) return
    timer = setTimeout(() => { timer = null; void look().catch(() => {}) }, PLACES_WATCH_MS)
    timer.unref?.()
  }
  const name = `threads-copy-places-${Math.random().toString(36).slice(2, 10)}`
  bus.subscribe(name, (event) => { if (event.name.startsWith('task:')) later() }, { global: true, interest: ['task:'] })
  let offSessions: (() => void) | null = null
  void import('../../session-tracker.js').then(({ onSessionStoreWrite }) => { if (!stopped) offSessions = onSessionStoreWrite(later) })
  void look().catch(() => {})
  return () => { stopped = true; if (timer) clearTimeout(timer); offSessions?.(); bus.unsubscribe(name) }
}

async function leaderRows(): Promise<ThreadsRow[]> {
  const { threadTaskIds, threadsVersion } = await import('../../org/threads-store.js')
  const nodes = (await threadTaskIds()).filter((id) => COPIED_TASK_ID_RE.test(id))
  const { all, open } = await tasksOnHosts()
  fresh = new Map()
  freshBytes = 0
  const out: ThreadsRow[] = []
  const unread: string[] = []
  const has = new Set(nodes)
  for (const id of nodes) {
    if (!all.has(id)) continue
    const version = await threadsVersion(id).catch(() => null)
    let c = cache.get(id)
    // A version that cannot be told (the file changed a moment ago) is read, and read again next round.
    if (!c || version === null || c.version !== version) {
      try { cache.set(id, c = { version, rows: await readNode(id) }) } catch (err) {
        unread.push(id)
        log.session.warn('threads copy: a node could not be read, its host keeps its copy of it', { taskId: id, error: err instanceof Error ? err.message : String(err) })
        continue
      }
    }
    for (const r of c.rows) out.push(r)
  }
  for (const id of open) {
    if (has.has(id) || !COPIED_TASK_ID_RE.test(id)) continue
    const node: ThreadNodeRow = { t: id, threads: [] }
    hashOf.set(node, sha12(JSON.stringify(node)))
    out.push(node)
  }
  for (const id of [...cache.keys()]) if (!has.has(id) || !all.has(id)) cache.delete(id)
  if (unread.length) unreadOf.set(out, unread)
  nodesHeld = nodes.length
  return out
}

/** How many nodes the leader held in all at the last round. */
let nodesHeld = 0

/** The row a put sends: a node row as it is, a part as the round read it, or read again. Undefined: it changed since, the next round has it. */
async function loadRow(row: ThreadsRow): Promise<ThreadsRow | undefined> {
  if (!isPartRow(row)) return row
  const want = hashOf.get(row)
  const kept = fresh.get(threadsRowKey(row))
  if (kept && hashOf.get(kept) === want) return kept
  const { threadsForCopy } = await import('../../org/threads-store.js')
  const thread = (await threadsForCopy(row.t).catch(() => null))?.threads.find((t) => t.id === row.th)
  const part = thread && threadParts(row.t, thread)?.[row.i]
  return part && part.hash === want ? part.row : undefined
}

export const THREADS_KIND: CopyKind<ThreadsRow> = {
  kind: THREADS_KIND_NAME,
  schemaVersion: THREADS_SCHEMA_VERSION,
  key: threadsRowKey,
  hash: (r) => hashOf.get(r) ?? sha12(JSON.stringify(r)),
  loadRow,
  ordered: false,
  digest: true,
  choice: 'sessions',
  owners: (r) => [`task:${r.t}`],
  livesHereOnly: true,
  rows: leaderRows,
  keep: (rows) => unreadOf.get(rows) ?? [],
  window: () => ({ nodes: nodesHeld }),
  // Every write of the store, one that changes no card included (threads-written.ts), and the changes the bus names.
  watch: (soon) => {
    const name = `threads-copy-${Math.random().toString(36).slice(2, 10)}`
    let stopped = false
    let stopWritten: (() => void) | null = null
    const stopPlaces = watchPlaces(soon)
    bus.subscribe(name, () => soon(), { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
    void import('../../org/threads-written.js').then(({ onThreadsWritten }) => { if (!stopped) stopWritten = onThreadsWritten(() => soon()) })
    return () => { stopped = true; stopPlaces(); stopWritten?.(); bus.unsubscribe(name) }
  },
}

/** Tests only: how many nodes were read since the last reset. */
export function _threadsCopyReadsForTesting(): number { return reads }

/** Tests only. */
export function _resetThreadsKindForTesting(): void {
  cache.clear()
  fresh = new Map()
  freshBytes = 0
  warned.clear()
  reads = 0
}
