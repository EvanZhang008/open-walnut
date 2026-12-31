/**
 * WAL checkpoints on a worker thread, never inside a commit on the event loop.
 *
 * SQLite runs its automatic checkpoint inside the commit that crosses `wal_autocheckpoint`: it
 * copies the WAL's pages into the database file and syncs both, on the thread that committed. On
 * the server that thread is the event loop, so a busy disk's time is every route's time: one COMMIT
 * of the sessions database held the loop 107.6 s (2026-12-04, clouddev at load 213 with its disk
 * 98% full; runLocked session-db.ts < updateSessionRecord, 1492 waits on the disk, 7 ms of CPU), and
 * the write lease of the Walnut it led lapsed meanwhile.
 *
 * startWalCheckpointer() turns SQLite's own checkpoint off on every WAL connection of the process
 * (src/lib/sqlite.ts setWalCheckpointsOffLoop: each keeps the threshold its owner set) and, every
 * CHECK_EVERY_MS, checkpoints each database whose WAL holds that many pages not yet in the database
 * file (read from the -shm's header: the -wal keeps its size after a checkpoint), PASSIVE (what the
 * automatic one is: it never waits for a reader or a writer), on a connection of a worker thread.
 * One run per file at a time. A file whose checkpoint failed FAILS_BEFORE_FALLBACK times in a row
 * goes back to SQLite's own checkpoint, so a broken worker never lets a WAL grow without end.
 *
 * Spaced (2026-12-11, Apple silicon only): a file is checkpointed again only CHECKPOINT_GAP_MS after
 * its last full checkpoint, unless its WAL holds HARD_CAP_FACTOR times its threshold. A checkpoint copies each page
 * once however often it changed since the last one, and on Apple silicon each 4 KB page it writes
 * into the database file costs the disk a whole 16 KB memory page (measured: a random 4 KB pwrite
 * then fsync is 16,384 bytes in the kernel's count). At one checkpoint per 1000 frames the sessions
 * database copied its hot pages again every few minutes: 3880 frames in 15 minutes touched 199
 * distinct 16 KB groups. The copy's cost is noted for the disk-write ledger by those groups
 * (`walCopyGroups`), read from the wal-index's page numbers in the -shm before the run; a copy
 * another connection made (SQLite's own at a close, a TRUNCATE) at a page a frame.
 *
 * The gap runs across a restart, from the database file's own time (2026-12-23): it began anew at each
 * start, and a server that restarts every 20 minutes checkpointed each file once more right after every
 * start. 25 minutes of the live server's page numbers: the WALs took 202 MB and the copies 205 MB,
 * because the search and notes indexes touch pages far apart, 16 KB each.
 *
 * A restart copies nothing either (2026-12-24): the stopping server leaves its WALs (lib/exit-leaving-wals.ts)
 * and the next one's opens leave them to these rounds (walLeftAtOpen). Until then the close at each stop
 * and the TRUNCATE at each open copied every file, whatever the gap.
 *
 * The WAL's new start is off the loop too (2026-12-25, startWalOverOffLoop): the first commit after a
 * full checkpoint begins the WAL again, and SQLite syncs its new header inside that commit, before the
 * frames. On the sessions store that commit was the loop's: 65 waits of 150 ms or more in one day, 61 s
 * in all, no CPU used (12-23). The worker makes that first commit itself now, an empty one.
 */
import fs from 'node:fs'
import os from 'node:os'
import { log } from '../logging/index.js'
import { heldPaths, readHeld, releaseStaleHeld } from '../lib/held-file-handle.js'
import { homeWritesStopped } from '../lib/leader-clocks.js'
import { setAwakeTimeout } from '../lib/awake-deadline.js'
import { leaveWalDatabasesOpen, setWalCheckpointsOffLoop, walCheckpointsOnLoopFor, walConnectionsNow, sqliteWorker, type Database, noteWalStartingOver } from '../lib/sqlite.js'
import { serverStopWords } from './server-stopping.js'
import { noteDiskWrite, VM_PAGE_BYTES } from './observability/disk-writes.js'

export { VM_PAGE_BYTES }
export const CHECK_EVERY_MS = 10_000
/**
 * The least time between two full checkpoints of one file, unless its WAL reaches the hard cap.
 * Only where a page written costs more than itself (Apple silicon): elsewhere the copies are what
 * they write, and a bigger backlog would only move work to the stop's checkpoint on the loop.
 */
export const CHECKPOINT_GAP_MS = VM_PAGE_BYTES > 4096 ? 60 * 60_000 : 0
/**
 * A WAL holding this many times its threshold's pages is checkpointed whatever the gap: 16,000 pages
 * (64 MB) for most stores. A start reads the whole WAL back (13 ms for 44 MB, lib/exit-leaving-wals.ts).
 *
 * It was 8 until 2026-12-31: the search index reached it every 20 minutes, a third of the gap, and its
 * copies wrote more than its WAL. From 75 minutes of the live server's page numbers (search, notes,
 * sessions and tasks), the copies of one cap against another: 262 MB at 8, 221 at 16, 210 at 24, 209 at 32.
 */
export const HARD_CAP_FACTOR = 16
/** A checkpoint this slow is logged: the time it would have held the loop. */
export const SLOW_CHECKPOINT_MS = 1_000
export const FAILS_BEFORE_FALLBACK = 3
/** A checkpoint still running then is given up (its worker stopped); the next round tries again. */
export const CHECKPOINT_DEADLINE_MS = 10 * 60_000

const CHECKPOINT_WORKER = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
// Nobody waits on it: on macOS it runs in the utility band (src/lib/loop-thread-qos.ts raises the loop thread).
if (process.platform === 'darwin') {
  try {
    const { dlopen } = require('bun:ffi')
    dlopen('/usr/lib/libSystem.B.dylib', { pthread_set_qos_class_self_np: { args: ['u32', 'i32'], returns: 'i32' } })
      .symbols.pthread_set_qos_class_self_np(0x11, 0)
  } catch { /* stays in its creator's band */ }
}
// The first commit after a full checkpoint, empty: it begins the WAL again and syncs its new header.
// application_id: written as it stands, and nothing in Walnut changes it. One statement in its own
// transaction, never a BEGIN: a worker stopped between a BEGIN and its COMMIT would keep the write lock.
function startOver() {
  let conn = null
  try {
    conn = new Database(workerData.file, { readwrite: true, create: false })
    conn.exec('PRAGMA busy_timeout = 0')
    conn.exec('PRAGMA synchronous = NORMAL')
    const id = Number(conn.query('PRAGMA application_id').values()[0][0])
    const t0 = performance.now()
    conn.exec('PRAGMA application_id = ' + id)
    const ms = performance.now() - t0
    conn.close(); conn = null
    parentPort.postMessage({ ok: true, ms })
  } catch (error) {
    try { conn && conn.close() } catch {}
    conn = null
    parentPort.postMessage({ ok: false, message: error && error.message ? error.message : String(error) })
  }
}
let db
try {
  // create: false: a file removed meanwhile is not made again, empty.
  db = new Database(workerData.file, { readwrite: true, create: false })
  db.exec('PRAGMA busy_timeout = ' + (workerData.mode === 'TRUNCATE' ? 5000 : 0))
  const t0 = performance.now()
  const row = db.query(workerData.mode === 'TRUNCATE' ? 'PRAGMA wal_checkpoint(TRUNCATE)' : 'PRAGMA wal_checkpoint(PASSIVE)').get()
  const ms = performance.now() - t0
  // Closed before the answer (as every SQLite worker: tests/lib/sqlite-worker-close-before-answer-ratchet.test.ts).
  db.close(); db = null
  if (workerData.startOver) parentPort.once('message', startOver)
  parentPort.postMessage({ ok: true, busy: row.busy, log: row.log, checkpointed: row.checkpointed, ms })
} catch (error) {
  try { db && db.close() } catch {}
  db = null
  parentPort.postMessage({ ok: false, message: error && error.message ? error.message : String(error) })
}
`

export interface CheckpointResult { ok: boolean; busy?: number; log?: number; checkpointed?: number; ms?: number; message?: string }

/**
 * One checkpoint of `file` on a worker thread: PASSIVE, or TRUNCATE (a store's open at a server's
 * start, task-db.ts truncateWalBeforeOpen: it waits for other connections up to 5 s, as the open did).
 */
export function checkpointOffThread(file: string, deadlineMs = CHECKPOINT_DEADLINE_MS, mode: 'PASSIVE' | 'TRUNCATE' = 'PASSIVE', startOver?: StartOver): Promise<CheckpointResult> {
  return new Promise((resolve) => {
    const worker = sqliteWorker('sqlite-wal-checkpoint', CHECKPOINT_WORKER, { workerData: { file, mode, startOver: !!startOver } })
    let settled = false
    const settle = (r: CheckpointResult): void => {
      if (settled) return
      settled = true
      timer.clear()
      void worker.terminate()
      resolve(r)
    }
    // The checkpoint's answer stands whatever becomes of the commit after it (`done`, a deadline, an exit).
    let done: CheckpointResult | null = null
    const timer = setAwakeTimeout(() => settle(done ?? { ok: false, message: `the checkpoint took over ${Math.round(deadlineMs / 1000)} s` }), deadlineMs).unref()
    worker.unref()
    worker.once('message', (m: CheckpointResult) => {
      if (!startOver || !copiedWhole(m)) { settle(m); return }
      done = m
      void startOver(() => new Promise<StartedOver>((answer) => {
        if (settled) { answer({ ok: false, message: 'the worker ended' }); return }
        worker.once('message', answer)
        worker.once('exit', () => answer({ ok: false, message: 'the worker ended' }))
        worker.postMessage('start over')
      })).catch(() => {}).then(() => settle(m))
    })
    worker.once('error', (err) => settle(done ?? { ok: false, message: err instanceof Error ? err.message : String(err) }))
    worker.once('exit', (code) => settle(done ?? { ok: false, message: `the checkpoint worker exited with code ${code}` }))
  })
}

/** Every frame of the WAL is in the database file: the next commit begins it again. */
const copiedWhole = (r: CheckpointResult): boolean =>
  r.ok && r.busy === 0 && typeof r.log === 'number' && r.log > 0 && typeof r.checkpointed === 'number' && r.checkpointed >= r.log

interface StartedOver { ok: boolean; ms?: number; message?: string }
/** What a full checkpoint's caller does before its worker is let go: `commit` has the worker make the empty commit. */
type StartOver = (commit: () => Promise<StartedOver>) => Promise<void>

/** How a cache trusted at its connection's `PRAGMA data_version` takes the worker's empty commit. */
export interface EmptyCommitCache {
  /** The connection's version now. */
  version(): string
  /** No other commit came between the two versions: a cache trusted at `from` holds at `to`. */
  sameRows(from: string, to: string): void
}
const startsOver = new Map<string, EmptyCommitCache>()

/**
 * After each full checkpoint of `file`, the checkpoint's worker makes the first commit, so the loop's
 * next one waits for no sync. Another connection's commit moves `PRAGMA data_version`, and a cache
 * judged by it would read every row again: `cache` is told when that commit alone moved it.
 */
export function startWalOverOffLoop(file: string, cache: EmptyCommitCache): void { startsOver.set(file, cache) }
export function _forgetWalStartOverForTesting(): void { startsOver.clear() }

/** One start over: the commits counted around it (the wal-index's iChange, one a commit) say whether it was alone. */
async function startOver(file: string, cache: EmptyCommitCache, commit: () => Promise<StartedOver>): Promise<void> {
  // The store is open here and the rounds run: asked before each version, which would open a closed store again.
  const live = (): boolean => timer !== null && !homeWritesStopped() && walConnectionsNow().some((db) => db.name === file)
  if (!live()) return
  // The count first, the version after it: a commit between the two makes the count differ, never the reverse.
  const before = await walCounters(file)
  if (!live()) return
  const from = cache.version()
  noteWalStartingOver(file, true)
  let r: StartedOver
  try { r = await commit() } finally { noteWalStartingOver(file, false) }
  if (!r.ok) { stats.startOverFailed += 1; return }
  stats.startedOver += 1
  stats.startOverMaxMs = Math.max(stats.startOverMaxMs, r.ms ?? 0)
  if (!live()) return
  const to = cache.version()
  const after = await walCounters(file)
  const alone = !!before && !!after && after.commits === ((before.commits + 1) >>> 0)
  // A few a day: each tells the wait the loop did not have, and whether the cache could be kept.
  log.web.info('sqlite: a WAL began again, off the loop', { file, ms: Math.round(r.ms ?? 0), alone })
  if (!alone) return
  stats.startedOverAlone += 1
  cache.sameRows(from, to)
}

interface FileState {
  running: boolean
  fails: number
  pageSize: number | null
  /** When its last checkpoint that left no frame behind began (null: not read yet; 0: not known). */
  fullAt: number | null
  /** Frames this module's runs copied that the next round's backfill reading will show. */
  ownCopied: number
}
const files = new Map<string, FileState>()
const stats = {
  rounds: 0, runs: 0, failures: 0, maxMs: 0, fellBack: 0,
  /** Empty commits the worker made after a full checkpoint, those no other commit came beside, the refused ones (a writer held the lock), the slowest. */
  startedOver: 0, startedOverAlone: 0, startOverFailed: 0, startOverMaxMs: 0,
}
let timer: ReturnType<typeof setInterval> | null = null
let gapMs = CHECKPOINT_GAP_MS

/** Checkpoints running on a worker now. */
export function walCheckpointsRunning(): number {
  let n = 0
  for (const s of files.values()) if (s.running) n += 1
  return n
}

/** What the checkpointer did since it started. */
export function walCheckpointStats(): Readonly<typeof stats> { return { ...stats } }

function stateOf(file: string): FileState {
  let s = files.get(file)
  if (!s) { s = { running: false, fails: 0, pageSize: null, fullAt: null, ownCopied: 0 }; files.set(file, s) }
  return s
}

/** The connections of each file that checkpoint off the loop, with the smallest threshold they set. */
function dueFiles(): Map<string, { conns: Database[]; pages: number }> {
  const out = new Map<string, { conns: Database[]; pages: number }>()
  for (const db of walConnectionsNow()) {
    const pages = db.walCheckpointPages
    if (pages === null || pages <= 0) continue
    const cur = out.get(db.name)
    if (cur) { cur.conns.push(db); cur.pages = Math.min(cur.pages, pages) } else out.set(db.name, { conns: [db], pages })
  }
  return out
}

/** The files whose -shm this process holds a read handle on (tests). */
export function walShmReadersHeld(): string[] {
  return heldPaths().filter((p) => p.endsWith('-shm')).map((p) => p.slice(0, -'-shm'.length))
}

/**
 * Frames of `file`'s WAL not yet copied into the database file: the wal-index header's mxFrame
 * (offset 16) less the checkpoint's nBackfill (offset 96), native byte order, from the -shm
 * (sqlite.org/walformat.html), through a handle kept open (src/lib/held-file-handle.ts: never a
 * fresh open and close, which drops SQLite's locks on it). Null when it cannot be read: the -wal's
 * size stands in then.
 */
export async function walFramesPending(file: string): Promise<number | null> {
  const c = await walCounters(file)
  return c && c.mx >= c.backfilled ? c.mx - c.backfilled : null
}

interface WalCounters { mx: number; backfilled: number; pageSize: number; commits: number }

/**
 * The wal-index header's frame counts, page size (offset 14; 1 stands for 65536) and commit count
 * (iChange, offset 8: one more at every commit), or null when it cannot be read.
 */
async function walCounters(file: string): Promise<WalCounters | null> {
  try {
    const buf = await readHeld(`${file}-shm`, 100, 0)
    if (!buf || buf.length < 100) return null
    const le = os.endianness() === 'LE'
    const u32 = (at: number) => (le ? buf.readUInt32LE(at) : buf.readUInt32BE(at))
    // Header version 3007000 in both copies of the header: else it is not one we can read.
    if (u32(0) !== 3007000 || u32(48) !== 3007000) return null
    const szPage = le ? buf.readUInt16LE(14) : buf.readUInt16BE(14)
    return { mx: u32(16), backfilled: u32(96), pageSize: szPage === 1 ? 65536 : szPage || 4096, commits: u32(8) }
  } catch {
    return null
  }
}

/** Each file's counters at the round before, for the bytes written between two rounds. */
const walSeen = new Map<string, WalCounters>()
/** A WAL frame is its page and a 24-byte header (sqlite.org/walformat.html). */
const WAL_FRAME_HEADER = 24

/**
 * The bytes `file`'s database wrote between the last round and this one, noted for the disk-write
 * ledger (observability/disk-writes.ts): the frames added to its WAL, and the frames a checkpoint
 * copied into the database file (at most: a page changed twice is copied once). A count that fell
 * is a WAL that started again from its first frame: what it holds now is what was written since.
 */
function noteWalWrites(file: string, now: WalCounters): void {
  const was = walSeen.get(file)
  walSeen.set(file, now)
  if (!was) return
  const frames = now.mx >= was.mx ? now.mx - was.mx : now.mx
  // This module's runs note their own copies at their disk cost (walCopyGroups); a copy another
  // connection made since is noted here, at a page a frame (a page changed twice is copied once).
  const s = stateOf(file)
  // A WAL started again: the copies a run noted were of its frames before, none of these.
  if (now.mx < was.mx) s.ownCopied = 0
  const copied = now.backfilled >= was.backfilled ? now.backfilled - was.backfilled : now.backfilled
  const others = Math.max(0, copied - s.ownCopied)
  s.ownCopied = Math.max(0, s.ownCopied - copied)
  noteDiskWrite(file, frames * (now.pageSize + WAL_FRAME_HEADER) + others * now.pageSize)
}

/** The wal-index (-shm): 32 KB blocks; the first's 136-byte header leaves room for 4062 page numbers, the others hold 4096. */
const WALINDEX_BLOCK = 32_768
const WALINDEX_HEADER = 136
const WALINDEX_FIRST = 4062
const WALINDEX_PER_BLOCK = 4096

/**
 * The cost to the disk of copying `file`'s WAL frames `from` to `to` (0-based, end excluded) into
 * the database file: one memory page (VM_PAGE_BYTES) per distinct group of pages they name, or a
 * database page each when pages are bigger. The page numbers are the wal-index's own (the -shm,
 * native byte order, sqlite.org/walformat.html), read through its kept handle: 4 bytes a frame.
 * Null when they cannot be read.
 */
export async function walCopyGroups(file: string, from: number, to: number, pageSize: number): Promise<number | null> {
  if (to <= from) return 0
  const perGroup = Math.max(1, Math.floor(VM_PAGE_BYTES / pageSize))
  const groups = new Set<number>()
  const le = os.endianness() === 'LE'
  // Frame i (0-based) is the wal-index's frame i + 1: block 0 for the first 4062, then 4096 a block.
  let i = from
  while (i < to) {
    const block = i < WALINDEX_FIRST ? 0 : 1 + Math.floor((i - WALINDEX_FIRST) / WALINDEX_PER_BLOCK)
    const first = block === 0 ? 0 : WALINDEX_FIRST + (block - 1) * WALINDEX_PER_BLOCK
    const room = (block === 0 ? WALINDEX_FIRST : WALINDEX_PER_BLOCK) - (i - first)
    const n = Math.min(room, to - i)
    const at = block * WALINDEX_BLOCK + (block === 0 ? WALINDEX_HEADER : 0) + (i - first) * 4
    const buf = await readHeld(`${file}-shm`, n * 4, at).catch(() => null)
    if (!buf || buf.length < n * 4) return null
    for (let k = 0; k < n; k++) {
      const page = le ? buf.readUInt32LE(k * 4) : buf.readUInt32BE(k * 4)
      if (page > 0) groups.add(Math.floor((page - 1) / perGroup))
    }
    i += n
  }
  return groups.size
}

/** What one copied group costs the disk: a memory page, or the database page when that is bigger. */
const groupBytes = (pageSize: number) => Math.max(pageSize, VM_PAGE_BYTES)

/**
 * When `file` was last checkpointed, as the file itself says: in WAL mode only a checkpoint writes it.
 * A copy, or a checkpoint a reader cut short, moves its time too: the next one then waits up to the
 * gap, or the cap. 0 when it cannot be read, or when its time is ahead of the clock (no gap then).
 */
async function writtenAt(file: string): Promise<number> {
  try {
    const at = (await fs.promises.stat(file)).mtimeMs
    return at <= Date.now() ? at : 0
  } catch { return 0 }
}

/**
 * Whether a store that empties its WAL at its open (`wal_checkpoint(TRUNCATE)`, so it never grows without
 * end) leaves this one to the rounds above: where copies are spaced, and it holds under twice what a round lets
 * a WAL of `pages` reach. A bigger one was left by a server whose checkpoints failed.
 */
export function walLeftAtOpen(file: string, pages = 1000, gap = gapMs): boolean {
  if (gap <= 0) return false
  const wal = fs.statSync(`${file}-wal`, { throwIfNoEntry: false })
  return !!wal && wal.size < 2 * HARD_CAP_FACTOR * pages * (4096 + 24)
}

async function walBytes(file: string): Promise<number> {
  try { return (await fs.promises.stat(`${file}-wal`)).size } catch { return 0 }
}

/** One round: each file whose WAL holds its threshold's pages is checkpointed off the loop. */
export async function checkpointRound(): Promise<void> {
  // A leader switch's stop began: the database files stay as its final batch reads them.
  if (homeWritesStopped()) return
  // One round at a time: a slow disk can make one outlast the interval.
  if (roundRunning) return
  roundRunning = true
  try { await oneRound() } finally { roundRunning = false }
}

let roundRunning = false

async function oneRound(): Promise<void> {
  stats.rounds += 1
  await releaseStaleHeld()
  for (const [file, { conns, pages }] of dueFiles()) {
    const s = stateOf(file)
    const counters = await walCounters(file)
    if (counters) noteWalWrites(file, counters)
    if (s.running) continue
    const frames = counters && counters.mx >= counters.backfilled ? counters.mx - counters.backfilled : null
    // Pages not yet in the database file; the -wal's size stands in when the -shm cannot be read.
    let pending: number
    if (frames === null) {
      if (s.pageSize === null) {
        try { s.pageSize = Number(conns[0].pragma('page_size', { simple: true })) || 4096 } catch { s.pageSize = 4096 }
      }
      pending = Math.floor((await walBytes(file)) / s.pageSize)
    } else pending = frames
    if (pending < pages) continue
    // Spaced: a WAL under its hard cap waits out the gap after its last full checkpoint.
    // The file's time is read before this process's first run, so a run a reader cut short does not start the gap.
    s.fullAt ??= await writtenAt(file)
    if (Date.now() - s.fullAt < gapMs && pending < pages * HARD_CAP_FACTOR) continue
    s.running = true
    const startedAt = Date.now()
    // What a full copy of the frames not yet in the database file writes, read before the run.
    const groups = counters && frames !== null && frames > 0
      ? await walCopyGroups(file, counters.backfilled, counters.mx, counters.pageSize) : null
    const failed = (message: string | undefined) => {
      stats.failures += 1
      s.fails += 1
      log.web.warn('sqlite: a WAL checkpoint off the loop failed', { file, fails: s.fails, error: message })
      if (s.fails >= FAILS_BEFORE_FALLBACK) {
        // Its WAL must not grow without end: SQLite checkpoints it again itself, on the loop, a connection opened later too.
        stats.fellBack += 1
        walCheckpointsOnLoopFor(file)
        log.web.warn('sqlite: WAL checkpoints of this file are SQLite\'s own again', { file })
      }
    }
    let run: Promise<CheckpointResult>
    const cache = startsOver.get(file)
    try {
      run = checkpointOffThread(file, CHECKPOINT_DEADLINE_MS, 'PASSIVE', cache && ((commit) => startOver(file, cache, commit)))
    } catch (err) { s.running = false; failed(err instanceof Error ? err.message : String(err)); continue }
    void run.then((r) => {
      s.running = false
      stats.runs += 1
      if (r.ok && r.busy === 0) {
        s.fails = 0
        // Every frame copied: the gap starts. A run a reader cut short is tried again next round.
        if (typeof r.log === 'number' && typeof r.checkpointed === 'number' && r.checkpointed >= r.log) s.fullAt = startedAt
        // A run that copied only part of the frames (a reader held the rest) is noted at that share.
        if (counters && frames) {
          const copied = Math.max(0, typeof r.checkpointed === 'number' ? r.checkpointed - counters.backfilled : frames)
          s.ownCopied += copied
          const share = Math.min(1, copied / frames)
          // Pages unreadable: each copied frame at a page, as before.
          // Named apart from the WAL's own bytes: what a wider gap would save is in this one alone.
          noteDiskWrite(`${file}-copy`, groups !== null ? Math.round(groups * share) * groupBytes(counters.pageSize) : copied * counters.pageSize)
        }
        stats.maxMs = Math.max(stats.maxMs, r.ms ?? 0)
        if ((r.ms ?? 0) >= SLOW_CHECKPOINT_MS) log.web.info('sqlite: a WAL checkpoint ran long, off the loop', { file, ms: Math.round(r.ms ?? 0), frames: r.log, checkpointed: r.checkpointed })
        return
      }
      // busy: a reader or writer held it this time (PASSIVE never waits); not a failure of the worker.
      if (r.ok) return
      failed(r.message)
    }, (err) => { s.running = false; failed(err instanceof Error ? err.message : String(err)) })
  }
}

/** Every WAL connection of the process checkpoints off the loop from now on, and the rounds start. */
export function startWalCheckpointer(opts: { everyMs?: number; gapMs?: number } = {}): void {
  if (timer) return
  gapMs = opts.gapMs ?? CHECKPOINT_GAP_MS
  leaveWalDatabasesOpen(() => false)
  setWalCheckpointsOffLoop(true)
  timer = setInterval(() => { void checkpointRound().catch((err) => log.web.warn('sqlite: a WAL checkpoint pass threw', { error: String(err) })) }, opts.everyMs ?? CHECK_EVERY_MS)
  timer.unref?.()
}

/**
 * Stops the rounds and gives every connection SQLite's own checkpoint back. Not in a process that is
 * ending (`endsProcess`): the stop's next commit would copy each WAL over its threshold, on the loop,
 * just before the end leaves it to the next server or copies it anyway. There, once the stop is known
 * to be a restart's, a store's own close leaves its file to the next server too.
 */
export function stopWalCheckpointer(opts: { endsProcess?: boolean } = {}): void {
  if (timer) { clearInterval(timer); timer = null }
  if (!opts.endsProcess) setWalCheckpointsOffLoop(false)
  else if (CHECKPOINT_GAP_MS > 0) leaveWalDatabasesOpen(() => serverStopWords() !== '')
  files.clear()
  walSeen.clear()
  // Kept handles stay: one closed while its database is open would drop SQLite's locks on it.
  void releaseStaleHeld()
}
