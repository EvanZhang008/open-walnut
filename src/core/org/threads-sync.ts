/**
 * The Threads database and the JSON files beside it (threads-backend.ts): reads and writes of a
 * node in the database, each node written back to its file, and a file changed outside read back in.
 *
 *  - Written back: a node that changed is written to `org/threads/<taskId>.json` in the old format
 *    (all the threads it holds), at most once every ten minutes per node, and every waiting node at shutdown
 *    and when the experiment is turned off. The text's hash, mtime and size are kept (thread_nodes),
 *    and a node stays marked dirty until its file holds it, so a crash writes it at the next start.
 *  - Read back in: before a node is used, its file's stat is compared with what was kept (once per
 *    read for a read, read-scope.ts; every time for a write); a file whose
 *    text changed (an older build, a sync pull, a hand edit) replaces the node's rows: the file wins.
 *    When the database also held changes not yet in that file, the two are merged by thread instead
 *    (threads-merge.ts), the database's copy saved first to org/threads-backup/conflicts/. A file that
 *    is gone is written again from the database; one that does not parse is overwritten.
 *  - Stopping: once the server stops, every write goes to its file before the call returns.
 *
 * Every call touches one node. The mutation runs synchronously inside one transaction, so two
 * writers of a node never interleave (only this server writes Threads). The transaction takes the
 * database's write lock at its BEGIN (threads-db.ts open), so a connection of another process, or
 * of another thread here, cannot commit between what a write reads and what it stores.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { isSqliteBusy } from '../../lib/sqlite.js'
import { withFileLock } from '../../utils/file-lock.js'
import { writeTextFile } from '../../utils/fs.js'
import { dbNodes, dirtyNodes, isOwnWrite, holdsPastWeek, loadNode, markDirty, markParents, nodeRow, noteOwnWrite, pastWeekIds, pastWeekHolding, readEveryNodeOffThread, readNodeForCheck, readStored, replaceNode, setJsonMark, snapshotOf, storedNode, storedThread, threadsDb, threadsDbCloses, threadsDbGeneration, positionsOf, unchangedText, writeNode, writeThread, type NodeRows, type NodeSnapshot } from './threads-db.js'
import { BOOT_DECODE_SLICE_MS, yieldLoopTurn, yieldPastTimersAndIo } from '../task-store-load.js'
import { disarmThreadsBootRead, threadsBootHoldGivenUp, threadsBootReadArmed, threadsBootReadGate } from './threads-boot-arm.js'
import { mergeThreadsConflict, withMessagesOf } from './threads-merge.js'
import { inSight, namesIt, writeBeside } from './threads-week.js'
import { CLOSED_KEEP_MS, closedSinceMs, normalizeThreads, ThreadError, type OrgThread, type ThreadsFile } from './threads-model.js'
import { copyCallerCounter, registerMemoryHolder, OBJECT_BYTES, jsonCellCount } from '../observability/memory-ledger.js'
import { freezeReadForTests } from './frozen-read.js'
import { forgetLooks, noteListed, noteLook, recentListing, recentLook } from './threads-file-looks.js'
import { inReadScope, onceInRead } from '../read-scope.js'

export const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export const threadsDir = (): string => path.join(WALNUT_HOME, 'org', 'threads')

/** A node's JSON file; a task id that could name another path is refused. */
export function threadsJsonFile(taskId: string): string {
  if (!TASK_ID_RE.test(taskId)) throw new ThreadError('bad_input', 400, `Invalid task id: ${taskId}`)
  return path.join(threadsDir(), `${taskId}.json`)
}

/** The nodes that have a JSON file. `sure`: a folder that cannot be listed now (too many open files) throws; only one that is not there has none. */
export async function jsonNodes({ sure = false }: { sure?: boolean } = {}): Promise<string[]> {
  const names = await fs.readdir(threadsDir()).catch((err: NodeJS.ErrnoException) => { if (sure && err.code !== 'ENOENT') throw err; return [] as string[] })
  return names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter((id) => TASK_ID_RE.test(id))
}

export const sha256 = (text: string): string => crypto.createHash('sha256').update(text).digest('hex')

/** A JSON file's text as a node's threads (an empty file reads as none, as readJsonFile does). */
export function parseThreadsText(text: string, node: string): ThreadsFile {
  return normalizeThreads(text.trim() ? JSON.parse(text) : null, node)
}

const TEST_PROCESS = !!(process.env.VITEST || process.env.VITEST_WORKER_ID || process.env.NODE_ENV === 'test')
/**
 * The least time between two writes of one node's file. Nothing reads these files while the
 * database is on (a replica holds no Threads, threads-store.ts; git-sync only carries them): they
 * are for an older build and for the experiment turned off, and both are served by the write at
 * shutdown, the write when the experiment goes off, and the dirty marks a crash leaves for the next
 * start. One minute until 2026-12-09, when these files took 14 MiB in 36 writes in ten minutes
 * on the Mac (each the node's every thread, written whole), on a day the server wrote 89 GiB.
 * What ten minutes costs: an older build started right after a crash reads files up to ten
 * minutes behind, and the database's later changes are merged in when this build runs again.
 */
const EXPORT_EVERY_MS = 10 * 60_000
let exportEveryOverride: number | undefined
let stopping = false
function exportEveryMs(): number {
  if (stopping) return 0
  if (exportEveryOverride !== undefined) return exportEveryOverride
  const env = TEST_PROCESS ? Number(process.env.WALNUT_THREADS_EXPORT_MS) : NaN
  return Number.isFinite(env) && env >= 0 ? env : EXPORT_EVERY_MS
}

// What waits to be written, per node; kept for one open of the database (a test's wiped home starts over).
let stateGen = -1
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const lastAt = new Map<string, number>()
const chains = new Map<string, Promise<void>>()
const writing = new Set<string>()
const changes = new Map<string, number>()
/** The database writes under way: a JSON read or write after the experiment went off waits for its node's. */
const inflight = new Set<{ node: string; done: Promise<unknown> }>()
const writesOf = (node?: string) => [...inflight].filter((w) => node === undefined || w.node === node).map((w) => w.done)

/** Moves at every forget(), and when another connection's commit was found (otherConnectionWrote): a version mark (dbThreadsVersion) from before it never matches one after. */
let changesEpoch = 0

function forget(): void {
  changesEpoch++
  // Its rows are the old file's: nothing of them is put in the cache, and whoever waits goes on.
  endBootRead()
  ownMoves.clear()
  for (const t of timers.values()) clearTimeout(t)
  timers.clear(); lastAt.clear(); chains.clear(); writing.clear(); changes.clear(); inflight.clear(); cache.clear(); cacheChars = 0; letGoAt.clear()
  evictedSaidAt = -Infinity; evictedSince = 0
  heldSaid = false
  versionThisTurn = undefined
  forgetLooks()
  if (viewSweep) clearTimeout(viewSweep)
  viewSweep = undefined
}

function fresh(): void {
  threadsDb()
  const gen = threadsDbGeneration()
  if (gen === stateGen) return
  forget()
  stateGen = gen
}

/** For tests: this module as a new process finds it (nothing waiting, nothing cached), the database rows kept. */
export function _forgetThreadsSyncForTesting(): void {
  forget()
  stateGen = -1
  stopping = false
  disarmThreadsBootRead()
  bootSliceMs = BOOT_DECODE_SLICE_MS
  bootSliceGate = undefined
  Object.assign(loadStats, { inPlace: 0, bootReads: 0, seeded: 0, left: 0, over: 0, failed: 0, decoded: 0, held: 0, stale: 0, dropped: 0, order: [] })
  slowBootWaitMs = SLOW_BOOT_WAIT_MS
  cacheBound = CACHE_CHARS
}

function changed(node: string): void {
  changes.set(node, (changes.get(node) ?? 0) + 1)
  scheduleExport(node)
}

const statOf = async (p: string): Promise<import('node:fs').Stats | null | 'unknown'> => {
  try { return await fs.stat(p) } catch (err) { return (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? null : 'unknown' }
}

/** Per node, how many times this module set its file's mark or wrote the file (a read's stat from before one is not used after it). */
const ownMoves = new Map<string, number>()
function moved(node: string): void { ownMoves.set(node, (ownMoves.get(node) ?? 0) + 1) }

/**
 * A read's stat of a node's file: one per read (read-scope.ts), so the node's file read many times
 * in one Threads read is asked about once (2026-12-15: about 25 awaited stats per read of Main's
 * Threads quiet, 48 under load, each a trip to the thread pool). Each new read stats again.
 */
const statForRead = (node: string, p: string) => onceInRead(`threads-file\u0000${p}`, `${changesEpoch}:${stateGen}:${ownMoves.get(node) ?? 0}`, async () => {
  // When the look began, for its note (threads-file-looks.ts noteLook), whichever caller in the read takes it.
  const at = Date.now()
  return { at, st: await statOf(p) }
})

/**
 * The nodes a read is about to take, their files' stats all sent at once (one wait for the thread
 * pool instead of one per node), for the reads after it in the same read scope. Outside a scope it
 * does nothing (nothing would keep them).
 */
export async function dbPrefetchFileChecks(nodes: Iterable<string>): Promise<void> {
  if (!inReadScope()) return
  fresh()
  // A node a read would take a recent look of (threads-file-looks.ts) needs no stat.
  const wanted = [...new Set(nodes)].filter((n) => TASK_ID_RE.test(n) && !writing.has(n) && !recentLook(n))
  await Promise.all(wanted.map((n) => statForRead(n, threadsJsonFile(n))))
}

/** Threads with one id kept once (the first), as the database holds them; a hand edit may repeat one. */
function onceEach(node: string, file: ThreadsFile): ThreadsFile {
  const seen = new Set<string>()
  const threads = file.threads.filter((t) => !seen.has(t.id) && !!seen.add(t.id))
  if (threads.length === file.threads.length) return file
  log.task.warn('org threads: a threads file names a thread twice; the first is kept', { node, dropped: file.threads.length - threads.length })
  return { ...file, threads }
}

/** The database keeps its copy over a file it cannot take, and writes it out again. */
function keepOurs(node: string, mark: { hash: string; mtime: number; size: number }, why: string, error?: unknown): void {
  setJsonMark(node, mark)
  moved(node)
  markDirty(node)
  changed(node)
  log.task.warn(`org threads: a threads file changed outside ${why}; the database keeps its copy`, { node, ...(error ? { error: error instanceof Error ? error.message : String(error) } : {}) })
}

/**
 * Read a node's file back in when it changed outside since this store last read or wrote it. Never
 * throws. `recentOk`: a read, which takes a recent look (threads-file-looks.ts). `read`: a read's
 * stat, once per read (statForRead); a write's check stats every time.
 */
export async function syncFromJson(node: string, opts: { recentOk?: true; read?: true } = {}): Promise<void> {
  fresh()
  if (writing.has(node)) return
  // A read takes a recent look (threads-file-looks.ts): 143k looks in ten minutes after a wake.
  if (opts.recentOk && recentLook(node)) return
  const p = threadsJsonFile(node)
  const row = nodeRow(node)
  const look = opts.read ? await statForRead(node, p) : { at: Date.now(), st: await statOf(p) }
  const { at: lookedAt, st } = look
  // A file this server cannot look at now (permissions, I/O): nothing is decided on it.
  if (st === 'unknown') return
  if (!st) {
    if (row?.hash) {
      setJsonMark(node, { hash: null, mtime: null, size: null })
      moved(node)
      markDirty(node)
      changed(node)
      log.task.warn('org threads: a threads file was gone; written again from the database', { node })
    } else noteLook(node, lookedAt)
    return
  }
  if (row?.hash && row.mtime === st.mtimeMs && row.size === st.size) { noteLook(node, lookedAt); return }
  let text: string
  try { text = await fs.readFile(p, 'utf8') } catch { return }
  if (writing.has(node)) return
  const hash = sha256(text)
  const mark = { hash, mtime: st.mtimeMs, size: st.size }
  // Checked again after the read: another call may have read this same text in meanwhile.
  // Or it is this store's own write, cut off before its mark: the changes made here since stay.
  if (nodeRow(node)?.hash === hash || isOwnWrite(node, hash)) { setJsonMark(node, mark); moved(node); noteLook(node, lookedAt); return }
  let file: ThreadsFile
  try {
    file = onceEach(node, parseThreadsText(text, node))
  } catch (err) {
    keepOurs(node, mark, 'does not parse', err)
    return
  }
  // An empty file (a write cut short) never empties a node the database holds threads of.
  if (!text.trim() && storedNow(node).threads.length) { keepOurs(node, mark, 'is empty'); return }
  // Changes here not yet in the file: merged by thread, never dropped whole, the database's copy saved first.
  let fromDb = 0
  let merge: { saved: string } | null = null
  const ours = nodeRow(node)?.dirty ? storedNow(node) : null
  if (ours?.threads.length) {
    const saved = await saveConflictCopy(node, ours).catch((err) => {
      log.task.warn('org threads: the database copy was not set aside before a merge', { node, error: err instanceof Error ? err.message : String(err) })
      return ''
    })
    if (writing.has(node) || nodeRow(node)?.hash === hash) return
    merge = { saved }
  }
  try {
    threadsDb().transaction(() => {
      if (merge) {
        // Merged with the node as this transaction finds it, under its write lock (it begins
        // IMMEDIATE, threads-db.ts open): the rows the merge starts from are the rows it replaces.
        const merged = mergeThreadsConflict(file, current(node).file)
        file = merged.file
        fromDb = merged.fromDb
      }
      replaceNode(node, file, mark)
      if (fromDb) markDirty(node)
    })()
    moved(node)
  } catch (err) {
    keepOurs(node, mark, 'was not taken in', err)
    return
  }
  if (merge) log.task.warn('org threads: a threads file changed outside while changes here waited for it; merged by thread', { node, fromDatabase: fromDb, saved: merge.saved })
  dropCache(node)
  noteFileTakenIn()
  noteLook(node, lookedAt)
  if (fromDb) changed(node)
  else changes.set(node, (changes.get(node) ?? 0) + 1)
  if (row && !fromDb) log.task.info('org threads: a threads file changed outside; read back in', { node, threads: file.threads.length })
}

/** The database's copy of a node, set aside before a merge changes it: its path. */
async function saveConflictCopy(node: string, file: ThreadsFile): Promise<string> {
  const p = path.join(WALNUT_HOME, 'org', 'threads-backup', 'conflicts', `${node}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  await writeTextFile(p, JSON.stringify(file, null, 2) + '\n')
  return p
}

/** Write a node to its file soon: at once when it was not written in the last EXPORT_EVERY_MS, else when that time is up. */
export function scheduleExport(node: string, minWait = 0): void {
  fresh()
  if (timers.has(node)) return
  const gen = stateGen
  const last = lastAt.get(node)
  const wait = Math.max(minWait, last === undefined ? 0 : last + exportEveryMs() - Date.now())
  const timer = setTimeout(() => {
    timers.delete(node)
    if (gen === threadsDbGeneration()) void runExport(node)
  }, wait)
  timer.unref?.()
  timers.set(node, timer)
}

const RETRY_MS = 30_000

function runExport(node: string): Promise<void> {
  const run = (chains.get(node) ?? Promise.resolve())
    .then(() => exportNow(node))
    .catch((err) => {
      log.task.warn('org threads: a threads file was not written; trying again', { node, error: err instanceof Error ? err.message : String(err) })
      try { scheduleExport(node, RETRY_MS) } catch { /* the database is gone: the next start writes it */ }
    })
  chains.set(node, run)
  void run.finally(() => { if (chains.get(node) === run) chains.delete(node) })
  return run
}

async function exportNow(node: string): Promise<void> {
  const gen = stateGen
  const closes = threadsDbCloses()
  fresh()
  if (gen !== stateGen) return
  lastAt.set(node, Date.now())
  if (!nodeRow(node)?.dirty) return
  // The node's turn in a boot read first: storedNow below would load its rows in place. Only while
  // the experiment is on: off, a crash's changes go out to their files here (threads-backend.ts
  // writeThreadsLeftovers) and nothing else reads the database, so the node loads in place as it
  // always did, and no read of every node is started or waited for. Not while the server stops: its
  // last writes wait for nothing.
  const boot = !stopping && bootReadInReach() && (await experimentOn()) ? bootReadOf(node) : undefined
  if (boot) await boot
  // A file changed outside wins over what waits here.
  await syncFromJson(node)
  if (!nodeRow(node)?.dirty) return
  const seen = changes.get(node) ?? 0
  // Every reply whole, also where the database keeps it once (thread-answer-refs.ts): the file is what
  // an older build and the JSON mode read.
  // And every closed thread past its week, which no reader sees: the file holds all the node does.
  const text = JSON.stringify(holdsPastWeek(node) ? readNodeForCheck(node) : storedNow(node), null, 2) + '\n'
  const p = threadsJsonFile(node)
  writing.add(node)
  let outside = false
  try {
    await withFileLock(p, async () => {
      // Under the lock an older build's writer also takes: a file it changed since is not overwritten.
      const row = nodeRow(node)
      const st = await statOf(p)
      if (st === 'unknown') throw new Error('the threads file cannot be read')
      if (st && !(row?.hash && row.mtime === st.mtimeMs && row.size === st.size)
        && sha256(await fs.readFile(p, 'utf8')) !== row?.hash) { outside = true; return }
      // The database was closed while this waited: the file is no longer this open's to write (the node stays dirty).
      if (closes !== threadsDbCloses()) return
      const hash = sha256(text)
      noteOwnWrite(node, hash)
      await writeTextFile(p, text)
      moved(node)
      const after = await fs.stat(p)
      if (gen !== threadsDbGeneration()) return
      setJsonMark(node, { hash, mtime: after.mtimeMs, size: after.size }, { clearDirty: (changes.get(node) ?? 0) === seen })
      moved(node)
    })
  } finally {
    writing.delete(node)
  }
  if (outside) await syncFromJson(node)
}

/** Every node still marked dirty (a crash before its write) goes out to its file. */
export function exportDirtyNodes(): void {
  for (const node of dirtyNodes()) scheduleExport(node)
}

/** Write every waiting node now (shutdown, the experiment turned off). Never opens the database for it. */
export async function flushThreadsExports(): Promise<void> {
  if (stateGen < 0) return
  try { fresh() } catch { return }
  await Promise.allSettled(writesOf())
  const nodes = new Set([...timers.keys(), ...dirtyNodes()])
  for (const node of nodes) { clearTimeout(timers.get(node)); timers.delete(node) }
  await Promise.all([...[...nodes].map(runExport), ...chains.values()])
}

/**
 * The server stops: every write from now on goes to its file before its call returns (no
 * wait a timer at exit would never end), and every waiting node is written now. stopServer calls it
 * before the HTTP close, and flushThreadsExports after it.
 */
export async function stopThreadsExports(): Promise<void> {
  stopping = true
  // A boot read under way is given up: the last writes and their files wait for nothing.
  endBootRead()
  await flushThreadsExports()
}

/** A server starts in this process (a test's restart): writes go back to waiting their turn. */
export function noteThreadsRunning(): void {
  stopping = false
}

// ── The boot read: a server's first read of every node, its rows read on a worker thread ──
//
// The cache below is memory only, so a start finds it empty, and the first pass over every node (the
// thread follow pass, the choice and letter thread syncs, the reply sweep, the thread index sync)
// loaded every node in place: the pass sends every node's file check at once (dbPrefetchFileChecks),
// so nothing it awaits between two nodes gives the loop a turn, and all the loads were one hold.
// 2026-12-17, the Mac's server: 250 to 701 ms at each of 12 starts (5,664 ms in all), the heaviest
// stack of a start's first ten minutes; 227 nodes, 13 M chars of JSON, one node 3.7 MB of it, single
// statements of 23 to 198 ms, so a turn between nodes would not have been enough.
//
// A server's start arms it (threads-boot-arm.ts: startServer, once it holds the instance lock); the
// first read or write of a node after that starts it, and so does an export while the experiment is
// on (a crash's changes going out to their files at the start). While the start's hold says the
// server it took over from still runs, it is not started, and a node used then loads in place.
// The rows of every node are read on a worker thread from one snapshot
// (threads-db.ts readEveryNodeOffThread) and decoded here a thread at a time, in slices, by
// loadNode itself; each node is then put in the cache exactly as a read's load in place leaves it
// (its texts, its places, the readers' view), so every read and write after it runs as before.
//
// Before a node's turn: its read, write or export waits for that node only (bootReadOf), and a
// node somebody waits for is decoded before the rest, so a reader's wait is the worker's read and
// its own node, however many nodes there are. What keeps it right is not the wait: from the
// moment the read starts, every change of a node's rows or cache entry here (a write, a file
// changed outside taken in, the sweep's delete, a load in place: keepCache, dropCache) notes the
// node, and a noted node is never put in the cache from the snapshot. A node is whole in the
// cache or not there, and then it loads in place, as before.
//
// A read that fails (a worker that does not start, a busy or missing file, lost rows, no answer in
// THREADS_BOOT_READ_DEADLINE_MS), a reopened database and a stopping server end it: whoever waits
// goes on, and each node not yet in the cache loads in place. A reopened database and a stop do not
// end the worker: it reads on to its end, holds nobody, and its answer is dropped.
//
// Another process may still write the file (a stopping server lets go of the instance lock before
// its last writes, and nothing a start checks says it is done), and its commits are not noted
// here. So a node the read put in the cache stands for the node's rows only while no other
// connection has committed since the read began (PRAGMA data_version on the loop's connection,
// which moves for every other connection's commit and never for one made here). This check is the
// guard, at every kind of start; the start's hold (threads-boot-arm.ts) only spares a handover a
// read it would throw away. The store asks before it puts a node in, and at each use of such a
// node for as long as the entry is the read's: until this server writes the node or loads it in
// place. A read asks at most once until the loop's next immediate phase (a pass over every node
// asks once, not once a node; an await that ends in a microtask, or I/O that ends in the same
// iteration, is still that once), so a read may be an iteration behind another process. Whatever
// stores something asks anew: a write inside its transaction (mutateNow, current), which holds
// the write lock from its BEGIN (threads-db.ts open: IMMEDIATE), so no commit can come between
// that look and the rows the write stores; an export, and a merge of a file changed outside
// (storedNow). Once the number moved, the read ends, every entry that is still the read's goes,
// whoever read it meanwhile, and every node's version mark moves (dbThreadsVersion): each node
// loads in place when it is next used, from the rows as they are then. What moves the number and
// what does not is held in tests/lib/sqlite-data-version.test.ts (this server's own commits and
// the checkpointer's PASSIVE checkpoints do not).
//
// Known limits of that check:
//  - It covers the entries a boot read made, and no other. An entry this server made by a load in
//    place or by a write of its own is never asked again, as before the boot read: a commit of
//    another process to that node after it is not seen, and this server's next write of the same
//    thread starts from the entry (nodes used during the start's hold, and every node after the
//    number moved once, are such entries).
//  - One commit of any other connection, at any time in the server's life, lets go of every entry
//    that is still the read's (a node never written here keeps its entry that long), and the next
//    pass over every node loads them in place in one hold, once. No connection in src commits to
//    this file but the loop's; a TRUNCATE or RESTART checkpoint by another connection would count.
//
// A store larger than the cache's bound: the nodes are decoded biggest first, and one with no room
// left is not kept (seedNode), so nothing is pushed out of the cache for it, least of all a node a
// reader was just given. What is left out is then the smallest nodes, and each loads in place when
// it is first used: a short load, where a big node's is the hold this read takes away.

/** WALNUT_THREADS_BOOT_READ_OFF_LOOP=0: every node loads in place on the loop, as before (an instant revert). */
const BOOT_READ_OFF_LOOP = process.env.WALNUT_THREADS_BOOT_READ_OFF_LOOP !== '0'
/**
 * How long the worker has for its rows. With no answer by then the worker is ended and each node
 * left loads in place. That fallback is the hold this read takes away, so the bound is for a worker
 * that never answers, and it sits between two waits:
 *  - above the worker's own wait on a busy file (5 s, sqlite-read-worker.ts), three times it, so a
 *    busy file ends the read as busy, with its error;
 *  - below the shortest wait of a caller of a Threads read or write: a session's call relayed
 *    through the gateway gives up at 20 s (providers/gateway-core.ts GATEWAY_HUB_TIMEOUT_MS) and may
 *    be sent again, and a write that waited here past that would land beside its repeat.
 * tests/core/org/threads-boot-read.test.ts holds both. It bounds the wait for the worker's rows
 * only: the decode after it is bounded by its work, and a reader's part of it is its own node.
 *
 * A worker ended with its read open leaves no read mark behind: the mark goes when its thread ends,
 * which for a worker inside a statement is when that statement returns (ending it does not cut
 * the statement short). bun 1.4.4 on Linux, 2026-12-17: tests/lib/sqlite-worker-ended-read-mark.test.ts;
 * the same probe on macOS with bun 1.4.4 and the server's SQLite library, 2026-12-18; the compiled
 * server's own runtime was not measured.
 */
export const THREADS_BOOT_READ_DEADLINE_MS = 15_000
/** A slice of the decode (the task store's: 8 ms, half the turns of a busy start). */
let bootSliceMs = BOOT_DECODE_SLICE_MS
/** A read, write or export that waited this long for its node's turn is said (the first SLOW_BOOT_WAITS_SAID of a read), and counted in the read's last line. */
const SLOW_BOOT_WAIT_MS = 1_000
const SLOW_BOOT_WAITS_SAID = 3
let slowBootWaitMs = SLOW_BOOT_WAIT_MS
/** For tests: the wait that is said (undefined: SLOW_BOOT_WAIT_MS). */
export function _setThreadsSlowBootWaitForTesting(ms?: number): void {
  slowBootWaitMs = ms ?? SLOW_BOOT_WAIT_MS
}
/** The start's hold was said once (the server this one took over from still runs). */
let heldSaid = false

/** A node the boot read still has to decode: its rows, how far it is in them, and what they decoded to. */
interface BootNode { node: string; rows: NodeRows; at: number; threads: OrgThread[]; pos: number[]; texts: string[]; cells: number }

interface BootRead {
  /** The nodes still to decode, biggest first; null until the worker answered. */
  pending: Map<string, BootNode> | null
  /** The nodes whose rows or cache entry changed here since the read began: left alone. */
  changed: Set<string>
  /** Who waits for which node, and since when. */
  waiters: Map<string, Array<{ go: () => void; askedAt: number }>>
  /** The loop connection's data version when the read began: moved, another connection committed since. */
  version: number
  /** The waits of SLOW_BOOT_WAIT_MS or more, and the longest of them. */
  slowWaits: number
  longestWaitMs: number
  /** The nodes waited for, first asked first: decoded before the rest. */
  wanted: string[]
  /** Ends when the read is over, however it ended. */
  done: Promise<void>
}

/** The boot read under way. */
let bootRead: BootRead | null = null
/** For tests: loads in place (current), and what the boot reads did (`over`: nodes not kept for the cache's bound; `held`: uses that found the start's hold on; `stale` and `dropped`: times another connection's commit was found, and the entries of a boot read let go for it; `order`: the nodes of the last one as they went into the cache). */
const loadStats = { inPlace: 0, bootReads: 0, seeded: 0, left: 0, over: 0, failed: 0, decoded: 0, held: 0, stale: 0, dropped: 0, order: [] as string[] }
export const _threadsLoadStatsForTesting = (): Readonly<typeof loadStats> => ({ ...loadStats, order: [...loadStats.order] })
/** For tests: awaited before each slice of the decode, so a test holds the read between two threads. */
let bootSliceGate: (() => Promise<void>) | undefined
/** For tests: the decode's slice in ms (0: a turn of the loop after every thread; undefined: the default), and a gate before each slice. */
export function _setThreadsBootReadSliceForTesting(ms?: number, gate?: () => Promise<void>): void {
  bootSliceMs = ms ?? BOOT_DECODE_SLICE_MS
  bootSliceGate = gate
}
/** For tests: the boot read under way, to wait for its end (null when none). */
export const _threadsBootReadInFlightForTesting = (): Promise<void> | null => bootRead?.done ?? null

function startBootRead(): void {
  disarmThreadsBootRead()
  // The file as it is open now (a new open forgets, which would end a read started before it), and
  // its data version before the worker exists: a commit of another connection from here on is seen.
  let version: number
  try {
    fresh()
    version = dataVersion()
  } catch (err) {
    // The arm is taken already: this start has no read of every node, and says why.
    loadStats.failed++
    log.task.warn('org threads: the read of every node off the loop thread was not started, the database could not be asked; each node loads in place on the loop', { error: err instanceof Error ? err.message : String(err) })
    return
  }
  const read: BootRead = { pending: null, changed: new Set(), waiters: new Map(), wanted: [], version, slowWaits: 0, longestWaitMs: 0, done: Promise.resolve() }
  bootRead = read
  loadStats.bootReads++
  loadStats.order = []
  read.done = runBootRead(read)
    .catch((err) => log.task.warn('org threads: the read of every node off the loop thread stopped; each node left loads in place', { error: err instanceof Error ? err.message : String(err) }))
    .finally(() => endBootRead(read))
}

/** The boot read is over, however it ended: whoever waits goes on (a node not in the cache loads in place). */
function endBootRead(read: BootRead | null = bootRead): void {
  if (!read) return
  if (bootRead === read) bootRead = null
  read.pending?.clear()
  for (const node of [...read.waiters.keys()]) settleBootWaiters(read, node)
}

function settleBootWaiters(read: BootRead, node: string): void {
  const list = read.waiters.get(node)
  if (!list) return
  read.waiters.delete(node)
  for (const w of list) {
    const waitedMs = Math.round(performance.now() - w.askedAt)
    if (waitedMs >= slowBootWaitMs) {
      // Said, so a log tells whether a real start made anyone wait: the first few of a read, and its last line counts them all.
      read.slowWaits++
      read.longestWaitMs = Math.max(read.longestWaitMs, waitedMs)
      if (read.slowWaits <= SLOW_BOOT_WAITS_SAID) log.task.warn('org threads: a read or write of a node waited for the read of every node off the loop thread', { node, waitedMs })
    }
    w.go()
  }
}

/**
 * `node`'s rows or its cache entry changed here (keepCache, dropCache): a boot read under way
 * leaves the node alone, its snapshot may be the older, and nobody waits for it there.
 */
function noteNodeChanged(node: string): void {
  const read = bootRead
  if (!read) return
  read.changed.add(node)
  if (read.pending?.delete(node)) loadStats.left++
  settleBootWaiters(read, node)
}

/** Whether a boot read is under way or a start armed one: else nothing asks whether the experiment is on. */
const bootReadInReach = (): boolean => bootRead !== null || (BOOT_READ_OFF_LOOP && threadsBootReadArmed())

/**
 * Whether the database is the store, or is being made ready as one: the experiment on, and the
 * database not given up for the JSON files. Asked of threads-backend.ts, which imports this module,
 * so it is loaded here only when an export needs it.
 */
async function experimentOn(): Promise<boolean> {
  return (await import('./threads-backend.js')).threadsDbWanted()
}

/**
 * What a read, a write or an export of `node` waits for before it looks at the cache: the node's
 * turn in the boot read (started here when a server's start armed it). Nothing (undefined) when there is no
 * boot read, or the node is in the cache, changed since the read began, or has no row in it.
 */
function bootReadOf(node: string): Promise<void> | undefined {
  if (bootRead) {
    // A database opened again since the read began ends it here (forget): nobody waits for the old file's rows.
    fresh()
  } else if (BOOT_READ_OFF_LOOP && !stopping) {
    const gate = threadsBootReadGate()
    if (gate === 'start') startBootRead()
    else if (gate === 'held') {
      loadStats.held++
      if (!heldSaid) {
        heldSaid = true
        log.task.info('org threads: the server this one took over from still runs; until it is gone every node used loads in place, and the read of every node off the loop thread waits', { node })
      }
    } else if (gate === 'given-up') {
      // How long the hold lasted, the start's word on who held it (whether that pid still answers)
      // and the loads in place so far: what tells a server that really ran on from a pid that only
      // answered (threads-boot-arm.ts, the known limit).
      const hold = threadsBootHoldGivenUp()
      log.task.warn('org threads: the server this one took over from still runs after the wait for it; the read of every node off the loop thread is given up, and each node loads in place on the loop', {
        node, heldMs: hold?.heldMs, ...hold?.by, loadsInPlace: loadStats.inPlace, usesHeld: loadStats.held,
      })
    }
  }
  const read = bootRead
  if (!read) return undefined
  if (cache.has(node) || read.changed.has(node) || (read.pending && !read.pending.has(node))) return undefined
  const askedAt = performance.now()
  return new Promise<void>((go) => {
    const list = read.waiters.get(node)
    if (list) { list.push({ go, askedAt }); return }
    read.waiters.set(node, [{ go, askedAt }])
    read.wanted.push(node)
  })
}

/** The node to decode next: the first one waited for that is still to decode, else the biggest left. */
function nextBootNode(read: BootRead): BootNode | undefined {
  const pending = read.pending!
  while (read.wanted.length) {
    const n = pending.get(read.wanted[0]!)
    if (n) return n
    read.wanted.shift()
  }
  return pending.values().next().value
}

async function runBootRead(read: BootRead): Promise<void> {
  const startedAt = performance.now()
  const live = (): boolean => bootRead === read
  let rows: Map<string, NodeRows>
  try {
    rows = await readEveryNodeOffThread(THREADS_BOOT_READ_DEADLINE_MS)
  } catch (err) {
    loadStats.failed++
    if (live()) {
      log.task.warn('org threads: the read of every node off the loop thread failed; each node loads in place on the loop', {
        error: err instanceof Error ? err.message : String(err), waitedMs: Math.round(performance.now() - startedAt), waiting: read.waiters.size,
      })
    }
    return
  }
  if (!live()) return
  const readMs = Math.round(performance.now() - startedAt)
  const leftBefore = loadStats.left
  // Biggest first (after the nodes waited for), by the chars of their rows: a node with no room
  // left in the cache is then one of the smallest (seedNode).
  const sized: Array<{ node: string; rows: NodeRows; chars: number }> = []
  for (const [node, r] of rows) {
    // Loaded in place before the read began, or changed since: what the cache holds is the newer.
    if (cache.has(node) || read.changed.has(node)) { loadStats.left++; continue }
    sized.push({ node, rows: r, chars: rowChars(r) })
  }
  sized.sort((a, b) => b.chars - a.chars)
  const pending = new Map<string, BootNode>()
  for (const n of sized) pending.set(n.node, { node: n.node, rows: n.rows, at: 0, threads: [], pos: [], texts: [], cells: 0 })
  const over = { nodes: 0, chars: 0 }
  read.pending = pending
  // A node the rows hold nothing of has nothing to wait for here.
  for (const node of [...read.waiters.keys()]) if (!pending.has(node)) settleBootWaiters(read, node)
  const meter = { seeded: 0, threads: 0, unread: 0, slices: 0, longestSliceMs: 0 }
  let sliceAt = -Infinity
  const endSlice = (): void => { if (meter.slices > 0) meter.longestSliceMs = Math.max(meter.longestSliceMs, performance.now() - sliceAt) }
  // The nodes put in the cache in the slice under way that somebody waits for. They go on at the
  // slice's end, which is when a waiter let go in the middle of a slice went on before too: it runs
  // only once the slice gives the loop back. The last slice's go on one turn of the loop later:
  // what a waiter does next (a pass that waits for a node goes on from there through every node
  // it finds in the cache) is then a hold of its own, not one hold with the slice's decode.
  const reached: string[] = []
  const release = (): void => { for (const node of reached.splice(0)) settleBootWaiters(read, node) }
  /** Ended before its last node: another connection wrote the database. */
  let cut = false
  while (nextBootNode(read)) {
    if (performance.now() - sliceAt >= bootSliceMs) {
      endSlice()
      release()
      // The first slice only after the loop's timers and I/O: the turn that brought the rows is a turn's work already.
      await (meter.slices === 0 ? yieldPastTimersAndIo() : yieldLoopTurn())
      if (bootSliceGate) await bootSliceGate()
      if (!live()) return
      meter.slices++
      sliceAt = performance.now()
    }
    // Picked after the yield: a node asked for meanwhile goes first, and one changed meanwhile is gone.
    const next = nextBootNode(read)
    if (!next) break
    const row = next.rows.heads[next.at]!
    let thread: OrgThread
    let text: string
    try {
      // One thread, by the load's own decode (threads-db.ts loadNode), and its text as keepCache makes it.
      thread = loadNode(next.node, { rows: { heads: [row], byThread: next.rows.byThread } }).file.threads[0]!
      text = JSON.stringify(thread)
    } catch {
      // A row that does not parse: the node is left to its reader's load in place, which says so.
      pending.delete(next.node)
      meter.unread++
      loadStats.left++
      settleBootWaiters(read, next.node)
      continue
    }
    next.threads.push(thread)
    next.pos.push(row.pos)
    next.texts.push(text)
    next.cells += jsonCellCount(text)
    next.at++
    meter.threads++
    loadStats.decoded++
    if (next.at < next.rows.heads.length) continue
    // Its last thread and its place in the cache in one step: nothing ran since the node was picked.
    pending.delete(next.node)
    // Another connection committed since the read began: the snapshot may be older than its rows.
    // Nothing more of it is kept, what it put in goes, and whoever waits goes on (endBootRead there).
    if (otherConnectionWrote(read.version, 'while the nodes were put in the cache')) { cut = true; break }
    const chars = seedNode(next, read.version)
    if (chars === null) {
      meter.seeded++
      if (read.waiters.has(next.node)) reached.push(next.node)
    } else {
      // No room: its reader loads it in place, and waits for nothing more here.
      over.nodes++
      over.chars += chars
      settleBootWaiters(read, next.node)
    }
  }
  endSlice()
  if (!cut && reached.length) {
    await yieldLoopTurn()
    if (!live()) return
    release()
  }
  loadStats.over += over.nodes
  const ms = Math.round(performance.now() - startedAt)
  // The read's last line, also for one cut short (its nodes put in the cache were let go again: the line before this one).
  log.task.info(cut ? 'org threads: the read of every node off the loop thread ended before its last node' : 'org threads: every node read off the loop thread', {
    nodes: rows.size, seeded: meter.seeded, left: loadStats.left - leftBefore, over: over.nodes, unread: meter.unread, threads: meter.threads,
    readMs, decodeMs: ms - readMs, slices: meter.slices, longestSliceMs: Math.round(meter.longestSliceMs),
    slowWaits: read.slowWaits, longestWaitMs: read.longestWaitMs,
  })
  if (over.nodes > 0) {
    log.task.warn('org threads: the store is larger than the cache of loaded nodes; the smallest nodes were not kept from the read of every node, and each loads in place when it is first used', {
      nodes: over.nodes, chars: over.chars, kept: cache.size, keptChars: cacheChars, bound: cacheBound,
    })
  }
}

/**
 * The file as this connection last found it changed by another one: PRAGMA data_version moves for
 * every commit of any other connection, in this process or another, and never for one made here.
 */
const dataVersion = (): number => threadsDb().pragma('data_version', { simple: true }) as number

/** The data version as it was last read in this turn of the loop (undefined: not read this turn). */
let versionThisTurn: number | undefined
/** The data version: read once a turn of the loop, or now (`fresh`: a write, inside its transaction). */
function dataVersionNow(fresh: boolean): number {
  if (!fresh && versionThisTurn !== undefined) return versionThisTurn
  // Forgotten at the loop's next turn (the loop's own immediate: a test's fake timers never keep it).
  if (versionThisTurn === undefined) void yieldLoopTurn().then(() => { versionThisTurn = undefined })
  versionThisTurn = dataVersion()
  return versionThisTurn
}

/**
 * Whether another connection committed since a boot read began at `version`. Then every entry that
 * is still a boot read's goes (each node loads in place when it is next used), and a read still
 * under way ends: its snapshot may be older than the rows now.
 */
function otherConnectionWrote(version: number, when: string, fresh = false): boolean {
  const now = dataVersionNow(fresh)
  if (now === version) return false
  let dropped = 0
  for (const [node, c] of [...cache]) {
    if (c.bootVersion === undefined) continue
    dropEntry(node)
    dropped++
  }
  loadStats.stale++
  loadStats.dropped += dropped
  // A node's version mark (dbThreadsVersion) counts this server's own changes. The rows another
  // connection wrote are read from here on, so every mark from before must stop matching: a
  // reader that kept "nothing to list" for a mark asks again.
  changesEpoch++
  log.task.warn('org threads: another connection wrote the database after the read of every node off the loop thread began; the nodes that read put in the cache are let go, and each loads in place when it is next used', {
    when, dropped, dataVersion: now, was: version, underWay: bootRead !== null,
  })
  endBootRead()
  return true
}

/** The chars of a node's rows: about what its cache entry takes (a reply its rows hold once is in the entry under every message it answers). */
function rowChars(rows: NodeRows): number {
  let chars = 0
  for (const head of rows.heads) chars += head.body.length
  for (const bodies of rows.byThread.values()) for (const body of bodies) chars += body.length
  return chars
}

/**
 * A node the boot read decoded, put in the cache as a read's load in place leaves it (current, then
 * sharedView); null then. Never at another node's cost: putCache lets the node used longest ago go,
 * which here is one a reader was given a moment ago and has not used yet. A node with no room is
 * left to its first reader's load in place, and its chars are the answer. The entry carries the
 * read's data version (liveEntry) until this server writes the node or loads it in place.
 */
function seedNode(n: BootNode, version: number): number | null {
  const chars = n.texts.reduce((sum, t) => sum + t.length, 0)
  if (cacheChars + chars > cacheBound) return chars
  const view: ThreadsFile = { version: 1, taskId: n.node, threads: n.threads }
  putCache(n.node, view, n.pos, n.texts)
  viewParses++
  freezeReadForTests(view)
  const kept = cache.get(n.node)
  if (kept) { kept.view = view; kept.viewAt = Date.now(); kept.viewCells = n.cells; kept.bootVersion = version; armViewSweep() }
  loadStats.seeded++
  loadStats.order.push(n.node)
  return null
}

/** A node's write that still waits is done now (a JSON read right after the experiment went off). */
export async function flushNodeExport(node: string): Promise<void> {
  if (stateGen < 0) return
  await Promise.allSettled(writesOf(node))
  await exportWaiting(node)
}

async function exportWaiting(node: string): Promise<void> {
  if (!timers.has(node) && !chains.has(node)) return
  clearTimeout(timers.get(node))
  timers.delete(node)
  await runExport(node)
}

// ── A node's reads and writes in the database ──

/**
 * Each node's threads as JSON text, made when it is loaded and at each write (only this server
 * writes them). Dropped when a closed thread in it passes its week (a read leaves that one out),
 * and on any other change: a write here (keepCache), a file changed outside (syncFromJson), the sweep.
 *
 * `view`: the threads parsed once from that text, which every reader of the node shares until it
 * changes (dbReadThreads; 2026-11-25: one parse per read of the whole node, about 8 MB of text
 * across the nodes, was the server's largest JSON.parse after a start, 0.6 to 1.8 GB of objects).
 * No reader changes what it reads (tests/core/org/threads-shared-read.test.ts lists how each is
 * kept from it); a write's step gets its own copy (current). Let go VIEW_KEEP_MS after its last read.
 *
 * `bootVersion`: on an entry a boot read made, the data version that read began at. The entry is
 * the read's until this server writes the node or loads it in place, which makes a new entry.
 */
const cache = new Map<string, { texts: string[]; pos: number[]; until: number; chars: number; view?: ThreadsFile; viewAt?: number; viewCells?: number; bootVersion?: number }>()
/**
 * The cache's bound: the nodes used last are kept, up to this much text (2026-11-25: 2.8 M chars
 * for every node on the live server). A node's view takes about two bytes per char of its text.
 */
const CACHE_CHARS = 16 * 1024 * 1024
/**
 * The bound grows past CACHE_CHARS when a node let go is read again within REREAD_MS, up to this: a
 * reader that goes round every node misses all of them once they no longer fit, the least recently
 * used going first. 2026-12-22 17:20Z on the Mac the nodes first passed 16 M chars, and by 18:44Z
 * 270,000 nodes had been let go and loaded again on the loop, 1.6 GB read from threads.sqlite in ten
 * minutes (about 10 MB before).
 */
const CACHE_CHARS_MAX = 64 * 1024 * 1024
const REREAD_MS = 10 * 60_000
/** When each node the bound pushed out went, until it is loaded again. */
const letGoAt = new Map<string, number>()
let cacheBound = CACHE_CHARS
let cacheChars = 0
/** For tests: a smaller bound (undefined: CACHE_CHARS). */
export function _setThreadsCacheBoundForTesting(chars?: number): void {
  cacheBound = chars ?? CACHE_CHARS
  letGoAt.clear()
}
export const _threadsCacheBoundForTesting = (): number => cacheBound
/** A node the bound pushed out is said at most this often, with the count since the last line. */
const EVICTED_SAID_EVERY_MS = 10 * 60_000
let evictedSaidAt = -Infinity
let evictedSince = 0
/** A node's shared read is let go this long after its last read (the JSON mode's too, threads-store.ts). */
export const VIEW_KEEP_MS = 60_000
let viewSweep: ReturnType<typeof setTimeout> | undefined
let viewParses = 0
registerMemoryHolder({
  name: 'threads.texts',
  // The texts (two bytes a char) and their views: the views' strings (about the text's chars) and
  // their cells, counted from the text when parsed (2026-12-16: chars alone missed the view's objects).
  // The budget stays the starting bound's: a cache that grew well past it is said (`memory holder over budget`).
  budgetBytes: CACHE_CHARS * 8,
  read: () => {
    let viewChars = 0
    let cells = 0
    for (const c of cache.values()) if (c.view) { viewChars += c.chars; cells += c.viewCells ?? 0 }
    return { entries: cache.size, objects: cache.size + cells, bytes: cacheChars * 2 + viewChars * 2 + cells * OBJECT_BYTES }
  },
})

/** The node's entry goes: its rows changed, or what is kept of them no longer holds. A boot read under way leaves the node alone (noteNodeChanged). */
function dropCache(node: string): void {
  noteNodeChanged(node)
  dropEntry(node)
}

function dropEntry(node: string): void {
  const c = cache.get(node)
  if (!c) return
  cacheChars -= c.chars
  cache.delete(node)
}

/** The node as loaded or written here, kept. `texts`: each thread's JSON, when the caller has it already. A boot read under way leaves the node alone (noteNodeChanged). */
function keepCache(node: string, file: ThreadsFile, pos: number[], texts = file.threads.map((t) => JSON.stringify(t))): void {
  noteNodeChanged(node)
  putCache(node, file, pos, texts)
}

/** The entry itself: keepCache's, and the boot read's for a node nothing changed since its snapshot (seedNode). */
function putCache(node: string, file: ThreadsFile, pos: number[], texts: string[]): void {
  let until = Infinity
  // A kept closed thread (closedKept) is read past its week, so it never expires the entry.
  for (const t of file.threads) {
    const at = closedSinceMs(t)
    if (at !== null) until = Math.min(until, at + CLOSED_KEEP_MS)
  }
  dropEntry(node)
  const chars = texts.reduce((n, t) => n + t.length, 0)
  cache.set(node, { texts, pos, until, chars })
  cacheChars += chars
  const went = letGoAt.get(node)
  if (went !== undefined) {
    letGoAt.delete(node)
    // A bound below CACHE_CHARS is a test's own: it grows from there all the same.
    if (Date.now() - went < REREAD_MS) cacheBound = Math.max(cacheBound, Math.min(CACHE_CHARS_MAX, cacheBound + chars))
  }
  for (const old of cache.keys()) {
    if (cacheChars <= cacheBound || old === node) break
    // Over the bound: the node used longest ago goes (it loads in place when read again).
    evictedSince++
    if (Date.now() - evictedSaidAt >= EVICTED_SAID_EVERY_MS) {
      log.task.warn('org threads: the cache of loaded nodes is full; the node used longest ago was let go, and loads in place, in one hold of the loop, when it is used again', {
        node: old, chars: cache.get(old)?.chars, for: node, keptChars: cacheChars, bound: cacheBound, letGo: evictedSince,
      })
      evictedSaidAt = Date.now()
      evictedSince = 0
    }
    dropEntry(old)
    letGoAt.set(old, Date.now())
  }
}

/**
 * The node's cache entry while it holds; used last, so kept longest. An entry a boot read made
 * holds only while no other connection committed since that read began: asked once a turn of the
 * loop, or now (`fresh`: a write, inside its transaction).
 */
function liveEntry(node: string, fresh = false) {
  const c = cache.get(node)
  if (!c) return null
  if (Date.now() > c.until) { dropCache(node); return null }
  if (c.bootVersion !== undefined && otherConnectionWrote(c.bootVersion, 'at a use of a node it put in the cache', fresh)) return null
  cache.delete(node)
  cache.set(node, c)
  return c
}

const parseTexts = (texts: readonly string[]): OrgThread[] => JSON.parse(`[${texts.join(',')}]`) as OrgThread[]

/** A copy of the node of its own, from the cache: what a write's step may change in place. */
function cached(node: string): NodeSnapshot | null {
  // What a write starts from: the data version is read now, inside the write's transaction.
  const c = liveEntry(node, true)
  if (!c) return null
  return snapshotOf({ version: 1, taskId: node, threads: parseTexts(c.texts) }, c.pos, c.texts)
}

/** The node as stored now, a copy of the caller's own: from the cache, else loaded (and cached before anyone holds it). */
function current(node: string): NodeSnapshot {
  const hit = cached(node)
  if (hit) return hit
  const snap = loadNode(node)
  loadStats.inPlace++
  keepCache(node, snap.file, positionsOf(snap))
  return snap
}

/** The node's threads every reader shares: parsed once per change of the node (`view`). Never changed in place. */
function sharedView(node: string): ThreadsFile {
  const c = liveEntry(node)
  if (c?.view) { c.viewAt = Date.now(); return c.view }
  // Parsed from the kept text, or loaded (current keeps its text): objects no write's step holds.
  const view: ThreadsFile = c ? { version: 1, taskId: node, threads: parseTexts(c.texts) } : current(node).file
  viewParses++
  freezeReadForTests(view)
  const kept = cache.get(node)
  if (kept) { kept.view = view; kept.viewAt = Date.now(); kept.viewCells = kept.texts.reduce((n, t) => n + jsonCellCount(t), 0); armViewSweep() }
  return view
}

/**
 * The node as stored now, for this module's own one-off looks (an export, a file changed outside):
 * the readers' view when one is kept, else a parse of its own that is not kept, so a write's
 * export does not hold a view nobody reads.
 */
function storedNow(node: string): ThreadsFile {
  // What goes out to a file, or into a merge: the data version is read now, not the turn's (liveEntry).
  return liveEntry(node, true)?.view ?? current(node).file
}

/** One clock for every view: a view not read for VIEW_KEEP_MS is let go (its text stays). */
function armViewSweep(): void {
  if (viewSweep) return
  viewSweep = setTimeout(() => {
    viewSweep = undefined
    const old = Date.now() - VIEW_KEEP_MS
    let left = false
    for (const c of cache.values()) {
      if (c.view && (c.viewAt ?? 0) <= old) { c.view = undefined; c.viewAt = undefined; c.viewCells = undefined }
      else if (c.view) left = true
    }
    if (left) armViewSweep()
  }, VIEW_KEEP_MS)
  viewSweep.unref?.()
}

/** For tests: how many times a node's threads were parsed for its readers (each change of a node at most once). */
export const _threadViewParsesForTesting = (): number => viewParses
/** For tests: what the cache keeps of a node (each thread's text, its place, when the entry ends, the readers' view), with no read of it. */
export const _threadsCacheEntryForTesting = (node: string): { texts: readonly string[]; pos: readonly number[]; until: number; view?: ThreadsFile } | undefined => {
  const c = cache.get(node)
  return c && { texts: c.texts, pos: c.pos, until: c.until, ...(c.view ? { view: c.view } : {}) }
}
/** For tests: the node's cache entry let go, as when a closed thread in it passes its week (liveEntry): its next use loads it in place. */
export const _dropThreadsCacheForTesting = (node: string): void => dropCache(node)

/**
 * The node's threads, shared by every reader until the node changes: read only. A caller that
 * changes threads builds new objects (`{ ...t }`, `[...threads]`) or copies what it changes.
 */
/**
 * A mark of the node's stored version with no parse (threads-store.ts threadsVersion): its count of
 * changes here, after a file changed outside was taken in. Equal marks: the same threads.
 */
export async function dbThreadsVersion(node: string): Promise<string> {
  await syncFromJson(node, { recentOk: true, read: true })
  return `db:${threadsDbGeneration()}:${changesEpoch}:${changes.get(node) ?? 0}`
}

export async function dbReadThreads(node: string): Promise<ThreadsFile> {
  // The node's turn in a boot read under way first: the view is then in the cache, not loaded here.
  const boot = bootReadOf(node)
  if (boot) await boot
  await syncFromJson(node, { recentOk: true, read: true })
  return sharedView(node)
}

/**
 * The threads as the JSON mode would read them back: a changed thread goes through a JSON round
 * trip and normalizeThreads (what the next JSON read does to the written file); one whose object and
 * text are as loaded is kept as it is. Also which ids are unchanged, and each thread's text.
 */
function storedForm(node: string, snap: NodeSnapshot, next: ThreadsFile): { file: ThreadsFile; unchanged: Set<string>; texts: string[] } {
  const threads: OrgThread[] = []
  const texts: string[] = []
  const unchanged = new Set<string>()
  for (const t of next.threads) {
    const same = unchangedText(snap, t)
    if (same !== null) { threads.push(t); texts.push(same); unchanged.add(t.id); continue }
    for (const n of normalizeThreads({ threads: [JSON.parse(JSON.stringify(t))] }, node).threads) {
      threads.push(n)
      texts.push(JSON.stringify(n))
    }
  }
  return { file: { version: 1, taskId: node, threads }, unchanged, texts }
}

/** What a write is refused with (503) when another connection kept the database's write lock for the whole busy timeout. */
export const THREADS_DB_BUSY = 'The Threads database was held by another writer for the whole wait: nothing of this write was stored. Send it again.'

/**
 * One node's read-modify-write: `step` gets the node's threads and returns the next ones; only what
 * changed is written, judged by each thread's text against what was loaded (a mutation that changed
 * an object in place is caught too). `step` throwing writes nothing. `step` runs once. `named`: the cards it gets also past their week (threads-named.ts).
 */
export async function dbMutateThreads(node: string, step: (cur: ThreadsFile) => ThreadsFile, stillOn: () => boolean, named: ReadonlySet<string> = new Set()): Promise<boolean> {
  const write = { node, done: mutateNow(node, step, stillOn, named) }
  inflight.add(write)
  try { return await write.done } finally { inflight.delete(write) }
}

/**
 * Who changes threads, on each memory sample (`threadsWritesBy`, docs/reference/logs-and-debugging.md):
 * a write that changed something (here, and on the JSON files threads-store.ts mutateThreads), the
 * parents marked, a file changed outside and read back in. Each gives the node's readers a new list, so
 * its views are computed again. Eight frames: a database write has three of the store's own over who asked for it.
 */
export const noteThreadsWrite = copyCallerCounter('threadsWrites', 1, 8)
/** Of its own, so the line begins with syncFromJson: the counter leaves out the function that calls it. */
function noteFileTakenIn(): void { noteThreadsWrite() }

/** The node's closed threads past their week that `named` names (threads-week.ts namesIt), and the ids of all of them. A name a card of `seen` has is looked for no further. */
export const dbPastWeek = (node: string, named: ReadonlySet<string>, seen: readonly OrgThread[] = []): OrgThread[] => {
  const held = new Set(seen.flatMap((t) => [t.id, ...(Array.isArray(t.was) ? t.was : [])])), left = [...named].filter((id) => !held.has(id))
  if (!left.length) return []
  const own = left.flatMap((id) => { const t = storedThread(node, id); return t ? [t] : [] })
  // A record of a merge does not stand for the card it went into: that one is named too, as for an id no row has.
  const more = new Set(left.filter((id) => !own.some((t) => t.id === id && !t.mergedInto))), into = more.size ? pastWeekHolding(node, more).filter((id) => !own.some((t) => t.id === id)) : []
  return [...own, ...into.flatMap((id) => { const t = storedThread(node, id); return t ? [t] : [] })].filter((t) => namesIt(t, named))
}
export const dbPastWeekIds = pastWeekIds

/** A card written again under the id of one stored past its week (threads-week.ts writeInSight) keeps that one's messages too, but one the step was `given`. */
function keepingPast(node: string, snap: NodeSnapshot, next: ThreadsFile, given: readonly OrgThread[]): ThreadsFile {
  let kept = false
  const threads = next.threads.map((t) => {
    const past = snap.rows.has(t.id) || given.some((g) => g.id === t.id) ? undefined : storedThread(node, t.id)
    const own = past ? withMessagesOf(t, past) : t
    if (own !== t) kept = true
    return own
  })
  return kept ? { ...next, threads } : next
}

/** false: the experiment went off before the write began; nothing was written (the caller writes the file). */
async function mutateNow(node: string, step: (cur: ThreadsFile) => ThreadsFile, stillOn: () => boolean, named: ReadonlySet<string>): Promise<boolean> {
  // The node's turn in a boot read under way first: the step then gets the node from the cache, whole
  // (a node the read left, or one it never held, is loaded in the transaction below, as before).
  // So a write that is a node's first use after a start runs as a write after a read: it stores the
  // threads it changes, and not, as a write that loads the node itself does, every thread whose rows
  // hold an older shape the load fixes. Both read back the same (threads-boot-read.test.ts).
  const boot = bootReadOf(node)
  if (boot) await boot
  await syncFromJson(node)
  // Checked with nothing awaited before the write: a write that began after the experiment went off
  // goes to the file instead, behind the flush of what waits here.
  if (!stillOn()) return false
  // One transaction of the Threads database, which begins IMMEDIATE (threads-db.ts open): the write
  // lock first, waiting up to the busy timeout, so the rows the step starts from (the cache's copy,
  // checked there against the data version, or the rows it loads) are the rows it writes over, and
  // the step runs once. Made here and in no helper: the blocking-call ledger and the loop budget name
  // a transaction by the function that makes it, and this one is `mutateNow threads-sync.ts` in the
  // server's stall records and in tests/core/loop-sqlite-budget.test.ts BASELINE.
  const askedAt = performance.now()
  let done: { wrote: boolean; stored: ReturnType<typeof storedForm> }
  try {
    done = threadsDb().transaction(() => {
      const snap = current(node), beside = named.size ? dbPastWeek(node, named, snap.file.threads) : []
      const stored = storedForm(node, snap, keepingPast(node, snap, writeBeside(snap.file, beside, step), beside))
      return { wrote: writeNode(node, snap, stored.file, stored.unchanged), stored }
    })()
  } catch (err) {
    // A lock another connection kept for that whole wait: nothing was read or written, the write is
    // not made again here, and the caller gets a refusal it can send again, not SQLite's "database
    // is locked".
    if (!isSqliteBusy(err)) throw err
    log.task.warn('org threads: a write waited for the database\'s write lock until the wait ran out; nothing was stored', {
      node, waitedMs: Math.round(performance.now() - askedAt), code: String((err as { code?: unknown } | null)?.code ?? ''),
    })
    throw new ThreadError('bad_input', 503, THREADS_DB_BUSY)
  }
  const { wrote, stored } = done
  if (wrote) {
    noteThreadsWrite()
    // Before the caller gets its answer, which may hold some of these objects. A write leaves every
    // thread it holds at its index (writeNode).
    // A card past its week the write named and left so is in no reader's list: the node is loaded again.
    if (named.size && inSight(stored.file).file !== stored.file) dropCache(node)
    else keepCache(node, stored.file, stored.file.threads.map((_, i) => i), stored.texts)
    changed(node)
    // No wait between writes (stopping, or a test's setting): the call returns once its file holds it.
    if (exportEveryMs() === 0) await exportWaiting(node)
  }
  return true
}

/**
 * `put` made on the threads `ids` of a node, a few in one transaction with the loop let go between them: for a
 * change of many threads at once (thread-old-reads.ts), where mutateNow would parse and store the whole node in one hold. Each thread is
 * whole at every moment; a caller cut short makes the rest again. false: the experiment went off, and what is left is the caller's.
 */
export async function dbPutOnThreads(node: string, ids: readonly string[], put: (t: OrgThread) => OrgThread, stillOn: () => boolean): Promise<boolean> {
  const write = { node, done: putNow(node, ids, put, stillOn) }
  inflight.add(write)
  try { return await write.done } finally { inflight.delete(write) }
}
/** Far under the loop's budget of one call (25 ms, sqlite-loop-budget.ts): the last thread of a step and the commit come on top. */
const PUT_SLICE_MS = 4
/** One thread made ready for its write, from the text it was read as: parsed, changed and put in the stored form. */
interface ReadyThread { was: string; pos: number; snap: NodeSnapshot; thread: OrgThread; text: string }

async function putNow(node: string, ids: readonly string[], put: (t: OrgThread) => OrgThread, stillOn: () => boolean): Promise<boolean> {
  const boot = bootReadOf(node)
  if (boot) await boot
  await syncFromJson(node)
  const placesIn = (view: ThreadsFile) => new Map(view.threads.map((t, i) => [t.id, i]))
  const readyOf = (was: string, pos: number): ReadyThread => {
    const own: ThreadsFile = { version: 1, taskId: node, threads: parseTexts([was]) }, snap = snapshotOf(own, [pos], [was])
    const stored = storedForm(node, snap, { ...own, threads: [put(own.threads[0]!)] })
    return { was, pos, snap, thread: stored.file.threads[0]!, text: stored.texts[0]! }
  }
  for (let at = 0; at < ids.length;) {
    await yieldLoopTurn()
    if (!stillOn()) return false
    // Made ready before the write lock is taken and a turn of the loop earlier: on a long thread that is as much work as its write.
    const from = performance.now(), ready = new Map<string, ReadyThread>(), places = placesIn(sharedView(node)), kept = cache.get(node)!
    do {
      const id = ids[at++]!, i = places.get(id)
      if (i !== undefined) ready.set(id, readyOf(kept.texts[i]!, kept.pos[i]!))
    } while (at < ids.length && performance.now() - from < PUT_SLICE_MS)
    while (ready.size) {
      await yieldLoopTurn()
      if (!stillOn()) return false
      const made = threadsDb().transaction(() => {
        const begun = performance.now()
        // The node as the cache has it, asked now under the write lock as mutateNow asks: no row is read here for a node a boot read put in.
        liveEntry(node, true)
        const view = sharedView(node), c = cache.get(node)!, now = placesIn(view), threads = [...view.threads], texts = [...c.texts]
        let wrote = false
        for (const [id, was] of ready) {
          ready.delete(id)
          const i = now.get(id)
          if (i === undefined) continue
          // Written to since it was made ready: made anew from what is stored now, so no word of that write is lost.
          const r = was.was === texts[i] && was.pos === c.pos[i] ? was : readyOf(texts[i]!, c.pos[i]!)
          writeThread(node, r.snap, r.thread)
          threads[i] = r.thread
          texts[i] = r.text
          wrote = true
          if (performance.now() - begun >= PUT_SLICE_MS) break
        }
        return wrote ? { view: { ...view, threads }, pos: c.pos, texts, cells: c.viewCells, bootVersion: c.bootVersion } : null
      })()
      if (!made) continue
      // In the same step as the rows, and with no parse of the node: what the cache keeps of it, and the readers' view.
      freezeReadForTests(made.view)
      keepCache(node, made.view, made.pos, made.texts)
      Object.assign(cache.get(node)!, { view: made.view, viewAt: Date.now(), viewCells: made.cells, bootVersion: made.bootVersion })
      noteThreadsWrite()
      changed(node)
    }
  }
  if (exportEveryMs() === 0) await exportWaiting(node)
  return true
}

/** A node as the database holds it, every closed thread too, and how a write reads one of its threads. Its file is taken in first when it changed. */
export async function dbStoredNode(node: string): Promise<StoredThreads> {
  await syncFromJson(node)
  return { stored: storedNode(node), read: (t) => readStored(node, t as Parameters<typeof readStored>[1]) }
}
/** A node's threads as stored, in the files' format, and one of them as a reader takes it. */
export interface StoredThreads { stored: unknown; read: (thread: unknown) => OrgThread | undefined }
/** A node's stored threads with some of them put anew: the whole list, and which. */
export interface Rewritten { file: unknown; ids: ReadonlySet<string>; /** Asked what the store holds once it is written, before anyone else can write: one that throws leaves the node as it was. */ holds?: (stored: unknown) => void }

/**
 * A node's threads stored anew as `next` gives them, every closed one too, judged row by row against what is stored:
 * for a change of the whole store that no reader's rule may touch (threads-store.ts rewriteThreads). `next` gets the
 * node as stored, under the database's write lock; null writes nothing, and the rows of a thread it does not name stay
 * to the letter. false: the experiment went off before.
 */
export async function dbRewriteNode(node: string, next: (stored: unknown) => Rewritten | null, stillOn: () => boolean): Promise<boolean> {
  const boot = bootReadOf(node)
  if (boot) await boot
  await syncFromJson(node)
  if (!stillOn()) return false
  const wrote = threadsDb().transaction(() => {
    const snap = loadNode(node, { all: true })
    const made = next(storedNode(node))
    const wrote = !!made && writeNode(node, snap, made.file as ThreadsFile, new Set([...snap.rows.keys()].filter((id) => !made.ids.has(id))))
    if (wrote) made.holds?.(storedNode(node))
    return wrote
  })()
  if (wrote) {
    noteThreadsWrite()
    dropCache(node)
    changed(node)
    if (exportEveryMs() === 0) await exportWaiting(node)
  }
  return true
}

/** Every node the database or the files hold. `sure`: the files listed now, or it throws (jsonNodes). */
export async function dbThreadNodes({ sure = false }: { sure?: boolean } = {}): Promise<string[]> {
  fresh()
  let files = sure ? null : recentListing()
  if (!files) {
    const at = Date.now()
    files = await jsonNodes({ sure })
    noteListed(at, files)
  }
  return [...new Set([...dbNodes(), ...files])]
}

/** threads-db.ts markParents on a node, and its readers told. How many. */
export async function dbMarkParents(node: string, now: number): Promise<number> {
  await syncFromJson(node)
  const marked = markParents(node, now)
  if (marked) { noteThreadsWrite(); dropCache(node); markDirty(node); changed(node) }
  return marked
}

/** For tests: the minimum time between two writes of one node's file (undefined: the default). */
export function _setThreadsExportEveryForTesting(ms?: number): void {
  exportEveryOverride = ms
}
