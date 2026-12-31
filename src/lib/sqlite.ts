/**
 * SQLite for Walnut: the one place that opens a database
 * (docs/plan/walnut-single-binary.md).
 *
 * Walnut runs only on bun, whose SQLite is built in (`bun:sqlite`, no native
 * module to compile). The rest of the code keeps the better-sqlite3 API it was
 * written against, which this module provides over bun:sqlite. A process on
 * Node cannot open a database at all: the first open says so.
 *
 * What bun:sqlite does differently, and what this module does about it:
 *  - no busy timeout by default (better-sqlite3 waits 5 s): set from `timeout`;
 *  - a missing row is `null` (better-sqlite3: `undefined`): mapped back;
 *  - a BLOB is a Uint8Array (better-sqlite3: a Buffer): wrapped as a Buffer, no copy;
 *  - no `pragma`, `pluck`, `raw`, `backup`: provided here;
 *  - named parameters need their `@`/`$`/`:` prefix unless the database is
 *    opened `strict`, which it always is (an object's keys bind without one);
 *  - close() keeps the connection open while a prepared statement is alive:
 *    close() finalizes them, and a statement used after close throws as in
 *    better-sqlite3;
 *  - on macOS bun loads the system SQLite, an Apple build. It fails every query
 *    on a database whose file was deleted or replaced while open
 *    (SQLITE_IOERR_VNODE, where better-sqlite3 carries on), keeps -wal and -shm
 *    after the last close, and refuses a read-only open of a WAL database with
 *    no -wal. So on macOS Walnut loads the upstream SQLite that
 *    scripts/build-sqlite-dylib.mjs compiles with better-sqlite3's options
 *    (vendor/sqlite/darwin/, or WALNUT_SQLITE_LIBRARY). Without it the server
 *    logs sqliteLibraryProblem(), the last two quirks are handled here
 *    (persistent WAL off per connection, the -wal created before a read-only
 *    open) and the first one stays;
 *  - better-sqlite3's compile options (foreign keys on, a 16 MB page cache) are
 *    set per connection on a library without them (bun's own on Linux).
 *
 * Left as is: a whole JS number binds as INTEGER on bun and as REAL in
 * better-sqlite3. Same value in INTEGER and REAL columns and in comparisons;
 * it differs only as TEXT ('3' vs '3.0'), in integer division and in json text.
 * bun also accepts what better-sqlite3 refuses (a boolean, get() on a write).
 * Two statements in one prepare, and a transaction function that returns a
 * promise, are refused here as better-sqlite3 refused them.
 */

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { trackWorker } from './worker-census.js'
import { checkOneStatement, refusePromise } from './sqlite-guards.js'

// The plugin database contract's binding rules (better-sqlite3's), for the plugin database
// worker (src/core/plugins/plugin-storage.ts), which can load only this file. Nothing here binds
// through them: Walnut's own statements keep the binding below.
// The ignore is for TS6059 only (the plugin API's module is outside the server emit root, and
// every bundle inlines it); the names are checked: an export the module lacks fails the type check.
// @ts-ignore
import * as pluginBinding from '../../packages/plugin-api/src/sqlite-binding.js'
export const { bindByIndex, onlyTrailingNoise } = pluginBinding

const require = createRequire(import.meta.url)

/**
 * The file a worker thread loads to get this module (a worker shares nothing
 * with the bundle that starts it). Unbundled, that is this file. Inside a tsup
 * bundle (dist/cli.js, dist/web/server.js)
 * it is the module's own build, dist/lib/sqlite.js, a few levels up; from a
 * plugin bundle's folder in <package>/.plugin-cache, <package>/dist/lib/sqlite.js.
 * null when none is found. `here` is the file this code runs from (tests pass one).
 */
export function sqliteModuleFile(here: string = fileURLToPath(import.meta.url)): string | null {
  if (/^sqlite\.[cm]?[jt]s$/.test(path.basename(here))) return here
  let dir = path.dirname(here)
  for (let i = 0; i < 4; i++) {
    for (const candidate of [path.join(dir, 'lib', 'sqlite.js'), path.join(dir, 'dist', 'lib', 'sqlite.js')]) {
      if (fs.existsSync(candidate)) return candidate
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

export interface RunResult {
  changes: number
  lastInsertRowid: number | bigint
}

export interface Options {
  readonly?: boolean
  fileMustExist?: boolean
  /** Busy timeout in ms (default 5000, as better-sqlite3). */
  timeout?: number
  verbose?: (message?: unknown, ...more: unknown[]) => void
  /**
   * Every transaction of this connection begins IMMEDIATE unless it asks for another kind
   * (`.deferred`, `.exclusive`): for a store whose transactions read and then write while other
   * connections (a worker thread's checkpoint, another process) take the write lock for moments.
   * A deferred one is refused at once there; an immediate one waits at BEGIN, up to the busy timeout.
   */
  immediateTransactions?: boolean
  /**
   * The most an outermost transaction's BEGIN waits for the write lock, in ms (0: not at all);
   * the statements inside it then wait as the connection's busy timeout says. For a connection on
   * the event loop whose writes may fail and come again later (a rebuildable index): with
   * immediateTransactions, a transaction that meets another connection's lock fails at BEGIN,
   * having read and written nothing, instead of holding the loop for the busy timeout.
   * Every statement SQLite says may write (sqlite3_stmt_readonly false: a write in any form, DDL,
   * a pragma that writes, BEGIN IMMEDIATE; an exec of several statements too) is capped the same
   * wherever it could wait for the lock: outside a transaction, and inside one that does not hold
   * it yet (deferred, a raw BEGIN or SAVEPOINT). A single meta write during another connection's
   * 10 s index build held the loop the whole 5 s busy timeout, then failed (review of 2026-12-16).
   * Reads, and the statements of an IMMEDIATE transaction, wait as before. Unset: BEGIN waits as
   * any statement does.
   */
  beginBusyTimeoutMs?: number
  /** Told each time a BEGIN under beginBusyTimeoutMs was refused for the lock (it then throws as before). */
  onBeginBusy?: () => void
}

/** Whether `err` is SQLite's refusal for a lock another connection holds. */
export function isSqliteBusy(err: unknown): boolean {
  const code = String((err as { code?: unknown } | null)?.code ?? '')
  return code.startsWith('SQLITE_BUSY') || /database is locked/i.test(err instanceof Error ? err.message : String(err))
}

export interface PragmaOptions {
  simple?: boolean
}

export interface BackupOptions {
  attached?: string
  progress?: (info: { totalPages: number; remainingPages: number }) => number
}

export interface Statement<BindParameters extends unknown[] = unknown[], Result = unknown> {
  readonly source: string
  readonly reader: boolean
  run(...params: BindParameters): RunResult
  get(...params: BindParameters): Result | undefined
  all(...params: BindParameters): Result[]
  iterate(...params: BindParameters): IterableIterator<Result>
  pluck(toggle?: boolean): this
  raw(toggle?: boolean): this
}

export interface Transaction<F extends (...args: never[]) => unknown> {
  (...args: Parameters<F>): ReturnType<F>
  deferred(...args: Parameters<F>): ReturnType<F>
  immediate(...args: Parameters<F>): ReturnType<F>
  exclusive(...args: Parameters<F>): ReturnType<F>
}

export interface Database {
  readonly name: string
  readonly open: boolean
  readonly inTransaction: boolean
  readonly readonly: boolean
  readonly memory: boolean
  prepare<BindParameters extends unknown[] | object = unknown[], Result = unknown>(
    source: string,
  ): BindParameters extends unknown[] ? Statement<BindParameters, Result> : Statement<[BindParameters], Result>
  exec(source: string): this
  pragma(source: string, options?: PragmaOptions): unknown
  transaction<F extends (...args: never[]) => unknown>(fn: F): Transaction<F>
  backup(destination: string, options?: BackupOptions): Promise<{ totalPages: number; remainingPages: number }>
  serialize(options?: { attached?: string }): Buffer
  close(): this
  /** While checkpoints run off the loop: the WAL pages its owner checkpoints at; else null. */
  readonly walCheckpointPages: number | null
  walCheckpointsOffLoop(on: boolean): void
}

export interface DatabaseConstructor {
  new (filename?: string, options?: Options): Database
  (filename?: string, options?: Options): Database
}

// ── bun:sqlite ──────────────────────────────────────────────────────────────

interface BunStatement {
  run(...params: unknown[]): RunResult
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  values(...params: unknown[]): unknown[][]
  iterate(...params: unknown[]): IterableIterator<unknown>
  finalize(): void
  columnNames: string[]
  paramsCount: number
  /** sqlite3_stmt_readonly: the statement does not write the file (bun 1.4.4 has it). */
  readonly readonly: boolean
  toString(): string
}

interface BunDatabase {
  prepare(sql: string): BunStatement
  exec(sql: string): unknown
  transaction<F extends (...args: never[]) => unknown>(fn: F): Transaction<F>
  serialize(name?: string): Uint8Array
  fileControl(op: number, value: number): number
  close(throwOnError?: boolean): void
  inTransaction: boolean
  filename: string
}

type BunDatabaseClass = (new (filename: string, options?: Record<string, boolean>) => BunDatabase) & {
  setCustomSQLite(path: string): boolean
}
interface BunSqlite { Database: BunDatabaseClass; constants: Record<string, number> }

/** Where scripts/build-sqlite-dylib.mjs puts the upstream SQLite, under the package root. */
const BUILT_SQLITE = path.join('vendor', 'sqlite', 'darwin', 'libsqlite3.dylib')

/** The built upstream SQLite, found from this file or from the bundle that inlined it. */
export function builtSqliteLibrary(here: string = fileURLToPath(import.meta.url)): string | null {
  let dir = path.dirname(here)
  for (let i = 0; i < 5; i++) {
    const candidate = path.join(dir, BUILT_SQLITE)
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

let bunModule: BunSqlite | null = null
let library = 'bun'
let libraryProblem: string | null = null
function bunSqlite(): BunSqlite {
  if (bunModule) return bunModule
  const bunVersion = (process.versions as { bun?: string }).bun
  if (typeof bunVersion !== 'string') {
    throw new Error(`Walnut runs on bun, whose SQLite is built in; this process runs on Node ${process.version}, which has none Walnut uses. Run it with bun (https://bun.sh).`)
  }
  // Kept only once the library checks out, so a file that would not load fails every open.
  const mod = require('bun:sqlite') as BunSqlite
  library = 'bun'
  libraryProblem = null
  if (process.platform === 'darwin') {
    library = 'system'
    // WALNUT_SQLITE_LIBRARY names the library (the compiled file ships one);
    // `system` keeps the Apple build on purpose.
    const wanted = process.env.WALNUT_SQLITE_LIBRARY
    if (wanted !== 'system') {
      const custom = wanted || builtSqliteLibrary()
      if (custom && fs.existsSync(custom)) {
        let refused: unknown = null
        try {
          mod.Database.setCustomSQLite(custom)
        } catch (err) {
          // Loaded already in this process: by this code in a worker thread's
          // parent (the same library), or by a bun:sqlite open that skipped this
          // file (Apple's). Or the file would not load. The check below says which.
          refused = err
        }
        const loaded = loadedSqlite(mod, custom, refused)
        if (loaded.isCustom) {
          library = custom
        } else {
          libraryProblem = `SQLite ${loaded.version} was loaded before src/lib/sqlite.ts could load ${custom} (a bun:sqlite open that skips it): this is the macOS system build, which behaves unlike Walnut's`
        }
      } else {
        libraryProblem = wanted
          ? `WALNUT_SQLITE_LIBRARY names no file (${wanted}): SQLite is the macOS system build, which behaves unlike Walnut's`
          : 'the upstream SQLite is not built (run `bun scripts/build-sqlite-dylib.mjs`): SQLite is the macOS system build, which behaves unlike Walnut\'s'
      }
    }
  }
  bunModule = mod
  return mod
}

/**
 * Which SQLite bun has loaded, checked rather than assumed: a library file
 * carries its own sqlite_source_id() string, and Apple's build (3.51.0 in
 * macOS 26, its id ending in "aapl") is not that file. Opens one in-memory
 * database; reads the file once per process (about 3 MB).
 */
function loadedSqlite(mod: BunSqlite, file: string, refused: unknown): { version: string; isCustom: boolean } {
  let db: BunDatabase
  try {
    db = new mod.Database(':memory:')
  } catch (err) {
    // Nothing is loaded: the file itself would not load (refused says why).
    throw new Error(`SQLite ${file} does not load: ${String(refused ?? err).split('\n')[0]}`)
  }
  try {
    const stmt = db.prepare('SELECT sqlite_version(), sqlite_source_id()')
    const [version, sourceId] = (stmt.values()[0] ?? []).map(String)
    stmt.finalize()
    return { version, isCustom: !!sourceId && fs.readFileSync(file).includes(Buffer.from(sourceId)) }
  } finally {
    db.close()
  }
}

/**
 * Which SQLite this process opens databases with: the library file it loaded
 * on macOS, 'system' for the Apple build there, or 'bun' for the one bun
 * carries elsewhere.
 */
export function sqliteLibrary(): string {
  bunSqlite()
  return library
}

/** Why this process runs on the macOS system SQLite without being asked to, or null. */
export function sqliteLibraryProblem(): string | null {
  bunSqlite()
  return libraryProblem
}

/**
 * better-sqlite3 compiles its SQLite with foreign keys on and a 16 MB page
 * cache; so does the built dylib. Another library (bun's own on Linux, the
 * macOS system one) gets both per connection. Read once per process.
 */
let compiledDefaults: boolean | null = null
function hasCompiledDefaults(db: BunDatabase): boolean {
  if (compiledDefaults === null) {
    // The pragma itself, not the pragma_compile_options table: a SELECT reads the schema,
    // which a file that is not a database refuses, and this runs at the first open.
    const stmt = db.prepare('PRAGMA compile_options')
    try {
      const opts = new Set(stmt.values().map((r) => String(r[0])))
      compiledDefaults = opts.has('DEFAULT_FOREIGN_KEYS') && opts.has('DEFAULT_CACHE_SIZE=-16000')
    } finally {
      stmt.finalize()
    }
  }
  return compiledDefaults
}

/**
 * better-sqlite3's SQLite (and the built dylib) is compiled with
 * DEFAULT_WAL_SYNCHRONOUS=1: a connection that enters WAL mode syncs at
 * checkpoints, not at every commit. bun's own on Linux syncs every commit, which
 * waits on the disk on the server's event loop. Read once per process.
 */
let walSyncDefault: boolean | null = null
function hasWalSyncDefault(db: BunDatabase): boolean {
  if (walSyncDefault === null) {
    const stmt = db.prepare('PRAGMA compile_options')
    try {
      walSyncDefault = stmt.values().some((r) => String(r[0]) === 'DEFAULT_WAL_SYNCHRONOUS=1')
    } finally {
      stmt.finalize()
    }
  }
  return walSyncDefault
}

/** A BLOB comes back as a Buffer over the same bytes, as better-sqlite3 gives it. */
function asBuffer(value: unknown): unknown {
  return value instanceof Uint8Array && !Buffer.isBuffer(value)
    ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    : value
}

function fixRow(row: unknown): unknown {
  if (row === null || typeof row !== 'object') return row ?? undefined
  const obj = row as Record<string, unknown>
  for (const key in obj) {
    const v = obj[key]
    if (v instanceof Uint8Array && !Buffer.isBuffer(v)) obj[key] = asBuffer(v)
  }
  return obj
}

/**
 * better-sqlite3's SQLite opens a WAL database read-only with no -wal file on
 * disk (it creates one); the macOS system SQLite refuses ("unable to open
 * database file"). Create the empty -wal it would have made, with the
 * database's own mode. Only for a WAL database: header bytes 18 and 19 are 2.
 */
function ensureWalFileForReadonly(file: string): void {
  try {
    const wal = `${file}-wal`
    if (fs.existsSync(wal)) return
    // Its header is not read with a plain open while this process has it open (sqliteHasOpen).
    if (sqliteHasOpen(file)) return
    const header = Buffer.alloc(20)
    const fd = fs.openSync(file, 'r')
    try {
      if (fs.readSync(fd, header, 0, 20, 0) < 20 || header[18] !== 2 || header[19] !== 2) return
    } finally {
      fs.closeSync(fd)
    }
    fs.writeFileSync(wal, '', { flag: 'wx', mode: fs.statSync(file).mode & 0o777 })
  } catch {
    // The open itself reports any real problem.
  }
}

function fixValues(values: unknown[]): unknown[] {
  for (let i = 0; i < values.length; i++) values[i] = asBuffer(values[i])
  return values
}

/** better-sqlite3 binds an array as positional parameters, and an object beside them as named ones. */
function bindArgs(params: unknown[]): unknown[] {
  if (params.length === 1 && Array.isArray(params[0])) return params[0] as unknown[]
  if (params.some(Array.isArray)) return params.flatMap((p) => (Array.isArray(p) ? p : [p]))
  return params
}

/**
 * Times every statement, exec, pragma and transaction on this thread: the
 * blocking-call ledger (src/core/blocking-calls.ts). begin() runs before the
 * call and returns what end() gets back; `writes` marks a call that may take
 * the write lock (a write statement, exec, pragma, transaction), `file` is the
 * database it ran on. Unset (a worker, a test, a CLI) it costs one lookup on globalThis that
 * finds nothing (below).
 * An interface, not an import: a worker loads this file alone.
 */
export interface SqliteCallObserver {
  begin(writes: boolean): unknown
  /** `otherCopy`: the call ran through another copy of this file than the one that set the observer. */
  end(source: string, token: unknown, writes: boolean, file: string, otherCopy: boolean): void
  /** The rows a read handed back (get: one row), for a meter of the text they hold. */
  rows?(source: string, file: string, rows: readonly unknown[]): void
}

/**
 * The observer lives on globalThis, not in this module: a plugin bundle that imports Walnut's core
 * carries a private copy of this file (core/plugins/plugin-bundle-files.ts), whose own module slot
 * nobody ever set, so none of its calls was timed and a hold made of them named no call (a plugin's
 * own transaction holding the loop read as a stall that named nothing). Every copy reads the one slot; each
 * knows itself by its own symbol, so a call through another copy says so. The slot read costs what
 * the module variable did, set or unset (7 to 17 ns either way, bun 1.4.4 in a Linux dev container).
 * Any copy may clear the slot, whoever set it (tests only).
 */
const OBSERVER_SLOT = Symbol.for('open-walnut.sqliteCallObserver')
const THIS_COPY = Symbol('this copy of sqlite.ts')
interface ObserverSlot { observer: SqliteCallObserver; copy: symbol }
const slotHolder = globalThis as { [OBSERVER_SLOT]?: ObserverSlot }

function noteRows(source: string, file: string, rows: readonly unknown[]): void {
  const observer = slotHolder[OBSERVER_SLOT]?.observer
  if (!observer?.rows || rows.length === 0) return
  try { observer.rows(source, file, rows) } catch { /* a meter never changes the call's result */ }
}
export function setSqliteCallObserver(next: SqliteCallObserver | null): void {
  if (next) slotHolder[OBSERVER_SLOT] = { observer: next, copy: THIS_COPY }
  else delete slotHolder[OBSERVER_SLOT]
}

function timed<T>(source: string, writes: boolean, file: string, call: () => T): T {
  const slot = slotHolder[OBSERVER_SLOT]
  if (!slot) return call()
  const observer = slot.observer
  let token: unknown
  try { token = observer.begin(writes) } catch { return call() }
  try {
    return call()
  } finally {
    try { observer.end(source, token, writes, file, slot.copy !== THIS_COPY) } catch { /* timing never changes the call's result */ }
  }
}

const WRITE_STATEMENT = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i

/** better-sqlite3's error for any use of a closed database or of a statement prepared on one. */
function notOpen(): TypeError {
  return new TypeError('The database connection is not open')
}

class SqliteStatement implements Statement {
  private mode: 'object' | 'pluck' | 'raw' = 'object'
  /** A write statement: it takes the write lock (the ledger samples its CPU and context switches). */
  private readonly writes: boolean
  /**
   * On a connection with beginBusyTimeoutMs only: SQLite says the statement may write the file
   * (sqlite3_stmt_readonly is false: a write in any form, DDL, a pragma that writes, BEGIN
   * IMMEDIATE), so it is capped as a BEGIN wherever it could wait for the lock (capWrite). False
   * on every other connection, which never reads the flag.
   */
  private readonly locks: boolean
  constructor(private readonly stmt: BunStatement, readonly source: string, private readonly owner: SqliteDatabase) {
    this.writes = WRITE_STATEMENT.test(source)
    this.locks = owner.capsOwnTransactions && !stmt.readonly
  }

  get reader(): boolean {
    return this.stmt.columnNames.length > 0
  }

  /** `call`, capped as a BEGIN when this statement may write where it could wait for the lock. */
  private step<T>(call: () => T): T {
    return this.locks ? this.owner.capWrite(call) : call()
  }

  /** sqlite3_bind_parameter_count: the highest parameter index SQLite compiled. */
  get paramsCount(): number {
    return this.stmt.paramsCount
  }

  private live(): BunStatement {
    if (!this.owner.open) throw notOpen()
    return this.stmt
  }

  run(...params: unknown[]): RunResult {
    return timed(this.source, this.writes, this.owner.name, () => this.step(() => this.live().run(...bindArgs(params))))
  }

  get(...params: unknown[]): unknown {
    const row = timed(this.source, this.writes, this.owner.name, () => this.step(() => this.getNow(params)))
    if (row !== undefined && slotHolder[OBSERVER_SLOT]?.observer?.rows) noteRows(this.source, this.owner.name, [row])
    return row
  }

  private getNow(params: unknown[]): unknown {
    const stmt = this.live()
    if (this.mode === 'object') return fixRow(stmt.get(...bindArgs(params)))
    const first = stmt.values(...bindArgs(params))[0]
    if (!first) return undefined
    return this.mode === 'pluck' ? asBuffer(first[0]) : fixValues(first)
  }

  all(...params: unknown[]): unknown[] {
    const rows = timed(this.source, this.writes, this.owner.name, () => this.step(() => this.allNow(params)))
    noteRows(this.source, this.owner.name, rows)
    return rows
  }

  private allNow(params: unknown[]): unknown[] {
    const stmt = this.live()
    if (this.mode === 'object') {
      const rows = stmt.all(...bindArgs(params))
      for (const row of rows) fixRow(row)
      return rows
    }
    const rows = stmt.values(...bindArgs(params))
    return this.mode === 'pluck' ? rows.map((r) => asBuffer(r[0])) : rows.map(fixValues)
  }

  *iterate(...params: unknown[]): IterableIterator<unknown> {
    const stmt = this.live()
    // A write's rows (RETURNING), on a connection that caps it: read at once, under the cap (step),
    // as all() does.
    if (this.locks) {
      for (const v of this.all(...params)) yield v
      return
    }
    if (this.mode === 'object') {
      // Each step is a call of its own for the ledger (timed), as a get() is: the rows it reads to
      // reach the next one are the loop's time, and an untimed iterate would escape every budget.
      const rows = stmt.iterate(...bindArgs(params))[Symbol.iterator]()
      try {
        for (;;) {
          const step = timed(this.source, this.writes, this.owner.name, () => rows.next())
          if (step.done) return
          yield fixRow(step.value)
        }
      } finally {
        rows.return?.()
      }
    }
    // values() has no iterator form; the rare pluck/raw iterate reads them all.
    for (const v of this.all(...params)) yield v
  }

  pluck(toggle = true): this {
    this.mode = toggle ? 'pluck' : this.mode === 'pluck' ? 'object' : this.mode
    return this
  }

  raw(toggle = true): this {
    this.mode = toggle ? 'raw' : this.mode === 'raw' ? 'object' : this.mode
    return this
  }
}

/**
 * VACUUM INTO `temp` from the database file `file`, on a worker thread. One
 * call copies the whole database (4.8 s for a 750 MB one), and on the calling
 * thread it would hold the event loop, and every route, that long. The worker
 * opens its own read-only connection, so it copies the last commit while
 * writers go on (WAL); bun has loaded SQLite for this process already
 * (bunSqlite), so the worker's is the same library.
 */
/**
 * How a worker thread's source (an eval string, which cannot import this module) gets SQLite:
 * bun:sqlite, the library this process loaded already (bunSqlite) being process-wide. Every
 * worker that opens SQLite starts with this line, so the one place that opens bun:sqlite stays
 * this file.
 */
const WORKER_SQLITE = "const { Database, constants: sqliteConstants } = require('bun:sqlite')"

/**
 * Every connection's sorts and temporary tables stay in memory. SQLite's default writes those past the
 * page cache to a temporary file, and no count of ours names it: 2026-12-31 one read of the start wrote
 * 25 MB there, at each of 46 starts a day. A read-only worker that opens a database itself runs this too
 * (tests/lib/sqlite-temp-in-memory.test.ts); a VACUUM and the build of a late index stay on disk, for
 * they would hold a whole database or a whole index in memory, and so do the usage page's sums (TEMP_ON_DISK).
 */
export const TEMP_IN_MEMORY = 'PRAGMA temp_store = MEMORY'
/**
 * For one connection whose sorts can be hundreds of MB. Run before it makes a temporary view or table:
 * a change of the setting drops those.
 */
export const TEMP_ON_DISK = 'PRAGMA temp_store = FILE'

/**
 * A worker thread whose source opens SQLite (`Database` and `sqliteConstants` of bun:sqlite, which this
 * puts before its source: no worker source requires bun:sqlite itself), started only once this process has
 * loaded its library (bunSqlite): on macOS that is Walnut's own build, which the worker then shares
 * (bun loads one library per process). A worker started first loads Apple's, for the whole process
 * (Mac rehearsal 6960f5, 2026-12-10: the self-check's inspect was the target job's first open, and
 * Apple's SQLite refused a read-only open of a WAL copy with no -wal). Every SQLite worker starts here.
 */
export function sqliteWorker(label: string, source: string, options: { workerData?: unknown } = {}): Worker {
  bunSqlite()
  return trackWorker(label, new Worker(`${WORKER_SQLITE}\n${source}`, { eval: true, ...options }))
}

/**
 * The first lines of a worker source whose work nobody waits on: on macOS its thread runs in the
 * utility band, whatever band the thread that started it runs in (src/lib/loop-thread-qos.ts
 * raises the loop thread).
 */
export const UTILITY_QOS_WORKER_PRELUDE = String.raw`
if (process.platform === 'darwin') {
  try {
    const { dlopen } = require('bun:ffi')
    dlopen('/usr/lib/libSystem.B.dylib', { pthread_set_qos_class_self_np: { args: ['u32', 'i32'], returns: 'i32' } })
      .symbols.pthread_set_qos_class_self_np(0x11, 0)
  } catch { /* stays in its creator's band */ }
}
`

const VACUUM_WORKER = UTILITY_QOS_WORKER_PRELUDE + String.raw`
const { parentPort, workerData } = require('node:worker_threads')
try {
  const db = new Database(workerData.file, { readonly: true })
  try {
    db.exec('PRAGMA busy_timeout = ' + workerData.busyTimeout)
    const stmt = db.prepare('VACUUM INTO ?')
    try { stmt.run(workerData.temp) } finally { stmt.finalize() }
  } finally {
    db.close()
  }
  parentPort.postMessage({ ok: true })
} catch (error) {
  parentPort.postMessage({ ok: false, message: error && error.message ? error.message : String(error), code: error && error.code })
}
`

function vacuumIntoOffThread(file: string, temp: string, busyTimeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = sqliteWorker('sqlite-vacuum', VACUUM_WORKER, { workerData: { file, temp, busyTimeout } })
    let settled = false
    const settle = (err?: Error): void => {
      if (settled) return
      settled = true
      void worker.terminate()
      if (err) reject(err)
      else resolve()
    }
    worker.once('message', (m: { ok: boolean; message?: string; code?: string }) => {
      settle(m.ok ? undefined : Object.assign(new Error(m.message ?? 'VACUUM INTO failed'), m.code ? { code: m.code } : {}))
    })
    worker.once('error', (err) => settle(err instanceof Error ? err : new Error(String(err))))
    worker.once('exit', (code) => settle(new Error(`the SQLite backup worker exited with code ${code}`)))
  })
}

const INSPECT_WORKER = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
let db
try {
  // Read-write, never created, and no statement may write (query_only): see inspectSqliteOffThread.
  db = new Database(workerData.file, { readwrite: true, create: false })
  // The -wal and -shm go with the last connection's close, as better-sqlite3's SQLite does (Apple's keeps them).
  const persistWal = sqliteConstants.SQLITE_FCNTL_PERSIST_WAL
  if (persistWal !== undefined) { try { db.fileControl(persistWal, 0) } catch {} }
  db.exec('PRAGMA query_only = 1')
  const integrity = db.query('PRAGMA integrity_check').all().map((r) => Object.values(r)[0])
  const ok = integrity.length === 1 && integrity[0] === 'ok'
  const tables = db.query('SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE ?').all('table', 'sqlite_%').map((r) => r.name)
  let rows = 0
  const tableRows = {}
  for (const t of tables) {
    try { const n = db.query('SELECT COUNT(*) AS n FROM [' + t + ']').get().n; rows += n; tableRows[t] = n } catch { /* a virtual table without its module, or ] in its name */ }
  }
  // The caller's own read: its failure is reported beside the check, never as the check's.
  let row = null
  let rowError
  if (workerData.query) {
    try { row = db.query(workerData.query).get() || null } catch (e) { rowError = e && e.message ? e.message : String(e) }
  }
  // Closed before the answer: the parent ends the worker on it, and the close removes the -wal and -shm (review r2).
  db.close(); db = null
  parentPort.postMessage({ ok, detail: ok ? undefined : integrity.slice(0, 3).join('; '), tables: tables.length, rows, tableRows, row, rowError })
} catch (error) {
  try { db && db.close() } catch {}
  db = null
  parentPort.postMessage({ ok: false, detail: error && error.message ? error.message : String(error) })
}
`

export interface InspectResult {
  /** integrity_check said exactly "ok". */
  ok: boolean
  /** integrity_check's first lines, or why the file did not open. */
  detail?: string
  tables?: number
  rows?: number
  /** Rows of each table (those a count could read). */
  tableRows?: Record<string, number>
  /** The first row of `query`, or null. */
  row?: Record<string, unknown> | null
  /** `query` failed (the check itself may still be ok). */
  rowError?: string
}

const INSPECT_TIMEOUT_MS = 10 * 60_000

/**
 * Inspect a database file on a worker thread, like VACUUM INTO above: PRAGMA integrity_check,
 * its tables and rows, and optionally the first row of `query` (a failed query is reported apart
 * from the check). A check of a large database is one long call that on the calling thread would
 * hold every route. Used by the restore drill and the leader switch's self-check, each on a copy
 * nobody else has open.
 *
 * Its worker starts once this process loaded its SQLite (sqliteWorker): the Mac rehearsal 6960f5
 * (2026-12-10) failed the new home's usage.sqlite and local/usage-watch.sqlite, "unable to open
 * database file", when this was a process's first open and so loaded Apple's SQLite, which refuses
 * a read-only open of a WAL database with no -wal (the header above). It also opens the file
 * read-write (never creating it, query_only, persistent WAL off), so a WAL copy nobody has open,
 * with no -wal or -shm, is read on any library: the connection makes them and removes them on close.
 */
export function inspectSqliteOffThread(file: string, opts: { query?: string; timeoutMs?: number } = {}): Promise<InspectResult> {
  return new Promise((resolve) => {
    const worker = sqliteWorker('sqlite-inspect', INSPECT_WORKER, { workerData: { file, query: opts.query } })
    let settled = false
    const timeoutMs = opts.timeoutMs ?? INSPECT_TIMEOUT_MS
    const settle = (r: InspectResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      resolve(r)
    }
    const timer = setTimeout(() => settle({ ok: false, detail: `the check took over ${Math.round(timeoutMs / 1000)} s` }), timeoutMs)
    timer.unref?.()
    worker.once('message', (m: InspectResult) => settle(m))
    worker.once('error', (err) => settle({ ok: false, detail: err instanceof Error ? err.message : String(err) }))
    worker.once('exit', (code) => settle({ ok: false, detail: `the check's worker exited with code ${code}` }))
  })
}

// ── WAL checkpoints off the loop (src/core/sqlite-wal-checkpoint.ts) ─────────────────
//
// A commit that crosses wal_autocheckpoint runs the checkpoint inside it: the pages copied into
// the database file and both files synced, on the calling thread. With the disk busy that is the
// disk's time on the server's event loop: 107.6 s in one COMMIT of the sessions database
// (2026-12-04, clouddev at load 213 and 98% disk). While setWalCheckpointsOffLoop(true), every WAL
// connection of this process tells SQLite 0 and keeps its own threshold for the checkpointer,
// which runs the checkpoint on a worker thread.

const walConnections = new Set<WeakRef<SqliteDatabase>>()
let walOffLoop = false
/** Files whose checkpoints off the loop failed: SQLite checkpoints them itself, a connection opened later too. */
const walOwnCheckpoint = new Set<string>()

/**
 * While `when` answers true, close() of a WAL connection that writes keeps SQLite's own connection open
 * until the process ends: the last close of a file copies its whole WAL into it, which a server about
 * to be restarted leaves to the next one (lib/exit-leaving-wals.ts, 2026-12-24).
 */
export function leaveWalDatabasesOpen(when: () => boolean): void { leaveOpen = when }
let leaveOpen: () => boolean = () => false
/** Closed for their stores, open for SQLite, whose locks they still hold. Kept here so no garbage collection closes them. */
const leftOpen = new Set<SqliteDatabase>()

/** Where the -wal of every file this thread has open through SQLite is (or would be), a left-open one's too. */
export function walFilesOpen(): string[] {
  const names = new Set<string>()
  for (const ref of fileConnections.keys()) {
    const db = ref.deref()
    if (db && (db.open || leftOpen.has(db))) names.add(path.resolve(db.name))
  }
  return [...names].map((name) => `${name}-wal`)
}

function isWalConnection(db: SqliteDatabase): boolean {
  for (const ref of walConnections) if (ref.deref() === db) return true
  return false
}

function noteWalConnection(db: SqliteDatabase): void {
  if (isWalConnection(db)) return
  walConnections.add(new WeakRef(db))
  if (walOffLoop && !walOwnCheckpoint.has(db.name)) db.walCheckpointsOffLoop(true)
}

/** `file`'s connections, open now or later, checkpoint as SQLite does again (its checkpoints off the loop failed). */
export function walCheckpointsOnLoopFor(file: string): void {
  walOwnCheckpoint.add(file)
  for (const db of walConnectionsNow() as unknown as SqliteDatabase[]) if (db.name === file) db.walCheckpointsOffLoop(false)
}

/**
 * Every connection of this thread to a file, read-only ones too, with that file's device and inode.
 *
 * Why it is kept: POSIX drops every fcntl lock a process holds on a file when the process closes
 * ANY descriptor of it, SQLite's own included. A plain fs open and close of a database (a header
 * read, a copy, a hash) or of its -shm, in a process that has the database open through SQLite,
 * leaves SQLite unlocked there: the next process to open it thinks it is alone, truncates the
 * -shm, and this one dies of SIGBUS (2026-12-05: the Mac's server, three times in 13 hours).
 * Code that reads such a file asks sqliteHasOpen first.
 */
const fileConnections = new Map<WeakRef<SqliteDatabase>, string | null>()

function fileIdOf(file: string): string | null {
  try { return sqliteFileId(fs.statSync(file)) } catch { return null }
}

function noteFileConnection(db: SqliteDatabase): void {
  fileConnections.set(new WeakRef(db), fileIdOf(db.name))
}

/**
 * Whether this thread has `file` open through SQLite now, or `file` is the -wal, -shm or -journal
 * of a database it has open: then a plain fs open and close of it would drop SQLite's locks (see
 * fileConnections). The same file by device and inode, or by path when it cannot be stat'd.
 * Only this thread's connections: a worker's are its own registry's, so a read that must be safe
 * whatever thread has the file open goes through src/lib/held-file-handle.ts instead.
 */
export function sqliteHasOpen(file: string): boolean {
  const base = sqliteBaseOf(file)
  return sqliteHasOpenIds(file, [fileIdOf(base), ...(base === file ? [] : [fileIdOf(file)])])
}

/** The database a -wal, -shm or -journal belongs to (`file` itself for any other name). */
export function sqliteBaseOf(file: string): string {
  return file.replace(/-(?:wal|shm|journal)$/, '')
}

/** A stat's device and inode, as sqliteHasOpenIds compares them. */
export function sqliteFileId(st: { dev: number | bigint; ino: number | bigint }): string {
  return `${st.dev}:${st.ino}`
}

/**
 * sqliteHasOpen with the stats already taken, so it makes no fs call: `fileIds` are the device and
 * inode (sqliteFileId) of sqliteBaseOf(file) and, for a side file, of `file`; null for one that
 * could not be stat'd. A caller on the server's loop takes them with fs/promises
 * (src/web/routes/file-content.ts statPathAllowed).
 */
export function sqliteHasOpenIds(file: string, fileIds: readonly (string | null)[]): boolean {
  const base = sqliteBaseOf(file)
  const names = new Set([path.resolve(file), path.resolve(base)])
  const ids = new Set(fileIds.filter((id): id is string => id !== null))
  for (const [ref, id] of fileConnections) {
    const db = ref.deref()
    if (!db?.open && !(db && leftOpen.has(db))) { fileConnections.delete(ref); continue }
    if ((id !== null && ids.has(id)) || names.has(path.resolve(db.name))) return true
  }
  return false
}

/** Files whose WAL a worker of this process begins again now (core/sqlite-wal-checkpoint.ts): it holds the write lock while the disk syncs. */
const walStartsOver = new Set<string>()
export function noteWalStartingOver(file: string, on: boolean): void { if (on) walStartsOver.add(file); else walStartsOver.delete(file) }
/** Whether `file`'s write lock may be held by that worker: a wait for it is a wait for the disk, not for another writer. */
export function walStartingOver(file: string): boolean { return walStartsOver.has(file) }

/** The open WAL connections of this process (files, not memory; writable). */
export function walConnectionsNow(): Database[] {
  const out: SqliteDatabase[] = []
  for (const ref of walConnections) {
    const db = ref.deref()
    if (db?.open) out.push(db)
    else walConnections.delete(ref)
  }
  return out as unknown as Database[]
}

/** Every WAL connection of this process, open now or later, checkpoints off the loop (true) or as SQLite does (false). */
export function setWalCheckpointsOffLoop(on: boolean): void {
  walOffLoop = on
  if (!on) walOwnCheckpoint.clear()
  for (const db of walConnectionsNow() as unknown as SqliteDatabase[]) db.walCheckpointsOffLoop(on && !walOwnCheckpoint.has(db.name))
}

export function walCheckpointsOffLoopOn(): boolean {
  return walOffLoop
}

class SqliteDatabase {
  private readonly db: BunDatabase
  private isOpen = true
  // bun's close() leaves the connection open while any statement prepared on it
  // is alive (the WAL unmerged, -wal and -shm still on disk) until each is
  // garbage collected. better-sqlite3 closes at once, so close() finalizes them.
  private readonly statements = new Set<WeakRef<BunStatement>>()
  private readonly collected = new FinalizationRegistry<WeakRef<BunStatement>>((ref) => { this.statements.delete(ref) })
  readonly name: string
  readonly readonly: boolean
  readonly memory: boolean
  private readonly busyTimeout: number
  /** This connection set its own `synchronous` (the WAL default then stays out of it). */
  private syncSet = false
  /**
   * While WAL checkpoints run off the loop (setWalCheckpointsOffLoop): the pages of WAL its owner
   * asked to checkpoint at (wal_autocheckpoint), which SQLite itself is told 0. Null: SQLite's own.
   */
  private walPages: number | null = null
  /** Options.immediateTransactions. */
  private readonly immediateTransactions: boolean
  /** Options.beginBusyTimeoutMs and onBeginBusy. */
  private readonly beginBusyTimeoutMs: number | undefined
  private readonly onBeginBusy: (() => void) | undefined

  constructor(filename = ':memory:', options: Options = {}) {
    const bun = bunSqlite()
    this.name = filename
    this.immediateTransactions = options.immediateTransactions === true
    this.beginBusyTimeoutMs = options.beginBusyTimeoutMs === undefined ? undefined : Math.max(0, Math.floor(options.beginBusyTimeoutMs))
    this.onBeginBusy = options.onBeginBusy
    this.memory = filename === ':memory:' || filename === ''
    this.readonly = options.readonly === true
    const flags: Record<string, boolean> = { strict: true }
    if (this.readonly) flags.readonly = true
    else if (options.fileMustExist) { flags.readwrite = true; flags.create = false }
    else { flags.readwrite = true; flags.create = true }
    if (options.fileMustExist && !this.memory && !fs.existsSync(filename)) {
      throw Object.assign(new Error(`unable to open database file: ${filename}`), { code: 'SQLITE_CANTOPEN' })
    }
    if (this.readonly && !this.memory) ensureWalFileForReadonly(filename)
    this.db = new bun.Database(filename, flags)
    const timeout = options.timeout ?? 5000
    this.busyTimeout = Math.max(0, Math.floor(timeout))
    try {
      this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(timeout))}`)
      this.db.exec(TEMP_IN_MEMORY)
      if (!hasCompiledDefaults(this.db)) {
        this.db.exec('PRAGMA foreign_keys = ON')
        // cache_size reads the schema, so a file that is not a database (or a corrupt one) would
        // refuse it here, at open (Linux, where bun's own SQLite lacks the compiled defaults).
        // better-sqlite3 opens such a file and refuses its first statement: keep that order.
        try { this.db.exec('PRAGMA cache_size = -16000') } catch (err) {
          if (!/^SQLITE_(NOTADB|CORRUPT)/.test(String((err as { code?: unknown }).code ?? ''))) throw err
        }
      }
    } catch (err) {
      // A connection that never became this object is closed here, not left to the collector.
      try { this.db.close() } catch { /* already unusable */ }
      throw err
    }
    // On macOS bun uses the system SQLite, which keeps a WAL database's -wal and
    // -shm files after the last connection closes; better-sqlite3's SQLite removes them.
    const persistWal = bun.constants.SQLITE_FCNTL_PERSIST_WAL
    if (!this.memory && persistWal !== undefined) {
      try { this.db.fileControl(persistWal, 0) } catch { /* a VFS without the control */ }
    }
    if (!this.memory) noteFileConnection(this)
  }

  get open(): boolean {
    return this.isOpen
  }

  get inTransaction(): boolean {
    return this.db.inTransaction
  }

  private handle(): BunDatabase {
    if (!this.isOpen) throw notOpen()
    return this.db
  }

  prepare(source: string): SqliteStatement {
    const handle = this.handle()
    checkOneStatement(source)
    const stmt = handle.prepare(source)
    const ref = new WeakRef(stmt)
    this.statements.add(ref)
    this.collected.register(stmt, ref)
    return new SqliteStatement(stmt, source, this)
  }

  exec(source: string): this {
    const run = () => this.handle().exec(source)
    timed(source, true, this.name, () => (this.execMayWrite(source) ? this.capWrite(run) : run()))
    return this
  }

  /**
   * Whether an exec of `source` is capped (capWrite): on a connection that caps, a single statement
   * that SQLite says may write, and any source of several statements (each is not looked at; set
   * the busy timeout with pragma(), which an exec under the cap would undo).
   */
  private execMayWrite(source: string): boolean {
    if (!this.capsOwnTransactions) return false
    try { checkOneStatement(source) } catch { return true }
    const stmt = this.handle().prepare(source)
    try { return !stmt.readonly } finally { stmt.finalize() }
  }

  /** Options.beginBusyTimeoutMs is set: a statement that may write is capped wherever it could wait (capWrite). */
  get capsOwnTransactions(): boolean {
    return this.beginBusyTimeoutMs !== undefined
  }

  /** An outermost transaction of this wrapper begun IMMEDIATE or EXCLUSIVE runs: the connection holds the write lock. */
  private lockHeld = false

  /** The connection's busy timeout now (writeWithoutWaiting-style callers lower it for a moment). */
  private busyTimeoutNow(handle: BunDatabase): number {
    const read = handle.prepare('PRAGMA busy_timeout')
    try { return Number((read.values()[0] ?? [this.busyTimeout])[0]) } finally { read.finalize() }
  }

  /**
   * `call`, a statement that may write. Where it could wait for the lock, it is capped as an
   * outermost BEGIN under beginBusyTimeoutMs (it waits no longer, and a refusal is told to
   * onBeginBusy): outside a transaction, where it is a transaction of its own, and inside one that
   * does not hold the lock yet (deferred, or begun by a raw BEGIN or SAVEPOINT). Inside this
   * wrapper's IMMEDIATE or EXCLUSIVE transaction the lock is held: as it is.
   */
  capWrite<T>(call: () => T): T {
    const cap = this.beginBusyTimeoutMs
    if (cap === undefined) return call()
    const handle = this.handle()
    if (handle.inTransaction && this.lockHeld) return call()
    const now = this.busyTimeoutNow(handle)
    // Already shorter (writeWithoutWaiting): left as it is, and not counted, as a transaction's BEGIN.
    if (now <= cap) return call()
    handle.exec(`PRAGMA busy_timeout = ${cap}`)
    try {
      return call()
    } catch (err) {
      if (isSqliteBusy(err)) { try { this.onBeginBusy?.() } catch { /* a counter never changes the result */ } }
      throw err
    } finally {
      handle.exec(`PRAGMA busy_timeout = ${now}`)
    }
  }

  pragma(source: string, options: PragmaOptions = {}): unknown {
    // A pragma can be long work (wal_checkpoint, integrity_check): timed like a statement.
    return timed(`PRAGMA ${source}`, true, this.name, () => this.pragmaNow(source, options))
  }

  private pragmaNow(source: string, options: PragmaOptions): unknown {
    const handle = this.handle()
    checkOneStatement(`PRAGMA ${source}`)
    // Checkpoints off the loop: the owner's threshold is kept for the checkpointer, SQLite keeps 0.
    const auto = /^\s*wal_autocheckpoint\s*=\s*(\d+)\s*$/i.exec(source)
    if (auto && this.walPages !== null) {
      this.walPages = Number(auto[1])
      return options.simple ? this.walPages : [{ wal_autocheckpoint: this.walPages }]
    }
    const stmt = handle.prepare(`PRAGMA ${source}`)
    let result: unknown
    try {
      const read = (): unknown => {
        if (options.simple) {
          const first = stmt.values()[0]
          return first ? asBuffer(first[0]) : undefined
        }
        return stmt.all().map(fixRow)
      }
      // A pragma that writes (user_version = n, optimize, a checkpoint) is capped as any write.
      result = this.capsOwnTransactions && !stmt.readonly ? this.capWrite(read) : read()
    } finally {
      stmt.finalize()
    }
    const enteredWal = /^\s*journal_mode\s*=\s*wal\s*$/i.test(source)
      && String(options.simple ? result : (result as Array<{ journal_mode?: unknown }>)[0]?.journal_mode).toLowerCase() === 'wal'
    if (/^\s*synchronous\s*=/i.test(source)) this.syncSet = true
    // Entering WAL mode: the sync level better-sqlite3's SQLite picks then (hasWalSyncDefault),
    // unless this connection chose one itself.
    else if (!this.syncSet && enteredWal && !hasWalSyncDefault(handle)) handle.exec('PRAGMA synchronous = NORMAL')
    if (enteredWal && !this.memory && !this.readonly) noteWalConnection(this)
    return result
  }

  /** The WAL pages its owner checkpoints at while checkpoints run off the loop, else null. */
  get walCheckpointPages(): number | null {
    return this.walPages
  }

  /**
   * Checkpoints of this WAL connection off the loop (on: SQLite's automatic checkpoint off, the
   * threshold kept for the checkpointer) or back on it (off: SQLite's own at that threshold).
   */
  walCheckpointsOffLoop(on: boolean): void {
    if (!this.isOpen) return
    if (on && this.walPages === null) {
      const now = Number(this.pragmaNow('wal_autocheckpoint', { simple: true }))
      this.handle().exec('PRAGMA wal_autocheckpoint = 0')
      this.walPages = Number.isFinite(now) && now > 0 ? now : 0
    } else if (!on && this.walPages !== null) {
      const pages = this.walPages
      this.walPages = null
      this.handle().exec(`PRAGMA wal_autocheckpoint = ${pages}`)
    }
  }

  transaction<F extends (...args: never[]) => unknown>(fn: F): Transaction<F> {
    // beginBusyTimeoutMs: the BEGIN of an outermost transaction waits at most that long, and the
    // connection's own busy timeout is back before the body's first statement runs.
    let restore: number | null = null
    // Run as it is written each time: a PRAGMA busy_timeout takes effect when it is compiled, so a
    // statement kept and run again would not set it again.
    const setBusy = (ms: number): void => { this.handle().exec(`PRAGMA busy_timeout = ${ms}`) }
    const putBack = (): void => {
      if (restore === null) return
      const was = restore
      restore = null
      setBusy(was)
    }
    // Set by an outermost IMMEDIATE or EXCLUSIVE run once its BEGIN went through (lockHeld).
    let holds = false
    const body = ((...args: Parameters<F>) => { putBack(); if (holds) this.lockHeld = true; return fn(...args) }) as unknown as F
    const tx = this.handle().transaction(refusePromise(body)) as unknown as Transaction<F>
    const outermost = (run: (...args: Parameters<F>) => ReturnType<F>, takesLock: boolean) => (...args: Parameters<F>): ReturnType<F> => {
      if (this.handle().inTransaction) return run(...args)
      holds = takesLock
      try {
        return run(...args)
      } finally {
        holds = false
        this.lockHeld = false
      }
    }
    const capped = (run: (...args: Parameters<F>) => ReturnType<F>) => (...args: Parameters<F>): ReturnType<F> => {
      const cap = this.beginBusyTimeoutMs
      const handle = this.handle()
      if (cap === undefined || handle.inTransaction) return run(...args)
      const now = this.busyTimeoutNow(handle)
      // Already shorter (writeWithoutWaiting): left as it is.
      if (now <= cap) return run(...args)
      restore = now
      setBusy(cap)
      try {
        return run(...args)
      } catch (err) {
        // Still set: refused at BEGIN, the body never ran.
        if (restore !== null && isSqliteBusy(err)) { try { this.onBeginBusy?.() } catch { /* a counter never changes the result */ } }
        throw err
      } finally {
        putBack()
      }
    }
    // The whole transaction, BEGIN to COMMIT (a commit can run a WAL checkpoint), as one call.
    const each = (run: (...args: Parameters<F>) => ReturnType<F>, takesLock: boolean) => {
      const inner = outermost(capped(run), takesLock)
      return (...args: Parameters<F>): ReturnType<F> => timed('transaction', true, this.name, () => inner(...args))
    }
    return Object.assign(each(this.immediateTransactions ? tx.immediate : tx, this.immediateTransactions), {
      deferred: each(tx.deferred, false),
      immediate: each(tx.immediate, true),
      exclusive: each(tx.exclusive, true),
    }) as Transaction<F>
  }

  async backup(destination: string, _options: BackupOptions = {}): Promise<{ totalPages: number; remainingPages: number }> {
    // VACUUM INTO writes a consistent copy (a read-only connection may make one too); it refuses an existing
    // file, which better-sqlite3's backup() overwrites, so it writes beside the target and renames over it.
    // better-sqlite3 copied in steps between event-loop turns; VACUUM INTO is one call, so a database file
    // is copied on a worker thread (vacuumIntoOffThread). An in-memory one has no file to open there.
    const handle = this.handle()
    const dir = path.dirname(destination)
    await fs.promises.mkdir(dir, { recursive: true })
    const temp = path.join(dir, `.${path.basename(destination)}.${process.pid}.${Date.now()}.backup`)
    try {
      if (this.memory || handle.inTransaction) {
        const vacuum = handle.prepare('VACUUM INTO ?')
        try { vacuum.run(temp) } finally { vacuum.finalize() }
      } else {
        await vacuumIntoOffThread(this.name, temp, this.busyTimeout)
      }
      await fs.promises.rename(temp, destination)
    } finally {
      await fs.promises.rm(temp, { force: true }).catch(() => {})
    }
    const pages = this.pragma('page_count', { simple: true })
    return { totalPages: typeof pages === 'number' ? pages : 0, remainingPages: 0 }
  }


  serialize(options: { attached?: string } = {}): Buffer {
    return asBuffer(this.handle().serialize(options.attached ?? 'main')) as Buffer
  }

  close(): this {
    if (this.isOpen) {
      this.isOpen = false
      for (const ref of this.statements) ref.deref()?.finalize()
      this.statements.clear()
      if (leaveOpen() && isWalConnection(this)) leftOpen.add(this)
      else this.db.close()
    }
    return this
  }
}

// ── the constructor everyone imports ────────────────────────────────────────

/** Callable with or without `new`, as better-sqlite3's constructor is. */
const Database = function (this: unknown, filename?: string, options?: Options) {
  return new SqliteDatabase(filename, options)
} as unknown as DatabaseConstructor
export default Database
