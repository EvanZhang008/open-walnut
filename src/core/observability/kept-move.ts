/**
 * The move behind every kept folder (logs: kept-logs.ts; what a person sent: core/kept-sent-files.ts):
 * the files of a scratch folder go into a kept folder and the scratch path is left a link to it.
 *
 * The move survives a crash at any point and runs again without duplicating a file: a file is
 * hard-linked into place (one file system) or copied to a part file and linked into place (the
 * /tmp tmpfs), and only then removed from the old folder. A name the kept folder already has keeps
 * the kept file, and the old one is kept beside it under a name made from its time and size, so a
 * second run finds it moved already. Nothing is removed unless its bytes are in the kept folder.
 * A writer that still holds the old path is safe for the same reason: the file is linked in before
 * the old name is unlinked, so a late move never leaves a moment where neither place has it.
 *
 * Everything here is async: a folder of a year of pictures or a month of phone logs is never read
 * on the event loop.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { log } from '../../logging/index.js'

/** Whether two folders are one place: the same path, or the same folder reached through a link. */
export async function samePlace(a: string, b: string): Promise<boolean> {
  if (path.resolve(a) === path.resolve(b)) return true
  const [ra, rb] = await Promise.all([fsp.realpath(a).catch(() => null), fsp.realpath(b).catch(() => null)])
  return ra !== null && ra === rb
}

export const myUid = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null)

/** `kind` names the folder in the log lines. */
export type KeptWhat = string

/** How long a dot file (a writer's temp file in flight, a part file of a move) is left alone by the move. */
const DOT_FILE_GRACE_MS = 60 * 1000
/** A part file this old belongs to no move still running (a copy takes seconds). */
const PART_FILE_STALE_MS = 24 * 60 * 60 * 1000
/** Exactly the name moveOne gives its partial copy: `.<name>.part-<pid>`. Nothing else is ever swept. */
export const PART_FILE_RE = /^\..+\.part-\d+$/
const partName = (name: string): string => `.${name}.part-${process.pid}`

export interface KeptFolderOptions {
  /**
   * A scratch path that is already a link to a folder that exists, other than `to`, is the store
   * of another server (a second server whose home differs on the same log dir): it is left as it
   * is and that folder is the store. Only a link to nothing is replaced. Logs keep the older rule
   * (any link of ours to another place is pointed at `to`).
   */
  keepLiveLink?: boolean
  /** Test seam: runs after each pass of the move and before the folder is replaced by its link (a file that lands there meanwhile). */
  afterPass?: (pass: number) => Promise<void>
  /** Test seam: the clock the dot-file grace is read against. */
  now?: () => number
}

/** The move and the link are run again once when files landed in the folder meanwhile. */
const MAX_PASSES = 2

const warnedLinks = new Set<string>()

/**
 * Make `to`, move the files of `from` into it and leave `from` a link to `to`. Answers the folder
 * to write in: `to`, or `from` when `to` cannot be made (a log is better kept in the scratch dir
 * than lost; the upkeep tries again). A name `to` has already keeps the kept file, and the scratch
 * one is left beside it under a name that says so (moveOne): nothing is removed unless its bytes
 * are in the kept folder. One file that cannot move never stops the others. Never throws. A `from`
 * another account owns is left alone (a root server on a machine whose /tmp/open-walnut is a user's).
 */
export async function prepareKeptFolder(from: string, to: string, what: KeptWhat = 'logs', opts: KeptFolderOptions = {}): Promise<string> {
  if (path.resolve(from) === path.resolve(to)) {
    await fsp.mkdir(to, { recursive: true }).catch(() => {})
    return to
  }
  try {
    await fsp.mkdir(to, { recursive: true, mode: 0o700 })
  } catch (err) {
    log.web.warn(`kept ${what}: cannot make the kept folder, writing to the scratch dir`, { to, from, error: String(err) })
    await fsp.mkdir(from, { recursive: true, mode: 0o700 }).catch(() => {})
    return from
  }
  try {
    if (await samePlace(path.dirname(from), path.dirname(to))) return to
    const st = await fsp.lstat(from).catch(() => null)
    const uid = myUid()
    if (st && uid !== null && st.uid !== uid) return to
    // A save that lands in the scratch dir after the move read it makes the folder non-empty, so no
    // link is made: the move runs once more, then the link is tried again (two passes at most).
    // A file that did not move is not tried again by the second pass: it failed for a reason of its
    // own (no free name, a copy that failed), and the next round says so again.
    let moved = 0
    const stuck = new Set<string>()
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      moved += await moveFolderFiles(from, to, opts.now?.() ?? Date.now(), stuck)
      await opts.afterPass?.(pass)
      if ((await linkOldPlace(from, to, 'dir', opts)) !== 'not-empty') break
    }
    if (moved > 0) log.web.info(`kept ${what}: moved the scratch dir's files into the kept folder`, { from, to, files: moved })
  } catch (err) {
    log.web.warn(`kept ${what}: could not move the scratch dir's files, the upkeep tries again`, { from, to, error: String(err) })
  }
  return to
}

/**
 * prepareKeptFolder for one file: move `from` to `to` and leave `from` a link to it. When `to` is
 * there already (an older release wrote `from` again), `append` adds the old file to its end (a
 * line log), and `newer` keeps the newer of the two in place and the other under besideName (a
 * store written whole). Answers the file to use: `to`, or `from` when the kept dir
 * cannot be made. Never throws.
 */
export async function prepareKeptFile(from: string, to: string, onClash: 'append' | 'newer'): Promise<string> {
  if (path.resolve(from) === path.resolve(to)) return to
  try {
    await fsp.mkdir(path.dirname(to), { recursive: true, mode: 0o700 })
  } catch (err) {
    log.web.warn('kept logs: cannot make the kept folder, writing to the scratch dir', { to, from, error: String(err) })
    return from
  }
  try {
    if (await samePlace(path.dirname(from), path.dirname(to))) return to
    const st = await fsp.lstat(from).catch(() => null)
    const uid = myUid()
    if (st && uid !== null && st.uid !== uid) return to
    if (st?.isFile()) {
      const there = await fsp.lstat(to).catch(() => null)
      // A whole-file store (incidents.json) an older release wrote after it took the kept one's
      // place (its atomic write replaced the link with a file holding the kept list and its own):
      // the newer one is the list, the kept one is kept beside it.
      if (there?.isFile() && onClash === 'newer' && st.mtimeMs > there.mtimeMs && !sameFile(st, there)) {
        await fsp.rename(to, path.join(path.dirname(to), besideName(path.basename(to), there.mtimeMs, there.size)))
      }
      // Size and time say nothing here: two exit traces can match in both. Only the same file
      // (a hard link) or the same bytes (a move cut short after its copy) is the kept one.
      if (there?.isFile() && onClash === 'append') {
        if (!(await sameBytes(from, st, to, there))) await appendFrom(from, to, 0)
        await fsp.unlink(from)
      } else {
        await moveOne(from, path.dirname(to), path.basename(to))
      }
      log.web.info('kept logs: moved a scratch file into the kept folder', { from, to })
    } else if (st && !st.isSymbolicLink()) {
      return to // a folder or a socket by that name: not a log of ours to replace
    }
    await linkOldPlace(from, to, 'file')
  } catch (err) {
    log.web.warn('kept logs: could not move a scratch file, the upkeep tries again', { from, to, error: String(err) })
  }
  return to
}

/**
 * Move every regular file of `from` (a real folder, not a link) into `to`, and each folder in it
 * (an incident's evidence bundle, a mirror folder) the same way into its namesake there; answers
 * how many files. A file or folder that fails is logged with its name and the error, every round,
 * stays where it is, and the move goes on with the next one.
 */
async function moveFolderFiles(from: string, to: string, now: number, stuck: Set<string> = new Set()): Promise<number> {
  const st = await fsp.lstat(from).catch(() => null)
  if (!st || !st.isDirectory()) return 0
  let moved = 0
  for (const entry of await fsp.readdir(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name)
    if (stuck.has(src)) continue
    try {
      if (entry.isFile()) {
        // A dot file written a moment ago may be a writer's own temp file in flight (it links it into
        // place and removes it): never taken from under it. An older one moves like any other file.
        // (One dated in the future is no writer's of this moment: it moves, or the folder would never become a link.)
        const age = entry.name.startsWith('.') ? now - (await fsp.stat(src)).mtimeMs : DOT_FILE_GRACE_MS
        if (age >= 0 && age < DOT_FILE_GRACE_MS) continue
        await moveOne(src, to, entry.name)
        moved++
      } else if (entry.isDirectory()) {
        const sub = path.join(to, entry.name)
        const srcSt = await fsp.stat(src)
        await fsp.mkdir(sub, { recursive: true, mode: 0o700 })
        moved += await moveFolderFiles(src, sub, now, stuck)
        // The folder keeps its time (moving files in renewed it): the prune ages a bundle by it.
        await fsp.utimes(sub, srcSt.atime, srcSt.mtime).catch(() => {})
        await fsp.rmdir(src).catch(() => {}) // something other than files is left in it
      }
    } catch (err) {
      stuck.add(src)
      log.web.warn('kept folder: a file did not move, it stays where it is and the move goes on', { file: src, to, error: String(err) })
    }
  }
  return moved
}

/** `<base>.from-tmp-<mtime>-<size><ext>`: where a file goes when the kept folder has that name already. */
export function besideName(name: string, mtimeMs: number, size: number): string {
  const ext = path.extname(name)
  return `${name.slice(0, name.length - ext.length)}.from-tmp-${Math.floor(mtimeMs)}-${size}${ext}`
}

/** How many numbered names beside the beside name are tried before the move gives up on a file. */
const NUMBERED_NAMES = 8

export async function moveOne(src: string, to: string, name: string): Promise<void> {
  const st = await fsp.stat(src)
  const beside = besideName(name, st.mtimeMs, st.size)
  const ext = path.extname(beside)
  // The name itself, the beside name, then numbered ones: a name with other bytes is never taken over.
  const names = [name, beside, ...Array.from({ length: NUMBERED_NAMES }, (_, i) => `${beside.slice(0, beside.length - ext.length)}.${i + 2}${ext}`)]
  let target = ''
  for (const candidate of names) {
    target = path.join(to, candidate)
    const there = await fsp.lstat(target).catch(() => null)
    if (!there) break
    // Moved by an earlier run that stopped before it removed the old file: the same file (a hard
    // link), or its copy. Only the removal is left. Size and time are not enough for a file to be
    // removed: the bytes must be the same, so a different file of that name is kept beside.
    if (there.isFile() && (await sameBytes(src, st, target, there))) { await fsp.unlink(src); return }
    target = ''
  }
  if (!target) throw new Error(`no free name beside ${name} in ${to}`)
  try {
    // One file system: the same file, appended to by anyone who still holds the old path.
    await fsp.link(src, target)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    // /tmp is a tmpfs: copy whole, then put it in place in one step.
    const part = path.join(to, partName(name))
    try {
      await fsp.copyFile(src, part)
      await appendFrom(src, part, (await fsp.stat(part)).size)
      await fsp.utimes(part, st.atime, st.mtime)
      await fsp.link(part, target)
    } finally {
      await fsp.unlink(part).catch(() => {}) // a failed copy leaves no part file behind
    }
  }
  await fsp.unlink(src)
}

/**
 * Add `src` from byte `offset` on to the end of `dst`: the lines appended to `src` while it was
 * copied (an older release still writing it), or a whole old exit trace (offset 0).
 */
async function appendFrom(src: string, dst: string, offset: number): Promise<void> {
  const now = (await fsp.stat(src)).size
  if (now <= offset) return
  const from = await fsp.open(src, 'r')
  try {
    const out = await fsp.open(dst, 'a')
    try {
      const buf = Buffer.alloc(1024 * 1024)
      let at = offset
      for (;;) {
        const { bytesRead } = await from.read(buf, 0, buf.length, at)
        if (bytesRead === 0) break
        await out.write(buf, 0, bytesRead)
        at += bytesRead
      }
    } finally { await out.close() }
  } finally { await from.close() }
}

const COMPARE_CHUNK = 1024 * 1024

/**
 * One file, or two files of the same bytes. Compared a chunk at a time through file handles: it
 * also runs for a multi-GB day log, which two whole reads would put in memory twice.
 */
export async function sameBytes(a: string, aSt: import('node:fs').Stats, b: string, bSt: import('node:fs').Stats): Promise<boolean> {
  if (aSt.ino === bSt.ino && aSt.dev === bSt.dev) return true
  if (aSt.size !== bSt.size) return false
  const fa = await fsp.open(a, 'r')
  try {
    const fb = await fsp.open(b, 'r')
    try {
      const bufA = Buffer.alloc(COMPARE_CHUNK)
      const bufB = Buffer.alloc(COMPARE_CHUNK)
      for (let at = 0; ;) {
        const [ra, rb] = await Promise.all([fa.read(bufA, 0, COMPARE_CHUNK, at), fb.read(bufB, 0, COMPARE_CHUNK, at)])
        if (ra.bytesRead !== rb.bytesRead) return false
        if (ra.bytesRead === 0) return true
        if (!bufA.subarray(0, ra.bytesRead).equals(bufB.subarray(0, rb.bytesRead))) return false
        at += ra.bytesRead
      }
    } finally { await fb.close() }
  } finally { await fa.close() }
}

function sameFile(a: import('node:fs').Stats, b: import('node:fs').Stats): boolean {
  if (a.ino === b.ino && a.dev === b.dev) return true
  return b.isFile() && a.size === b.size && Math.floor(a.mtimeMs) === Math.floor(b.mtimeMs)
}

/**
 * Replace the emptied `from` with a link to `to`, or our link to another place with one to `to`.
 * With `keepLiveLink`, a link that reaches a folder that exists is left as it is (see KeptFolderOptions).
 */
export async function linkOldPlace(from: string, to: string, kind: 'dir' | 'file', opts: KeptFolderOptions = {}): Promise<'linked' | 'left' | 'not-empty'> {
  const st = await fsp.lstat(from).catch(() => null)
  if (st?.isSymbolicLink()) {
    if (path.resolve(path.dirname(from), await fsp.readlink(from)) === path.resolve(to)) return 'linked'
    if (opts.keepLiveLink && (await fsp.stat(from).catch(() => null))?.isDirectory()) {
      if (!(await samePlace(from, to)) && !warnedLinks.has(from)) {
        warnedLinks.add(from)
        log.web.warn('kept folder: the scratch path is a link to another live folder, which is left as the store', { from, to, store: await fsp.realpath(from).catch(() => null) })
      }
      return 'left'
    }
    await fsp.unlink(from)
  } else if (st?.isDirectory() && kind === 'dir') {
    try {
      await fsp.rmdir(from)
    } catch (err) {
      // Not empty: a file landed meanwhile, or something other than files is left in it.
      const code = (err as NodeJS.ErrnoException).code
      return code === 'ENOTEMPTY' || code === 'EEXIST' ? 'not-empty' : 'left'
    }
  } else if (st) {
    return 'left'
  }
  // Only inside a LOG dir that exists: never make the scratch dir for a link.
  if (!(await fsp.stat(path.dirname(from)).catch(() => null))?.isDirectory()) return 'left'
  return (await fsp.symlink(to, from, kind).then(() => true, () => false)) ? 'linked' : 'left'
}

/**
 * Remove the partial copies a crashed move left in a kept folder (and the folders under it, to
 * `depth`): files named exactly `.<name>.part-<pid>` that are older than 24 h. Nothing else is ever
 * removed here: not a file that only looks alike, not a link, not a young part file (a copy that is
 * still running). Answers how many were removed.
 */
export async function sweepPartFiles(dir: string, now: number = Date.now(), depth = 4): Promise<number> {
  let removed = 0
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name)
    if (e.isDirectory() && depth > 0) {
      removed += await sweepPartFiles(p, now, depth - 1)
    } else if (e.isFile() && PART_FILE_RE.test(e.name)) {
      const st = await fsp.lstat(p).catch(() => null)
      if (st?.isFile() && now - st.mtimeMs > PART_FILE_STALE_MS) {
        if (await fsp.unlink(p).then(() => true, () => false)) removed++
      }
    }
  }
  return removed
}
