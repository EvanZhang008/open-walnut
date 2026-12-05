/**
 * The leader side's walk of the home: every path the data-location manifest
 * (src/core/home-manifest/) classes `leader-data`, with its stat, and nothing else; and the
 * stat of every dir it walked, so the batch can tell which dirs gained or lost a name since.
 *
 * It follows the manifest and nothing else: `machine` and `rebuildable` places are never
 * read, a dir of another class is not entered unless a `leader-data` place sits inside it
 * (cache/applied-ops.sqlite, tmp/file-history), and a SQLite database's -wal, -shm and
 * -journal are left out (the database rides as a snapshot, sqlite-pin.ts). Nor is a git command's
 * scratch (a lock, a temp object: change-rules.ts `not-copied`) ever part of a batch.
 *
 * Fast on purpose: the stats run many at a time, with a cap on open dirs and stats so a Mac's
 * low open-file limit is never hit, and a file is classified by its dir (fileClass below)
 * unless a manifest entry could name it on its own: classifying every one of 100k files
 * through the manifest took 2.4 s. Symlinks are skipped, as the backup skips them.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { COPY_SUFFIX, homeEntries, homePathClass, isAppendOnlyHomePath, type DataClass } from '../home-manifest/index.js'
import { isNotCopiedDir, isNotCopiedPath } from './change-rules.js'
import type { SourceStat } from './types.js'
import { readHeld, releaseStaleHeld } from '../../lib/held-file-handle.js'

export interface ScanEntry {
  p: string
  st: SourceStat
  x: boolean
  /** A SQLite database (by name and header). */
  db: boolean
}

/** A dir walked: its inode and ctime (a name added, removed or renamed in it moves the ctime). */
export interface DirStat {
  i: number
  c: number
}

export interface ScanResult {
  files: Map<string, ScanEntry>
  /** Every dir walked ('' is the home), stat taken before its listing. */
  dirs: Map<string, DirStat>
  /** Paths that could not be read (permission, I/O): a batch over them is not complete. */
  unreadable: string[]
  ms: number
}

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1')
const SQLITE_SIDE = /-(wal|shm|journal)$/
export const DB_NAME = /\.(sqlite|sqlite3|db)$/

const ENTRIES = homeEntries()
/** Paths of every `leader-data` entry: a dir of another class is entered only on the way to one. */
const LEADER_PATHS = ENTRIES.filter((e) => e.class === 'leader-data' && e.path).map((e) => e.path)
const ENTRY_PATHS = ENTRIES.filter((e) => e.path).map((e) => e.path)
const PATTERNS = ENTRIES.filter((e) => e.match).map((e) => e.match as RegExp)
const PROBE = 'standby-probe-name'

/** A dir the walk enters: one that is, or leads to, leader data, and no git scratch dir. */
export function dirMayHoldLeaderData(rel: string): boolean {
  if (isNotCopiedDir(rel)) return false
  if (homePathClass(rel) === 'leader-data') return true
  return LEADER_PATHS.some((p) => p.startsWith(`${rel}/`))
}

/**
 * The class of `name` in dir `dir`, as homePathClass gives it, cached per dir. When no entry
 * path lies inside `dir`, no pattern matches the file and its name is no copy, the manifest
 * picks the same dir entry for every file there (the longest dir prefix), so the class of a
 * probe name stands for all of them; any other file goes through homePathClass itself.
 * tests/core/standby/scan.test.ts checks this against homePathClass for every manifest place.
 */
export function makeFileClass(): (dir: string, name: string) => DataClass {
  const byDir = new Map<string, DataClass | null>()
  return (dir, name) => {
    const rel = dir ? `${dir}/${name}` : name
    if (!dir || COPY_SUFFIX.test(name) || PATTERNS.some((re) => re.test(rel))) return homePathClass(rel)
    let cls = byDir.get(dir)
    if (cls === undefined) {
      const probe = `${dir}/${PROBE}`
      const simple = !ENTRY_PATHS.some((p) => p === dir || p.startsWith(`${dir}/`)) && !PATTERNS.some((re) => re.test(probe))
      cls = simple ? homePathClass(probe) : null
      byDir.set(dir, cls)
    }
    return cls ?? homePathClass(rel)
  }
}

/** Whether file `name` in dir `dir` is one a batch takes: leader data, and no git command's scratch. */
export function makeBatchFileTest(): (dir: string, name: string) => boolean {
  const fileClass = makeFileClass()
  return (dir, name) => fileClass(dir, name) === 'leader-data' && !isNotCopiedPath(dir ? `${dir}/${name}` : name)
}

/**
 * What a batch walks and how it reads each file. A batch of the home walks by its manifest (HOME_PLACE, the default
 * of every batch); a leader switch's carry of the sessions' engine records walks another root by its own place
 * (core/leader/switch/session-carry.ts). The kinds' rules (change-rules.ts) are the same for every place.
 */
export interface CopyPlace {
  /** A dir the walk enters ('' is the root, always entered). */
  dirMayHold(rel: string): boolean
  /** The test of a file in a walked dir: made once per walk (it may cache per dir). */
  fileTest(): (dir: string, name: string) => boolean
  /** A file that only grows: taken up to its mark in the round (append-only.ts). */
  appendOnly(rel: string): boolean
  /** A dir the batch lists as a dir of the copy when no file of the batch lies under it (batch-dirs.ts). */
  holdsDir(rel: string): boolean
}

/** The home, by the data-location manifest: what every batch walked before places existed. */
export const HOME_PLACE: CopyPlace = {
  dirMayHold: dirMayHoldLeaderData,
  fileTest: makeBatchFileTest,
  appendOnly: isAppendOnlyHomePath,
  holdsDir: (rel) => homePathClass(rel) === 'leader-data',
}

export function toSourceStat(st: { size: number; mtimeMs: number; ctimeMs: number; ino: number }): SourceStat {
  return { s: st.size, m: st.mtimeMs, c: st.ctimeMs, i: st.ino }
}

export function sameStat(a: SourceStat | undefined, b: SourceStat | undefined): boolean {
  return !!a && !!b && a.s === b.s && a.m === b.m && a.c === b.c && a.i === b.i && a.w === b.w
}

/** A tiny limiter: at most `n` of these run at once. */
export function limiter(n: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0
  const queue: Array<() => void> = []
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    // A slot that ends is handed straight to the next waiter, so `active` never passes `n`.
    if (active >= n) await new Promise<void>((resolve) => queue.push(resolve))
    else active++
    try {
      return await fn()
    } finally {
      const next = queue.shift()
      if (next) next()
      else active--
    }
  }
}

/**
 * Whether `abs` is a SQLite database, by its header, read through a handle kept open
 * (src/lib/held-file-handle.ts): a fresh open and close of a database this process has open, on
 * any thread, would drop SQLite's own locks on it.
 */
export async function isSqliteFile(abs: string): Promise<boolean> {
  try {
    const buf = await readHeld(abs, 16, 0)
    return buf !== null && buf.length === 16 && buf.equals(SQLITE_HEADER)
  } catch {
    return false
  }
}

/** The place a batch walks: its own, else the home's. */
/** A second place a batch carries beside the home (runner.ts, the leader switch): its root, what it walks, its clock's staging dir. */
export interface CarrySource { root: string; place: CopyPlace; stagingDir: string }

export function placeOf(o: { place?: CopyPlace }): CopyPlace {
  return o.place ?? HOME_PLACE
}

/** Walk `home` and return every file `place` takes (the home's: every `leader-data` file), and every dir walked. */
export async function scanHome(home: string, place: CopyPlace = HOME_PLACE): Promise<ScanResult> {
  const start = performance.now()
  // The header handles of databases deleted since the last scan (isSqliteFile) are let go.
  await releaseStaleHeld()
  const files = new Map<string, ScanEntry>()
  const dirs = new Map<string, DirStat>()
  const unreadable: string[] = []
  const dirSlot = limiter(32)
  const statSlot = limiter(256)
  const isBatchFile = place.fileTest()
  const candidates: Array<{ rel: string; abs: string }> = []

  const walk = async (rel: string): Promise<void> => {
    const abs = rel ? path.join(home, rel) : home
    let entries: import('node:fs').Dirent[]
    try {
      entries = await dirSlot(async () => {
        // The dir's stat before its listing: a name that comes later moves the ctime past it.
        const st = await fs.lstat(abs)
        dirs.set(rel, { i: st.ino, c: st.ctimeMs })
        return fs.readdir(abs, { withFileTypes: true })
      })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.push(rel || '.')
      return
    }
    const subdirs: Promise<void>[] = []
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (place.dirMayHold(child)) subdirs.push(walk(child))
      } else if (e.isFile()) {
        if (isBatchFile(rel, e.name)) candidates.push({ rel: child, abs: path.join(abs, e.name) })
      }
    }
    await Promise.all(subdirs)
  }
  await walk('')

  // A database's side files ride inside its snapshot: leave out every -wal/-shm/-journal whose
  // database is one.
  const names = new Set(candidates.map((c) => c.rel))
  await Promise.all(candidates.map(({ rel, abs }) => statSlot(async () => {
    const side = SQLITE_SIDE.exec(rel)
    if (side && names.has(rel.slice(0, -side[0].length)) && DB_NAME.test(rel.slice(0, -side[0].length))) {
      if (await isSqliteFile(abs.slice(0, -side[0].length))) return
    }
    let st: import('node:fs').Stats
    try {
      st = await fs.lstat(abs)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.push(rel)
      return
    }
    if (!st.isFile()) return
    const db = DB_NAME.test(rel) && st.size >= 16 ? await isSqliteFile(abs) : false
    files.set(rel, { p: rel, st: toSourceStat(st), x: (st.mode & 0o111) !== 0, db })
  })))
  return { files, dirs, unreadable, ms: performance.now() - start }
}

