/**
 * Read-through for the session history archive (transcript-archive.ts): a read of an
 * archived session's file answers its real bytes straight from the archive, and nothing
 * comes back to disk. 2026-12-14: reads restored (fs.stat, fs.find and the rest), and one
 * reader that walked every session brought 664 of them back plain in a morning, 7.6 GB
 * written; a whole rebuild of the search index would have brought back all 24,315. Only a
 * start, resume or fork, the `transcript.restore` command and a change of the files
 * themselves restore now (tests/providers/transcript-archive-sites-ratchet.test.ts).
 *
 * What a read of `<dir>/<sid>.jsonl`, or of a file under `<dir>/<sid>/`, is answered from,
 * in this order (readThrough):
 *  - the plain file, when one is there (a writer's file always wins);
 *  - the original set aside (`<file>.walnut-orig`, the first hour after a pass): the plain
 *    bytes under another name, with anything a process still wrote into it;
 *  - the local `<file>.gz`, decompressed as a stream: a range skips to its start and keeps
 *    only the bytes asked for, so no more is held than the answer and a stream buffer;
 *  - remote storage, for a file only it holds: the compressed object comes into memory
 *    (never to disk) through the host's remote reader, checked against the manifest's hash,
 *    at most REMOTE_READ_MAX_BYTES. Over that, or with the storage out of reach, the read
 *    fails with a RemoteHistoryError's words: it never answers "missing".
 *
 * No lock is taken. At every moment a session's file is either plain or named by a manifest
 * whose `.gz` is whole: a pass writes the manifest after the verified `.gz` and before it
 * sets the plain file aside, and a restore puts the plain file in place before it removes
 * either. A read that loses a race to a restore finds its archive gone (isArchiveGone) and
 * reads the plain file.
 *
 * A gzip stream only reads forward. Ranges of one file that go forward (a reader taking a
 * large transcript 1 MB at a time) continue one kept stream instead of starting over; a
 * range before it starts a new one. A kept stream closes after CURSOR_IDLE_MS.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { createGunzip } from 'node:zlib'
import { ARCHIVE_SUFFIX, MANIFEST_SUFFIX } from './transcript-archive-names.js'
import { RemoteHistoryError, archiveInternals as A, archivedSessionOf, underAny, type ManifestFile, type RemoteFile } from './transcript-archive.js'
import { clearRemoteFailure, noteRemoteFailure, recentRemoteFailure } from './transcript-remote-retry.js'
import type { FsLsEntry } from './fs-ls-core.js'

/** The largest compressed object a read takes from remote storage into memory (one relay frame carries it). */
export const REMOTE_READ_MAX_BYTES = 16 * 1024 * 1024
/** Compressed objects kept in memory for the reads that follow (a history view reads one file in several ranges). */
const REMOTE_KEEP_BYTES = 2 * REMOTE_READ_MAX_BYTES
const REMOTE_KEEP_MS = 60_000
/** Bytes just read that a kept stream can still answer (a parser's hash of the tail it just passed). */
const LOOK_BEHIND_BYTES = 256 * 1024
const CURSOR_IDLE_MS = 15_000
const MAX_CURSORS = 8
const GUNZIP_CHUNK = 64 * 1024

/**
 * Reads the compressed object of `rel` of session `sid` in `dir` from remote storage into
 * memory. The server sets it to its own download; a process manager to a request to its
 * server (only the server holds the storage's credentials).
 */
export type RemoteReader = (dir: string, sid: string, rel: string, maxBytes: number) => Promise<Buffer>
let remoteReader: RemoteReader | null = null
export function setRemoteReader(fn: RemoteReader | null): void { remoteReader = fn }

/** The archive a read began on went away under it (a start restored the session): read the plain file. */
const archiveGone = (what: string) => Object.assign(new Error(`${what} is no longer archived`), { code: 'EARCHIVEGONE' })
export const isArchiveGone = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'EARCHIVEGONE'

/** A file of an archived session, read from its archive. */
export interface ArchivedFile {
  /** The plain path that was asked for (no file is there). */
  path: string
  dir: string
  sid: string
  rel: string
  /** The plain file's size, mtime and hash, as the manifest records them. */
  size: number
  mtimeMs: number
  sha256: string
  /** The inode the plain file had (0 when the manifest has none): an identity that holds while it is archived. */
  ino: number
  /** Bytes [start, start + length) of the plain file, shorter at its end. Forward ranges share one stream. */
  read(start: number, length: number): Promise<Buffer>
  /** The whole plain file, checked against the manifest's hash. */
  readAll(): Promise<Buffer>
  /** A reader of its own, for one consumer that reads forward; close it when done. */
  cursor(): { readAt(start: number, length: number): Promise<Buffer>; close(): void }
  /** The whole plain file as a stream. */
  stream(): Promise<Readable>
}

/**
 * Where a read of `p` gets its bytes. `at` is the path to open as an ordinary file (`p`, or
 * its original set aside); `archived` is set instead when they come from the archive. With
 * `roots`, a path outside them costs one prefix check. Never throws, never writes.
 */
export async function readThrough(p: unknown, roots?: readonly string[]): Promise<{ at: string; archived?: ArchivedFile }> {
  if (typeof p !== 'string' || !p) return { at: String(p ?? '') }
  if (roots && !underAny(p, roots)) return { at: p }
  const abs = path.resolve(p)
  for (let tries = 0; tries < 3; tries++) {
    if (await A.exists(abs)) return { at: p }
    const at = await archivedSessionOf(abs)
    if (!at) return { at: p }
    const m = await A.readManifest(at.dir, at.sid)
    // The manifest went between the two looks: a restore finished, so the plain file is there now.
    if (!m) continue
    const f = m.files.find((x) => x.rel === path.relative(at.dir, abs))
    if (!f) return { at: p }
    if (await A.exists(abs + A.ORIG_SUFFIX)) return { at: abs + A.ORIG_SUFFIX }
    return { at: p, archived: archivedFileOf(abs, at.dir, at.sid, f) }
  }
  return { at: p }
}

function archivedFileOf(abs: string, dir: string, sid: string, f: ManifestFile): ArchivedFile {
  const gz = abs + ARCHIVE_SUFFIX
  const open = async (): Promise<Readable> => {
    if (await A.exists(gz)) return fs.createReadStream(gz)
    const m = await A.readManifest(dir, sid)
    if (!m) throw archiveGone(f.rel)
    const rf = m.remote?.files.find((x) => x.rel === f.rel)
    // Its `.gz` may have come back meanwhile (a start's fetch), or gone with a finished restore.
    if (!rf) {
      if (await A.exists(gz)) return fs.createReadStream(gz)
      if (await A.exists(abs)) throw archiveGone(f.rel)
      throw new Error(`the archive of ${sid} holds no copy of ${f.rel}`)
    }
    return Readable.from([await remoteObject(dir, sid, rf)])
  }
  const key = gz + ':' + f.sha256
  return {
    path: abs, dir, sid, rel: f.rel, size: f.size, mtimeMs: f.mtimeMs, sha256: f.sha256, ino: f.ino ?? 0,
    read: (start, length) => sharedRead(key, open, start, length),
    cursor: () => new Cursor(open),
    async stream() {
      const src = await open()
      const gun = createGunzip({ chunkSize: GUNZIP_CHUNK })
      src.on('error', (e) => gun.destroy(e))
      gun.on('close', () => src.destroy())
      return src.pipe(gun)
    },
    async readAll() {
      const c = new Cursor(open)
      try {
        // One byte past the recorded size: an archive that holds more than its manifest says is refused too.
        const data = await c.readAt(0, f.size + 1)
        if (data.length !== f.size || createHash('sha256').update(data).digest('hex') !== f.sha256) {
          throw new Error(`archived copy of ${f.rel} does not match its manifest`)
        }
        return data
      } finally { c.close() }
    },
  }
}

/**
 * One forward read of a file's plain bytes out of its gzip stream. `readAt` answers a range
 * at or after where the stream is (or within the LOOK_BEHIND_BYTES just before it); a range
 * further back starts the stream over.
 */
class Cursor {
  /** Plain offset of the next byte the stream gives. */
  pos = 0
  private pending: Buffer | null = null
  private behind: Buffer[] = []
  private behindLen = 0
  private it: AsyncIterator<Buffer> | null = null
  private src: Readable | null = null
  private gun: ReturnType<typeof createGunzip> | null = null
  private ended = false
  constructor(private readonly open: () => Promise<Readable>) {}

  canServe(start: number): boolean { return start >= this.pos - this.behindLen }

  async readAt(start: number, length: number): Promise<Buffer> {
    if (!this.canServe(start)) this.close()
    const out: Buffer[] = []
    let at = start
    let need = Math.max(0, length)
    if (at < this.pos && need > 0) {
      const all = Buffer.concat(this.behind)
      const from = all.length - (this.pos - at)
      const part = all.subarray(from, from + need)
      out.push(part)
      at += part.length
      need -= part.length
    }
    while (need > 0) {
      const chunk = await this.next()
      if (!chunk) break
      const skip = Math.min(chunk.length, at - this.pos)
      const take = Math.min(chunk.length - skip, need)
      if (take > 0) { out.push(chunk.subarray(skip, skip + take)); at += take; need -= take }
      this.consumed(chunk, skip + take)
    }
    return Buffer.concat(out)
  }

  private async next(): Promise<Buffer | null> {
    if (this.pending) { const c = this.pending; this.pending = null; return c }
    if (this.ended) return null
    if (!this.it) {
      const src = await this.open()
      const gun = createGunzip({ chunkSize: GUNZIP_CHUNK })
      // A source that fails (a file gone, a short read) ends the stream with its error.
      src.on('error', (e) => gun.destroy(e))
      // Heard here too: an error while nobody reads (a kept stream) must not go uncaught; a read still gets it.
      gun.on('error', () => {})
      src.pipe(gun)
      this.src = src; this.gun = gun
      this.it = gun[Symbol.asyncIterator]() as AsyncIterator<Buffer>
    }
    const r = await this.it.next()
    if (r.done) { this.ended = true; return null }
    return r.value
  }

  /** `used` bytes of `chunk` were passed (skipped or answered): they are behind now, the rest waits. */
  private consumed(chunk: Buffer, used: number): void {
    if (used > 0) {
      this.behind.push(chunk.subarray(0, used))
      this.behindLen += used
      while (this.behind.length > 1 && this.behindLen - this.behind[0]!.length >= LOOK_BEHIND_BYTES) this.behindLen -= this.behind.shift()!.length
      this.pos += used
    }
    if (used < chunk.length) this.pending = chunk.subarray(used)
  }

  close(): void {
    try { this.gun?.destroy() } catch { /* closed */ }
    try { this.src?.destroy() } catch { /* closed */ }
    this.src = null; this.gun = null; this.it = null
    this.pending = null; this.behind = []; this.behindLen = 0; this.pos = 0; this.ended = false
  }
}

interface KeptCursor { c: Cursor; busy: boolean; timer?: ReturnType<typeof setTimeout> }
const cursors = new Map<string, KeptCursor>()

function keep(key: string, e: KeptCursor): void {
  e.busy = false
  e.timer = setTimeout(() => { if (cursors.get(key) === e && !e.busy) { cursors.delete(key); e.c.close() } }, CURSOR_IDLE_MS)
  e.timer.unref?.()
  // Re-set so the map's order is by last use, and the oldest idle one goes first.
  cursors.delete(key)
  cursors.set(key, e)
  for (const [k, old] of cursors) {
    if (cursors.size <= MAX_CURSORS) break
    if (old.busy || old === e) continue
    clearTimeout(old.timer); cursors.delete(k); old.c.close()
  }
}

/** A range read that continues the file's kept stream when it can (one consumer at a time), else starts one. */
async function sharedRead(key: string, open: () => Promise<Readable>, start: number, length: number): Promise<Buffer> {
  const held = cursors.get(key)
  const mine: KeptCursor = held && !held.busy && held.c.canServe(start) ? held : { c: new Cursor(open), busy: true }
  mine.busy = true
  clearTimeout(mine.timer)
  try {
    const out = await mine.c.readAt(start, length)
    const now = cursors.get(key)
    if (now && now !== mine) {
      // Another read's stream is kept: replace it when it is idle, else this one just ends.
      if (now.busy) { mine.c.close(); return out }
      clearTimeout(now.timer); now.c.close()
    }
    keep(key, mine)
    return out
  } catch (e) {
    if (cursors.get(key) === mine) cursors.delete(key)
    mine.c.close()
    throw e
  }
}

/** Test seam: close every kept stream and forget every kept remote object. */
export function resetReadThrough(): void {
  for (const e of cursors.values()) { clearTimeout(e.timer); e.c.close() }
  cursors.clear()
  for (const k of kept.values()) clearTimeout(k.timer)
  kept.clear()
  fetching.clear()
}

const kept = new Map<string, { data: Buffer; timer: ReturnType<typeof setTimeout> }>()
const fetching = new Map<string, Promise<Buffer>>()

/**
 * The compressed object of one archive file that only remote storage holds, in memory. A read
 * soon after a failed one takes that failure as its answer (transcript-remote-retry.ts), as a
 * restore's fetch does, so a storage that refuses is not asked on every read.
 */
function remoteObject(dir: string, sid: string, rf: RemoteFile): Promise<Buffer> {
  const key = path.join(dir, rf.rel) + ':' + rf.gzSha256
  const have = kept.get(key)
  if (have) return Promise.resolve(have.data)
  const running = fetching.get(key)
  if (running) return running
  const job = (async () => {
    if (rf.gzSize > REMOTE_READ_MAX_BYTES) {
      throw new RemoteHistoryError(`${rf.rel} of ${sid} is kept in remote storage and is too large to read from there (${rf.gzSize} bytes compressed, at most ${REMOTE_READ_MAX_BYTES}); it comes back when the session is resumed`)
    }
    if (!remoteReader) throw new RemoteHistoryError(`the history of ${sid} is in remote storage, and this host cannot fetch it now`)
    const retryKey = path.join(dir, sid)
    const before = recentRemoteFailure(retryKey)
    if (before) throw new RemoteHistoryError(before.message, { repeated: true })
    try {
      const data = await remoteReader(dir, sid, rf.rel, REMOTE_READ_MAX_BYTES)
      if (data.length !== rf.gzSize || (await sha256Of(data)) !== rf.gzSha256) throw new RemoteHistoryError(`${rf.key} in remote storage does not match what was uploaded`)
      clearRemoteFailure(retryKey)
      remember(key, data)
      return data
    } catch (e) {
      const msg = (e as Error).message
      noteRemoteFailure(retryKey, msg)
      throw e instanceof RemoteHistoryError ? e : new RemoteHistoryError(`could not read ${rf.rel} of ${sid} from remote storage: ${msg}`)
    }
  })().finally(() => fetching.delete(key))
  fetching.set(key, job)
  return job
}

function remember(key: string, data: Buffer): void {
  let total = data.length
  for (const k of kept.values()) total += k.data.length
  for (const [k, old] of kept) {
    if (total <= REMOTE_KEEP_BYTES) break
    clearTimeout(old.timer); kept.delete(k); total -= old.data.length
  }
  const timer = setTimeout(() => kept.delete(key), REMOTE_KEEP_MS)
  timer.unref?.()
  kept.set(key, { data, timer })
}

/** Hashed a megabyte at a time with the loop free between, so 16 MB never holds it in one piece. */
async function sha256Of(data: Buffer): Promise<string> {
  const h = createHash('sha256')
  const step = 1024 * 1024
  for (let i = 0; i < data.length; i += step) {
    h.update(data.subarray(i, i + step))
    if (i + step < data.length) await new Promise<void>((r) => setImmediate(r))
  }
  return h.digest('hex')
}

// ── A folder's listing, as if its archived files were plain ──

const oursOnly = (n: string): boolean =>
  n.includes(A.TMP_TAG) || n.endsWith(A.ORIG_SUFFIX) || n.endsWith(MANIFEST_SUFFIX) || (n.startsWith('.') && n.endsWith(A.LOCK_SUFFIX))

/**
 * The listing of `dirPath` with its archived files under their plain names and the archive's
 * own files (`.gz`, manifest, lock, temp, set-aside) left out. `real` is what the folder
 * really holds (null when it could not be listed). Null when `dirPath` is not under `roots`,
 * or could not be listed and no archive names a file in it: the caller answers as before.
 * `detail` fills each archived file's size and mtime from its manifest.
 */
export async function plainListing(dirPath: string, real: readonly FsLsEntry[] | null, detail: boolean, roots: readonly string[]): Promise<FsLsEntry[] | null> {
  if (!underAny(dirPath, roots)) return null
  const abs = path.resolve(dirPath)
  const add = new Map<string, FsLsEntry>()
  const fileEntry = (name: string, f?: ManifestFile): FsLsEntry => ({ name, type: 'file', ...(detail && f ? { size: f.size, mtimeMs: f.mtimeMs } : {}) })
  const at = await archivedSessionOf(abs)
  if (at) {
    // A folder of a session's sidecar (`<sid>/`, `<sid>/subagents`): the manifest names what was in it.
    const m = await A.readManifest(at.dir, at.sid)
    const prefix = path.relative(at.dir, abs) + path.sep
    for (const f of m?.files ?? []) {
      if (!f.rel.startsWith(prefix)) continue
      const rest = f.rel.slice(prefix.length)
      const cut = rest.indexOf(path.sep)
      if (cut === -1) add.set(rest, fileEntry(rest, f))
      else if (!add.has(rest.slice(0, cut))) add.set(rest.slice(0, cut), { name: rest.slice(0, cut), type: 'dir' })
    }
  } else if (real) {
    // A project folder: each manifest in it names a session whose transcript is archived here.
    const sids = real.filter((e) => e.name.endsWith(MANIFEST_SUFFIX)).map((e) => e.name.slice(0, -MANIFEST_SUFFIX.length)).filter((s) => A.SID_RE.test(s))
    for (let i = 0; i < sids.length; i += 32) {
      const batch = sids.slice(i, i + 32)
      const ms = detail ? await Promise.all(batch.map((sid) => A.readManifest(abs, sid).catch(() => null))) : []
      batch.forEach((sid, j) => add.set(sid + '.jsonl', fileEntry(sid + '.jsonl', ms[j]?.files.find((f) => f.rel === sid + '.jsonl'))))
    }
  }
  if (!real && add.size === 0) return null
  const out: FsLsEntry[] = []
  const names = new Set<string>()
  for (const e of real ?? []) {
    if (oursOnly(e.name)) continue
    if (e.name.endsWith(ARCHIVE_SUFFIX) && add.has(e.name.slice(0, -ARCHIVE_SUFFIX.length))) continue
    names.add(e.name)
    out.push(e)
  }
  for (const [name, e] of add) if (!names.has(name)) out.push(e)
  return out
}

// ── For the readers that run on the session's own host and open its files themselves ──

/** What such a reader takes from a stat: a plain file's own, or an archived file's from its manifest. */
export interface ReadStat { size: number; mtimeMs: number; ctimeMs: number; dev: number; ino: number; birthtimeMs: number; archived: boolean; isFile(): boolean }

const archivedStat = (f: ArchivedFile): ReadStat =>
  ({ size: f.size, mtimeMs: f.mtimeMs, ctimeMs: f.mtimeMs, dev: 0, ino: f.ino, birthtimeMs: f.mtimeMs, archived: true, isFile: () => true })
const plainStat = (s: fs.Stats): ReadStat =>
  ({ size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, dev: s.dev, ino: s.ino, birthtimeMs: s.birthtimeMs, archived: false, isFile: () => s.isFile() })

/** The part of a file handle those readers use; an archived file's reads go forward through its gzip stream. */
export interface ReadHandle {
  archived: boolean
  stat(): Promise<ReadStat>
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
  close(): Promise<void>
}

/** Open `p` for reading, archived or not. Throws as `open` does when there is no such file. */
export async function openForRead(p: string): Promise<ReadHandle> {
  for (let tries = 0; ; tries++) {
    const r = await readThrough(p)
    if (!r.archived) {
      const fh = await fsp.open(r.at, 'r')
      return {
        archived: false,
        stat: async () => plainStat(await fh.stat()),
        read: (buffer, offset, length, position) => fh.read(buffer, offset, length, position),
        close: () => fh.close(),
      }
    }
    const f = r.archived
    const c = f.cursor()
    try {
      // The first bytes now: an archive that went (a restore) or cannot be read shows here, as an open would.
      await c.readAt(0, 1)
    } catch (e) {
      c.close()
      if (isArchiveGone(e) && tries < 2) continue
      throw e
    }
    return {
      archived: true,
      stat: async () => archivedStat(f),
      async read(buffer, offset, length, position) {
        const got = await c.readAt(position, Math.min(length, Math.max(0, f.size - position)))
        got.copy(buffer, offset)
        return { bytesRead: got.length }
      },
      close: async () => { c.close() },
    }
  }
}

/** The bytes of `p` as a stream, archived or not. Throws as a stat does when there is no such file. */
export async function streamForRead(p: string): Promise<Readable> {
  const r = await readThrough(p)
  if (r.archived) return r.archived.stream()
  await fsp.stat(r.at)
  return fs.createReadStream(r.at)
}

/** A stat of `p`, archived or not. Throws as `stat` does when there is no such file. */
export async function statForRead(p: string): Promise<ReadStat> {
  const r = await readThrough(p)
  return r.archived ? archivedStat(r.archived) : plainStat(await fsp.stat(r.at))
}

/** The names in `dir` as if its archived files were plain. Throws as `readdir` does when there is no such folder. */
export async function readdirPlain(dir: string): Promise<string[]> {
  let failed: unknown
  const names = await fsp.readdir(dir).catch((e) => { failed = e; return null })
  const listed = await plainListing(dir, names ? names.map((name) => ({ name, type: 'file' as const })) : null, false, [dir])
  if (listed) return listed.map((e) => e.name)
  if (!names) throw failed
  return names
}
