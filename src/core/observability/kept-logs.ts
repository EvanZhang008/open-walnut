/**
 * The kept log dir's upkeep (src/lib/kept-log-dir.ts says where it is and why).
 *
 *   keptLogFolder(kind)  the folder one kind of log is written to and read from. The first call
 *                        of a process moves in what the LOG dir still holds of that kind (a
 *                        release before this one wrote there) and leaves a link in its place, so
 *                        a reader or an older release that names the old path reaches the kept
 *                        folder. Writers and readers both ask it, so they always meet.
 *   keptLogFile(name)    the same for one of the single files (KEPT_LOG_FILES).
 *   pruneKeptFolder      bounds a folder: files older than KEPT_LOG_MAX_AGE_DAYS go, then the
 *                        oldest until the folder is under KEPT_LOG_MAX_BYTES. The newest file
 *                        is never removed (it is being written). A folder in it (an incident's
 *                        evidence bundle) counts as one entry of its whole size.
 *   startKeptLogsUpkeep  moves the exit trace and excludes the kept dir from Time Machine on a
 *                        Mac; a minute after the start, then every 6 h: the moves again (a move
 *                        a failure cut short, or an older release that wrote /tmp after a
 *                        rollback), the prune of every kind and the trim of the exit trace.
 *
 * The move (kept-move.ts) survives a crash at any point and runs again without duplicating a line.
 * The exit trace is the one exception: an old trace beside a kept one is added to its end (lines
 * of exits, read in order), so a crash between the add and the removal repeats those lines once,
 * and a line an exit writes to the old file in the instant between the add and the removal is lost
 * (an exit is rare; the old file is only there after a reboot or a rollback).
 *
 * Everything here is async: a folder of a month of phone logs is never read on the event loop.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { KEPT_LOG_DIR, LOG_DIR, LOG_PREFIX, SERVER_LOG_DIR } from '../../constants.js'
import { KEPT_LOG_FILES, KEPT_LOG_KINDS } from '../../lib/kept-log-dir.js'
import { execFile } from '../../lib/spawn-off-thread.js'
import { log } from '../../logging/index.js'
import { todayFileName } from '../../logging/logger.js'
import { moveOne, myUid, prepareKeptFile, prepareKeptFolder, samePlace } from './kept-move.js'

// The move itself lives in kept-move.ts; its callers and tests name it here.
export { besideName, prepareKeptFile, prepareKeptFolder } from './kept-move.js'

/** A phone problem is often looked at weeks later. The companion's phone wrote about 1.2 MB on 2026-12-10. */
export const KEPT_LOG_MAX_AGE_DAYS = 30
/** Per kind. A phone's day is capped at 64 MB by the upload route, so this holds 16 heavy days at least. */
export const KEPT_LOG_MAX_BYTES = 1024 * 1024 * 1024
/** The exit trace grows a line per exit (about 275 KB in a month on a Mac); past this, its oldest half goes. */
export const EXIT_TRACE_MAX_BYTES = 8 * 1024 * 1024
const UPKEEP_EVERY_MS = 6 * 60 * 60 * 1000
/** A part file this old belongs to no move still running (a copy takes seconds). */
const PART_FILE_STALE_MS = 24 * 60 * 60 * 1000
const FIRST_UPKEEP_MS = 60 * 1000

export type KeptLogKind = (typeof KEPT_LOG_KINDS)[keyof typeof KEPT_LOG_KINDS]
export type KeptLogFileName = (typeof KEPT_LOG_FILES)[keyof typeof KEPT_LOG_FILES]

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

const readyFiles = new Map<string, Promise<string>>()

/** One kept single file (incidents.json), with the LOG dir's old one moved in, once per process. */
export function keptLogFile(name: Exclude<KeptLogFileName, typeof KEPT_LOG_FILES.exitTrace>): Promise<string> {
  let p = readyFiles.get(name)
  if (!p) {
    p = prepareKeptFile(path.join(LOG_DIR, name), path.join(KEPT_LOG_DIR, name), 'newer')
    readyFiles.set(name, p)
  }
  return p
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
  const files: Array<{ file: string; mtime: number; size: number; folder: boolean }> = []
  for (const e of entries) {
    if (!e.isFile() && !e.isDirectory()) continue
    const file = path.join(dir, e.name)
    const st = await fsp.stat(file).catch(() => null)
    if (!st) continue
    // A dot file is a move's part file: being written for a moment, or left by a move that was killed.
    if (e.name.startsWith('.')) {
      if (now - st.mtimeMs > PART_FILE_STALE_MS) await fsp.unlink(file).catch(() => {})
      continue
    }
    const folder = e.isDirectory()
    files.push({ file, mtime: st.mtimeMs, size: folder ? await treeBytes(file) : st.size, folder })
  }
  files.sort((a, b) => a.mtime - b.mtime)
  const newest = files.at(-1)
  const removed: string[] = []
  let total = files.reduce((n, f) => n + f.size, 0)
  for (const f of files) {
    if (f === newest) break
    if (now - f.mtime <= maxAgeMs && total <= maxBytes) continue
    try {
      await (f.folder ? fsp.rm(f.file, { recursive: true, force: true }) : fsp.unlink(f.file))
      removed.push(f.file)
      total -= f.size
    } catch { /* gone already, or not ours: the next round sees it */ }
  }
  return { removed, keptBytes: total }
}

/** The bytes of every file under `dir`. */
async function treeBytes(dir: string): Promise<number> {
  let n = 0
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) n += await treeBytes(p)
    else if (e.isFile()) n += (await fsp.stat(p).catch(() => null))?.size ?? 0
  }
  return n
}

/**
 * Bound a line log that only grows (the exit trace): past `maxBytes`, keep its newest half, cut at
 * a line. Answers whether it was trimmed. The few lines an exit appends between the read and the
 * rename are the cost; an exit is rare and the trace is trimmed once in months.
 */
export async function trimLineLog(file: string, maxBytes: number = EXIT_TRACE_MAX_BYTES): Promise<boolean> {
  const st = await fsp.lstat(file).catch(() => null)
  if (!st?.isFile() || st.size <= maxBytes) return false
  const keep = Math.floor(maxBytes / 2)
  const fh = await fsp.open(file, 'r')
  let tail: Buffer
  try {
    tail = Buffer.alloc(keep)
    const { bytesRead } = await fh.read(tail, 0, keep, st.size - keep)
    tail = tail.subarray(0, bytesRead)
  } finally { await fh.close() }
  const nl = tail.indexOf(0x0a)
  const part = `${file}.trim-${process.pid}`
  try {
    await fsp.writeFile(part, nl >= 0 ? tail.subarray(nl + 1) : tail, { mode: st.mode & 0o777 })
    await fsp.rename(part, file)
  } finally {
    await fsp.unlink(part).catch(() => {}) // only there when the rename did not happen
  }
  return true
}

const execFileP = promisify(execFile)

/**
 * Keep a folder out of Time Machine (macOS; anywhere else a no-op answering false). The exclusion
 * is the sticky kind, an attribute on the folder itself, so it holds wherever a backup disk is
 * added later, and asking again is harmless.
 */
export async function excludeFromTimeMachine(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  run: (cmd: string, args: string[], opts: { timeout: number }) => Promise<unknown> = execFileP,
): Promise<boolean> {
  if (platform !== 'darwin') return false
  try {
    await run('tmutil', ['addexclusion', dir], { timeout: 15_000 })
    return true
  } catch (err) {
    log.web.warn('kept logs: could not exclude a kept folder from Time Machine', { dir, error: String(err) })
    return false
  }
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
  if (await samePlace(logDir, keptDir)) return 0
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

/** Where this server's exit trace was written before (`from`) and is written now (`to`). */
export interface ExitTracePlaces { from: string; to: string }
let exitTrace: ExitTracePlaces | null = null
let exitTraceMove: Promise<string> = Promise.resolve('')

/** The exit trace's move, never two at once (the boot's may still run at the first upkeep). */
function keepExitTraceInTurn(): Promise<string> {
  const places = exitTrace
  if (!places) return exitTraceMove
  exitTraceMove = exitTraceMove.catch(() => '').then(() => prepareKeptFile(places.from, places.to, 'append'))
  return exitTraceMove
}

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
  // The exit trace's places are the server's own (keepExitTraceInTurn below).
  for (const name of [KEPT_LOG_FILES.incidentIndex]) {
    await readyFiles.get(name)
    readyFiles.delete(name)
    await keptLogFile(name)
  }
  if (exitTrace) {
    await keepExitTraceInTurn()
    if (await trimLineLog(exitTrace.to).catch(() => false)) log.web.info('kept logs: trimmed the exit trace to its newest half', { file: exitTrace.to })
  }
  // The logger bounds the server's logs by age itself (logger.ts pruneOldLogs, 3 days: at every
  // server start, every day on a replica, and at every `walnut` CLI run, which is how a Mac prunes).
  await keepServerLogsInTurn()
}

/**
 * The move now, then the upkeep round a minute after the start and every 6 h. Idempotent.
 * `exitTrace`: the server's exit trace, moved and linked when its two places differ. Answers that
 * move, for a reader of the trace at the start (the health monitor); it never rejects.
 */
export function startKeptLogsUpkeep(opts: { exitTrace?: ExitTracePlaces } = {}): Promise<unknown> {
  if (upkeepTimer) return exitTraceMove
  if (opts.exitTrace && path.resolve(opts.exitTrace.from) !== path.resolve(opts.exitTrace.to)) exitTrace = opts.exitTrace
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
  void keptLogFile(KEPT_LOG_FILES.incidentIndex)
  const traceMoved = keepExitTraceInTurn().catch(() => '')
  void keepServerLogsInTurn().catch((err) => log.web.warn('kept logs: server logs not moved, the upkeep tries again', { error: String(err) }))
  if (path.resolve(KEPT_LOG_DIR) !== path.resolve(LOG_DIR)) {
    void fsp.mkdir(KEPT_LOG_DIR, { recursive: true, mode: 0o700 }).then(() => excludeFromTimeMachine(KEPT_LOG_DIR)).catch(() => {})
  }
  return traceMoved
}
