/**
 * Which objects directories the repos under the task-dir root borrow (`git clone --shared` writes
 * the lender's objects path into the borrower's objects/info/alternates): removing a lender breaks
 * every borrower, and the commits only the borrower made become unreadable. Kept per task
 * directory, walked again only when that directory may have changed, and kept on disk across
 * restarts of the Walnut server, so the sweeps never walk the whole root on every command.
 *
 * 2026-12-12, a dev host with 1,588 task directories: the old check walked every folder under the
 * root on every prune (no depth limit, a budget of 500,000 folders), ran out of budget, and so
 * answered "could not check which repos borrow objects" for all 200 directories of every prune; a
 * plain `find` of that root ran past 11 minutes.
 *
 * A directory's record is used only while it still holds: taken after the directory's last use
 * (its marker's lastUsedAt, stamped by every session start and host command of its task), after its
 * own folder time and its subfolders' (a clone at `<dir>/x/repo` changes `<dir>/x`), with no live
 * work in it then or now, and younger than about BORROW_RECORD_MAX_AGE_MS. Anything else is walked
 * again. Fail-safe:
 *  - only ENOENT or ENOTDIR reads as gone (a folder that vanished borrows nothing); any other
 *    error (EACCES, EIO, EMFILE) leaves that directory `unknown`, never "no borrows";
 *  - a walk that cannot finish (an unreadable folder) is `unknown` too, and while anything is
 *    unknown no lender is proven free (task-dir-core.ts keeps every one);
 *  - a walk too big for one call goes on in the next from where it stopped (its cursor is kept on
 *    disk with the records), as long as the directory shows no sign of change since that walk
 *    began; any sign starts it over. It is `unknown` until it ends.
 * 2026-12-13, the same host: two task directories held 431,547 and 601,426 folders (build output
 * of a workspace, no repo in it). Their walks ran past a fixed 400,000-folder budget, so both read
 * unknown on every call, every prune kept all 200 of its directories and every removal spent its
 * budget walking them again before it looked at one directory.
 * The one gap the old whole walk did not have: a clone made deeper than `<dir>/x/` by a process
 * Walnut neither runs nor sees, in a directory unused since, borrowing from a lender the sweep
 * removes within that age.
 *
 * Bundled into the binary daemon and the task-dir-core.cjs sidecar (both version hash lists).
 */
import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { sleepLedgerMonoNow } from '../lib/sleep-ledger.js'
import { TASK_DIR_MARKER, isTaskDirId } from '../lib/task-dir.js'
import type { SweepStop } from './task-dir-sweep-gate.js'
import { LSTAT_BATCH, real } from './task-dir-paths.js'

/**
 * The longest a directory's record is trusted without a sign of use: a clone made there by a
 * process Walnut does not run, below the directory's top folders, is seen within this. A day: the
 * whole root of that dev host takes many minutes to walk, so records walked again every few hours
 * would take most of the sweeps' budget. Spread over its last quarter per directory.
 */
export const BORROW_RECORD_MAX_AGE_MS = 24 * 60 * 60_000
/**
 * How far a folder's time may trail the clock a walk began by and still count as a change after it.
 * A folder's time comes from the kernel's coarse clock (one tick behind on Linux, a few ms) or a
 * file system that keeps whole or even seconds, while a walk's begin time is Date.now(): a clone made
 * just after a walk began can read as older than it, and the record would hold over a borrow it
 * never saw (FAT keeps even seconds: 3 s leaves room). A folder changed within this much before a
 * walk is walked again next time.
 */
export const CHANGE_CLOCK_SLACK_MS = 3_000
/**
 * Folders one call may read in all its walks; the walk it stops in goes on in the next call. Time is
 * the usual bound (`walkMs`): read 16 at a time, 601,426 folders took 27 s on a dev host at load 60.
 */
export const BORROW_WALK_DIRS = 1_000_000
/** Folders read at once in a walk: a big tree's walk is the thread pool's, not one read after another. */
const WALK_BATCH = 16
/** Folders still to read that a kept cursor may list; past it the walk keeps none and starts over next call. */
export const MAX_CURSOR_STACK = 20_000
/** The file the records are kept in, under the task-dir root (a dot name is never a task id). */
export const BORROW_INDEX_FILE = '.walnut-borrow-index.json'

/** `dev` and `ino`: the folder walked. Another folder under the same name (moved in, restored with old times) is walked again. */
interface DirRecord { walkedAt: number; busyAtWalk: boolean; targets: string[]; dev: number; ino: number }
/** Where a walk too big for one call stopped: the folders still to read (relative to the directory) and what it found so far. */
export interface WalkCursor { stack: string[]; targets: string[]; walked: number }
/** A walk under way: begun at `startedAt` (the record it ends in is taken then), on that folder. */
interface DirWalk extends WalkCursor { startedAt: number; dev: number; ino: number }
/** A record without every field (dev and ino included) is dropped on load: that directory is walked again. */
const INDEX_VERSION = 1

export interface BorrowAnswer {
  /** Every objects directory borrowed by a repo under the root, each with the task directories whose repos borrow it. */
  lenders: Map<string, Set<string>>
  /** Task directories walked this call (the rest answered from their records). */
  walked: number
  /** Task directories whose borrows are not known (unreadable, a walk not ended): while any is listed, no lender is proven free. */
  unknown: string[]
  /** Of those, the ones whose walk goes on in the next call from where it stopped. */
  continuing: string[]
}

/**
 * What a sweep could not learn about borrows, for the result the leader logs: how many task
 * directories were not walked and the first ten, or `all` when no answer came at all (the root
 * could not be read). While it is set, every lender those may borrow from stays.
 */
export interface BorrowsUnknown { count: number; dirs: string[]; all?: true; continuing?: number }
export function borrowsUnknownOf(answer: BorrowAnswer | null): BorrowsUnknown | undefined {
  if (!answer) return { count: 0, dirs: [], all: true }
  if (answer.unknown.length === 0) return undefined
  return { count: answer.unknown.length, dirs: answer.unknown.slice(0, 10), ...(answer.continuing.length ? { continuing: answer.continuing.length } : {}) }
}

/** The fs reads the index makes (tests inject a failing one: EMFILE, EIO). */
export interface BorrowFs {
  readdir: (dir: string) => Promise<fs.Dirent[]>
  stat: (p: string) => Promise<fs.Stats>
  lstat: (p: string) => Promise<fs.Stats>
  readFile: (p: string) => Promise<string>
}
const realFs: BorrowFs = {
  readdir: (d) => fsp.readdir(d, { withFileTypes: true }),
  stat: (p) => fsp.stat(p),
  lstat: (p) => fsp.lstat(p),
  readFile: (p) => fsp.readFile(p, 'utf8'),
}

/** Only these say a path is gone; anything else is an error the answer must not hide. */
const isGone = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * One task directory's alternates targets. A walk the stop or its folder budget (`dirs`) ends is
 * not done and hands back where it stopped (`cursor`), to go on with `from`; one an unreadable
 * folder ends has no cursor (`null`): that directory stays unknown and is walked again later.
 */
export async function walkBorrowers(top: string, opts: { stop?: SweepStop; dirs?: number; fs?: BorrowFs; from?: WalkCursor } = {}): Promise<
  { done: true; targets: string[]; walked: number } | { done: false; cursor: WalkCursor | null }
> {
  const io = opts.fs ?? realFs
  const targets = new Set<string>(opts.from?.targets ?? [])
  let walked = opts.from?.walked ?? 0
  let budget = opts.dirs ?? BORROW_WALK_DIRS
  const stack = opts.from ? opts.from.stack.map((rel) => path.join(top, rel)) : [top]
  while (stack.length > 0) {
    // A batch is read whole before the next check: what was read is never read again.
    if (budget <= 0 || opts.stop?.()) return { done: false, cursor: { stack: stack.map((d) => path.relative(top, d)), targets: [...targets], walked } }
    const batch = stack.splice(Math.max(0, stack.length - Math.min(WALK_BATCH, budget)))
    budget -= batch.length
    walked += batch.length
    const read = await Promise.all(batch.map((d) => io.readdir(d).then((entries) => ({ d, entries }), (err: unknown) => ({ d, err }))))
    for (const r of read) {
      if ('err' in r) {
        // Gone while the walk ran (a removal, a test's cleanup): nothing in it borrows anything.
        if (isGone(r.err)) continue
        return { done: false, cursor: null }
      }
      const { d: dir, entries } = r
      // A git dir (a .git, a bare repo, a submodule's): read what it borrows, and skip its object store.
      const gitDir = entries.some((e) => e.name === 'objects' && e.isDirectory()) && entries.some((e) => e.name === 'HEAD')
      if (gitDir) {
        const objects = path.join(dir, 'objects')
        let text = ''
        try { text = await io.readFile(path.join(objects, 'info', 'alternates')) } catch (err) { if (!isGone(err)) return { done: false, cursor: null } }
        for (const line of text.split('\n')) if (line.trim() && !line.startsWith('#')) targets.add(await real(path.resolve(objects, line.trim())))
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.isSymbolicLink() || e.name === 'node_modules' || (gitDir && e.name === 'objects')) continue
        stack.push(path.join(dir, e.name))
      }
    }
  }
  return { done: true, targets: [...targets], walked }
}

/**
 * The newest folder time of the directory and of its folders one level down (a clone made at
 * `<dir>/x/repo` changes `<dir>/x`, which the directory's own time does not show), with the
 * directory's own device and inode. 'gone' only for ENOENT or ENOTDIR; 'unreadable' for any other error.
 */
async function changedAt(dir: string, io: BorrowFs): Promise<{ at: number; dev: number; ino: number } | 'gone' | 'unreadable'> {
  let entries: fs.Dirent[]
  let newest: number
  let st: fs.Stats
  try { st = await io.stat(dir); newest = st.mtimeMs; entries = await io.readdir(dir) } catch (err) { return isGone(err) ? 'gone' : 'unreadable' }
  const subs = entries.filter((e) => e.isDirectory() && !e.isSymbolicLink()).slice(0, 2000)
  for (let i = 0; i < subs.length; i += LSTAT_BATCH) {
    const times = await Promise.all(subs.slice(i, i + LSTAT_BATCH).map((e) => io.lstat(path.join(dir, e.name)).then((s) => s.mtimeMs, (err) => (isGone(err) ? 0 : Number.POSITIVE_INFINITY))))
    for (const t of times) newest = Math.max(newest, t)
  }
  return { at: newest, dev: st.dev, ino: st.ino }
}

/** The directory's last use from its marker; 0 when it has none; null when it cannot be read. */
async function lastUsedMs(dir: string, io: BorrowFs): Promise<number | null> {
  try {
    const m = JSON.parse(await io.readFile(path.join(dir, TASK_DIR_MARKER))) as { lastUsedAt?: string; createdAt?: string }
    return Math.max(Date.parse(m.lastUsedAt ?? '') || 0, Date.parse(m.createdAt ?? '') || 0)
  } catch (err) {
    // No marker: a folder that is not a task directory still holds repos; its folder time is its only sign.
    return isGone(err) ? 0 : null
  }
}

export interface BorrowIndex {
  /**
   * What the repos under the root borrow, with what is not known (`unknown`); null when stopped or
   * the root cannot be read. `walkMs`: how long this call may spend walking; once it is spent, the
   * walk under way keeps its cursor and every directory left to walk is unknown this call, so the
   * sweep that asked still has time for its own work.
   */
  lenders(opts?: { stop?: SweepStop; walkMs?: number; busy?: (dir: string, name: string) => boolean | Promise<boolean> }): Promise<BorrowAnswer | null>
}

const isStrings = (a: unknown): a is string[] => Array.isArray(a) && a.every((t) => typeof t === 'string')
const isRecord = (r: unknown): r is DirRecord => !!r && typeof r === 'object'
  && typeof (r as DirRecord).walkedAt === 'number' && typeof (r as DirRecord).busyAtWalk === 'boolean'
  && isStrings((r as DirRecord).targets) && typeof (r as DirRecord).dev === 'number' && typeof (r as DirRecord).ino === 'number'
const isWalk = (w: unknown): w is DirWalk => !!w && typeof w === 'object'
  && typeof (w as DirWalk).startedAt === 'number' && typeof (w as DirWalk).walked === 'number'
  && isStrings((w as DirWalk).stack) && (w as DirWalk).stack.every((rel) => !path.isAbsolute(rel) && !rel.split(path.sep).includes('..'))
  && isStrings((w as DirWalk).targets) && typeof (w as DirWalk).dev === 'number' && typeof (w as DirWalk).ino === 'number'

/**
 * `file`: where the records and the walks under way are kept across restarts (the daemon:
 * BORROW_INDEX_FILE under the root), read once and written whole after each call that changed one,
 * off the loop and by rename. A file that does not parse is read as empty: every directory is walked again.
 */
export function createBorrowIndex(root: string, opts: { maxAgeMs?: number; now?: () => number; walkDirs?: number; maxCursorStack?: number; fs?: BorrowFs; file?: string } = {}): BorrowIndex {
  const records = new Map<string, DirRecord>()
  const walks = new Map<string, DirWalk>()
  const io = opts.fs ?? realFs
  const now = opts.now ?? Date.now
  const maxAge = opts.maxAgeMs ?? BORROW_RECORD_MAX_AGE_MS
  // Spread over the last quarter of the age, so the records of one first walk do not all expire together.
  const maxAgeOf = (name: string): number => {
    let h = 0
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
    return maxAge * (0.75 + (h % 1000) / 4000)
  }
  let loaded = !opts.file
  const load = async (): Promise<void> => {
    if (loaded || !opts.file) return
    loaded = true
    try {
      const data = JSON.parse(await fsp.readFile(opts.file, 'utf8')) as { version?: number; records?: Record<string, unknown>; walks?: Record<string, unknown> }
      if (data?.version !== INDEX_VERSION || !data.records || typeof data.records !== 'object') return
      for (const [name, r] of Object.entries(data.records)) if (isTaskDirId(name) && isRecord(r)) records.set(name, r)
      for (const [name, w] of Object.entries(data.walks ?? {})) if (isTaskDirId(name) && isWalk(w)) walks.set(name, w)
    } catch { /* none yet, or unreadable: walked again */ }
  }
  const save = async (): Promise<void> => {
    if (!opts.file) return
    const tmp = `${opts.file}.${process.pid}.tmp`
    try {
      await fsp.writeFile(tmp, JSON.stringify({ version: INDEX_VERSION, records: Object.fromEntries(records), walks: Object.fromEntries(walks) }), { mode: 0o600 })
      await fsp.rename(tmp, opts.file)
    } catch { await fsp.rm(tmp, { force: true }).catch(() => {}) /* kept in memory; written next call */ }
  }
  return {
    async lenders(ask = {}) {
      await load()
      let names: string[]
      try { names = (await io.readdir(root)).map((e) => e.name) } catch { return null }
      const present = new Set(names.filter((n) => isTaskDirId(n)))
      let changed = false
      for (const m of [records, walks]) for (const name of [...m.keys()]) if (!present.has(name)) { m.delete(name); changed = true }
      const lenders = new Map<string, Set<string>>()
      let walked = 0
      const unknown: string[] = []
      const continuing: string[] = []
      // The call's own share of walking: past it no walk starts or goes on (the sweep's stop still ends everything).
      // Awake time, as the sweep's own budget: a sleep in the middle takes none of it.
      const walkEnd = ask.walkMs === undefined ? Number.POSITIVE_INFINITY : sleepLedgerMonoNow() + Math.max(0, ask.walkMs)
      const walkStop = (() => ask.stop?.() ?? (sleepLedgerMonoNow() >= walkEnd ? 'deadline' : null)) as SweepStop
      let folders = opts.walkDirs ?? BORROW_WALK_DIRS
      const add = (name: string, targets: string[]) => {
        for (const t of targets) {
          let by = lenders.get(t)
          if (!by) lenders.set(t, by = new Set())
          by.add(name)
        }
      }
      try {
        // First every directory a record answers; then the walks, new ones before those under way, so
        // a big walk never starves the small ones and always gets the rest of the share.
        const pending: Array<{ name: string; dir: string; startedAt: number; busy: boolean; at: { at: number; dev: number; ino: number }; from?: DirWalk }> = []
        for (const name of present) {
          if (ask.stop?.()) return null
          const dir = path.join(root, name)
          // Taken before any sign is read: a use that lands while they are read makes the record stale.
          const startedAt = now()
          const at = await changedAt(dir, io)
          if (at === 'gone') { if (records.delete(name) || walks.delete(name)) changed = true; continue }
          const busy = (await ask.busy?.(dir, name)) === true
          const used = at === 'unreadable' ? null : await lastUsedMs(dir, io)
          // A walk or record holds while the folder is the one walked and shows no sign of change since
          // the walk began. A begin time ahead of the clock (the clock was set back) proves nothing.
          const holds = (begun: number, w: { busyAtWalk?: boolean; dev: number; ino: number }): boolean => {
            const age = now() - begun
            return !w.busyAtWalk && !busy && used !== null && at !== 'unreadable' && w.dev === at.dev && w.ino === at.ino
              && begun > used && begun > at.at + CHANGE_CLOCK_SLACK_MS && age >= 0 && age < maxAgeOf(name)
          }
          const rec = records.get(name)
          if (rec && holds(rec.walkedAt, rec)) { add(name, rec.targets); continue }
          if (rec) { records.delete(name); changed = true }
          const prior = walks.get(name)
          const from = prior && holds(prior.startedAt, prior) ? prior : undefined
          if (prior && !from) { walks.delete(name); changed = true }
          if (at === 'unreadable') { unknown.push(name); continue }
          pending.push({ name, dir, startedAt, busy, at, from })
        }
        pending.sort((a, b) => Number(!!a.from) - Number(!!b.from))
        for (const p of pending) {
          if (ask.stop?.()) return null
          // Out of this call's share: unknown now, its walk (if any) goes on next call.
          if (folders <= 0 || walkStop()) {
            unknown.push(p.name)
            // What a walk under way found so far is borrowed for sure: those lenders stay too.
            if (p.from) { continuing.push(p.name); add(p.name, p.from.targets) }
            continue
          }
          const out = await walkBorrowers(p.dir, { stop: walkStop, dirs: folders, fs: io, from: p.from })
          walked++
          const begun = p.from?.startedAt ?? p.startedAt
          changed = true
          if (!out.done) {
            folders = 0
            if (out.cursor) add(p.name, out.cursor.targets)
            // A live session may change what was read: its walk starts over once it is idle. A cursor too
            // big to keep (the whole file is read and written on the loop) is dropped: that walk starts over.
            if (out.cursor && !p.busy && out.cursor.stack.length <= (opts.maxCursorStack ?? MAX_CURSOR_STACK)) {
              walks.set(p.name, { ...out.cursor, startedAt: begun, dev: p.at.dev, ino: p.at.ino }); continuing.push(p.name)
            } else walks.delete(p.name)
            if (ask.stop?.()) return null
            unknown.push(p.name); continue
          }
          folders -= out.walked - (p.from?.walked ?? 0)
          walks.delete(p.name)
          records.set(p.name, { walkedAt: begun, busyAtWalk: p.busy, targets: out.targets, dev: p.at.dev, ino: p.at.ino })
          add(p.name, out.targets)
        }
      } finally {
        // What was walked is kept, a stopped call's too: the next one, or the next Walnut server, goes on from there.
        if (changed) await save()
      }
      return { lenders, walked, unknown, continuing }
    },
  }
}
