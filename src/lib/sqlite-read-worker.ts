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
 *
 * `keptReader` is the same read on a worker its owner keeps (a search index handle, whose every search
 * reads): `readOffThread` starts a worker and opens the file for each read, about 20 ms a read, and a
 * full search reads three or four times one after another.
 */
import type { Worker } from 'node:worker_threads'
import { setAwakeTimeout, type AwakeTimer } from './awake-deadline.js'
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
  const chunk = workerData.chunkRows
  if (chunk > 0) {
    // In parts: each message is taken by the loop in one step, so none is large.
    results.forEach((rows, query) => {
      for (let at = 0; at < rows.length; at += chunk) parentPort.postMessage({ part: true, query, rows: rows.slice(at, at + chunk) })
    })
    // Each query's row count: the parent rejects an answer that lost a part on the way.
    parentPort.postMessage({ ok: true, results: null, counts: results.map((rows) => rows.length) })
  } else {
    parentPort.postMessage({ ok: true, results })
  }
} catch (error) {
  try { db && db.close() } catch {}
  db = null
  parentPort.postMessage({ ok: false, message: error && error.message ? error.message : String(error) })
}
`

/** The same read on this thread, in one transaction: a `:memory:` database, and a fallback's read here (readFallback). */
export function readInPlace(db: Database, queries: readonly ReadQuery[], prelude: readonly string[] = []): ReadRows[] {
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
export function readOffThread(db: Database, queries: readonly ReadQuery[], opts: { deadlineMs?: number; prelude?: readonly string[]; chunkRows?: number } = {}): Promise<ReadRows[]> {
  const file = db.name
  const prelude = opts.prelude ?? []
  if (!file || file === ':memory:') return Promise.resolve().then(() => readInPlace(db, queries, prelude))
  // `chunkRows`: the rows come back in messages of at most this many, each taken by the loop in its
  // own step (a 35 MB answer as one message held the loop 81 to 132 ms to decode, 2026-12-13).
  const chunkRows = opts.chunkRows && opts.chunkRows > 0 ? Math.floor(opts.chunkRows) : 0
  const parts: ReadRows[] = queries.map(() => [])
  return new Promise((resolve, reject) => {
    const worker = sqliteWorker(READ_WORKER, { workerData: { file, queries, prelude, tablesSql: TABLES_SQL, busyTimeout: 5_000, chunkRows } })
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
    worker.on('message', (m: { ok?: boolean; part?: true; query?: number; rows?: ReadRows; results?: ReadRows[] | null; counts?: number[]; message?: string }) => {
      if (m.part) {
        const into = parts[m.query ?? -1]
        if (into && m.rows) for (const row of m.rows) into.push(row)
        return
      }
      if (!m.ok) return settle(new Error(m.message ?? 'the database read failed'))
      if (m.results) return settle(undefined, m.results)
      // In parts: a short answer is never taken for the table (a whole-store write's diff against it would delete rows).
      const lost = parts.findIndex((rows, i) => rows.length !== m.counts?.[i])
      if (lost >= 0) return settle(new Error(`the database read lost rows on the way: query ${lost} sent ${m.counts?.[lost] ?? '?'} rows, ${parts[lost]!.length} arrived`))
      settle(undefined, parts)
    })
    worker.once('error', (err) => settle(err instanceof Error ? err : new Error(String(err))))
    worker.once('exit', (code) => settle(new Error(`the database read worker exited with code ${code}`)))
  })
}

/**
 * The kept worker: one read-only connection, opened once, serving one request at a time in the order
 * they came. Each request is its own snapshot (BEGIN, then COMMIT in a finally), so between requests
 * the connection holds no read mark and a checkpoint is never held back by it. Each statement is
 * prepared and finalized, never `db.query` (which caches every SQL text, and a search's are all new).
 */
const KEPT_READ_WORKER = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
// create: false: a file removed meanwhile is not made again, empty. A failed open throws: the reader's 'error'.
const db = new Database(workerData.file, { readonly: true, create: false })
db.exec('PRAGMA busy_timeout = ' + workerData.busyTimeout)
// The page cache every connection of sqlite.ts gets: at SQLite's 2 MB default a search's probes
// read their pages again each time, and a full search was 5 to 10% slower than on the loop.
db.exec('PRAGMA cache_size = -16000')
const all = (sql, args) => {
  const stmt = db.prepare(sql)
  try { return stmt.all(...(args || [])) } finally { stmt.finalize() }
}
parentPort.on('message', (m) => {
  if (m.close) {
    try { db.close() } catch {}
    parentPort.postMessage({ closed: true })
    return
  }
  let results
  let failure
  let open = false
  try {
    db.exec('BEGIN')
    open = true
    let tables
    const read = (q) => {
      if (q.ifTable) {
        tables = tables || new Set(all(workerData.tablesSql).map((r) => r.name))
        if (!tables.has(q.ifTable)) return []
      }
      try { return all(q.sql, q.args) } catch (error) { if (q.emptyOnError) return []; throw error }
    }
    results = m.queries.map(read)
  } catch (error) {
    failure = error && error.message ? error.message : String(error)
  } finally {
    if (open) { try { db.exec('COMMIT') } catch {} }
  }
  parentPort.postMessage(failure === undefined ? { id: m.id, ok: true, results } : { id: m.id, ok: false, message: failure })
})
`

/** After a kept reader's worker failed, reads are refused this long (each caller reads in place), then a new one starts. */
export const KEPT_READER_COOLDOWN_MS = 30_000
/** An idle worker asked to close that has not closed by then is ended. */
const KEPT_READER_CLOSE_GRACE_MS = 2_000

export interface KeptReader {
  /**
   * The rows of each statement, in order, from one snapshot, read on the kept worker (started on the
   * first read). The deadline counts from the call, so the time spent behind earlier requests counts.
   * A deadline, a failed read or a worker that exits rejects every request waiting and ends the worker;
   * reads are then refused for the cooldown, and the next read after it starts a new worker.
   */
  read(queries: readonly ReadQuery[], opts?: { deadlineMs?: number }): Promise<ReadRows[]>
  /** Rejects what waits and ends the worker; an idle one closes its connection first. Later reads reject. */
  close(): void
  /** For tests: whether a worker runs, the requests it has not answered, the workers started, and until when reads are refused. */
  readonly state: { running: boolean; pending: number; started: number; coolingUntil: number }
  /** For tests: resolves once the last worker this reader ended (a close, a failure) has exited. */
  ended(): Promise<void>
}

/** A read refused or dropped because its reader was closed (its owner closed): not a failure of the worker. */
export class ReaderClosedError extends Error {
  constructor() {
    super('the database reader is closed')
    this.name = 'ReaderClosedError'
  }
}

let keptWorkersStarted = 0
/** For tests: the kept readers' workers started in this process. */
export const _keptWorkersStartedForTesting = (): number => keptWorkersStarted

/** A reader of `db`'s file on a worker kept between reads (see KeptReader). `:memory:` is read in place. */
export function keptReader(db: Database, opts: { cooldownMs?: number; now?: () => number } = {}): KeptReader {
  const file = db.name
  const inPlace = !file || file === ':memory:'
  const cooldownMs = opts.cooldownMs ?? KEPT_READER_COOLDOWN_MS
  /** The cooldown's clock (a test moves it). */
  const now = opts.now ?? Date.now
  const pending = new Map<number, { resolve: (rows: ReadRows[]) => void; reject: (err: Error) => void; timer: AwakeTimer }>()
  let worker: Worker | null = null
  let nextId = 0
  let started = 0
  let coolingUntil = 0
  let closed = false
  let ended: Promise<void> = Promise.resolve()
  const exitOf = (w: Worker): Promise<void> => new Promise((resolve) => { w.once('exit', () => resolve()) })

  /** The worker's answer listener, on only while a read waits: in Bun a 'message' listener keeps an unref()'d worker, and the process, alive. */
  let onMessage: ((m: { id?: number; ok?: boolean; results?: ReadRows[]; message?: string }) => void) | null = null
  const listen = (on: boolean): void => {
    if (!worker || !onMessage) return
    if (on) worker.on('message', onMessage)
    else worker.off('message', onMessage)
  }
  const rejectAll = (err: Error): void => {
    for (const p of pending.values()) { p.timer.clear(); p.reject(err) }
    pending.clear()
  }
  /** The worker failed (a deadline, a read, an exit): every waiting read rejects, and it ends. */
  const fail = (err: Error): void => {
    const w = worker
    if (pending.size > 0) listen(false)
    worker = null
    if (w) { ended = exitOf(w); void w.terminate() }
    coolingUntil = now() + cooldownMs
    rejectAll(err)
  }
  const start = (): Worker => {
    const w = sqliteWorker(KEPT_READ_WORKER, { workerData: { file, tablesSql: TABLES_SQL, busyTimeout: 5_000 } })
    started++
    keptWorkersStarted++
    // Never what keeps the process alive.
    w.unref()
    onMessage = (m) => {
      if (w !== worker || m.id === undefined) return
      const p = pending.get(m.id)
      if (!p) return
      pending.delete(m.id)
      p.timer.clear()
      if (pending.size === 0) listen(false)
      if (m.ok) { p.resolve(m.results ?? []); return }
      const err = new Error(m.message ?? 'the database read failed')
      p.reject(err)
      fail(err)
    }
    w.on('error', (err) => { if (w === worker) fail(err instanceof Error ? err : new Error(String(err))) })
    w.on('exit', (code) => { if (w === worker) fail(new Error(`the database read worker exited with code ${code}`)) })
    return w
  }

  return {
    read(queries, { deadlineMs = READ_OFF_THREAD_DEADLINE_MS } = {}) {
      if (closed) return Promise.reject(new ReaderClosedError())
      if (inPlace) return Promise.resolve().then(() => readInPlace(db, queries, []))
      if (!worker && now() < coolingUntil) return Promise.reject(new Error('the database read worker failed a moment ago'))
      const w = worker ?? (worker = start())
      const id = ++nextId
      return new Promise<ReadRows[]>((resolve, reject) => {
        // Awake time: a read armed before the Mac slept is not timed out the moment it wakes.
        const timer = setAwakeTimeout(() => fail(new Error(`the database read did not finish in ${deadlineMs} ms`)), deadlineMs)
        if (pending.size === 0) listen(true)
        pending.set(id, { resolve, reject, timer })
        try {
          w.postMessage({ id, queries })
        } catch (err) {
          // Arguments that cannot cross (a function, a symbol): this read alone fails, the worker is fine.
          pending.delete(id)
          timer.clear()
          if (pending.size === 0) listen(false)
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      })
    },
    close() {
      if (closed) return
      closed = true
      const w = worker
      if (pending.size > 0) listen(false)
      worker = null
      rejectAll(new ReaderClosedError())
      if (!w) return
      ended = exitOf(w)
      // The close waits behind a read in flight: the worker ends that read (its COMMIT), closes its
      // connection and says so. Ended without closing, a read would keep its read mark, pinning the
      // WAL of a file opened again, or a removed file's space. One stuck past the grace is ended.
      const grace = setAwakeTimeout(() => void w.terminate(), KEPT_READER_CLOSE_GRACE_MS).unref()
      w.on('message', (m: { closed?: boolean }) => {
        if (!m.closed) return
        grace.clear()
        void w.terminate()
      })
      w.postMessage({ close: true })
    },
    get state() {
      return { running: worker !== null, pending: pending.size, started, coolingUntil }
    },
    ended: () => ended,
  }
}

/** A reader's fallback is said at most once per this long, with the count since the last line. */
export const READ_FALLBACK_WARN_EVERY_MS = 10 * 60_000

/**
 * The one policy of a read that goes to a worker and must answer anyway: the worker's rows, or when
 * the worker fails or is late, the same rows read on the loop (`here`). A closed reader is no
 * failure: its ReaderClosedError goes to the caller, and nothing is read on a closed handle. A
 * worker that fails every time costs each read the loop again, so it is said (`warn`), at most once
 * per READ_FALLBACK_WARN_EVERY_MS. One per kind of read, each with its own count.
 */
export interface ReadFallback {
  run<T>(read: () => Promise<T>, here: () => T | Promise<T>, warn?: (error: string, failures: number) => void): Promise<T>
  /** For tests: the next failure is said at once. */
  reset(): void
}

export function readFallback(): ReadFallback {
  let at = -Infinity
  let since = 0
  return {
    async run(read, here, warn) {
      try {
        return await read()
      } catch (err) {
        if (err instanceof ReaderClosedError) throw err
        since += 1
        if (Date.now() - at >= READ_FALLBACK_WARN_EVERY_MS) {
          warn?.(err instanceof Error ? err.message : String(err), since)
          at = Date.now()
          since = 0
        }
        return here()
      }
    },
    reset() { at = -Infinity; since = 0 },
  }
}
