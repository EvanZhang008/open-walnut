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
import { setAwakeTimeout } from '../../lib/awake-deadline.js';
import { log } from '../../logging/index.js';
import { writeFileAtomic } from '../config-file-io.js';
import { noteDiskWrite } from '../observability/disk-writes.js';

/** Data-dir relative. cache/ is never in a backup (scan.ts EXCLUDED_DIRS) nor in git sync. */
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

async function readState(file: string): Promise<MirrorState | null> {
  try {
    const s = JSON.parse(await fs.readFile(file, 'utf8')) as MirrorState;
    return s && s.v === STATE_VERSION && s.source && s.mirror ? s : null;
  } catch {
    return null;
  }
}

/** A WAL database's header says so (bytes 18 and 19 are 2); a file too short to say is not one. */
async function isWalFile(file: string): Promise<boolean> {
  const fh = await fs.open(file, 'r');
  try {
    const buf = Buffer.alloc(2);
    const { bytesRead } = await fh.read(buf, 0, 2, 18);
    return bytesRead === 2 && buf[0] === 2 && buf[1] === 2;
  } finally {
    await fh.close();
  }
}

async function fsyncFile(file: string): Promise<void> {
  const fh = await fs.open(file, 'r+');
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

  // From here the copy is being changed: no state until it is whole again.
  await fs.rm(stateFile, { force: true });
  let mode: MirrorMode = 'copy';
  let copyReason: string | undefined = !state ? 'no kept copy' : !mirrorIntact ? 'kept copy changed or missing'
    : !await isWalFile(src) ? 'not a WAL database' : undefined;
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
    await fsyncFile(mirror);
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
 * One connection on the copy (journal off: the state file, not a journal, says whether it is
 * whole) with the database attached. Everything runs in one transaction, so every read of the
 * database sees one snapshot of it. The database is only read: every statement names `src.` in
 * its FROM clause alone. Per table: rows of the copy whose key the database lacks are deleted,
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
function sync(db) {
  // Schema-named: an unnamed journal_mode or secure_delete also applies to databases attached later.
  // A rollback journal: bun's SQLite refuses OFF (defensive mode), and MEMORY holds the old bytes of
  // every changed page in memory (245 MB at peak on the 2.1 GB usage store).
  db.exec('PRAGMA main.journal_mode = DELETE')
  db.exec('PRAGMA main.synchronous = OFF')
  db.exec('PRAGMA main.secure_delete = ON')
  db.exec('PRAGMA foreign_keys = OFF')
  db.exec('PRAGMA temp_store = MEMORY')
  db.exec('PRAGMA busy_timeout = ' + workerData.busyTimeout)
  db.prepare('ATTACH DATABASE ? AS src').run(workerData.src)
  db.exec('BEGIN')
  if (String(db.query('PRAGMA src.journal_mode').get().journal_mode).toLowerCase() !== 'wal') return { ok: false, reason: 'not a WAL database' }
  const schemaOf = (s) => JSON.stringify(db.query('SELECT type, name, tbl_name, sql FROM ' + s + '.sqlite_schema ORDER BY type, name').all())
  const schema = schemaOf('main')
  if (schemaOf('src') !== schema) return { ok: false, reason: 'schema changed' }
  for (const p of ['page_size', 'auto_vacuum', 'encoding']) {
    if (JSON.stringify(db.query('PRAGMA src.' + p).get()) !== JSON.stringify(db.query('PRAGMA main.' + p).get())) return { ok: false, reason: p + ' changed' }
  }
  const objects = db.query("SELECT type, name, sql FROM src.sqlite_schema WHERE type IN ('table', 'trigger')").all()
  // A virtual table's rows are in its shadow tables, which this SQLite refuses to write (defensive mode).
  if (objects.some((o) => /^\s*CREATE\s+VIRTUAL\s/i.test(o.sql || ''))) return { ok: false, reason: 'has virtual tables' }
  const tables = objects.filter((o) => o.type === 'table')
  // A trigger would fire on the sync's own writes (and one may refuse them): gone while the rows go, made again after.
  const triggers = objects.filter((o) => o.type === 'trigger')
  for (const tr of triggers) db.exec('DROP TRIGGER main.' + q(tr.name))
  const tableList = db.query("SELECT name, wr FROM pragma_table_list WHERE schema = 'src' AND type = 'table'").all()
  const withoutRowid = new Map(tableList.map((t) => [t.name, t.wr === 1]))
  let rowsWritten = 0
  for (const { name } of tables) {
    const cols = db.query('SELECT name, hidden, pk FROM pragma_table_xinfo(?, ?)').all(name, 'src')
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
    const count = (s) => db.query('SELECT count(*) AS n FROM ' + s + '.' + t).get().n
    for (let pass = 0; ; pass++) {
      if (pass === 3) return { ok: false, reason: 'did not converge on ' + name }
      rowsWritten += db.prepare('DELETE FROM main.' + t + ' WHERE NOT EXISTS (SELECT 1 FROM src.' + t + ' s WHERE ' + keyEq('s', 'main.' + t) + ')').run().changes
      db.exec('DROP TABLE IF EXISTS temp.mirror_changed')
      // Named k0, k1...: a rowid read as s.rowid would take its alias's name, and a bare rowid of the temp table is its own.
      db.exec('CREATE TEMP TABLE mirror_changed AS SELECT ' + key.map((k, i) => 's.' + k + ' AS k' + i).join(', ') + ' FROM src.' + t + ' s WHERE NOT EXISTS (SELECT 1 FROM main.' + t + ' m WHERE ' + keyEq('m', 's') + (same ? ' AND ' + same : '') + ') LIMIT ' + (MAX_CHANGED + 1))
      const changed = db.query('SELECT count(*) AS n FROM temp.mirror_changed').get().n
      if (changed > MAX_CHANGED) return { ok: false, reason: 'too many changed rows in ' + name }
      if (changed > 0) {
        const where = key.length === 1 ? key[0] + ' IN (SELECT k0 FROM temp.mirror_changed)' : '(' + keyList + ') IN (SELECT ' + key.map((_, i) => 'k' + i).join(', ') + ' FROM temp.mirror_changed)'
        const sel = (withoutRowid.get(name) ? [] : [key[0]]).concat(names.map(q)).join(', ')
        rowsWritten += db.prepare('INSERT OR REPLACE INTO main.' + t + ' (' + sel + ') SELECT ' + sel + ' FROM src.' + t + ' WHERE ' + where).run().changes
      }
      db.exec('DROP TABLE temp.mirror_changed')
      if (count('main') === count('src')) break
    }
  }
  for (const p of ['user_version', 'application_id']) {
    const v = Object.values(db.query('PRAGMA src.' + p).get())[0]
    if (Object.values(db.query('PRAGMA main.' + p).get())[0] !== v) db.exec('PRAGMA main.' + p + ' = ' + Number(v))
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
  const pages = db.query('PRAGMA main.page_count').get().page_count
  const free = db.query('PRAGMA main.freelist_count').get().freelist_count
  if (free > 1024 && free > pages / 4) return { ok: false, reason: 'kept copy mostly free pages' }
  return { ok: true, rowsWritten }
}
// Both connections are closed before the answer: the parent ends the worker on it.
let db
let guard
let answer
try {
  // The database is attached read-write (this SQLite has no URIs, so no mode=ro). A read-only
  // connection holding a read transaction until the attached one is closed keeps that one from
  // being the database's last connection, which would checkpoint its WAL into it and delete the -wal.
  guard = new Database(workerData.src, { readonly: true })
  guard.exec('BEGIN')
  guard.query('SELECT count(*) AS n FROM sqlite_schema').get()
  db = new Database(workerData.mirror, { readwrite: true, create: false })
  answer = sync(db)
} catch (error) {
  answer = { ok: false, reason: 'sync failed: ' + (error && error.message ? error.message : String(error)) }
}
try { db && db.close() } catch {}
db = null
// The guard only after the attached connection: never the database's last one while it could checkpoint.
try { guard && guard.close() } catch {}
guard = null
parentPort.postMessage(answer)
`;

/** More changed rows than this in one table: a whole copy is cheaper than the sync's temp table. */
export const MAX_CHANGED_ROWS = 1_000_000;

/**
 * Make the copy `mirror` equal to the database `src` (MIRROR_WORKER above) on a worker thread.
 * Not ok: the copy may be part way and must be replaced whole.
 */
export function syncMirrorOffThread(src: string, mirror: string, opts: { busyTimeout?: number; maxChanged?: number } = {}): Promise<SyncResult> {
  return new Promise((resolve) => {
    const worker = sqliteWorker(MIRROR_WORKER, {
      workerData: { src, mirror, busyTimeout: opts.busyTimeout ?? 5_000, maxChanged: opts.maxChanged ?? MAX_CHANGED_ROWS },
    });
    let settled = false;
    // Answered once the worker has ended: a whole copy must never start while a sync cut short still writes.
    const settle = (r: SyncResult): void => {
      if (settled) return;
      settled = true;
      timer.clear();
      if (!r.ok) log.session.info('backup: kept database copy replaced whole', { db: src, reason: r.reason });
      void worker.terminate().catch(() => {}).finally(() => resolve(r));
    };
    // Awake time: a Mac that slept through a sync has not had it run that long.
    const timer = setAwakeTimeout(() => settle({ ok: false, reason: `the sync took over ${SYNC_TIMEOUT_MS / 60_000} min` }), SYNC_TIMEOUT_MS).unref();
    worker.once('message', (m: SyncResult) => settle(m));
    worker.once('error', (err) => settle({ ok: false, reason: `sync failed: ${err instanceof Error ? err.message : String(err)}` }));
    worker.once('exit', (code) => settle({ ok: false, reason: `the sync's worker exited with code ${code}` }));
  });
}
