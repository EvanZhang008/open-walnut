/**
 * The SQLite stores of a `web --ephemeral` snapshot: which ones it holds, and how each is copied
 * out of a data dir its owner (the live server) is still writing.
 *
 * Two ways, both one consistent copy that includes the rows still in the WAL, and neither ever
 * writes the live file:
 *  - written: VACUUM INTO over a read-only connection. Every page is written again.
 *  - cloned (a volume that copies on write, the store in WAL mode): the store's file and its WAL
 *    are cloned under a read transaction (cloneStore). Nothing is written until the test server
 *    changes a page.
 *
 * Why the clone (2026-12-10): a test server on the maintainer's data wrote its 1.8 GB usage store
 * whole at every start, on a volume where every other file of the snapshot was a clone that cost
 * nothing; two such servers took 10 GB of free disk in an hour.
 *
 * The search indexes are never copied, cloned or not: their rows name files by the live data
 * dir's absolute path (a test server answering a search with one would point at the user's real
 * file), and a copied index is never brought in line with the copied stores. The test server
 * builds its own from the snapshot.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database, { type Database as DatabaseType } from '../lib/sqlite.js'
import { SNAPSHOT_SKIP_TOP_LEVEL } from './ephemeral-snapshot-copy.js'

/**
 * The SQLite files the snapshot leaves out on purpose: regenerable indexes (search, notes), large
 * and rebuilt on boot. Private stores (health, places) and caches never reach this step: their
 * top-level folders are skipped (SNAPSHOT_SKIP_TOP_LEVEL).
 */
export const SNAPSHOT_SQLITE_INDEXES: ReadonlySet<string> = new Set(['search.sqlite', 'search-replica.sqlite', 'notes-index.sqlite'])

/**
 * Every store a test server needs to look like the real Walnut: each SQLite file under the data dir
 * that is user data (tasks, sessions, the Threads database, a router area's items, a plugin's own
 * store, usage), found by walking it, not named in a list. The copy filter skips every SQLite file
 * (a raw copy of a live WAL database can be torn), so a store missing here is EMPTY in the snapshot:
 * the snapshot once booted on a months-old tasks.json with no sessions, and later with no threads at
 * all (org/threads.sqlite was not in the old fixed list), so every check of the Threads view "on his
 * data" ran on stale JSON. Relative paths, sorted.
 */
export function snapshotSqliteStores(home: string, maxDepth = 6): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      const rel = path.relative(home, full)
      const top = rel.split(path.sep)[0]
      if (SNAPSHOT_SKIP_TOP_LEVEL.has(top) || top === 'tmp' || e.name === 'images') continue
      if (e.isDirectory()) { if (depth < maxDepth) walk(full, depth + 1); continue }
      // A store's own backup copies (tasks.sqlite.<stamp>.backup.sqlite) are not a second store.
      if (e.isFile() && e.name.endsWith('.sqlite') && !e.name.endsWith('.backup.sqlite') && !SNAPSHOT_SQLITE_INDEXES.has(e.name)) out.push(rel)
    }
  }
  walk(home, 0)
  return out.sort()
}

export type SnapshotStoreOptions = {
  /** The volume copies on write: clone each store that can be, and write the others. */
  clone?: boolean
  /** Tests: how one file is cloned (default: copy-on-write or fail). */
  cloneFile?: (src: string, dst: string) => void
}

/** The files SQLite keeps beside a store. */
const SIDECARS = ['-wal', '-shm', '-journal']

function removeStoreCopy(out: string): void {
  for (const f of [out, ...SIDECARS.map((s) => out + s)]) { try { fs.rmSync(f, { force: true }) } catch { /* best-effort */ } }
}

/** A WAL's header (magic, format, page size, checkpoint count, the two salts, its checksum): 32 bytes, fewer for a WAL not written yet. */
function walHeader(wal: string): string {
  const fd = fs.openSync(wal, 'r')
  try {
    const buf = Buffer.alloc(32)
    return buf.subarray(0, fs.readSync(fd, buf, 0, 32, 0)).toString('hex')
  } finally { fs.closeSync(fd) }
}

/**
 * A copy-on-write copy of a live store in WAL mode: its file, then its WAL, cloned while a read
 * transaction on the live store is open. Throws for a store it cannot clone whole (the caller
 * writes that one).
 *
 * Why the two clones make one consistent database. The read transaction holds one of the WAL's
 * read marks. On a mark past frame 0 no checkpoint copies a frame after the mark into the store's
 * file and the WAL is not started again, so the file clone holds only frames the WAL clone, taken
 * after it, still holds whole: replaying them on it changes nothing or brings a page up to date.
 * On mark 0 (the WAL was fully copied in) no checkpoint writes the file at all, so the file clone
 * is the whole store and what the WAL clone holds are later commits. A commit the clone cut has
 * no commit frame and is ignored when the copy opens.
 *
 * What that rests on, checked here and not assumed:
 *  - WAL mode. A store with a rollback journal is protected from a writer only by this
 *    connection's lock on its file, and on Linux cloning the file drops that lock (a POSIX lock
 *    goes when the process closes ANY descriptor of the file: src/lib/sqlite.ts).
 *  - The same WAL before and after. With the file lock gone the same way, an owner that closes
 *    its last connection between the two clones copies the whole WAL in and deletes it, whatever
 *    the read marks say, and one that opens again starts another. So the WAL must be there, and
 *    its header (its salts change with each new WAL) must read the same after both clones as
 *    before them. A WAL started again in between is refused too, where it would have been safe
 *    (mark 0): the store is then written, which is always right.
 */
function cloneStore(src: string, out: string, cloneFile: (src: string, dst: string) => void): void {
  const wal = `${src}-wal`
  const db = new Database(src, { readonly: true, fileMustExist: true, timeout: 10_000 })
  try {
    db.exec('BEGIN')
    // The read lock is taken by the first read, not by BEGIN.
    db.prepare('SELECT COUNT(*) FROM sqlite_master').get()
    if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'wal') throw new Error('not in WAL mode')
    const before = walHeader(wal)
    cloneFile(src, out)
    cloneFile(wal, `${out}-wal`)
    if (walHeader(wal) !== before) throw new Error('its WAL was started again meanwhile')
    db.exec('COMMIT')
  } finally {
    try { db.close() } catch { /* best-effort */ }
  }
  // Opened once here: the WAL clone is read into the copy (frames whose checksums hold, up to the
  // last whole commit), and a copy that does not open is thrown away by the caller. No full check
  // of its pages: that reads the whole store, gigabytes on real data.
  const copy = new Database(out, { fileMustExist: true, timeout: 10_000 })
  try {
    copy.prepare('SELECT COUNT(*) FROM sqlite_master').get()
  } finally {
    try { copy.close() } catch { /* best-effort */ }
  }
}

const cloneOrFail = (src: string, dst: string): void => fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE_FORCE)

/**
 * Copy each store into the snapshot. Cloned where the volume copies on write and the store can be
 * (cloneStore); else written with VACUUM INTO over a read-only connection. A store that is missing
 * or fails to copy is left out (the test server then starts it empty), and the failure is said on
 * stderr.
 */
export function snapshotStoreDatabases(home: string, dest: string, stores: readonly string[] = snapshotSqliteStores(home), opts: SnapshotStoreOptions = {}): string[] {
  const copied: string[] = []
  for (const rel of stores) {
    const src = path.join(home, rel)
    if (!fs.existsSync(src)) continue
    const out = path.join(dest, rel)
    let db: DatabaseType | null = null
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true })
      removeStoreCopy(out)
      if (opts.clone) {
        try {
          cloneStore(src, out, opts.cloneFile ?? cloneOrFail)
          copied.push(rel)
          continue
        } catch (err) {
          removeStoreCopy(out)
          process.stderr.write(`ephemeral: ${rel} is written, not cloned: ${err instanceof Error ? err.message : String(err)}\n`)
        }
      }
      db = new Database(src, { readonly: true, fileMustExist: true, timeout: 10_000 })
      db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`)
      copied.push(rel)
    } catch (err) {
      removeStoreCopy(out)
      process.stderr.write(`ephemeral: could not copy ${rel}: ${err instanceof Error ? err.message : String(err)}\n`)
    } finally {
      try { db?.close() } catch { /* best-effort */ }
    }
  }
  return copied
}
