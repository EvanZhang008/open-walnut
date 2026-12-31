/**
 * Writes a database anew in its own file, so that it holds none of the text its rows no longer hold.
 *
 * SQLite keeps dropped text in free pages, in the write-ahead log, and in the unused part of pages
 * still in use: a page split leaves old cells there, and `secure_delete` does not clear them (random
 * databases whose free pages were zeroed and whose log was truncated still held dropped words in 4 of
 * 12, all in used pages). VACUUM writes each live row into a new page and the new pages over the file's,
 * so all of that goes. Full-text segments are rows of their own: the caller merges them first.
 *
 * VACUUM holds the write lock from its start to its commit (20 s for 785 MB on a loaded host). It runs on
 * a worker, and readers read on, but a write on another connection is refused meanwhile. No write is
 * lost by that: whoever owns the database waits for `vacuumRunning(file)` and writes then. A database
 * whose writers cannot wait gets a clean copy instead (sqlite-clean-copy.ts), which loses what is
 * written while it is made.
 *
 * A stop in the middle leaves the database as it was (the commit is one record of the log).
 */
import fs from 'node:fs'
import path from 'node:path'
import { sqliteWorker, UTILITY_QOS_WORKER_PRELUDE } from './sqlite.js'

/** Free space left over beside what the work needs: the new pages twice, in a temp file and in the log. */
const SPARE_BYTES = 2 * 1024 ** 3
/** A reader holds the log: the worker asks for it again this often, for this long. */
const TRUNCATE_PAUSE_MS = 500
const TRUNCATE_FOR_MS = 5 * 60_000

const VACUUM_WORKER = UTILITY_QOS_WORKER_PRELUDE + String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const { file, busyTimeout, pauseMs, truncateForMs } = workerData
let db = null
let answer = null
// PASSIVE first: TRUNCATE holds the write lock while it copies, so it finds little left to copy.
const emptyLog = () => {
  try {
    db.exec('PRAGMA busy_timeout = 0')
    db.query('PRAGMA wal_checkpoint(PASSIVE)').get()
    const row = db.query('PRAGMA wal_checkpoint(TRUNCATE)').get()
    return !!row && row.busy === 0
  } catch { return false }
}
const open = () => new Database(file, { readwrite: true, create: false })
try {
  db = open()
  db.exec('PRAGMA busy_timeout = ' + busyTimeout)
  db.exec('VACUUM')
  let emptied = emptyLog()
  db.close(); db = null
  // The write lock is free from here on.
  parentPort.postMessage({ step: 'written' })
  const until = Date.now() + truncateForMs
  while (!emptied && Date.now() < until) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs)
    db = open()
    emptied = emptyLog()
    db.close(); db = null
  }
  answer = { step: 'ended', emptied }
} catch (error) {
  answer = { step: 'failed', message: error && error.message ? error.message : String(error) }
}
try { db && db.close() } catch {}
db = null
parentPort.postMessage(answer)
`

const running = new Map<string, Promise<void>>()

/** Settled when the VACUUM of `file` that holds its write lock now ends, done or not; null when none runs. */
export function vacuumRunning(file: string): Promise<void> | null {
  return running.get(file) ?? null
}

/**
 * Write `file` anew and empty its log. True when both were done; false when a reader held the log all
 * along (the file is clean, the log is not). A failure throws and leaves the database as it was. `wrote`
 * is told the bytes it put on the disk. `heldToTheEnd`: `vacuumRunning` lasts until its log is empty too,
 * for a file the loop writes: each try at the log takes the write lock and syncs the disk with it.
 */
export async function vacuumOffThread(file: string, wrote?: (file: string, bytes: number) => void, { busyTimeout = 5_000, heldToTheEnd = false } = {}): Promise<boolean> {
  if (running.has(file)) throw new Error(`${path.basename(file)} is being written anew already`)
  let freed = (): void => {}
  running.set(file, new Promise<void>((resolve) => { freed = resolve }))
  const free = (): void => { running.delete(file); freed() }
  try {
    const size = (await fs.promises.stat(file)).size
    const disk = await fs.promises.statfs(path.dirname(file))
    if (disk.bavail * disk.bsize < 2 * size + SPARE_BYTES) throw new Error(`not enough free disk space to write ${path.basename(file)} anew`)
    const emptied = await onWorker(file, busyTimeout, heldToTheEnd ? () => {} : free)
    wrote?.(file, 3 * size)
    return emptied
  } finally {
    free()
  }
}

function onWorker(file: string, busyTimeout: number, written: () => void): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const worker = sqliteWorker('sqlite-vacuum', VACUUM_WORKER, { workerData: { file, busyTimeout, pauseMs: TRUNCATE_PAUSE_MS, truncateForMs: TRUNCATE_FOR_MS } })
    worker.unref()
    let settled = false
    const settle = (out: Error | boolean): void => {
      if (settled) return
      settled = true
      void worker.terminate()
      if (out instanceof Error) reject(out)
      else resolve(out)
    }
    worker.on('message', (m: { step: 'written' | 'ended' | 'failed'; emptied?: boolean; message?: string }) => {
      if (m.step === 'written') written()
      else settle(m.step === 'ended' ? m.emptied === true : new Error(m.message ?? 'the VACUUM failed'))
    })
    worker.once('error', (err) => settle(err instanceof Error ? err : new Error(String(err))))
    worker.once('exit', (code) => settle(new Error(`the VACUUM worker exited with code ${code}`)))
  })
}
