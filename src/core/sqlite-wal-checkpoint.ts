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
 */
import fs from 'node:fs'
import os from 'node:os'
import { log } from '../logging/index.js'
import { heldPaths, readHeld, releaseStaleHeld } from '../lib/held-file-handle.js'
import { homeWritesStopped } from '../lib/leader-clocks.js'
import { setAwakeTimeout } from '../lib/awake-deadline.js'
import { setWalCheckpointsOffLoop, walCheckpointsOnLoopFor, walConnectionsNow, sqliteWorker, type Database } from '../lib/sqlite.js'
import { noteDiskWrite } from './observability/disk-writes.js'

export const CHECK_EVERY_MS = 10_000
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
let db
try {
  // create: false: a file removed meanwhile is not made again, empty.
  db = new Database(workerData.file, { readwrite: true, create: false })
  db.exec('PRAGMA busy_timeout = 0')
  const t0 = performance.now()
  const row = db.query('PRAGMA wal_checkpoint(PASSIVE)').get()
  parentPort.postMessage({ ok: true, busy: row.busy, log: row.log, checkpointed: row.checkpointed, ms: performance.now() - t0 })
} catch (error) {
  parentPort.postMessage({ ok: false, message: error && error.message ? error.message : String(error) })
} finally {
  try { db && db.close() } catch {}
}
`

export interface CheckpointResult { ok: boolean; busy?: number; log?: number; checkpointed?: number; ms?: number; message?: string }

/** One PASSIVE checkpoint of `file` on a worker thread. */
export function checkpointOffThread(file: string, deadlineMs = CHECKPOINT_DEADLINE_MS): Promise<CheckpointResult> {
  return new Promise((resolve) => {
    const worker = sqliteWorker(CHECKPOINT_WORKER, { workerData: { file } })
    let settled = false
    const settle = (r: CheckpointResult): void => {
      if (settled) return
      settled = true
      timer.clear()
      void worker.terminate()
      resolve(r)
    }
    const timer = setAwakeTimeout(() => settle({ ok: false, message: `the checkpoint took over ${Math.round(deadlineMs / 1000)} s` }), deadlineMs).unref()
    worker.unref()
    worker.once('message', (m: CheckpointResult) => settle(m))
    worker.once('error', (err) => settle({ ok: false, message: err instanceof Error ? err.message : String(err) }))
    worker.once('exit', (code) => settle({ ok: false, message: `the checkpoint worker exited with code ${code}` }))
  })
}

interface FileState { running: boolean; fails: number; pageSize: number | null }
const files = new Map<string, FileState>()
const stats = { rounds: 0, runs: 0, failures: 0, maxMs: 0, fellBack: 0 }
let timer: ReturnType<typeof setInterval> | null = null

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
  if (!s) { s = { running: false, fails: 0, pageSize: null }; files.set(file, s) }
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

interface WalCounters { mx: number; backfilled: number; pageSize: number }

/** The wal-index header's frame counts and page size (offset 14; 1 stands for 65536), or null when it cannot be read. */
async function walCounters(file: string): Promise<WalCounters | null> {
  try {
    const buf = await readHeld(`${file}-shm`, 100, 0)
    if (!buf || buf.length < 100) return null
    const le = os.endianness() === 'LE'
    const u32 = (at: number) => (le ? buf.readUInt32LE(at) : buf.readUInt32BE(at))
    // Header version 3007000 in both copies of the header: else it is not one we can read.
    if (u32(0) !== 3007000 || u32(48) !== 3007000) return null
    const szPage = le ? buf.readUInt16LE(14) : buf.readUInt16BE(14)
    return { mx: u32(16), backfilled: u32(96), pageSize: szPage === 1 ? 65536 : szPage || 4096 }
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
  const copied = now.backfilled >= was.backfilled ? now.backfilled - was.backfilled : now.backfilled
  noteDiskWrite(file, frames * (now.pageSize + WAL_FRAME_HEADER) + copied * now.pageSize)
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
    if (frames === null) {
      if (s.pageSize === null) {
        try { s.pageSize = Number(conns[0].pragma('page_size', { simple: true })) || 4096 } catch { s.pageSize = 4096 }
      }
      if ((await walBytes(file)) < pages * s.pageSize) continue
    } else if (frames < pages) continue
    s.running = true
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
    try { run = checkpointOffThread(file) } catch (err) { s.running = false; failed(err instanceof Error ? err.message : String(err)); continue }
    void run.then((r) => {
      s.running = false
      stats.runs += 1
      if (r.ok && r.busy === 0) {
        s.fails = 0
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
export function startWalCheckpointer(opts: { everyMs?: number } = {}): void {
  if (timer) return
  setWalCheckpointsOffLoop(true)
  timer = setInterval(() => { void checkpointRound().catch((err) => log.web.warn('sqlite: a WAL checkpoint pass threw', { error: String(err) })) }, opts.everyMs ?? CHECK_EVERY_MS)
  timer.unref?.()
}

/** Stops the rounds and gives every connection SQLite's own checkpoint back. */
export function stopWalCheckpointer(): void {
  if (timer) { clearInterval(timer); timer = null }
  setWalCheckpointsOffLoop(false)
  files.clear()
  walSeen.clear()
  // Kept handles stay: one closed while its database is open would drop SQLite's locks on it.
  void releaseStaleHeld()
}
