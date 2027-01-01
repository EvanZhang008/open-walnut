/**
 * A task directory's marker (src/lib/task-dir.ts TASK_DIR_MARKER): who made it, when it was made and
 * last used, and when each sweep last looked. Made and read here; the sweeps (task-dir-core.ts)
 * stamp it. Bundled into the binary daemon and the task-dir-core.cjs sidecar.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { TASK_DIR_MARKER, isTaskDirId, taskDirPath } from '../lib/task-dir.js'

/** `home` is the data home of the Walnut that first made it: a host two Walnuts share keeps each one's dirs apart. */
/** `removeCheckedAt` / `buildsCheckedAt`: when a sweep last looked and kept it, so the leader asks the least recently looked at first. `parkedAt`: a finished task's clones that stayed were parked too (task-dir-park.ts); `filesPackedAt` / `filesPackedTo`: when its idle files were last packed, and the time up to which files had been idle then (task-dir-pack.ts). */
export interface Marker { taskId: string; home?: string; createdAt?: string; lastUsedAt?: string; prunedAt?: string; buildsPrunedAt?: string; reposPrunedAt?: string; parkedAt?: string; filesPackedAt?: string; filesPackedTo?: string; removeCheckedAt?: string; buildsCheckedAt?: string }

/**
 * Each directory's marker changes one at a time: a session start's ensureTaskDir and a sweep's
 * stamp read the marker, then write it whole, and neither may land between the other's read and
 * write (a stamp written over a start would put its lastUsedAt back). Both used to be sync, one
 * turn of the loop each; they are off the loop now (2026-12-14: a host_exec start held the
 * server's loop in writeFileSync under writeMarker), so they queue here per directory instead.
 */
// One table per process, not per module: a built server loads the in-process daemon as its own
// bundle, which has its own copy of this module, and both write the same markers.
const markerTurns = ((globalThis as Record<symbol, unknown>)[Symbol.for('walnut.markerTurns')] ??= new Map<string, Promise<unknown>>()) as Map<string, Promise<unknown>>
function markerTurn<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = markerTurns.get(dir) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  const settled = next.then(() => {}, () => {})
  markerTurns.set(dir, settled)
  void settled.then(() => { if (markerTurns.get(dir) === settled) markerTurns.delete(dir) })
  return next
}

/**
 * The marker written whole: a temp file renamed over it, so a reader (readMarkerAsync) never sees
 * it empty between the open's truncate and the write. The temp name is this write's own, so two
 * writers (two processes, or two copies of this module in one) never write one temp file.
 */
async function writeMarker(dir: string, marker: Marker): Promise<void> {
  const file = path.join(dir, TASK_DIR_MARKER)
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await fsp.writeFile(tmp, JSON.stringify(marker) + '\n', { mode: 0o600 })
    await fsp.rename(tmp, file)
  } catch (err) {
    await fsp.unlink(tmp).catch(() => { /* never made */ })
    throw err
  }
}

/** A sweep's stamp on the marker (prunedAt, buildsPrunedAt): read and written in one marker turn. */
function stampMarker(dir: string, stamp: Partial<Marker>): Promise<void> {
  return markerTurn(dir, async () => {
    const m = await readMarkerAsync(dir)
    if (m && Object.keys(stamp).length > 0) await writeMarker(dir, { ...m, ...stamp })
  })
}

/**
 * Stamp each directory's marker without making it look used: the marker's rename changes the
 * directory's time, which the leader reads as its last use (pickRemovable), so the time goes back
 * after it. `before`: the time read before the sweep changed something in it (a removed repo or
 * build folder is no use either); without it, the time is read right before the stamp, so a use
 * during the sweep's own checks is never put back. One directory a turn: a removal stamps up to 500.
 * A stamp that fails is left for the next round.
 */
export async function stampLooked(looked: Array<{ dir: string; before?: fs.Stats | null }>, stamp: Partial<Marker>): Promise<void> {
  for (const l of looked) {
    const b = l.before !== undefined ? l.before : await fsp.stat(l.dir).catch(() => null)
    try { await stampMarker(l.dir, stamp) } catch { continue }
    if (b) await fsp.utimes(l.dir, b.atime, b.mtime).catch(() => { /* left new: the next round waits */ })
    await new Promise((r) => setImmediate(r))
  }
}

/**
 * The marker without holding the event loop: every reader on a sweep or a list (one per task
 * directory, 363 on the Mac on 2026-12-01) uses this one. With the daemon running on the
 * server's own thread (in_process_daemon), a sync read per directory under memory pressure
 * held the loop 0.5 to 1.6 s at a time (`event-loop stall flight record`, readFileSync under
 * listTaskDirs). Guard: tests/core/sync-fs-in-async-loop-ratchet.test.ts (this file makes no sync fs call).
 */
export async function readMarkerAsync(dir: string): Promise<Marker | null> {
  try {
    const m = JSON.parse(await fsp.readFile(path.join(dir, TASK_DIR_MARKER), 'utf8')) as Marker
    return m && typeof m.taskId === 'string' ? m : null
  } catch { return null }
}

/**
 * Make (or reuse) the task's directory and stamp its marker, off the event loop: it runs once per
 * session spawn and per host_exec run (two mkdirs and one small write, which held the server's
 * loop 263 ms under a host_exec start on 2026-12-14). Null for an id that cannot be a path or when
 * the disk refuses (the session then starts without one, exactly like on an older daemon).
 */
export async function ensureTaskDir(root: string, taskId: unknown, home?: unknown, now: Date = new Date()): Promise<string | null> {
  if (!isTaskDirId(taskId)) return null
  const dir = taskDirPath(root, taskId)!
  try {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    await markerTurn(dir, async () => {
      const prev = await readMarkerAsync(dir)
      // First writer wins: a later spawner (an ephemeral server reaching a shared
      // host) never takes over who the directory belongs to.
      const owner = prev?.home ?? (typeof home === 'string' && home && home.length <= 1024 ? home : undefined)
      const marker: Marker = { taskId, ...(owner ? { home: owner } : {}), createdAt: prev?.createdAt ?? now.toISOString(), lastUsedAt: now.toISOString() }
      await writeMarker(dir, marker)
    })
    return dir
  } catch {
    return null
  }
}

export interface TaskDirEntry { taskId: string; path: string; home?: string; createdAt?: string; lastUsedAt?: string; prunedAt?: string; buildsPrunedAt?: string; reposPrunedAt?: string; parkedAt?: string; filesPackedAt?: string; filesPackedTo?: string; removeCheckedAt?: string; buildsCheckedAt?: string; mtimeMs: number }

export async function listTaskDirs(root: string): Promise<TaskDirEntry[]> {
  let names: string[]
  try { names = await fsp.readdir(root) } catch { return [] }
  const out: TaskDirEntry[] = []
  for (const name of names) {
    if (!isTaskDirId(name)) continue
    const dir = path.join(root, name)
    const marker = await readMarkerAsync(dir)
    if (!marker || marker.taskId !== name) continue
    let mtimeMs = 0
    try { mtimeMs = (await fsp.stat(dir)).mtimeMs } catch { continue }
    out.push({ taskId: name, path: dir, home: marker.home, createdAt: marker.createdAt, lastUsedAt: marker.lastUsedAt, prunedAt: marker.prunedAt, buildsPrunedAt: marker.buildsPrunedAt, reposPrunedAt: marker.reposPrunedAt, parkedAt: marker.parkedAt, filesPackedAt: marker.filesPackedAt, filesPackedTo: marker.filesPackedTo, removeCheckedAt: marker.removeCheckedAt, buildsCheckedAt: marker.buildsCheckedAt, mtimeMs })
  }
  return out
}
