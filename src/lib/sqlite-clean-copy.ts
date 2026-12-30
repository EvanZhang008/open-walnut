/**
 * Writes a copy of a database that holds only what the database still says: none of the text its rows
 * no longer hold, wherever SQLite kept it.
 *
 * SQLite keeps dropped text in free pages, in full-text segments until they merge, in the write-ahead
 * log, and in the unused part of pages still in use: a page split leaves old cells there, and
 * `secure_delete` does not clear them (a random run of 12 databases, wiped in place by merging, zeroing
 * the free pages and truncating the log, still held dropped words in 4, all in used pages). VACUUM INTO
 * writes each live row into a new page, so it leaves all of that behind but the full-text segments,
 * whose blocks are rows of their own. So: a first copy, its full-text tables merged to one segment there,
 * and the copy of that. Nothing takes the write lock of the database itself, however long it runs, and
 * nothing runs on the calling thread.
 */
import fs from 'node:fs'
import { setAwakeTimeout } from './awake-deadline.js'
import { noteDiskWrite } from '../core/observability/disk-writes.js'
import { sqliteWorker, UTILITY_QOS_WORKER_PRELUDE } from './sqlite.js'

const CLEAN_COPY_WORKER = UTILITY_QOS_WORKER_PRELUDE + String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs')
const { file, middle, dest, fts, busyTimeout } = workerData
// Made here first, empty: VACUUM INTO takes an empty file, and only its owner reads it from the start.
const fresh = (f) => { for (const s of ['', '-wal', '-shm', '-journal']) fs.rmSync(f + s, { force: true }); fs.closeSync(fs.openSync(f, 'wx', 0o600)) }
let db = null
let failed = null
let bytes = 0
try {
  fresh(middle)
  fresh(dest)
  // Read-only: a reader of the WAL, which no writer waits for.
  db = new Database(file, { readonly: true })
  db.exec('PRAGMA busy_timeout = ' + busyTimeout)
  let into = db.prepare('VACUUM INTO ?')
  try { into.run(middle) } finally { into.finalize() }
  db.close(); db = null
  db = new Database(middle, { readwrite: true, create: false })
  // Thrown away whatever happens to it: no journal, no sync.
  db.exec('PRAGMA journal_mode = OFF')
  db.exec('PRAGMA synchronous = OFF')
  for (const table of fts) db.exec('INSERT INTO ' + table + '(' + table + ') VALUES(\'optimize\')')
  into = db.prepare('VACUUM INTO ?')
  try { into.run(dest) } finally { into.finalize() }
  db.close(); db = null
  bytes = fs.statSync(middle).size + fs.statSync(dest).size
} catch (error) {
  failed = error && error.message ? error.message : String(error)
}
try { db && db.close() } catch {}
db = null
for (const f of failed === null ? [middle] : [middle, dest]) for (const s of ['', '-wal', '-shm', '-journal']) { try { fs.rmSync(f + s, { force: true }) } catch {} }
parentPort.postMessage(failed === null ? { ok: true, bytes } : { ok: false, message: failed })
`

/** The first copy's file, beside `dest`: gone when the call ends. */
export const cleanCopyMiddle = (dest: string): string => `${dest}.merging`

/** Every file a clean copy to `dest` leaves when its process is stopped halfway; each may hold the dropped text. */
export async function removeCleanCopy(dest: string): Promise<void> {
  await Promise.all([dest, cleanCopyMiddle(dest)].flatMap((f) => ['', '-wal', '-shm', '-journal'].map((end) => fs.promises.rm(f + end, { force: true }))))
}

/** A copy still running then has failed (a hung disk): a caller that waited on would never try again. */
const DEADLINE_MS = 2 * 60 * 60_000

/** Write `file`'s clean copy to `dest` (made anew, 0600); `fts` names its FTS5 tables. A failure throws and leaves no file. */
export async function writeCleanCopy(file: string, dest: string, fts: readonly string[], busyTimeout = 5_000): Promise<void> {
  const bytes = await writtenOffThread(file, dest, fts, busyTimeout)
  noteDiskWrite(dest, bytes)
  // On the disk before it takes the place of a file that is.
  const out = await fs.promises.open(dest, 'r+')
  try { await out.sync() } finally { await out.close() }
}

/** The bytes of both copies. */
function writtenOffThread(file: string, dest: string, fts: readonly string[], busyTimeout: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = sqliteWorker('sqlite-clean-copy', CLEAN_COPY_WORKER, { workerData: { file, middle: cleanCopyMiddle(dest), dest, fts, busyTimeout } })
    worker.unref()
    let settled = false
    const settle = (out: Error | number): void => {
      if (settled) return
      settled = true
      timer.clear()
      void worker.terminate()
      if (out instanceof Error) reject(out)
      else resolve(out)
    }
    const timer = setAwakeTimeout(() => settle(new Error(`the clean copy took over ${DEADLINE_MS / 60_000} minutes`)), DEADLINE_MS).unref()
    worker.once('message', (m: { ok: boolean; bytes?: number; message?: string }) => settle(m.ok ? m.bytes ?? 0 : new Error(m.message ?? 'the clean copy failed')))
    worker.once('error', (err) => settle(err instanceof Error ? err : new Error(String(err))))
    worker.once('exit', (code) => settle(new Error(`the clean copy worker exited with code ${code}`)))
  })
}
