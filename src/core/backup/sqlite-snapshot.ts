/**
 * Safe sqlite snapshots for backup.
 *
 * Canonical DBs are live-written by the running server; a raw file copy can
 * photograph a torn page mid-transaction. `db.backup()` (src/lib/sqlite.ts)
 * copies with VACUUM INTO: one read transaction, so a consistent copy while
 * writers keep going (WAL). That is one synchronous call over the whole
 * database (seconds for a large one), which backup() runs on a worker thread so
 * the server's event loop is not held. Snapshots land in a staging dir and ride
 * the upload set under SQLITE_SNAPSHOT_PREFIX; restore puts them back at their
 * original paths.
 *
 * The repository backup keeps its copies between runs instead (mirrorSqliteDbs,
 * sqlite-mirror.ts): an unchanged database is not copied again, a changed one gets
 * only its changed rows. The legacy S3 mirror still copies into a staging dir.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import Database from '../../lib/sqlite.js';
import { log } from '../../logging/index.js';
import { findCanonicalSqlite, SQLITE_SNAPSHOT_PREFIX } from './scan.js';
import { MIRROR_DIR, pruneMirrors, refreshMirror, type MirrorMode } from './sqlite-mirror.js';
import type { ManifestEntry } from './types.js';

export interface SqliteSnapshotResult {
  entries: ManifestEntry[];
  /** Data-dir-relative paths of DBs whose snapshot FAILED this run. The
   *  caller must exempt these from the manifest's remove-diff — otherwise a
   *  transient snapshot failure reads as "deleted locally" and the previous
   *  backup's copy gets deleted from the bucket. */
  failed: string[];
}

/**
 * Snapshot every canonical DB under `root` into `stagingDir`, preserving the
 * relative layout (tasks/tasks.sqlite → <staging>/tasks/tasks.sqlite).
 * Returns manifest entries keyed under SQLITE_SNAPSHOT_PREFIX.
 *
 * A DB that fails to snapshot is skipped with a warning rather than failing
 * the whole backup — 90% of a backup beats 0% — but is reported in `failed`
 * so the previous backup of that DB is preserved, not deleted.
 */
export async function snapshotSqliteDbs(
  root: string,
  stagingDir: string,
): Promise<SqliteSnapshotResult> {
  const dbs = await findCanonicalSqlite(root);
  const entries: ManifestEntry[] = [];
  const failed: string[] = [];
  for (const rel of dbs) {
    const src = path.join(root, rel);
    const dest = path.join(stagingDir, rel);
    try {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      // Open read-only; backup() copies on a worker thread, so this await does not hold the loop.
      const db = new Database(src, { readonly: true, fileMustExist: true });
      try {
        await db.backup(dest);
      } finally {
        db.close();
      }
      const st = await fs.stat(dest);
      entries.push({
        path: `${SQLITE_SNAPSHOT_PREFIX}/${rel}`,
        size: st.size,
        mtimeMs: Math.floor(st.mtimeMs),
      });
    } catch (err) {
      failed.push(rel);
      log.session.warn('backup: sqlite snapshot failed — skipping this DB', {
        db: rel,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { entries, failed };
}

export interface SqliteMirrorResult extends SqliteSnapshotResult {
  /** Where the copies are: `<dir>/<rel>` for each database. */
  dir: string;
  /** How each database's copy was brought up to date this run. */
  modes: Record<string, MirrorMode>;
}

/**
 * The kept copies (sqlite-mirror.ts) of every canonical DB under `root`, brought up to
 * date; same entries and `failed` contract as snapshotSqliteDbs. A database that failed
 * loses its copy, so the next run copies it whole.
 */
export async function mirrorSqliteDbs(root: string): Promise<SqliteMirrorResult> {
  const dir = path.join(root, MIRROR_DIR);
  const dbs = await findCanonicalSqlite(root);
  await pruneMirrors(dir, dbs);
  const entries: ManifestEntry[] = [];
  const failed: string[] = [];
  const modes: Record<string, MirrorMode> = {};
  for (const rel of dbs) {
    try {
      const r = await refreshMirror(root, rel, dir);
      modes[rel] = r.mode;
      entries.push({ path: `${SQLITE_SNAPSHOT_PREFIX}/${rel}`, size: r.size, mtimeMs: r.mtimeMs });
    } catch (err) {
      failed.push(rel);
      log.session.warn('backup: a database copy failed; its previous backup is kept', {
        db: rel,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  const count = (m: MirrorMode): number => Object.values(modes).filter((x) => x === m).length;
  log.session.info('backup: database copies up to date', {
    databases: dbs.length, unchanged: count('unchanged'), incremental: count('incremental'), copied: count('copy'), failed: failed.length,
  });
  return { entries, failed, dir, modes };
}
