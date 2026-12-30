/**
 * The `threads` copy kind: the Threads of the tasks that live on a host, on that host (2026-12-29: in
 * one absence of 51 minutes 69 reads of a session's own Threads were refused on its host, and what it
 * wrote there could not be read back). A task lives on a host when one of its own sessions runs there,
 * and so does every task under it but a held one that runs elsewhere: host-private.ts livingPlaces,
 * the one kind that asks what a host may hold instead of what it must not (`livesHereOnly`).
 *
 * The companion's own machine is such a host (`__cloudbox__`): the companion holds the Threads of the tasks
 * that run there and answers that machine's sessions from them (leader/backup-gateway.ts BOX_THREAD_READS).
 * It goes with a target's choice of the sessions copy: one that keeps no sessions of the leader's keeps none
 * of their Threads.
 *
 * Rows: threads-wire.ts. A round reads a node again only when its version moved (threads-store.ts
 * threadsVersion), a turn of the event loop after each part (threadParts), and only a node of a task that
 * lives on some host. The parts stay as split for the round's puts, for every host of it. An open task there with no threads yet has an empty node row, so its host can say "none"
 * and show the first one made while the leader is away. A node that could not be read rides in `keep`.
 *
 * `window` names how many nodes the leader holds in all (`nodes`), and of how many its task list names the
 * task (`known`): a host's rows go at once when their task moved away or the leader names it no more, and
 * the half rule holds only for a leader that lost its store or its tasks (threads-follower.ts pruned).
 */
import { registerMemoryHolder } from '../../observability/memory-ledger.js'
import { bus, EventNames } from '../../event-bus.js'
import { log } from '../../../logging/index.js'
import { PUT_TIMEOUT_MS, sha12 } from '../kind.js'
import { livingPlaces } from '../host-private.js'
import type { CopyKind } from './copy-kind.js'
import {
  COPIED_TASK_ID_RE, THREADS_KIND_NAME, THREADS_SCHEMA_VERSION, isPartRow, threadParts, threadsRowKey, type ThreadNodeRow, type ThreadPart, type ThreadPartRow, type ThreadsRow,
} from './threads-wire.js'

/**
 * It goes after every other kind of a host (wire-turns.ts): a put is one part of a long thread, about 10 s
 * on the slowest link, and its rounds end after two minutes, so a thread changed meanwhile, and another
 * host, wait no longer than that.
 */
const GOES_LAST = { putBytes: 64 * 1024, roundMs: 120_000 }
/** Part rows kept as split, for the round's puts; past it a put splits its node again, once for all that fits. */
const KEPT_PART_BYTES = 32 * 1024 * 1024
/** They go this long after the last one was used: the round is over (a put waits PUT_TIMEOUT_MS at most). */
const KEPT_PART_MS = 2 * PUT_TIMEOUT_MS

/** A node as last read: its rows as the manifest names them (a part without its words), and their hashes. */
interface CachedNode { version: string | null; rows: ThreadsRow[]; changedAt: string }
const cache = new Map<string, CachedNode>()
const hashOf = new WeakMap<object, string>()
/** The parts split since the last manifest was made, by key: what its puts carry. */
const fresh = new Map<string, ThreadPart>()
let freshBytes = 0
let freshTimer: ReturnType<typeof setTimeout> | null = null
registerMemoryHolder({ name: 'replica.threads-parts', budgetBytes: 2 * KEPT_PART_BYTES, read: () => ({ entries: cache.size + fresh.size, chars: freshBytes }) })
function dropParts(): void {
  fresh.clear()
  freshBytes = 0
  if (freshTimer) clearTimeout(freshTimer)
  freshTimer = null
}
/** Keep `parts` while there is room; false at the first one there is none for. */
function keepParts(parts: readonly ThreadPart[]): boolean {
  if (freshTimer) clearTimeout(freshTimer)
  freshTimer = setTimeout(dropParts, KEPT_PART_MS)
  freshTimer.unref?.()
  for (const p of parts) {
    const key = threadsRowKey(p.row)
    if (fresh.has(key)) continue
    if (freshBytes + p.bytes > KEPT_PART_BYTES) return false
    fresh.set(key, p)
    freshBytes += p.bytes
  }
  return true
}
const unreadOf = new WeakMap<object, string[]>()
const warned = new Set<string>()
let reads = 0

const nextTurn = (): Promise<void> => new Promise((r) => setImmediate(r))

/** A node's rows, read from the store now, and when one of its threads changed last. */
async function readNode(taskId: string): Promise<Omit<CachedNode, 'version'>> {
  const { threadsForCopy } = await import('../../org/threads-store.js')
  reads++
  const file = await threadsForCopy(taskId)
  const rows: ThreadsRow[] = []
  const node: ThreadNodeRow = { t: taskId, threads: [] }
  for (const thread of file.threads) {
    const parts = await threadParts(taskId, thread)
    if (!parts) (node.absent ??= []).push(thread.id)
    else {
      node.threads.push([thread.id, parts.map((p) => p.hash)])
      for (const p of parts) {
        const stub: ThreadPartRow = { t: taskId, th: thread.id, i: p.row.i, messages: [] }
        hashOf.set(stub, p.hash)
        rows.push(stub)
      }
      keepParts(parts)
    }
  }
  hashOf.set(node, sha12(JSON.stringify(node)))
  rows.push(node)
  if (node.absent && !warned.has(taskId)) {
    warned.add(taskId)
    log.session.warn('threads copy: a thread is too large to copy, its host reads it from the leader', { taskId, threadIds: node.absent })
  }
  return { rows, changedAt: file.threads.reduce((last, t) => (t.updatedAt > last ? t.updatedAt : last), '') }
}

/** The tasks that live on any host (host-private.ts says which of them each host gets), the open ones among them, every task the leader names, and a mark that moves with either. */
async function tasksOnHosts(): Promise<{ all: ReadonlySet<string>; open: string[]; named: ReadonlySet<string>; sig: string }> {
  const [tm, st] = await Promise.all([import('../../task-manager.js'), import('../../session-tracker.js')])
  const tasks = (await tm.taskStoreForReplica()).tasks
  const sessions = await st.sessionRowsForReplica()
  const places = await livingPlaces(tasks, sessions)
  const all = new Set<string>()
  const parts: string[] = []
  for (const h of [...places.hosts].filter((h) => h !== '__local__').sort()) {
    const here = [...places.on([h], { tasks: new Set() })]
    for (const id of here) all.add(id)
    parts.push(h, ...here.sort())
    await nextTurn()
  }
  const open = tasks.filter((t) => all.has(t.id) && t.phase !== 'COMPLETE').map((t) => t.id)
  // With no session at all the list says where nothing lives, a store that is lost as much as an empty one.
  return { all, open, named: new Set(sessions.length ? tasks.map((t) => t.id) : []), sig: sha12([...parts, '--', ...open].join('\n')) }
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
  const { all, open, named } = await tasksOnHosts()
  dropParts()
  const read: CachedNode[] = []
  const unread: string[] = []
  const has = new Set(nodes)
  for (const id of nodes) {
    if (!all.has(id)) continue
    const version = await threadsVersion(id).catch(() => null)
    let c = cache.get(id)
    // A version that cannot be told (the file changed a moment ago) is read, and read again next round.
    if (!c || version === null || c.version !== version) {
      try { cache.set(id, c = { version, ...await readNode(id) }) } catch (err) {
        unread.push(id)
        log.session.warn('threads copy: a node could not be read, its host keeps its copy of it', { taskId: id, error: err instanceof Error ? err.message : String(err) })
        continue
      }
    }
    read.push(c)
  }
  // The newest first: a round that is cut, or ends before all is sent, brought what a session most likely reads.
  const out = read.sort((a, b) => (a.changedAt < b.changedAt ? 1 : a.changedAt > b.changedAt ? -1 : 0)).flatMap((c) => c.rows)
  for (const id of open) {
    if (has.has(id) || !COPIED_TASK_ID_RE.test(id)) continue
    const node: ThreadNodeRow = { t: id, threads: [] }
    hashOf.set(node, sha12(JSON.stringify(node)))
    out.push(node)
  }
  for (const id of [...cache.keys()]) if (!has.has(id) || !all.has(id)) cache.delete(id)
  if (unread.length) unreadOf.set(out, unread)
  nodesHeld = { nodes: nodes.length, known: nodes.filter((id) => named.has(id)).length }
  return out
}

/** How many nodes the leader held in all at the last round, and of how many it named the task. */
let nodesHeld = { nodes: 0, known: 0 }

/** The row a put sends: a node row as it is, a part as it was split. Undefined: it changed since, the next round has it. */
async function loadRow(row: ThreadsRow): Promise<ThreadsRow | undefined> {
  if (!isPartRow(row)) return row
  const key = threadsRowKey(row)
  if (!fresh.has(key)) await splitFrom(row)
  const kept = fresh.get(key)
  if (kept) keepParts([kept])
  // Split since the manifest was made: one that differs now changed since, and is not split again to see it.
  return kept?.hash === hashOf.get(row) ? kept?.row : undefined
}

/** The parts of a node from `row` on, split and kept in one go: a host that is new asks for all of them, in this order. */
async function splitFrom(row: ThreadPartRow): Promise<void> {
  const { threadsForCopy } = await import('../../org/threads-store.js')
  const threads = (await threadsForCopy(row.t).catch(() => null))?.threads ?? []
  const first = threads.findIndex((t) => t.id === row.th)
  if (first < 0) return
  for (const [n, thread] of threads.slice(first).entries()) {
    const parts = (await threadParts(row.t, thread))?.slice(n === 0 ? row.i : 0)
    if (!parts || keepParts(parts)) continue
    // No room beside the parts of nodes before this one, which this round has sent: they go. A later thread waits for its own turn.
    if (n === 0) { dropParts(); keepParts(parts) }
    return
  }
}

export const THREADS_KIND: CopyKind<ThreadsRow> = {
  kind: THREADS_KIND_NAME,
  schemaVersion: THREADS_SCHEMA_VERSION,
  key: threadsRowKey,
  hash: (r) => hashOf.get(r) ?? sha12(JSON.stringify(r)),
  loadRow,
  goesLast: GOES_LAST,
  ordered: false,
  digest: true,
  choice: 'sessions',
  owners: (r) => [`task:${r.t}`],
  livesHereOnly: true,
  rows: leaderRows,
  keep: (rows) => unreadOf.get(rows) ?? [],
  window: () => ({ ...nodesHeld }),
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
  dropParts()
  warned.clear()
  reads = 0
}
