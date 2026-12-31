/**
 * The health store: ~/.open-walnut/health/personal-apple-health.sqlite (Mac only).
 *
 * Storage primitive only (schema, pragmas, meta). The primary is the ONLY writer:
 * a cloud replica relays every call and must never open this file, which
 * getHealthDb() enforces rather than trusting each caller to check.
 *
 * The directory is kept out of git-sync (CRITICAL_IGNORE_DIRS) and out of the S3
 * backup (EXCLUDED_DIRS): the raw samples, the recordings (a workout route is
 * where the user went) and this store never leave this machine.
 *
 * The name says whose data it is: the old one, health/health.sqlite, reads as if it held the readings
 * of Walnut's own health monitor, which are in local/health-monitor/. The folder kept its name:
 * every released build leaves `health/` out of git-sync, backups and test copies, so the store stays
 * on this machine after a step back to an older build too.
 */

import Database, { type Database as DatabaseType } from '../../lib/sqlite.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { reopenIfWiped } from '../../lib/sqlite-wiped.js'
import { log } from '../../logging/index.js'
import { noteDiskWrite } from '../observability/disk-writes.js'
import { isFollower } from '../server-role.js'

export function healthDir(): string {
  return path.join(WALNUT_HOME, 'health')
}

/**
 * Where the store is: under its old name only while adoptOldStore() could not rename it, and never
 * once there is one under the new name.
 */
export function healthDbPath(): string {
  return !isStore(newHealthDbPath()) && isStore(oldHealthDbPath()) ? oldHealthDbPath() : newHealthDbPath()
}

function newHealthDbPath(): string {
  return path.join(healthDir(), 'personal-apple-health.sqlite')
}

function oldHealthDbPath(): string {
  return path.join(healthDir(), 'health.sqlite')
}

/** The size of a plain file; null for a folder, nothing there, or a place this process may not read. */
function fileSize(file: string): number | null {
  try {
    const stat = fs.statSync(file)
    return stat.isFile() ? stat.size : null
  } catch { return null }
}

/** An empty file is none: `sqlite3 <path>` leaves one where it finds nothing. */
function isStore(file: string): boolean {
  return (fileSize(file) ?? 0) > 0
}

/** Whether this machine has a store, which it opens nothing to answer. */
export function healthStoreExists(): boolean {
  adoptOldStore()
  return isStore(healthDbPath())
}

/**
 * Gives a store written under the old name its new one, once, before anything opens it.
 *
 * Leaving WAL mode first is what makes one rename enough: SQLite folds the -wal into the file and
 * removes it, and refuses while any other process has the file open. Refused, or failed in any way:
 * the store is used where it is, whole, and the next start tries again. It holds the loop once, for
 * the size of the -wal (about 0.2 s for 80 MB); every later start finds nothing to do.
 */
function adoptOldStore(): void {
  if (db || isFollower()) return
  const [file, old] = [newHealthDbPath(), oldHealthDbPath()]
  const size = fileSize(old)
  if (size === null) return
  try {
    if (size === 0) {
      if (!fs.existsSync(`${old}-wal`)) fs.rmSync(old)
      return
    }
    if (isStore(file)) {
      // Not made by any build (the signpost stands there): nobody's to merge or delete unasked.
      log.web.warn('health: a second store under the old name is left alone')
      return
    }
    // SQLite would play another store's leftover log into this one.
    if (['-wal', '-journal'].some((s) => fs.existsSync(file + s))) throw new Error('a log of another store is at the new name')
    const handle = new Database(old, { fileMustExist: true, timeout: 0 })
    let mode: unknown
    try { mode = handle.pragma('journal_mode = DELETE', { simple: true }) } finally { handle.close() }
    if (mode !== 'delete' || fs.existsSync(`${old}-wal`)) throw new Error('the store is open elsewhere')
    fs.renameSync(old, file)
    placeSignpost()
    log.web.info('health store renamed')
  } catch (err) {
    log.web.warn('health store keeps its old name for now', { error: err instanceof Error ? err.message : String(err) })
  }
}

const SIGNPOST = `This is not a database.

Looking for the readings of Walnut's own health monitor (disk, memory, stalls, restarts)?
They are in ../../local/health-monitor/ and the health_monitor tool reads them:
  walnut tools call health_monitor '{}'

../personal-apple-health.sqlite is the user's personal Apple Health data from their phone. The
health_status, health_sleep, health_daily, health_series, health_samples and health_recordings
tools read it when the user asks about their health.

An older Walnut kept that data in a file with this folder's name. While this folder is here, an
older Walnut cannot open its store, so it never starts an empty one: its health tools fail, and the
phone keeps what it has to send. To use the data with an older Walnut: stop Walnut, remove this
folder, and rename personal-apple-health.sqlite to health.sqlite together with its -wal file.
`

/** A folder at the old name (SIGNPOST says why). Best effort: the store works without it. */
function placeSignpost(): void {
  const old = oldHealthDbPath()
  if (fs.existsSync(old)) return
  try {
    fs.mkdirSync(old, { mode: 0o700 })
    const readme = path.join(old, 'README.txt')
    fs.writeFileSync(readme, SIGNPOST)
    noteDiskWrite(readme, Buffer.byteLength(SIGNPOST))
  } catch (err) {
    log.web.debug('health: no signpost at the old name', { error: err instanceof Error ? err.message : String(err) })
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS samples (
  uuid TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  value REAL,
  code INTEGER,
  source_bundle TEXT NOT NULL,
  source_name TEXT NOT NULL,
  device TEXT,
  tz TEXT NOT NULL,
  local_date TEXT NOT NULL,
  night_date TEXT NOT NULL,
  user_entered INTEGER NOT NULL DEFAULT 0,
  meta TEXT,
  gen INTEGER
);
CREATE INDEX IF NOT EXISTS samples_type_end ON samples(type, end_ms);
CREATE INDEX IF NOT EXISTS samples_type_night ON samples(type, night_date);
CREATE INDEX IF NOT EXISTS samples_type_date ON samples(type, local_date);
CREATE INDEX IF NOT EXISTS samples_date ON samples(local_date);
CREATE INDEX IF NOT EXISTS samples_gen ON samples(gen) WHERE gen IS NOT NULL;
-- health_status asks "is there any manual entry"; without this it read the whole table.
CREATE INDEX IF NOT EXISTS samples_manual ON samples(user_entered) WHERE user_entered = 1;

CREATE TABLE IF NOT EXISTS buckets (
  metric TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  interval_sec INTEGER NOT NULL,
  sum REAL, avg REAL, min REAL, max REAL, count INTEGER,
  tz TEXT NOT NULL,
  local_date TEXT NOT NULL,
  night_date TEXT NOT NULL,
  gen INTEGER,
  PRIMARY KEY (metric, start_ms, interval_sec)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS buckets_metric_date ON buckets(metric, local_date);
CREATE INDEX IF NOT EXISTS buckets_metric_night ON buckets(metric, night_date);
CREATE INDEX IF NOT EXISTS buckets_date ON buckets(local_date);
CREATE INDEX IF NOT EXISTS buckets_gen ON buckets(gen) WHERE gen IS NOT NULL;

CREATE TABLE IF NOT EXISTS sources (
  bundle TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  first_sample_ms INTEGER NOT NULL,
  first_seen_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  apple INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS nights (date TEXT PRIMARY KEY, rev INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS days (date TEXT PRIMARY KEY, rev INTEGER NOT NULL, json TEXT NOT NULL);
-- Dates whose derived night/day is out of date. Written in the SAME transaction as
-- the samples that made them stale, so a restart between commit and recompute
-- cannot serve a stale night (materialize.ts).
CREATE TABLE IF NOT EXISTS dirty (kind TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (kind, date)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sleep_ready (date TEXT PRIMARY KEY, status TEXT NOT NULL, at_ms INTEGER NOT NULL);

-- Recordings (series-catalog.ts: audiograms, heartbeat series, workout routes):
-- one header row each, its points in chunks beside it. New tables only, so a
-- store written here still opens unchanged in a build that predates them.
CREATE TABLE IF NOT EXISTS series (
  uuid TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  source_bundle TEXT NOT NULL,
  source_name TEXT NOT NULL,
  device TEXT,
  tz TEXT NOT NULL,
  local_date TEXT NOT NULL,
  chunks INTEGER NOT NULL,
  -- Set once every chunk is stored: the recording is complete.
  summary TEXT
);
CREATE INDEX IF NOT EXISTS series_type_end ON series(type, end_ms);
CREATE TABLE IF NOT EXISTS series_chunks (
  uuid TEXT NOT NULL,
  idx INTEGER NOT NULL,
  points INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (uuid, idx)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

let db: DatabaseType | null = null
/** The file `db` has open. */
let dbFile = ''

export class HealthStoreUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HealthStoreUnavailable'
  }
}

/** The shared handle, opened lazily. Throws on a replica: it keeps nothing. */
export function getHealthDb(): DatabaseType {
  if (isFollower()) throw new HealthStoreUnavailable('health data lives on the primary box only')
  if (db) {
    db = reopenIfWiped(dbFile, db, openHealthDb, (old) => old.close())
    return db
  }
  return openHealthDb()
}

/**
 * Open and initialize the store (getHealthDb, and a test's reopen after a wipe). It is the
 * shared handle while its meta checks run, since they read through getHealthDb(); a failed
 * open puts back the handle there was.
 */
function openHealthDb(): DatabaseType {
  fs.mkdirSync(healthDir(), { recursive: true, mode: 0o700 })
  adoptOldStore()
  const file = healthDbPath()
  const handle = new Database(file)
  handle.pragma('journal_mode = WAL')
  handle.pragma('busy_timeout = 2000')
  handle.pragma('synchronous = NORMAL')
  // Deleted rows are overwritten, so "delete my health data" removes the bytes too.
  handle.pragma('secure_delete = ON')
  handle.exec(SCHEMA)
  try { fs.chmodSync(file, 0o600) } catch { /* best effort */ }
  const prior = db
  const priorFile = dbFile
  db = handle
  dbFile = file
  try {
    if (!getMeta('storeId')) setMeta('storeId', newStoreId())
    dropSeriesOfAnOlderStore(handle)
  } catch (err) {
    // Not cached half-opened: the next call opens again and runs these checks again.
    db = prior
    dbFile = priorFile
    try { handle.close() } catch { /* already closed */ }
    throw err
  }
  placeSignpost()
  return handle
}

/**
 * Recordings carry the store id they were written under (meta `seriesStoreId`).
 * A build that predates them deletes a category without knowing the series
 * tables, but every delete rotates the store id, so a mismatch at open means a
 * delete happened that these rows outlived: drop them all. The phone sends again
 * what it still has and may still send: the rotated id resets every anchor it
 * holds, and a recording type the status lists with no `lastSampleAt` has its
 * anchor forgotten (`typesWithoutMacData`). Recordings of a phone that no longer
 * syncs are gone for good: the price of not knowing which categories it covered.
 */
function dropSeriesOfAnOlderStore(handle: DatabaseType): void {
  const storeId = getMeta('storeId') as string
  const seriesStoreId = getMeta('seriesStoreId')
  if (seriesStoreId === storeId) return
  handle.transaction(() => {
    if (seriesStoreId !== undefined) {
      const dropped = handle.prepare('DELETE FROM series').run().changes
      handle.prepare('DELETE FROM series_chunks').run()
      if (dropped) log.web.info('health recordings of an older store dropped', { dropped })
    }
    setMeta('seriesStoreId', storeId)
  })()
  // Push the deleted pages out of the WAL too, as a delete does.
  if (seriesStoreId !== undefined) try { handle.pragma('wal_checkpoint(TRUNCATE)') } catch { /* next checkpoint does it */ }
}

export function closeHealthDb(): void {
  if (!db) return
  try { db.close() } catch { /* already closed */ }
  db = null
}

/** Remove the store under either name, with its WAL side files. The next getHealthDb() starts empty. */
export function destroyHealthDbFiles(): void {
  closeHealthDb()
  for (const file of [newHealthDbPath(), oldHealthDbPath()]) {
    for (const suffix of ['', '-wal', '-shm']) {
      // The signpost is a folder, which this leaves.
      try { fs.rmSync(file + suffix, { force: true }) } catch { /* gone */ }
    }
  }
}

export function newStoreId(): string {
  return `hs-${crypto.randomUUID()}`
}

export function getMeta(key: string): string | undefined {
  const row = getHealthDb().prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value
}

export function setMeta(key: string, value: string): void {
  getHealthDb().prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

export function deleteMeta(key: string): void {
  getHealthDb().prepare('DELETE FROM meta WHERE key = ?').run(key)
}

export function getMetaJson<T>(key: string): T | undefined {
  const raw = getMeta(key)
  if (raw === undefined) return undefined
  try { return JSON.parse(raw) as T } catch { return undefined }
}

export function setMetaJson(key: string, value: unknown): void {
  setMeta(key, JSON.stringify(value))
}

/**
 * Materialization revision. Bumped whenever every derived night/day becomes stale at
 * once (a new source order, a category delete), so reads recompute lazily instead of
 * one request rebuilding a year of nights.
 */
export function materializedRev(): number {
  return Number(getMeta('matRev') ?? '1') || 1
}

export function bumpMaterializedRev(): number {
  const next = materializedRev() + 1
  setMeta('matRev', String(next))
  return next
}
