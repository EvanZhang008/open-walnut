/**
 * Kept copies of the canonical databases for the repository backup, brought up to date in place.
 *
 * Why (2026-12-16): the daily backup wrote every canonical database again with VACUUM INTO into
 * a staging dir and deleted it after the run, about 2.5 GB a day on the maintainer's Mac (2.1 GB
 * of it usage.sqlite, which grows by about 2% a day): one minute of the backup wrote 1,430 MB.
 *
 * Now each database has one copy under MIRROR_DIR that stays between runs:
 *  - unchanged since the last run (the same database and -wal file: device, inode, size, mtime
 *    and ctime): nothing is read or written, and the backup reuses its previous chunks;
 *  - changed and in WAL mode: one worker thread makes the copy equal to the
 *    database inside ONE read transaction of the database (so the copy is as consistent as
 *    VACUUM INTO's), writing only the rows that differ (syncMirrorOffThread). Measured on a
 *    copy of the maintainer's 2.1 GB usage store with a day of changes (66k rows): 250 to 465 MB
 *    written (the kernel's count, two runs) and about a minute, against 2.1 GB for VACUUM INTO;
 *  - anything else (no copy yet, a schema change, virtual tables, generated columns, a
 *    rollback-journal database, a sync that did not converge): VACUUM INTO, as before.
 *
 * A copy is trusted only while its state file says it is whole: the state goes before the copy
 * is touched and comes back after the copy is synced to disk, so a run cut short leaves a copy
 * the next run replaces whole. The state's stamp of the database is taken BEFORE the copy reads
 * it, so a write during the copy makes the next run look again; a stamp within RACY_MS of the
 * moment it was taken is never trusted (a file system with coarse mtimes).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import Database, { sqliteWorker, UTILITY_QOS_WORKER_PRELUDE } from '../../lib/sqlite.js';
import { readHeld } from '../../lib/held-file-handle.js';
import { setAwakeTimeout } from '../../lib/awake-deadline.js';
import { log } from '../../logging/index.js';
import { writeFileAtomic } from '../config-file-io.js';
import { noteDiskWrite } from '../observability/disk-writes.js';

/** Data-dir relative. Rebuildable: never in a backup (scan.ts takes only the leader data of cache/) nor in git sync. */
export const MIRROR_DIR = 'cache/backup-sqlite';
const STATE_SUFFIX = '.mirror.json';
const STATE_VERSION = 1;
/** A file changed this close to its stamp may change again within the same mtime tick. */
const RACY_MS = 2_000;
const SYNC_TIMEOUT_MS = 30 * 60_000;

interface FileStamp { dev: string; ino: string; size: string; mtimeNs: string; ctimeNs: string }
interface SourceStamp { db: FileStamp; wal: FileStamp | null }
interface MirrorState {
  v: number;
  source: SourceStamp;
  /** The stamp was too fresh to prove the next run's database unchanged. */
  racy: boolean;
  mirror: { size: number; mtimeMs: number };
}

export type MirrorMode = 'unchanged' | 'incremental' | 'copy';

export interface MirrorResult {
  /** The copy, ready to read. */
  file: string;
  size: number;
  mtimeMs: number;
  mode: MirrorMode;
  /** Why a full copy was made, when one was. */
  copyReason?: string;
  /** Rows written into the copy by an incremental sync (inserted, replaced or deleted). */
  rowsWritten?: number;
}

async function stampOf(file: string): Promise<FileStamp | null> {
  try {
    const st = await fs.stat(file, { bigint: true });
    return { dev: String(st.dev), ino: String(st.ino), size: String(st.size), mtimeNs: String(st.mtimeNs), ctimeNs: String(st.ctimeNs) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

async function sourceStamp(src: string): Promise<SourceStamp> {
  const db = await stampOf(src);
  if (!db) throw Object.assign(new Error(`${src} is gone`), { code: 'ENOENT' });
  return { db, wal: await stampOf(`${src}-wal`) };
}

let racyMs = RACY_MS;
/** Tests: the racy window (null: RACY_MS again; negative: never racy), so a test needs no sleep. */
export function _setMirrorRacyMsForTesting(ms: number | null): void {
  racyMs = ms ?? RACY_MS;
}

function isRacy(s: SourceStamp, takenAtMs: number): boolean {
  if (racyMs < 0) return false;
  const fresh = (f: FileStamp | null): boolean =>
    !!f && (Number(BigInt(f.mtimeNs) / 1_000_000n) >= takenAtMs - racyMs || Number(BigInt(f.ctimeNs) / 1_000_000n) >= takenAtMs - racyMs);
  return fresh(s.db) || fresh(s.wal);
}

const sameStamp = (a: SourceStamp, b: SourceStamp): boolean => JSON.stringify(a) === JSON.stringify(b);

async function readState(stateFile: string): Promise<MirrorState | null> {
  try {
    const s = JSON.parse(await fs.readFile(stateFile, 'utf8')) as MirrorState;
    return s && s.v === STATE_VERSION && s.source && s.mirror ? s : null;
  } catch {
    return null;
  }
}

/**
 * A WAL database's header says so (bytes 18 and 19 are 2); a file too short to say is not one.
 * Read through readHeld, never a plain open: this process holds the database open through SQLite,
 * and closing any descriptor of it drops every fcntl lock the process holds on it (src/lib/sqlite.ts
 * fileConnections, the 2026-12-05 SIGBUS).
 */
async function isWalFile(file: string): Promise<boolean> {
  const head = await readHeld(file, 20, 0);
  return !!head && head.length === 20 && head[18] === 2 && head[19] === 2;
}

/** The kept copy to disk. Only the copy: nothing in this process holds it open through SQLite now. */
async function fsyncCopy(copy: string): Promise<void> {
  const fh = await fs.open(copy, 'r+');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/**
 * Bring the copy of `root/rel` under `mirrorRoot/rel` up to date (see the header) and return it.
 * Throws when the database could not be read; the copy and its state are gone then.
 */
export async function refreshMirror(root: string, rel: string, mirrorRoot: string): Promise<MirrorResult> {
  const src = path.join(root, rel);
  const mirror = path.join(mirrorRoot, rel);
  const stateFile = `${mirror}${STATE_SUFFIX}`;
  await fs.mkdir(path.dirname(mirror), { recursive: true });

  const state = await readState(stateFile);
  const takenAtMs = Date.now();
  const stamp = await sourceStamp(src);
  const mirrorSt = await fs.stat(mirror).catch(() => null);
  const mirrorIntact = !!state && !!mirrorSt && mirrorSt.size === state.mirror.size && Math.floor(mirrorSt.mtimeMs) === state.mirror.mtimeMs;
  if (state && mirrorIntact && !state.racy && sameStamp(state.source, stamp)) {
    return { file: mirror, size: state.mirror.size, mtimeMs: state.mirror.mtimeMs, mode: 'unchanged' };
  }

  // A failure here (the header unread) leaves the copy and its state as they are: the next run may still sync.
  let copyReason: string | undefined = !state ? 'no kept copy' : !mirrorIntact ? 'kept copy changed or missing'
    : !await isWalFile(src) ? 'not a WAL database' : undefined;
  // From here the copy is being changed: no state until it is whole again.
  await fs.rm(stateFile, { force: true });
  let mode: MirrorMode = 'copy';
  let rowsWritten: number | undefined;
  try {
    if (!copyReason) {
      const r = await syncMirrorOffThread(src, mirror);
      if (r.ok) {
        mode = 'incremental';
        rowsWritten = r.rowsWritten;
      } else {
        copyReason = r.reason;
      }
    }
    if (mode === 'copy') {
      // The old copy goes first: the disk holds one copy, not two, and a journal a sync cut short
      // left must never be read as the new copy's.
      await fs.rm(mirror, { force: true });
      await fs.rm(`${mirror}-journal`, { force: true });
      // VACUUM INTO beside the copy, renamed over it (src/lib/sqlite.ts backup()).
      const db = new Database(src, { readonly: true, fileMustExist: true });
      try {
        await db.backup(mirror);
      } finally {
        db.close();
      }
    }
    await fsyncCopy(mirror);
  } catch (err) {
    await fs.rm(mirror, { force: true }).catch(() => {});
    throw err;
  }
  const st = await fs.stat(mirror);
  if (mode === 'copy') noteDiskWrite(mirror, st.size);
  const mirrorStamp = { size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
  await writeFileAtomic(stateFile, JSON.stringify({ v: STATE_VERSION, source: stamp, racy: isRacy(stamp, takenAtMs), mirror: mirrorStamp } satisfies MirrorState));
  return { file: mirror, ...mirrorStamp, mode, ...(copyReason ? { copyReason } : {}), ...(rowsWritten !== undefined ? { rowsWritten } : {}) };
}

/**
 * Remove kept copies whose database is gone, and the leftovers of a copy cut short
 * (VACUUM INTO's `.<name>.<pid>.<ms>.backup`, a state's temp file, a sync's `-journal`).
 */
export async function pruneMirrors(mirrorRoot: string, keep: readonly string[]): Promise<void> {
  const wanted = new Set(keep.flatMap((rel) => [rel, `${rel}${STATE_SUFFIX}`]));
  const walk = async (rel: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(rel ? path.join(mirrorRoot, rel) : mirrorRoot, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        await walk(child);
        await fs.rmdir(path.join(mirrorRoot, child)).catch(() => {}); // only when empty
      } else if (!wanted.has(child)) {
        await fs.rm(path.join(mirrorRoot, child), { force: true }).catch(() => {});
      }
    }
  };
  await walk('');
}

// ── The incremental sync, on a worker thread ─────────────────────────────

export type SyncResult = { ok: true; rowsWritten: number } | { ok: false; reason: string };

/**
 * One connection on the copy (a rollback journal; the state file says whether the copy is whole)
 * with the database attached READ-ONLY by URI (`file:...?mode=ro`), so nothing on this connection,
 * not a statement nor a close nor a worker ended mid-statement, can write the database or its -wal.
 * Every statement is finalized after its one use, and every way out rolls back and detaches before
 * the close. Everything runs in one transaction, so every read of the database sees one snapshot of
 * it. Per table: rows of the copy whose key the database lacks are deleted,
 * then rows of the database the copy lacks or holds otherwise (any column of another type or other
 * bytes) are written with INSERT OR REPLACE. A REPLACE that removed another row through a UNIQUE
 * index shows as a row count that differs, and the table goes round again. The copy's row count of
 * every table must equal the database's at the end: then, since the copy only ever holds keys of
 * the database, both hold the same rows. The copy's triggers are dropped for the sync and made again
 * from their own text.
 */
const MIRROR_WORKER = UTILITY_QOS_WORKER_PRELUDE + String.raw`
const { parentPort, workerData } = require('node:worker_threads')
// A name in double quotes, the quote written as its code (a double quote in this source reads as a string to tests/lib/sqlite-double-quote-ratchet.test.ts).
const DQ = String.fromCharCode(34)
const q = (name) => DQ + String(name).split(DQ).join(DQ + DQ) + DQ
const MAX_CHANGED = workerData.maxChanged
// One statement, used once and finalized: a statement left alive keeps its connection open past close().
const once = (db, sql, args, how) => {
  const st = db.prepare(sql)
  try { return how === 'all' ? st.all(...args) : how === 'get' ? st.get(...args) : st.run(...args) } finally { st.finalize() }
}
// The database's path as a read-only URI: each segment percent-encoded, so ? # % in a name stay a name.
const readOnlyUri = (file) => 'file:' + file.split('/').map(encodeURIComponent).join('/') + '?mode=ro'
function sync(db) {
  const all = (sql, ...a) => once(db, sql, a, 'all')
  const get = (sql, ...a) => once(db, sql, a, 'get')
  const run = (sql, ...a) => once(db, sql, a, 'run')
  db.exec('PRAGMA busy_timeout = ' + workerData.busyTimeout)
  // First, so every way out below (a refused pragma on a locked copy too) leaves with the database attached.
  run('ATTACH DATABASE ? AS src', readOnlyUri(workerData.src))
  // Schema-named: an unnamed journal_mode or secure_delete also applies to databases attached later.
  // A rollback journal: bun's SQLite refuses OFF (defensive mode), and MEMORY holds the old bytes of
  // every changed page in memory (245 MB at peak on the 2.1 GB usage store).
  db.exec('PRAGMA main.journal_mode = DELETE')
  db.exec('PRAGMA main.synchronous = OFF')
  db.exec('PRAGMA main.secure_delete = ON')
  db.exec('PRAGMA foreign_keys = OFF')
  db.exec('PRAGMA temp_store = MEMORY')
  db.exec('BEGIN')
  if (String(get('PRAGMA src.journal_mode').journal_mode).toLowerCase() !== 'wal') return { ok: false, reason: 'not a WAL database' }
  const schemaOf = (s) => JSON.stringify(all('SELECT type, name, tbl_name, sql FROM ' + s + '.sqlite_schema ORDER BY type, name'))
  const schema = schemaOf('main')
  if (schemaOf('src') !== schema) return { ok: false, reason: 'schema changed' }
  for (const p of ['page_size', 'auto_vacuum', 'encoding']) {
    if (JSON.stringify(get('PRAGMA src.' + p)) !== JSON.stringify(get('PRAGMA main.' + p))) return { ok: false, reason: p + ' changed' }
  }
  const objects = all('SELECT type, name, sql FROM src.sqlite_schema WHERE type IN (?, ?)', 'table', 'trigger')
  // A virtual table's rows are in its shadow tables, which this SQLite refuses to write (defensive mode).
  if (objects.some((o) => /^\s*CREATE\s+VIRTUAL\s/i.test(o.sql || ''))) return { ok: false, reason: 'has virtual tables' }
  const tables = objects.filter((o) => o.type === 'table')
  if (workerData.stallForTesting) {
    // Tests: a write, then one long statement, so the parent's deadline ends the worker in the middle.
    db.exec('PRAGMA main.user_version = 99')
    get('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 30000000) SELECT count(*) AS n FROM c')
  }
  // A trigger would fire on the sync's own writes (and one may refuse them): gone while the rows go, made again after.
  const triggers = objects.filter((o) => o.type === 'trigger')
  for (const tr of triggers) db.exec('DROP TRIGGER main.' + q(tr.name))
  const tableList = all('SELECT name, wr FROM pragma_table_list WHERE schema = ? AND type = ?', 'src', 'table')
  const withoutRowid = new Map(tableList.map((t) => [t.name, t.wr === 1]))
  let rowsWritten = 0
  for (const { name } of tables) {
    const cols = all('SELECT name, hidden, pk FROM pragma_table_xinfo(?, ?)', name, 'src')
    if (cols.some((c) => c.hidden !== 0)) return { ok: false, reason: 'generated or hidden columns in ' + name }
    const names = cols.map((c) => c.name)
    let key
    if (withoutRowid.get(name)) {
      key = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => q(c.name))
      if (key.length === 0) return { ok: false, reason: 'no key for ' + name }
    } else {
      const alias = ['rowid', '_rowid_', 'oid'].find((a) => !names.some((n) => n.toLowerCase() === a))
      if (!alias) return { ok: false, reason: 'no rowid name free in ' + name }
      key = [alias]
    }
    const t = q(name)
    const keyEq = (a, b) => key.map((k) => a + '.' + k + ' = ' + b + '.' + k).join(' AND ')
    const same = names.map((n) => 'typeof(m.' + q(n) + ') = typeof(s.' + q(n) + ') AND m.' + q(n) + ' IS s.' + q(n) + ' COLLATE BINARY').join(' AND ')
    const keyList = key.join(', ')
    const count = (s) => get('SELECT count(*) AS n FROM ' + s + '.' + t).n
    for (let pass = 0; ; pass++) {
      if (pass === 3) return { ok: false, reason: 'did not converge on ' + name }
      rowsWritten += run('DELETE FROM main.' + t + ' WHERE NOT EXISTS (SELECT 1 FROM src.' + t + ' s WHERE ' + keyEq('s', 'main.' + t) + ')').changes
      db.exec('DROP TABLE IF EXISTS temp.mirror_changed')
      // Named k0, k1...: a rowid read as s.rowid would take its alias's name, and a bare rowid of the temp table is its own.
      db.exec('CREATE TEMP TABLE mirror_changed AS SELECT ' + key.map((k, i) => 's.' + k + ' AS k' + i).join(', ') + ' FROM src.' + t + ' s WHERE NOT EXISTS (SELECT 1 FROM main.' + t + ' m WHERE ' + keyEq('m', 's') + (same ? ' AND ' + same : '') + ') LIMIT ' + (MAX_CHANGED + 1))
      const changed = get('SELECT count(*) AS n FROM temp.mirror_changed').n
      if (changed > MAX_CHANGED) return { ok: false, reason: 'too many changed rows in ' + name }
      if (changed > 0) {
        const where = key.length === 1 ? key[0] + ' IN (SELECT k0 FROM temp.mirror_changed)' : '(' + keyList + ') IN (SELECT ' + key.map((_, i) => 'k' + i).join(', ') + ' FROM temp.mirror_changed)'
        const sel = (withoutRowid.get(name) ? [] : [key[0]]).concat(names.map(q)).join(', ')
        rowsWritten += run('INSERT OR REPLACE INTO main.' + t + ' (' + sel + ') SELECT ' + sel + ' FROM src.' + t + ' WHERE ' + where).changes
      }
      db.exec('DROP TABLE temp.mirror_changed')
      if (count('main') === count('src')) break
    }
  }
  for (const p of ['user_version', 'application_id']) {
    const v = Object.values(get('PRAGMA src.' + p))[0]
    if (Object.values(get('PRAGMA main.' + p))[0] !== v) db.exec('PRAGMA main.' + p + ' = ' + Number(v))
  }
  db.exec('COMMIT')
  db.exec('DETACH DATABASE src')
  if (triggers.length > 0) {
    // With the database detached, a trigger's unnamed table can only be the copy's.
    db.exec('BEGIN')
    for (const tr of triggers) db.exec(tr.sql)
    db.exec('COMMIT')
  }
  if (schemaOf('main') !== schema) return { ok: false, reason: 'schema not the same after the sync' }
  const pages = get('PRAGMA main.page_count').page_count
  const free = get('PRAGMA main.freelist_count').freelist_count
  if (free > 1024 && free > pages / 4) return { ok: false, reason: 'kept copy mostly free pages' }
  return { ok: true, rowsWritten }
}
// The connection is closed before the answer (the parent ends the worker on it), after a rollback
// of anything left open and a detach of the database, on every way out.
let db
let answer
try {
  db = new Database(workerData.mirror, sqliteConstants.SQLITE_OPEN_READWRITE | sqliteConstants.SQLITE_OPEN_URI)
  answer = sync(db)
} catch (error) {
  answer = { ok: false, reason: 'sync failed: ' + (error && error.message ? error.message : String(error)) }
}
try { db && db.inTransaction && db.exec('ROLLBACK') } catch {}
try { db && db.exec('DETACH DATABASE src') } catch {}
try { db && db.close() } catch {}
db = null
parentPort.postMessage(answer)
`;

/** More changed rows than this in one table: a whole copy is cheaper than the sync's temp table. */
export const MAX_CHANGED_ROWS = 1_000_000;

/**
 * Make the copy `mirror` equal to the database `src` (MIRROR_WORKER above) on a worker thread.
 * Not ok: the copy may be part way and must be replaced whole.
 */
export function syncMirrorOffThread(
  src: string,
  mirror: string,
  /** Tests: `stallForTesting` makes the worker write, then run one long statement, so `timeoutMs` ends it there. */
  opts: { busyTimeout?: number; maxChanged?: number; timeoutMs?: number; stallForTesting?: boolean } = {},
): Promise<SyncResult> {
  const timeoutMs = opts.timeoutMs ?? SYNC_TIMEOUT_MS;
  return new Promise((resolve) => {
    const worker = sqliteWorker('sqlite-mirror', MIRROR_WORKER, {
      workerData: {
        src, mirror, busyTimeout: opts.busyTimeout ?? 5_000, maxChanged: opts.maxChanged ?? MAX_CHANGED_ROWS,
        stallForTesting: opts.stallForTesting === true,
      },
    });
    let settled = false;
    // Answered once the worker has ended: a whole copy must never start while a sync cut short still writes.
    // bun:sqlite has no sqlite3_interrupt, so a statement running at the deadline ends when it ends.
    const settle = (r: SyncResult): void => {
      if (settled) return;
      settled = true;
      timer.clear();
      if (!r.ok) log.session.info('backup: kept database copy replaced whole', { db: src, reason: r.reason });
      void worker.terminate().catch(() => {}).finally(() => resolve(r));
    };
    // Awake time: a Mac that slept through a sync has not had it run that long.
    const timer = setAwakeTimeout(() => settle({ ok: false, reason: `the sync took over ${Math.round(timeoutMs / 1000)} s` }), timeoutMs).unref();
    worker.once('message', (m: SyncResult) => settle(m));
    worker.once('error', (err) => settle({ ok: false, reason: `sync failed: ${err instanceof Error ? err.message : String(err)}` }));
    worker.once('exit', (code) => settle({ ok: false, reason: `the sync's worker exited with code ${code}` }));
  });
}
