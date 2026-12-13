/**
 * Heavy reads of a database, run on a worker thread so the event loop never waits on them.
 *
 * A GROUP BY over a big table is one native call: the loop thread is held from its start to its
 * last row, however well the query is written (the Mac's fleet spend report read 260 to 480 ms of
 * `usage` and `usage_rollup` rows that way, five of the day's seven loop stalls over 1 s, 2026-11-29).
 * `readOffThread` runs a list of read-only statements on a connection of its own, all inside one read
 * transaction (one snapshot, so a report never mixes two moments), and hands back the rows. The
 * caller keeps the sums, the pricing and every other rule: only the reads move.
 *
 * The worker is an eval string over bun:sqlite (sqliteWorker gives it Database), as sqlite.ts's backup worker and
 * sqlite-late-index.ts are, so it runs the same in the compiled binary, which has no worker file to
 * load. A failed read rejects: an error is never an empty answer, but for a statement that asks for
 * one (`emptyOnError`: a search's probe the FTS parser may reject, which matched nothing on the loop
 * too). A database with no file of its own (`:memory:`, which no other thread can open) is read in place.
 */
import { setAwakeTimeout } from './awake-deadline.js'
import { sqliteWorker, type Database } from './sqlite.js'

/** One read-only statement. */
export interface ReadQuery {
  sql: string
  /** Positional parameters. */
  args?: readonly unknown[]
  /** Read only when this table exists; else the answer is no rows (a table another module creates on first use). */
  ifTable?: string
  /** A statement that fails answers no rows, and the others still answer (an FTS expression the parser rejects). */
  emptyOnError?: boolean
}

export type ReadRows = Record<string, unknown>[]

/** A read that has not answered by then is stopped: it rejects, and the caller keeps what it had. */
export const READ_OFF_THREAD_DEADLINE_MS = 120_000

/** The tables a read may skip (`ifTable`): passed to the worker, which holds no SQL of its own. */
const TABLES_SQL = `SELECT name FROM sqlite_master WHERE type = 'table'`

const READ_WORKER = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
let db
try {
  // create: false: a file removed meanwhile is not made again, empty.
  db = new Database(workerData.file, { readonly: true, create: false })
  db.exec('PRAGMA busy_timeout = ' + workerData.busyTimeout)
  for (const sql of workerData.prelude || []) db.exec(sql)
  db.exec('BEGIN')
  const tables = new Set(db.query(workerData.tablesSql).all().map((r) => r.name))
  const read = (q) => {
    if (q.ifTable && !tables.has(q.ifTable)) return []
    try { return db.query(q.sql).all(...(q.args || [])) } catch (error) { if (q.emptyOnError) return []; throw error }
  }
  const results = workerData.queries.map(read)
  // Closed before the answer: the parent ends the worker on it, which could cut a close made after
  // it short with the read transaction still open (as sqlite.ts's inspect worker does).
  db.exec('COMMIT'); db.close(); db = null
  parentPort.postMessage({ ok: true, results })
} catch (error) {
  try { db && db.close() } catch {}
  db = null
  parentPort.postMessage({ ok: false, message: error && error.message ? error.message : String(error) })
}
`

function readInPlace(db: Database, queries: readonly ReadQuery[], prelude: readonly string[]): ReadRows[] {
  for (const sql of prelude) db.exec(sql)
  const tables = new Set((db.prepare(TABLES_SQL).all() as { name: string }[]).map((r) => r.name))
  const read = (q: ReadQuery): ReadRows => {
    if (q.ifTable && !tables.has(q.ifTable)) return []
    try {
      return db.prepare(q.sql).all(...(q.args ?? [])) as ReadRows
    } catch (error) {
      if (q.emptyOnError) return []
      throw error
    }
  }
  return db.transaction(() => queries.map(read))()
}

/**
 * The rows of each statement in `queries`, in order, read on a worker thread from one snapshot of `db`'s file.
 * `prelude`: statements the worker's connection runs first, outside the read (a TEMP view it reads, such as an
 * FTS vocabulary: TEMP objects are the connection's own, so a read-only one may make them).
 */
export function readOffThread(db: Database, queries: readonly ReadQuery[], opts: { deadlineMs?: number; prelude?: readonly string[] } = {}): Promise<ReadRows[]> {
  const file = db.name
  const prelude = opts.prelude ?? []
  if (!file || file === ':memory:') return Promise.resolve().then(() => readInPlace(db, queries, prelude))
  return new Promise((resolve, reject) => {
    const worker = sqliteWorker(READ_WORKER, { workerData: { file, queries, prelude, tablesSql: TABLES_SQL, busyTimeout: 5_000 } })
    let settled = false
    const deadlineMs = opts.deadlineMs ?? READ_OFF_THREAD_DEADLINE_MS
    // Awake time: a read armed before the Mac slept is not timed out the moment it wakes.
    const timer = setAwakeTimeout(() => settle(new Error(`the database read did not finish in ${deadlineMs} ms`)), deadlineMs)
    const settle = (err?: Error, results?: ReadRows[]): void => {
      if (settled) return
      settled = true
      timer.clear()
      void worker.terminate()
      if (err) reject(err)
      else resolve(results ?? [])
    }
    worker.once('message', (m: { ok: boolean; results?: ReadRows[]; message?: string }) => {
      settle(m.ok ? undefined : new Error(m.message ?? 'the database read failed'), m.results)
    })
    worker.once('error', (err) => settle(err instanceof Error ? err : new Error(String(err))))
    worker.once('exit', (code) => settle(new Error(`the database read worker exited with code ${code}`)))
  })
}
