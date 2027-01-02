/**
 * A task's own idle files, packed by the file system: logs, test output, traces, database copies.
 *
 * 2027-01-01: two thirds of what the task directories of a Mac held was plain files outside any
 * checkout, 15.7 GB, and no rule touched them while their task was open. They may be its evidence,
 * and nothing here can tell which are, so none is deleted and none changes: macOS can keep a file's
 * bytes compressed and hand every reader the same content under the same name, size and times
 * (`ditto --hfsCompression`, part of every macOS). Opening such a file to write unpacks it by itself.
 *
 * Only on macOS: another system's file systems do this for a whole disk or not at all, and answer
 * `unsupported`. Only a file outside every repository, untouched since `idleBefore`, that no process
 * has open. Each copy is compared with its original byte for byte and synced before it takes the name.
 *
 * A program may open a file in the moment between the look at the open files and the rename, and then
 * writes into the file that lost its name. So the original stays beside the copy (ASIDE) until a
 * second look finds it open nowhere and unwritten; else it takes its name back. One that an ended run
 * left is settled the same way by the next walk.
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
import { lsofProgram } from '../utils/lsof-program.js'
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
/** Files and bytes packed before the copies take their names: reading what is open takes seconds, so it is asked once for many. */
const BATCH_FILES = 200
const BATCH_BYTES = 256 * 1024 * 1024
/** Left of a sweep's budget, no new copy begins: those made still get their names. */
const WIND_DOWN_MS = 60_000
/** Free space the copies never take. */
const FREE_MARGIN_BYTES = 1024 ** 3
/** Files packed at once: a background job on a machine somebody works at. */
const AT_ONCE = 2
const STEP_MS = 120_000
const TEMP = /^\.walnut-pack-[0-9a-f]{12}\.tmp$/
/** The original while its copy is new: `<name>.<its time in ns>-<its size>.walnut-old`. */
const ASIDE = /^(.+)\.(\d+)-(\d+)\.walnut-old$/
/** An original somebody wrote into after its copy was written too: both stay, for a person to read. */
const LATE = '.walnut-late-write'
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
  /** The inodes of these files that a process has open, or null when it cannot be told (tests); default lsof. */
  openInodes?: (files: string[]) => Promise<Set<string> | null>
  statfs?: (dir: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>
  now?: Date
}

interface Candidate { file: string; st: fs.BigIntStats }

const blocks = (st: fs.BigIntStats): number => Number(st.blocks) * 512
/** Fewer blocks than bytes: packed before, or with holes. Opening a packed file to write unpacks it, so one that reads packed was not written. */
const isPacked = (st: fs.BigIntStats): boolean => blocks(st) < Number(st.size) * 0.95
const lstat = (p: string): Promise<fs.BigIntStats | null> => fsp.lstat(p, { bigint: true }).catch(() => null)
const pack = promisify<Buffer, { level: number }, Buffer>(deflate)

/** The files of `dir` outside every repository that may be packed. A temp file an ended run left is removed; an original it left goes in `asides`. */
async function candidates(dir: string, since: number, idleBefore: number, asides: string[], stop?: SweepStop): Promise<Candidate[] | null> {
  const out: Candidate[] = []
  const todo = [dir]
  for (let n = 0; todo.length > 0; n++) {
    if (n % 200 === 0 && stop?.()) return null
    const d = todo.pop()!
    let entries: fs.Dirent[]
    try { entries = await fsp.readdir(d, { withFileTypes: true }) } catch { continue }
    // Asked up to three times a file: a directory of test output holds thousands, and this runs on the server's event loop.
    const names = new Set(entries.map((e) => e.name))
    const has = (name: string) => names.has(name)
    // A repository's files are git's to judge (task-dir-park.ts), a bare one's are packed by git.
    if (has('.git') || (has('HEAD') && has('objects') && has('refs'))) continue
    const files: string[] = []
    for (const e of entries) {
      if (e.isDirectory()) { if (e.name !== 'node_modules') todo.push(path.join(d, e.name)); continue }
      if (e.isFile() && ASIDE.test(e.name)) { asides.push(path.join(d, e.name)); continue }
      if (e.name.endsWith(LATE)) continue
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
        if (st.nlink !== 1n || size < PACK_MIN_BYTES || size > PACK_MAX_BYTES || isPacked(st)) continue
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

interface Ready extends Candidate { temp: string; to: number; home: Dir }
/** One task directory of this pass. `left`: files that may be packed later (open now, a copy failed), so the pass is not the last word on them. */
interface Dir { id: string; dir: string; before: fs.Stats | null; left: number; files: number; fromBytes: number; toBytes: number }

/** The packed copy beside the file, compared with it; null when it is no gain. Throws when it is not the same. */
async function packedCopy(c: Candidate, home: Dir, run: (file: string, args: string[]) => Promise<string>, packTo: (from: string, to: string) => Promise<void>): Promise<Ready | null> {
  if (!(await packsWell(c))) return null
  const temp = path.join(path.dirname(c.file), `.walnut-pack-${randomBytes(6).toString('hex')}.tmp`)
  try {
    await packTo(c.file, temp)
    await run('/usr/bin/cmp', ['-s', c.file, temp])
    // macOS moves a file's birth time back to an older modification time, and never forward: that gives
    // the copy its file's birth time. Then the modification time the file has.
    if (c.st.birthtimeMs < c.st.mtimeMs) await fsp.utimes(temp, Number(c.st.atimeMs) / 1000, Number(c.st.birthtimeMs) / 1000)
    await fsp.utimes(temp, Number(c.st.atimeNs) / 1e9, Number(c.st.mtimeNs) / 1e9)
    const st = await lstat(temp)
    if (!st || st.size !== c.st.size || st.mode !== c.st.mode || st.uid !== c.st.uid || st.gid !== c.st.gid || Math.abs(Number(st.mtimeMs - c.st.mtimeMs)) > 1) throw new Error('the copy differs')
    if (blocks(st) <= blocks(c.st) * WORTH) {
      // On the disk before it can be the only copy: a power cut must find one of the two whole.
      const fh = await fsp.open(temp, 'r')
      try { await fh.sync() } finally { await fh.close() }
      return { ...c, temp, to: blocks(st), home }
    }
  } catch (err) { await fsp.unlink(temp).catch(() => { /* never made */ }); throw err }
  await fsp.unlink(temp)
  return null
}

/**
 * Each copy takes its file's name, when nobody has the file open and it is still the one that was
 * read. The original stays beside it, and its path is returned: settle() ends it.
 */
async function takeNames(ready: Ready[], openPaths: PackOptions['openPaths']): Promise<Map<string, Ready>> {
  const listed = await openPaths().catch(() => null)
  const open = listed && new Set(await realAll(listed))
  const asides = new Map<string, Ready>()
  for (const r of ready) {
    const now = open && !open.has(await real(r.file)) ? await lstat(r.file) : null
    const aside = `${r.file}.${r.st.mtimeNs}-${r.st.size}.walnut-old`
    try {
      if (!now || now.ino !== r.st.ino || now.size !== r.st.size || now.mtimeNs !== r.st.mtimeNs || now.ctimeNs !== r.st.ctimeNs) throw new Error('in use')
      await fsp.link(r.file, aside)
      asides.set(aside, r)
      await fsp.rename(r.temp, r.file)
    } catch {
      r.home.left++
      await fsp.unlink(r.temp).catch(() => { /* next walk */ })
    }
  }
  return asides
}

/**
 * End each original beside its packed copy: gone when no process has it open and nobody wrote into it,
 * back under its name otherwise. Returns those whose copy stays. What cannot be told now waits for the next walk.
 */
async function settle(asides: string[], openInodes: NonNullable<PackOptions['openInodes']>): Promise<Set<string>> {
  const packed = new Set<string>()
  if (asides.length === 0) return packed
  const open = await openInodes(asides).catch(() => null)
  if (!open) return packed
  for (const aside of asides) {
    const [, name, mtimeNs, size] = ASIDE.exec(path.basename(aside))!
    const file = path.join(path.dirname(aside), name!)
    // After the look at who has it open: what a writer that is gone by now wrote shows here.
    const [old, now] = [await lstat(aside), await lstat(file)]
    if (!old) continue
    const written = String(old.mtimeNs) !== mtimeNs || String(old.size) !== size
    const held = open.has(String(old.ino))
    try {
      // Never replaced (a crash before the rename), or deleted by its owner since.
      if (now?.ino === old.ino || (!now && !held && !written)) await fsp.unlink(aside)
      else if (!held && !written) { await fsp.unlink(aside); packed.add(aside) }
      else if (!now || isPacked(now)) await fsp.rename(aside, file)
      // Both were written: nobody but their owner can say which counts.
      else if (!held) await fsp.rename(aside, `${file}${LATE}`)
    } catch { /* the next walk */ }
  }
  return packed
}

/** lsof by file: it compares inodes, so a file that lost its name is still found. It exits 1 when one of them is open nowhere. */
const lsofInodes = (run: (file: string, args: string[]) => Promise<string>) => async (files: string[]): Promise<Set<string> | null> => {
  const out = (await run('/bin/sh', ['-c', 'p=$1; shift; "$p" -w -F i -- "$@"; echo "exit $?"', 'sh', lsofProgram(), ...files])).trim().split('\n')
  return /^exit [01]$/.test(out.at(-1)!) ? new Set(out.filter((l) => /^i\d+$/.test(l)).map((l) => l.slice(1))) : null
}

/** Pack the idle files of the named task directories, whatever the task's phase. */
export async function packTaskFiles(root: string, items: unknown[], opts: PackOptions): Promise<PackFilesResult> {
  const res: PackFilesResult = { packed: [], missing: [] }
  if ((opts.platform ?? process.platform) !== 'darwin') return { ...res, unsupported: true }
  const realRoot = path.resolve(root)
  if (realRoot.split(path.sep).filter(Boolean).length < 2) return res
  const run = (file: string, args: string[]) => execFileAwake(opts.use?.execFile ?? execFile, file, args, opts.use?.env ? { env: opts.use.env } : {}, { ms: STEP_MS })
  const packTo = opts.packTo ?? (async (from: string, to: string) => { await run('/usr/bin/ditto', ['--hfsCompression', from, to]) })
  const openInodes = opts.openInodes ?? lsofInodes(run)
  const ids = items.slice(0, 1_000).map((i) => (i && typeof i === 'object' ? (i as { taskId?: unknown }).taskId : i)).filter(isTaskDirId)
  const ending = (): boolean => !!opts.stop?.() || (opts.stop?.remainingMs?.() ?? Infinity) < WIND_DOWN_MS

  let ready: Ready[] = []
  let readyBytes = 0
  let walked: Dir[] = []
  /** The folders this pass writes in, with the time each had: packing is no use of one, and the other rules read it. */
  const times = new Map<string, fs.Stats>()
  const flush = async (): Promise<void> => {
    if (ready.length > 0) {
      const asides = await takeNames(ready, opts.openPaths)
      const packed = await settle([...asides.keys()], openInodes)
      for (const [aside, r] of asides) {
        if (!packed.has(aside)) { r.home.left++; continue }
        r.home.files++; r.home.fromBytes += blocks(r.st); r.home.toBytes += r.to
      }
    }
    for (const [d, was] of times) await fsp.utimes(d, was.atime, was.mtime).catch(() => { /* gone, or reads as used */ })
    times.clear()
    for (const w of walked) {
      if (w.files > 0) res.packed.push({ taskId: w.id, files: w.files, fromBytes: w.fromBytes, toBytes: w.toBytes })
      await stampLooked([{ dir: w.dir, before: w.before }], { filesPackedAt: (opts.now ?? new Date()).toISOString(), ...(w.left === 0 ? { filesPackedTo: new Date(opts.idleBefore).toISOString() } : {}) })
    }
    ready = []; readyBytes = 0; walked = []
  }

  for (const [n, id] of ids.entries()) {
    const dir = taskDirPath(realRoot, id)!
    const marker = ending() ? null : await readMarkerAsync(dir)
    if (!ending() && (!marker || marker.taskId !== id)) { res.missing.push(id); continue }
    const home: Dir = { id, dir, before: await fsp.stat(dir).catch(() => null), left: 0, files: 0, fromBytes: 0, toBytes: 0 }
    const since = Date.parse(marker?.filesPackedTo ?? '')
    const asides: string[] = []
    const files = ending() ? null : await candidates(dir, Number.isFinite(since) ? since : 0, opts.idleBefore, asides, opts.stop)
    if (files && asides.length > 0) { await settle(asides, openInodes); home.left++ }
    let noRoom = false
    for (let at = 0; files && at < files.length && !noRoom && !ending();) {
      const batch: Candidate[] = []
      for (; at < files.length && ready.length + batch.length < BATCH_FILES && readyBytes < BATCH_BYTES; at++) { batch.push(files[at]!); readyBytes += Number(files[at]!.st.size) }
      const vol = await (opts.statfs ?? fsp.statfs)(dir).catch(() => null)
      if (!vol || Number(vol.bavail) * Number(vol.bsize) < readyBytes + FREE_MARGIN_BYTES) { noRoom = true; break }
      for (const d of new Set(batch.map((c) => path.dirname(c.file)))) if (!times.has(d)) { const was = await fsp.stat(d).catch(() => null); if (was) times.set(d, was) }
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let c = batch.shift(); c && !ending(); c = batch.shift()) {
          try { const r = await packedCopy(c, home, run, packTo); if (r) ready.push(r) } catch { home.left++; res.failed = (res.failed ?? 0) + 1 }
        }
      }))
      if (ready.length >= BATCH_FILES || readyBytes >= BATCH_BYTES) await flush()
    }
    if (!files || noRoom || ending()) {
      // Not walked to its end: what was packed counts, and it is asked again.
      await flush()
      if (home.files > 0) res.packed.push({ taskId: id, files: home.files, fromBytes: home.fromBytes, toBytes: home.toBytes })
      if (home.before) await fsp.utimes(dir, home.before.atime, home.before.mtime).catch(() => { /* reads as used */ })
      if (!noRoom) res.stopped = opts.stop?.() ?? 'deadline'
      res.unfinished = ids.slice(n)
      return res
    }
    walked.push(home)
  }
  await flush()
  return res
}
