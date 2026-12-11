/**
 * The kept log dir's upkeep (src/lib/kept-log-dir.ts says where it is and why).
 *
 *   keptLogFolder(kind)  the folder one kind of log is written to and read from. The first call
 *                        of a process moves in what the LOG dir still holds of that kind (a
 *                        release before this one wrote there) and leaves a link in its place, so
 *                        a reader or an older release that names the old path reaches the kept
 *                        folder. Writers and readers both ask it, so they always meet.
 *   pruneKeptFolder      bounds a folder: files older than KEPT_LOG_MAX_AGE_DAYS go, then the
 *                        oldest until the folder is under KEPT_LOG_MAX_BYTES. The newest file
 *                        is never removed (it is being written).
 *   startKeptLogsUpkeep  a minute after the start, then every 6 h: the move again (a move a
 *                        failure cut short, or an older release that wrote /tmp after a
 *                        rollback), then the prune of every kind.
 *
 * The move survives a crash at any point and runs again without duplicating a line: a file is
 * hard-linked into place (one file system) or copied to a part file and linked into place (the
 * /tmp tmpfs), and only then removed from the old folder. A day file the kept folder already has
 * is kept beside it under a name made from the old file's time and size, so a second run finds
 * it moved already.
 *
 * Everything here is async: a folder of a month of phone logs is never read on the event loop.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { KEPT_LOG_DIR, LOG_DIR, LOG_PREFIX, SERVER_LOG_DIR } from '../../constants.js'
import { KEPT_LOG_KINDS } from '../../lib/kept-log-dir.js'
import { log } from '../../logging/index.js'
import { todayFileName } from '../../logging/logger.js'

/** A phone problem is often looked at weeks later. The companion's phone wrote about 1.2 MB on 2026-12-10. */
export const KEPT_LOG_MAX_AGE_DAYS = 30
/** Per kind. A phone's day is capped at 64 MB by the upload route, so this holds 16 heavy days at least. */
export const KEPT_LOG_MAX_BYTES = 1024 * 1024 * 1024
const UPKEEP_EVERY_MS = 6 * 60 * 60 * 1000
const FIRST_UPKEEP_MS = 60 * 1000

export type KeptLogKind = (typeof KEPT_LOG_KINDS)[keyof typeof KEPT_LOG_KINDS]

const ready = new Map<string, Promise<string>>()

/** The kept folder of one kind, made (0700) and with the LOG dir's old files moved in, once per process. */
export function keptLogFolder(kind: KeptLogKind): Promise<string> {
  let p = ready.get(kind)
  if (!p) {
    p = prepareKeptFolder(path.join(LOG_DIR, kind), path.join(KEPT_LOG_DIR, kind))
    ready.set(kind, p)
  }
  return p
}

const myUid = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null)

/**
 * Make `to`, move the files of `from` into it and leave `from` a link to `to`. Answers the folder
 * to write in: `to`, or `from` when `to` cannot be made (a log is better kept in the scratch dir
 * than lost; the upkeep tries again). Never throws. A `from` another account owns is left alone
 * (a root server on a machine whose /tmp/open-walnut is a user's).
 */
export async function prepareKeptFolder(from: string, to: string): Promise<string> {
  if (path.resolve(from) === path.resolve(to)) {
    await fsp.mkdir(to, { recursive: true }).catch(() => {})
    return to
  }
  try {
    await fsp.mkdir(to, { recursive: true, mode: 0o700 })
  } catch (err) {
    log.web.warn('kept logs: cannot make the kept folder, writing to the scratch dir', { to, from, error: String(err) })
    await fsp.mkdir(from, { recursive: true, mode: 0o700 }).catch(() => {})
    return from
  }
  try {
    const st = await fsp.lstat(from).catch(() => null)
    const uid = myUid()
    if (st && uid !== null && st.uid !== uid) return to
    const moved = await moveFolderFiles(from, to)
    if (moved > 0) log.web.info('kept logs: moved the scratch dir\'s logs into the kept folder', { from, to, files: moved })
    await linkOldPlace(from, to)
  } catch (err) {
    log.web.warn('kept logs: could not move the scratch dir\'s logs, the upkeep tries again', { from, to, error: String(err) })
  }
  return to
}

/** Move every regular file of `from` (a real folder, not a link) into `to`; answers how many. */
async function moveFolderFiles(from: string, to: string): Promise<number> {
  const st = await fsp.lstat(from).catch(() => null)
  if (!st || !st.isDirectory()) return 0
  let moved = 0
  for (const entry of await fsp.readdir(from, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    await moveOne(path.join(from, entry.name), to, entry.name)
    moved++
  }
  return moved
}

/** `<base>.from-tmp-<mtime>-<size><ext>`: where a day file goes when the kept folder has that day already. */
export function besideName(name: string, mtimeMs: number, size: number): string {
  const ext = path.extname(name)
  return `${name.slice(0, name.length - ext.length)}.from-tmp-${Math.floor(mtimeMs)}-${size}${ext}`
}

async function moveOne(src: string, to: string, name: string): Promise<void> {
  const st = await fsp.stat(src)
  let target = path.join(to, name)
  for (const candidate of [target, path.join(to, besideName(name, st.mtimeMs, st.size))]) {
    target = candidate
    const there = await fsp.lstat(candidate).catch(() => null)
    if (!there) break
    // Moved by an earlier run that stopped before it removed the old file: the same file (a hard
    // link), or its copy (same size and time). Only the removal is left.
    if (sameFile(st, there)) { await fsp.unlink(src); return }
    if (candidate !== path.join(to, name)) { await fsp.unlink(src); return } // its beside copy is there
  }
  try {
    // One file system: the same file, appended to by anyone who still holds the old path.
    await fsp.link(src, target)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    // /tmp is a tmpfs: copy whole, then put it in place in one step.
    const part = path.join(to, `.${name}.part-${process.pid}`)
    await fsp.copyFile(src, part)
    await appendGrowth(src, part)
    await fsp.utimes(part, st.atime, st.mtime)
    try {
      await fsp.link(part, target)
    } finally {
      await fsp.unlink(part).catch(() => {})
    }
  }
  await fsp.unlink(src)
}

/** Lines appended to `src` while it was copied (an older release still writing it) go to `dst` too. */
async function appendGrowth(src: string, dst: string): Promise<void> {
  const copied = (await fsp.stat(dst)).size
  const now = (await fsp.stat(src)).size
  if (now <= copied) return
  const from = await fsp.open(src, 'r')
  try {
    const out = await fsp.open(dst, 'a')
    try {
      const buf = Buffer.alloc(1024 * 1024)
      let at = copied
      for (;;) {
        const { bytesRead } = await from.read(buf, 0, buf.length, at)
        if (bytesRead === 0) break
        await out.write(buf, 0, bytesRead)
        at += bytesRead
      }
    } finally { await out.close() }
  } finally { await from.close() }
}

function sameFile(a: import('node:fs').Stats, b: import('node:fs').Stats): boolean {
  if (a.ino === b.ino && a.dev === b.dev) return true
  return b.isFile() && a.size === b.size && Math.floor(a.mtimeMs) === Math.floor(b.mtimeMs)
}

/** Replace the emptied `from` with a link to `to`, or our link to another place with one to `to`. */
async function linkOldPlace(from: string, to: string): Promise<void> {
  const st = await fsp.lstat(from).catch(() => null)
  if (st?.isSymbolicLink()) {
    if (path.resolve(path.dirname(from), await fsp.readlink(from)) === path.resolve(to)) return
    await fsp.unlink(from)
  } else if (st?.isDirectory()) {
    try { await fsp.rmdir(from) } catch { return } // something other than files is left in it
  } else if (st) {
    return
  }
  // Only inside a LOG dir that exists: never make the scratch dir for a link.
  if (!(await fsp.stat(path.dirname(from)).catch(() => null))?.isDirectory()) return
  await fsp.symlink(to, from, 'dir').catch(() => {})
}

export interface PruneResult { removed: string[]; keptBytes: number }

/** Bound one kept folder by age, then by size (oldest first), never touching its newest file. */
export async function pruneKeptFolder(
  dir: string,
  opts: { now?: number; maxAgeDays?: number; maxBytes?: number } = {},
): Promise<PruneResult> {
  const now = opts.now ?? Date.now()
  const maxAgeMs = (opts.maxAgeDays ?? KEPT_LOG_MAX_AGE_DAYS) * 24 * 60 * 60 * 1000
  const maxBytes = opts.maxBytes ?? KEPT_LOG_MAX_BYTES
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])
  const files: Array<{ file: string; mtime: number; size: number }> = []
  for (const e of entries) {
    if (!e.isFile()) continue
    const file = path.join(dir, e.name)
    const st = await fsp.stat(file).catch(() => null)
    if (st) files.push({ file, mtime: st.mtimeMs, size: st.size })
  }
  files.sort((a, b) => a.mtime - b.mtime)
  const newest = files.at(-1)
  const removed: string[] = []
  let total = files.reduce((n, f) => n + f.size, 0)
  for (const f of files) {
    if (f === newest) break
    if (now - f.mtime <= maxAgeMs && total <= maxBytes) continue
    try {
      await fsp.unlink(f.file)
      removed.push(f.file)
      total -= f.size
    } catch { /* gone already, or not ours: the next round sees it */ }
  }
  return { removed, keptBytes: total }
}

/**
 * The server's dated logs: each day file a release before this one wrote in LOG_DIR moves into the
 * kept folder (today's stays: that release's logger, or this one's, may still append to it), and
 * every kept day file gets its link in LOG_DIR again (a reboot took them), so readers that glob
 * LOG_DIR/open-walnut-*.log see every kept day. Answers how many files moved.
 */
let serverMove: Promise<number> = Promise.resolve(0)

/** keepServerLogs for the server: never two at once (the boot's move may still run at the first upkeep). */
function keepServerLogsInTurn(): Promise<number> {
  serverMove = serverMove.catch(() => 0).then(() => keepServerLogs())
  return serverMove
}

export async function keepServerLogs(
  logDir: string = LOG_DIR, keptDir: string = SERVER_LOG_DIR, prefix: string = LOG_PREFIX, today: string = todayFileName(),
): Promise<number> {
  if (path.resolve(logDir) === path.resolve(keptDir)) return 0
  const dated = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\d{4}-\\d{2}-\\d{2}(\\.from-tmp-\\d+-\\d+)?\\.log$`)
  const scratch = await fsp.lstat(logDir).catch(() => null)
  const uid = myUid()
  if (!scratch?.isDirectory() || (uid !== null && scratch.uid !== uid)) return 0
  await fsp.mkdir(keptDir, { recursive: true, mode: 0o700 })
  let moved = 0
  for (const e of await fsp.readdir(logDir, { withFileTypes: true })) {
    if (!e.isFile() || !dated.test(e.name) || e.name === today) continue
    try {
      await moveOne(path.join(logDir, e.name), keptDir, e.name)
      moved++
    } catch (err) {
      // One file that cannot move (not ours to read) never keeps the others or their links back.
      log.web.warn('kept logs: a server day log did not move', { file: path.join(logDir, e.name), error: String(err) })
    }
  }
  for (const name of await fsp.readdir(keptDir)) {
    if (!dated.test(name)) continue
    const link = path.join(logDir, name)
    if (await fsp.lstat(link).catch(() => null)) continue
    const target = path.join(keptDir, name)
    try {
      await fsp.symlink(target, link)
      // The link carries its file's time: a reader sorting LOG_DIR by time without following links
      // (GNU ls -t) still sees the days in order.
      const st = await fsp.stat(target)
      await fsp.lutimes(link, st.atime, st.mtime)
    } catch { /* made by another process, or the file just went */ }
  }
  if (moved > 0) log.web.info('kept logs: moved the server\'s older day logs into the kept folder', { from: logDir, to: keptDir, files: moved })
  return moved
}

let upkeepTimer: ReturnType<typeof setTimeout> | null = null

/** One round: the move again for every kind (a fresh look, never the boot's answer), then the prune. */
export async function keptLogsUpkeepOnce(): Promise<void> {
  for (const kind of Object.values(KEPT_LOG_KINDS)) {
    // Never two moves of one folder at once: the boot's may still run.
    await ready.get(kind)
    ready.delete(kind)
    const dir = await keptLogFolder(kind)
    const { removed, keptBytes } = await pruneKeptFolder(dir)
    if (removed.length > 0) log.web.info('kept logs: pruned', { dir, removed: removed.length, keptBytes })
  }
  // The logger bounds the server's logs by age itself (logger.ts pruneOldLogs, 3 days: at every
  // server start, every day on a replica, and at every `walnut` CLI run, which is how a Mac prunes).
  await keepServerLogsInTurn()
}

/** The move now, then the upkeep round a minute after the start and every 6 h. Idempotent. */
export function startKeptLogsUpkeep(): void {
  if (upkeepTimer) return
  const run = (delay: number) => {
    upkeepTimer = setTimeout(() => {
      void keptLogsUpkeepOnce()
        .catch((err) => log.web.warn('kept logs: upkeep failed', { error: String(err) }))
        .finally(() => run(UPKEEP_EVERY_MS))
    }, delay)
    upkeepTimer.unref?.()
  }
  run(FIRST_UPKEEP_MS)
  // The move itself runs now, before the phone's next upload lands.
  for (const kind of Object.values(KEPT_LOG_KINDS)) void keptLogFolder(kind)
  void keepServerLogsInTurn().catch((err) => log.web.warn('kept logs: server logs not moved, the upkeep tries again', { error: String(err) }))
}
