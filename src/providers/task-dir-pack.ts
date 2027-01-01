/**
 * A task's own idle files, packed by the file system: logs, test output, traces, database copies.
 *
 * 2027-01-01: two thirds of what the task directories of a Mac held was plain files outside any
 * checkout, 15.7 GB, and no rule touched them while their task was open. They may be its evidence,
 * and nothing here can tell which are, so none is deleted and none changes: macOS can keep a file's
 * bytes compressed and hand every reader the same content under the same name, size and times
 * (`ditto --hfsCompression`, part of every macOS). Writing to such a file later unpacks it by itself.
 *
 * Only on macOS: another system's file systems do this for a whole disk or not at all, and answer
 * `unsupported`. Only a file outside every repository, untouched since `idleBefore`, that no process
 * has open. Each copy is compared with its original byte for byte before it takes the name.
 *
 * Bundled into the binary daemon and the task-dir-core.cjs sidecar (both version hash lists).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { deflate } from 'node:zlib'
import { execFileAwake } from '../lib/awake-deadline.js'
import { TASK_DIR_MARKER, isTaskDirId, taskDirPath } from '../lib/task-dir.js'
import type { ChildProcessUse } from './daemon-child-spawn.js'
import { readMarkerAsync, stampLooked } from './task-dir-markers.js'
import { LSTAT_BATCH, real, realAll } from './task-dir-paths.js'
import type { SweepStop, SweepStopWhy } from './task-dir-sweep-gate.js'

/** A smaller file saves a block or two and costs two program starts. */
export const PACK_MIN_BYTES = 64 * 1024
const PACK_MAX_BYTES = 2 * 1024 ** 3
/** A packed file must take at most this share of its blocks, or it stays as it was. */
const WORTH = 0.85
const SAMPLE_BYTES = 128 * 1024
/** Files and bytes packed before the open files are read again and the copies take their names. */
const BATCH_FILES = 200
const BATCH_BYTES = 512 * 1024 * 1024
/** Files packed at once: a background job on a machine somebody works at. */
const AT_ONCE = 2
const STEP_MS = 120_000
const TEMP = /^\.walnut-pack-[0-9a-f]{12}\.tmp$/
/** Packed already by their own format. */
const DENSE = /\.(png|jpe?g|gif|webp|heic|avif|mp4|m4v|mov|webm|mkv|mp3|m4a|aac|ogg|opus|flac|zip|gz|tgz|bz2|xz|zst|br|7z|dmg|ipa|apk|jar|woff2?|docx|xlsx|pptx)$/i

export interface PackFilesResult {
  packed: Array<{ taskId: string; files: number; fromBytes: number; toBytes: number }>
  missing: string[]
  /** Not macOS: nothing was looked at. */
  unsupported?: boolean
  /** Copies that failed or did not compare equal; each original stays as it was. */
  failed?: number
  unfinished?: string[]
  stopped?: SweepStopWhy
}

export interface PackOptions {
  /** A file written or changed in any way at or after this time (ms) stays. */
  idleBefore: number
  /** Every path a process has open; null = could not tell, so nothing is replaced. */
  openPaths: () => Promise<string[] | null>
  stop?: SweepStop
  use?: ChildProcessUse<'execFile'>
  platform?: NodeJS.Platform
  /** Writes the packed copy of `from` at `to` (tests on another system); default ditto. */
  packTo?: (from: string, to: string) => Promise<void>
  now?: Date
}

interface Candidate { file: string; st: fs.BigIntStats }

const blocks = (st: fs.BigIntStats): number => Number(st.blocks) * 512
const lstat = (p: string): Promise<fs.BigIntStats | null> => fsp.lstat(p, { bigint: true }).catch(() => null)
const pack = promisify<Buffer, { level: number }, Buffer>(deflate)

/** The files of `dir` outside every repository that may be packed. A temp file an ended run left is removed. */
async function candidates(dir: string, since: number, idleBefore: number, stop?: SweepStop): Promise<Candidate[] | null> {
  const out: Candidate[] = []
  const todo = [dir]
  for (let n = 0; todo.length > 0; n++) {
    if (n % 200 === 0 && stop?.()) return null
    const d = todo.pop()!
    let entries: fs.Dirent[]
    try { entries = await fsp.readdir(d, { withFileTypes: true }) } catch { continue }
    const has = (name: string) => entries.some((e) => e.name === name)
    // A repository's files are git's to judge (task-dir-park.ts), a bare one's are packed by git.
    if (has('.git') || (has('HEAD') && has('objects') && has('refs'))) continue
    const files: string[] = []
    for (const e of entries) {
      if (e.isDirectory()) { if (e.name !== 'node_modules') todo.push(path.join(d, e.name)); continue }
      // A database whose journal is beside it is a set that changes together.
      if (e.isFile() && e.name !== TASK_DIR_MARKER && !DENSE.test(e.name) && !/-(wal|shm|journal)$/.test(e.name) && !has(`${e.name}-wal`) && !has(`${e.name}-journal`)) files.push(path.join(d, e.name))
    }
    for (let i = 0; i < files.length; i += LSTAT_BATCH) {
      const part = files.slice(i, i + LSTAT_BATCH)
      const sts = await Promise.all(part.map(lstat))
      for (const [k, st] of sts.entries()) {
        if (!st) continue
        const touched = Math.max(Number(st.mtimeMs), Number(st.ctimeMs))
        if (TEMP.test(path.basename(part[k]!))) { if (touched < idleBefore) await fsp.unlink(part[k]!).catch(() => { /* next time */ }); continue }
        const size = Number(st.size)
        // Fewer blocks than bytes: packed before, or with holes.
        if (st.nlink !== 1n || size < PACK_MIN_BYTES || size > PACK_MAX_BYTES || blocks(st) < size * 0.95) continue
        if (touched < idleBefore && touched >= since) out.push({ file: part[k]!, st })
      }
    }
  }
  return out
}

/** Whether two samples of the file (its start and its middle) pack well: an unknown format may be dense already. */
async function packsWell(c: Candidate): Promise<boolean> {
  const fh = await fsp.open(c.file, 'r')
  try {
    let raw = 0
    let packed = 0
    for (const at of [0, Math.floor(Number(c.st.size) / 2)]) {
      const { bytesRead, buffer } = await fh.read(Buffer.alloc(SAMPLE_BYTES), 0, SAMPLE_BYTES, at)
      raw += bytesRead
      packed += (await pack(buffer.subarray(0, bytesRead), { level: 1 })).length
    }
    return packed < raw * 0.75
  } finally { await fh.close() }
}

interface Ready extends Candidate { temp: string; to: number }

/** The packed copy beside the file, compared with it; null when it is no gain. Throws when it is not the same. */
async function packedCopy(c: Candidate, run: (file: string, args: string[]) => Promise<string>, packTo: (from: string, to: string) => Promise<void>): Promise<Ready | null> {
  if (!(await packsWell(c))) return null
  const temp = path.join(path.dirname(c.file), `.walnut-pack-${randomBytes(6).toString('hex')}.tmp`)
  try {
    await packTo(c.file, temp)
    await run('/usr/bin/cmp', ['-s', c.file, temp])
    const st = await lstat(temp)
    if (!st || st.size !== c.st.size || st.mode !== c.st.mode || st.uid !== c.st.uid || st.gid !== c.st.gid || st.mtimeMs !== c.st.mtimeMs) throw new Error('the copy differs')
    if (blocks(st) <= blocks(c.st) * WORTH) return { ...c, temp, to: blocks(st) }
  } catch (err) { await fsp.unlink(temp).catch(() => { /* never made */ }); throw err }
  await fsp.unlink(temp)
  return null
}

/** Each copy takes its file's name, when nobody has the file open and it is still the one that was read. */
async function takeNames(ready: Ready[], openPaths: PackOptions['openPaths']): Promise<Ready[]> {
  const listed = await openPaths().catch(() => null)
  const open = listed && new Set(await realAll(listed))
  const done: Ready[] = []
  for (const r of ready) {
    const now = open && !open.has(await real(r.file)) ? await lstat(r.file) : null
    if (now && now.ino === r.st.ino && now.size === r.st.size && now.mtimeNs === r.st.mtimeNs && now.ctimeNs === r.st.ctimeNs) {
      const dir = path.dirname(r.file)
      const was = await fsp.stat(dir).catch(() => null)
      try { await fsp.rename(r.temp, r.file); done.push(r) } catch { await fsp.unlink(r.temp).catch(() => { /* next walk */ }) }
      // Packing is no use of the directory: the other rules read its time.
      if (was) await fsp.utimes(dir, was.atime, was.mtime).catch(() => { /* reads as used */ })
    } else await fsp.unlink(r.temp).catch(() => { /* next walk */ })
  }
  return done
}

/** Pack the idle files of the named task directories, whatever the task's phase. */
export async function packTaskFiles(root: string, items: unknown[], opts: PackOptions): Promise<PackFilesResult> {
  const res: PackFilesResult = { packed: [], missing: [] }
  if ((opts.platform ?? process.platform) !== 'darwin') return { ...res, unsupported: true }
  const realRoot = path.resolve(root)
  if (realRoot.split(path.sep).filter(Boolean).length < 2) return res
  const run = (file: string, args: string[]) => execFileAwake(opts.use?.execFile ?? execFile, file, args, opts.use?.env ? { env: opts.use.env } : {}, { ms: STEP_MS })
  const packTo = opts.packTo ?? (async (from: string, to: string) => { await run('/usr/bin/ditto', ['--hfsCompression', from, to]) })
  const ids = items.slice(0, 1_000).map((i) => (i && typeof i === 'object' ? (i as { taskId?: unknown }).taskId : i)).filter(isTaskDirId)
  for (const [n, id] of ids.entries()) {
    const stopHere = (why: SweepStopWhy) => { res.stopped = why; res.unfinished = ids.slice(n) }
    const why = opts.stop?.()
    if (why) { stopHere(why); break }
    const dir = taskDirPath(realRoot, id)!
    const marker = await readMarkerAsync(dir)
    if (!marker || marker.taskId !== id) { res.missing.push(id); continue }
    const before = await fsp.stat(dir).catch(() => null)
    const since = Date.parse(marker.filesPackedTo ?? '')
    const files = await candidates(dir, Number.isFinite(since) ? since : 0, opts.idleBefore, opts.stop)
    const did = { taskId: id, files: 0, fromBytes: 0, toBytes: 0 }
    /** Files that may be packed later (open now, or a copy failed): this pass is not the last word on them. */
    let left = 0
    let at = 0
    while (files && at < files.length && !opts.stop?.()) {
      const batch: Candidate[] = []
      for (let bytes = 0; at < files.length && batch.length < BATCH_FILES && bytes < BATCH_BYTES; at++) { batch.push(files[at]!); bytes += Number(files[at]!.st.size) }
      const queue = [...batch]
      const ready: Ready[] = []
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let c = queue.shift(); c; c = queue.shift()) {
          // Stopped: what is not packed yet waits for the next round.
          if (opts.stop?.()) return
          try { const r = await packedCopy(c, run, packTo); if (r) ready.push(r) } catch { left++; res.failed = (res.failed ?? 0) + 1 }
        }
      }))
      const took = ready.length > 0 ? await takeNames(ready, opts.openPaths) : []
      left += ready.length - took.length
      for (const r of took) { did.files++; did.fromBytes += blocks(r.st); did.toBytes += r.to }
    }
    if (did.files > 0) res.packed.push(did)
    const stopped = opts.stop?.()
    if (!files || stopped) {
      if (before) await fsp.utimes(dir, before.atime, before.mtime).catch(() => { /* reads as used */ })
      stopHere(stopped ?? 'deadline')
      break
    }
    await stampLooked([{ dir, before }], { filesPackedAt: (opts.now ?? new Date()).toISOString(), ...(left === 0 ? { filesPackedTo: new Date(opts.idleBefore).toISOString() } : {}) })
  }
  return res
}
