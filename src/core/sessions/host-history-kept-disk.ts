/**
 * The leader's kept host answers (sessions/host-history-reads.ts `kept`) on disk, so an answer this
 * server once had is never pulled whole over the host's link again only because it forgot it: a
 * restart, the shared budget's eviction, or the idle drop. The next read of the same reader and
 * arguments loads the copy from here and sends its version (`read.known`), and the host answers
 * `same` (a few bytes) or a delta of it, exactly as for a copy held in memory. (The legacy path, where
 * this server parses a host's raw transcript bytes, keeps its tail windows the same way:
 * history-tail-window-disk.ts.)
 *
 * 2026-12-10: the Mac restarts about every 20 minutes (each land deploys), and every restart emptied
 * the kept answers. 208 of 251 whole tail answers of a dev host's sessions in 3.5 hours were the first
 * read of that session since the restart, 60% of the whole answers' bytes: 160 to 230 MB over the link
 * in each restart's first ten minutes, and every small answer waited behind them (a `same` of a few
 * bytes took 4 to 10 s to arrive, and the history route answered at its 4.5 s ceiling, p95 4.5 s).
 *
 * The copy is a cache, never the truth: the host decides with the version. A copy is used only when
 * its rows hash to the version it is stamped with (the host's own hash, host-history-delta.ts
 * versionOfRows), so a torn or edited file is dropped, never shown. One file per (host, reader,
 * arguments): a header line, then one row a line, written and read in slices that yield the loop (a
 * value that is not rows is one line, so only small ones are kept); a changed answer is appended to
 * its file as a step, not written whole again (host-history-kept-file.ts holds the format). Only the
 * readers a page polls and the byte ranges of older pages are kept (KEPT_ON_DISK): a one-off read is
 * never asked again.
 *
 * Writes are coalesced per file (the first soon, then at most every KEPT_DISK_WRITE_EVERY_MS; a copy
 * read back from its file counts as written then). A copy of the version its file already holds is
 * never written again (2026-12-10: the same windows of a long session, answered whole again after
 * the leader let go of them, replaced 35 files in five minutes with what they held, or a version
 * that differed only by the file's size). The server's stop writes what is due
 * (flushKeptAnswers), so a restart finds the version it last held. A copy whose answer the leader let
 * go of is written within KEPT_DISK_DROPPED_WRITE_MS, so a waiting write never holds rows for long. A
 * file's mtime is its last use (a write, a load, the host's `same`), so the copies that save the most
 * are the last to go when the folder is pruned. Walnut-owned bookkeeping: an older Walnut never reads
 * this folder, and a format it does not know is dropped.
 *
 * Beside each copy, a small side record (`<name>.ver`, written after the copy) names the version the
 * copy holds and the copy it belongs to: its size, inode and a hash of its last bytes. A read whose
 * copy does not load in time (a loop held for seconds after a wake, 2026-12-12: three whole answers of
 * 0.6 to 9.8 MB) still asks with that version (keptVersionOnDisk), and the copy goes on loading for the
 * host's `same` or delta. A side record that does not match its copy (a crash between the two writes,
 * a copy written again by an older Walnut, which ignores these files), or that cannot be read, is not
 * used: the read waits for the copy as before.
 */
import crypto from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { HOST_ANSWERS_CACHE_DIR } from '../../constants.js'
import { log } from '../../logging/index.js'
import { noteDiskWrite, noteDiskWriteSkipped } from '../observability/disk-writes.js'
import { registerMemoryHolder } from '../observability/memory-ledger.js'
import { pruneCacheDir } from '../cache-dir-prune.js'
import { ATOMIC_TEMP_RE, writeFileAtomic } from '../config-file-io.js'
import { HOST_ANSWER_MAX_CHARS, ONE_OFF_READS, ROW_HASH_WORDS } from './host-history-delta.js'
import { decodeKept, encodeKept, type KeptFileRows, type KeptOnDisk } from './host-history-kept-file.js'

export { KEPT_DISK_FORMAT, type KeptOnDisk } from './host-history-kept-file.js'
/**
 * An answer of rows larger than this (characters of its JSON) is not written: the host's own ceiling
 * for an answer of rows (HOST_ANSWER_MAX_CHARS; past it the host answers a 4 MiB window),
 * so every answer of rows the leader keeps has its copy here. Loading one back is cheap next to its
 * link: a 10 MB copy decodes and checks its version in about 0.2 s on a host at load 130, where the
 * same answer took 2.6 to 4.4 s to cross (2026-12-11). At the 8 MiB this was, a session's whole
 * history past it (10.4 to 10.6 MB) was never on disk: each time the shared budget let go of it
 * (every few minutes, the polled tails stay newer) and after every leader restart, its next read
 * asked with no version and pulled it whole, 7 times in 55 minutes for one session.
 */
export const KEPT_DISK_MAX_CHARS = HOST_ANSWER_MAX_CHARS
/** A value that is not rows is parsed in one piece: only one this small is written. */
export const KEPT_DISK_MAX_VALUE_CHARS = 256 * 1024
/** The first write of a file waits this long (answers that come in a burst write once). */
export const KEPT_DISK_FIRST_WRITE_MS = 2_000
/**
 * Later writes of the same file come at most this often: a live session's answer changes at every
 * poll, and the server's stop writes the newest anyway (a crash costs at most this much of it: the
 * host answers a delta of an older version it still knows, or the whole answer).
 *
 * An hour, and a copy read back counts as written when it was read (2026-12-10): at five minutes,
 * with the first write of a process two seconds after the answer, the live server replaced these
 * files 419 times (154 MB) in the five minutes around one restart (the stop wrote each, and the
 * first poll after the start wrote each again) and 36 times (17 MB) in five quiet minutes, about
 * 4.8 GB a day, for a copy only a crash reads at that age.
 */
export const KEPT_DISK_WRITE_EVERY_MS = 60 * 60_000
/**
 * A copy whose answer the leader no longer keeps (its budget, the idle drop) is written at most this
 * long after the file's last write: the waiting write is all that still holds its rows.
 */
export const KEPT_DISK_DROPPED_WRITE_MS = 5 * 60_000
/** A file's last use is written at most this often (its mtime: what the prune goes by). */
const TOUCH_EVERY_MS = 10 * 60_000
/** The folder holds at most this much; the least recently used files go first. */
export const KEPT_DISK_MAX_BYTES = 512 * 1024 * 1024
/** A file not used for this long goes. */
export const KEPT_DISK_MAX_AGE_MS = 7 * 24 * 60 * 60_000
const PRUNE_EVERY_MS = 60 * 60_000
/** A clock map past this many files forgets the ones it no longer needs. */
const CLOCKS_MAX = 2_000
/** The row hashes kept for the files a step may be appended to: at most this many rows in all (8 bytes a row; the tails of the sessions at work are a few hundred rows each). */
export const KEPT_FILE_ROWS_MAX = 50_000

/** Whether a reader's answers are kept on disk: the ones a page polls, and the byte ranges older pages read again. */
export function keptOnDisk(member: string): boolean {
  return !ONE_OFF_READS.has(member) || member === 'readSessionHistoryRange'
}

/** A copy loaded back, with when it was last used (written, or confirmed by the host's `same`). */
export interface LoadedKept extends KeptOnDisk { usedAt: number }

const fileOf = (host: string, key: string): string =>
  path.join(HOST_ANSWERS_CACHE_DIR, `${crypto.createHash('sha1').update(`${host}\u0000${key}`).digest('hex')}.jsonl`)
/** The side record of a copy's file: the version it holds and which copy that is (keptVersionOnDisk). */
const sideOf = (file: string): string => file.replace(/\.jsonl$/, '.ver')
/** The side record's own format; another is not read. */
export const KEPT_SIDE_FORMAT = 1
/** How many of a copy's last bytes its side record hashes. */
const SIDE_TAIL_BYTES = 4096
/** `at`: where the line that names the version begins (the header, or the step appended last). */
interface SideRecord { f: number; version: string; at: number; size: number; ino: number; tail: string }
/** What of the version's line is read to find its name: the header's or step's fields before its rows. */
const SIDE_LINE_BYTES = 1024
interface Pending { host: string; key: string; copy: KeptOnDisk; timer: ReturnType<typeof setTimeout>; due: number }
const pending = new Map<string, Pending>()
/** When each file was last written or touched. */
const lastWriteAt = new Map<string, number>()
/**
 * When each file this process has not written yet was read back: its next write waits from then,
 * as from a write. Apart from lastWriteAt, which also holds off a touch: the host's first `same`
 * after a restart is a use of the copy and must move its mtime.
 */
const loadedAt = new Map<string, number>()
/** When the file's content was last known to be on disk: written, else read back. */
const onDiskSince = (file: string): number => lastWriteAt.get(file) ?? loadedAt.get(file) ?? -Infinity
const lastTouchAt = new Map<string, number>()
/**
 * The version each file holds, as this process last wrote or read it back: a copy of it is not
 * written again. Only rows that hash to it are noted (a row edited in place since makes a file the
 * load drops, which the next answer must write again).
 */
const versionOnDisk = new Map<string, string>()
/**
 * Moves on each time a file changes (written, forgotten, dropped, pruned): a load that read it
 * before does not note its version.
 */
const fileGen = new Map<string, number>()
function fileChanged(file: string): void {
  const gen = (fileGen.get(file) ?? 0) + 1
  fileGen.delete(file)
  fileGen.set(file, gen)
  if (fileGen.size > CLOCKS_MAX) fileGen.delete(fileGen.keys().next().value!)
}
/**
 * The rows each file holds (their hashes) and the file's size and inode, as this process last
 * wrote or read it whole: what a step is appended to (host-history-kept-file.ts). None for a file
 * this process does not know line by line (a value that is not rows, a file with a step cut
 * short): its next write is whole.
 */
const rowsOnDisk = new Map<string, KeptFileRows & { ino: number }>()
let rowsOnDiskWords = 0
registerMemoryHolder({ name: 'host-history.kept-file-rows', budgetBytes: KEPT_FILE_ROWS_MAX * ROW_HASH_WORDS * 4, read: () => ({ entries: rowsOnDisk.size, bytes: rowsOnDiskWords * 4 }) })
function forgetRows(file: string): void {
  const had = rowsOnDisk.get(file)
  if (!had) return
  rowsOnDiskWords -= had.hashes.length
  rowsOnDisk.delete(file)
}
function fileGone(file: string): void {
  versionOnDisk.delete(file)
  forgetRows(file)
  fileChanged(file)
}
function noteVersionOnDisk(file: string, version: string, rows?: KeptFileRows & { ino: number }): void {
  versionOnDisk.delete(file)
  versionOnDisk.set(file, version)
  forgetRows(file)
  // One file holds at most a quarter of them: a whole history of tens of thousands of rows would push
  // out the polled tails' rows, and each of those files would then be written whole, not as a step.
  if (rows && rows.hashes.length <= (KEPT_FILE_ROWS_MAX / 4) * ROW_HASH_WORDS) {
    rowsOnDisk.set(file, rows)
    rowsOnDiskWords += rows.hashes.length
    // The files written longest ago go first: forgetting one's rows costs one whole write of it.
    while (rowsOnDiskWords > KEPT_FILE_ROWS_MAX * ROW_HASH_WORDS) forgetRows(rowsOnDisk.keys().next().value!)
  }
  // The oldest go first: forgetting one costs at most one write of what the file holds.
  if (versionOnDisk.size > CLOCKS_MAX) { const oldest = versionOnDisk.keys().next().value!; versionOnDisk.delete(oldest); forgetRows(oldest) }
}
/** Writes in flight, so a load of the same file (and the stop) can wait for them. */
const writing = new Map<string, Promise<void>>()
/** Loads in flight: two reads of the same file share one parse and hash. */
const loading = new Map<string, Promise<LoadedKept | null>>()
let lastPruneAt = 0

/** Keep `copy` of the answer to (host, key) on disk, soon. A copy too large to load back cheaply is not written. */
export function saveKeptAnswer(host: string, key: string, copy: KeptOnDisk): void {
  // Too large now: an older copy on disk is not this answer either, and must not look current.
  if (copy.chars > (copy.wire.k === 'v' ? KEPT_DISK_MAX_VALUE_CHARS : KEPT_DISK_MAX_CHARS)) { forgetKeptAnswer(host, key); return }
  let file: string
  try { file = fileOf(host, key) } catch { return }
  const queued = pending.get(file)
  // The file holds this answer already: nothing to write, and a newer copy waiting is not the answer any more.
  // (Not while a write is in flight: the file may hold another version once it ends.)
  if (versionOnDisk.get(file) === copy.version && !writing.has(file)) {
    if (queued) { clearTimeout(queued.timer); pending.delete(file) }
    // About its size on disk (its JSON), as the other skipped writes count bytes.
    noteDiskWriteSkipped(copy.chars)
    // The host answered it again: a use of the file, as its `same` is.
    touch(file)
    return
  }
  if (queued) { queued.copy = copy; return }
  const now = Date.now()
  const wait = Math.max(KEPT_DISK_FIRST_WRITE_MS, onDiskSince(file) + KEPT_DISK_WRITE_EVERY_MS - now)
  pending.set(file, { host, key, copy, timer: writeIn(file, wait), due: now + wait })
}

function writeIn(file: string, wait: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => { void flush(file) }, wait)
  timer.unref?.()
  return timer
}

/**
 * The leader let go of its answer to `key` (on any host): a copy of it still waiting for its write
 * is written within KEPT_DISK_DROPPED_WRITE_MS of its file's last write, not at the end of the hour.
 */
export function keptAnswerDropped(key: string): void {
  const now = Date.now()
  for (const [file, entry] of pending) {
    if (entry.key !== key) continue
    const wait = Math.max(KEPT_DISK_FIRST_WRITE_MS, onDiskSince(file) + KEPT_DISK_DROPPED_WRITE_MS - now)
    if (now + wait >= entry.due) continue
    clearTimeout(entry.timer)
    entry.timer = writeIn(file, wait)
    entry.due = now + wait
  }
}

/** Tests: how long until the copy for (host, key) is written (ms), or null when none waits. */
export function _keptWriteDueInForTesting(host: string, key: string): number | null {
  const entry = pending.get(fileOf(host, key))
  return entry ? entry.due - Date.now() : null
}

/**
 * The copy kept for (host, key), or null: none, another format, or rows that are not its version.
 * Loading it is not a use: only the host's word that it is still the answer is (touchKeptAnswer).
 */
export async function loadKeptAnswer(host: string, key: string): Promise<LoadedKept | null> {
  let file: string
  try { file = fileOf(host, key) } catch { return null }
  const queued = pending.get(file)
  if (queued) return { ...queued.copy, usedAt: Date.now() }
  const running = loading.get(file)
  if (running) return running
  const load = loadFile(file, host, key).finally(() => { if (loading.get(file) === load) loading.delete(file) })
  loading.set(file, load)
  return load
}

async function loadFile(file: string, host: string, key: string): Promise<LoadedKept | null> {
  // Before any wait: a forget that comes while this load reads the file is after it.
  const gen = fileGen.get(file)
  await writing.get(file)
  let text: string
  let usedAt: number
  let bytes: number
  let ino: number
  try {
    const st = await fsp.stat(file)
    usedAt = st.mtimeMs
    bytes = st.size
    ino = st.ino
    text = await fsp.readFile(file, 'utf8')
  } catch {
    return null
  }
  try {
    const got = await decodeKept(text, host, key)
    if (got) {
      const { copy } = got
      // The file holds this copy: its next write is due an interval from now, as after a write
      // (the stop before a restart wrote it, and the first poll after the start changes it).
      // Its rows are known line by line when every line was used and the file is the one statted
      // (as many bytes as were read): a step can be appended to it.
      const whole = got.clean && got.hashes && Buffer.byteLength(text) === bytes
      if (fileGen.get(file) === gen) noteVersionOnDisk(file, copy.version, whole ? { version: copy.version, hashes: got.hashes!, bytes, ino } : undefined)
      if (!lastWriteAt.has(file)) {
        const now = Date.now()
        loadedAt.set(file, now)
        if (loadedAt.size > CLOCKS_MAX) forgetOldClocks(loadedAt, now, KEPT_DISK_WRITE_EVERY_MS)
      }
      return { ...copy, usedAt }
    }
  } catch { /* torn or foreign: dropped below */ }
  // No file holds a copy any more: the next answer is written soon, not an interval from now.
  forgetClocks(file)
  log.session.info('kept host answer on disk dropped: not the version it is stamped with', { host, file: path.basename(file) })
  await fsp.unlink(file).catch(() => {})
  await fsp.unlink(sideOf(file)).catch(() => {})
  return null
}

/** The host said the copy for (host, key) is still its answer (`same`): its file was used. */
export function touchKeptAnswer(host: string, key: string): void {
  let file: string
  try { file = fileOf(host, key) } catch { return }
  // A newer copy is on its way to the file: its write is the use, and the older copy must not look current.
  if (pending.has(file) || writing.has(file)) return
  touch(file)
}

function touch(file: string): void {
  const now = Date.now()
  if (now - Math.max(lastTouchAt.get(file) ?? 0, lastWriteAt.get(file) ?? 0) < TOUCH_EVERY_MS) return
  lastTouchAt.set(file, now)
  if (lastTouchAt.size > CLOCKS_MAX) forgetOldClocks(lastTouchAt, now, TOUCH_EVERY_MS)
  const at = new Date(now)
  void fsp.utimes(file, at, at).catch(() => {})
}

/** The copy for (host, key) is wrong (the leader dropped it): gone from disk too. */
export function forgetKeptAnswer(host: string, key: string): void {
  let file: string
  try { file = fileOf(host, key) } catch { return }
  const queued = pending.get(file)
  if (queued) { clearTimeout(queued.timer); pending.delete(file) }
  forgetClocks(file)
  // After the write in flight, whose end notes its version: the file it wrote goes, and so does that note.
  void (writing.get(file) ?? Promise.resolve()).then(async () => {
    fileGone(file)
    await fsp.unlink(sideOf(file)).catch(() => {})
    return fsp.unlink(file)
  }).catch(() => {})
}

/** The file is going: nothing was written or read back that a next write could wait on. */
function forgetClocks(file: string): void {
  lastWriteAt.delete(file)
  loadedAt.delete(file)
  fileGone(file)
}

/**
 * Whether the file is still the one this process knows line by line (`held`): another process of
 * this Walnut (a start beside a stop) may have written it since.
 */
async function stillHeld(file: string, held: KeptFileRows & { ino: number }): Promise<boolean> {
  try {
    const st = await fsp.stat(file)
    return st.size === held.bytes && st.ino === held.ino
  } catch {
    return false
  }
}

/**
 * Append a step to the file that is there, never to a new one (a file forgotten or pruned since
 * the check would come back as a step with no header): false when it is gone or the write failed.
 */
async function appendStep(file: string, text: string): Promise<boolean> {
  let handle: fsp.FileHandle | undefined
  try {
    handle = await fsp.open(file, fsConstants.O_WRONLY | fsConstants.O_APPEND)
    await handle.writeFile(text)
    return true
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** The hash of the file's last SIDE_TAIL_BYTES and its size and inode, read in one small read (null: gone). */
async function copyMark(file: string): Promise<{ size: number; ino: number; tail: string } | null> {
  let handle: fsp.FileHandle | undefined
  try {
    handle = await fsp.open(file, 'r')
    const st = await handle.stat()
    const length = Math.min(SIDE_TAIL_BYTES, st.size)
    const buf = Buffer.alloc(length)
    await handle.read(buf, 0, length, st.size - length)
    return { size: st.size, ino: st.ino, tail: crypto.createHash('sha1').update(buf).digest('hex') }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** The side record of `file`, after the copy is written: the version it holds, and which copy that is. */
async function writeSide(file: string, version: string, at: number, wrote?: { bytes: number; ino: number }): Promise<void> {
  const mark = await copyMark(file)
  // Gone, or not the file this write made (another process of this Walnut wrote it since): no side record.
  if (!mark || (wrote && (mark.size !== wrote.bytes || mark.ino !== wrote.ino))) { await fsp.unlink(sideOf(file)).catch(() => {}); return }
  const side = JSON.stringify({ f: KEPT_SIDE_FORMAT, version, at, ...mark } satisfies SideRecord)
  // Not in the disk-write tally: a few hundred bytes per write of its copy, which the tally counts.
  await writeFileAtomic(sideOf(file), side, 0o600)
}

/**
 * The version the copy kept for (host, key) holds, from its side record, without loading the copy:
 * null when there is none, it is not this copy's (another size, inode or end), a write of the copy is
 * under way, or it cannot be read. A copy waiting for its write is the one in memory: its version.
 */
/** Whether the line at `at` of `file` is a copy's header or step that names `version`. */
async function namesVersionAt(file: string, at: number, version: string): Promise<boolean> {
  let handle: fsp.FileHandle | undefined
  try {
    handle = await fsp.open(file, 'r')
    const buf = Buffer.alloc(SIDE_LINE_BYTES)
    const { bytesRead } = await handle.read(buf, 0, SIDE_LINE_BYTES, at)
    const text = buf.subarray(0, bytesRead).toString('utf8')
    return (text.startsWith('{"f":') || text.startsWith('{"s":')) && text.split('\n', 1)[0]!.includes(`"version":${JSON.stringify(version)}`)
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

export async function keptVersionOnDisk(host: string, key: string): Promise<string | null> {
  let file: string
  try { file = fileOf(host, key) } catch { return null }
  const queued = pending.get(file)
  if (queued) return queued.copy.version
  if (writing.has(file)) return null
  try {
    const side = JSON.parse(await fsp.readFile(sideOf(file), 'utf8')) as Partial<SideRecord>
    if (side?.f !== KEPT_SIDE_FORMAT || typeof side.version !== 'string' || !side.version || typeof side.at !== 'number') return null
    const mark = await copyMark(file)
    if (!mark || mark.size !== side.size || mark.ino !== side.ino || mark.tail !== side.tail) return null
    // The copy's own stamp, at the line the side record names: a copy that only looks the same (an
    // inode used again, a head changed at the same length) names another version there.
    if (!(await namesVersionAt(file, side.at, side.version))) return null
    // Written meanwhile: the mark was of the file before it.
    if (writing.has(file) || pending.has(file)) return null
    return side.version
  } catch {
    return null
  }
}

/** The whole file, replaced: its rows as this process then knows them (none for a value, or when it cannot be statted). */
async function writeWhole(file: string, text: string, version: string, hashes: Uint32Array | null): Promise<(KeptFileRows & { ino: number }) | undefined> {
  await fsp.mkdir(HOST_ANSWERS_CACHE_DIR, { recursive: true })
  await writeFileAtomic(file, text, 0o600)
  const ino = hashes ? (await fsp.stat(file).catch(() => null))?.ino : undefined
  return hashes && ino !== undefined ? { version, hashes, bytes: Buffer.byteLength(text), ino } : undefined
}

function flush(file: string): Promise<void> {
  const entry = pending.get(file)
  if (!entry) return writing.get(file) ?? Promise.resolve()
  pending.delete(file)
  clearTimeout(entry.timer)
  const now = Date.now()
  lastWriteAt.set(file, now)
  loadedAt.delete(file)
  if (lastWriteAt.size > CLOCKS_MAX) forgetOldClocks(lastWriteAt, now, KEPT_DISK_WRITE_EVERY_MS)
  const before = writing.get(file) ?? Promise.resolve()
  const run = before.then(async () => {
    try {
      // Encoded now, from the rows the leader keeps: a row a consumer edited in place since makes a
      // file that is not its version, which the load drops (only the saving is lost).
      const known = rowsOnDisk.get(file)
      const held = known && await stillHeld(file, known) ? known : undefined
      let out = await encodeKept(entry.host, entry.key, entry.copy, held)
      let rows: (KeptFileRows & { ino: number }) | undefined
      // Where the line naming this version begins: the step's start, else the header's.
      let versionAt = 0
      // The change alone, after what the file holds (a crash that cuts it short costs the step:
      // the load takes the answer above it, and the next write is whole).
      if (out.append && held && await appendStep(file, out.text)) {
        rows = { version: entry.copy.version, hashes: out.hashes!, bytes: held.bytes + Buffer.byteLength(out.text), ino: held.ino }
        versionAt = held.bytes
      } else {
        // A step that did not reach the file (it is gone, or the write failed part way): the whole answer.
        if (out.append) out = await encodeKept(entry.host, entry.key, entry.copy)
        rows = await writeWhole(file, out.text, entry.copy.version, out.hashes)
      }
      fileChanged(file)
      if (out.isVersion) noteVersionOnDisk(file, entry.copy.version, rows)
      else fileGone(file)
      noteDiskWrite(file, Buffer.byteLength(out.text))
      // After the copy: a crash between the two leaves a side record of the copy before, which no longer matches it.
      if (out.isVersion) await writeSide(file, entry.copy.version, versionAt, rows).catch(() => {})
      else await fsp.unlink(sideOf(file)).catch(() => {})
    } catch (err) {
      log.session.debug('kept host answer not written to disk', { host: entry.host, error: err instanceof Error ? err.message : String(err) })
    }
  })
  writing.set(file, run)
  void run.finally(() => {
    if (writing.get(file) === run) writing.delete(file)
    if (Date.now() - lastPruneAt >= PRUNE_EVERY_MS) { lastPruneAt = Date.now(); void pruneKeptAnswers() }
  })
  return run
}

function forgetOldClocks(clocks: Map<string, number>, now: number, olderThanMs: number): void {
  for (const [file, at] of clocks) if (now - at >= olderThanMs && !pending.has(file)) clocks.delete(file)
}

/** Write every copy that is due now (the server's stop), and wait for the writes in flight. */
export async function flushKeptAnswers(): Promise<void> {
  await Promise.all([...pending.keys()].map((file) => flush(file)))
  await Promise.all([...writing.values()])
}

/** Drop copies unused for KEPT_DISK_MAX_AGE_MS, then the least recently used until the folder fits KEPT_DISK_MAX_BYTES. Never throws. */
export async function pruneKeptAnswers(opts: { maxAgeMs?: number; maxBytes?: number; now?: number } = {}): Promise<number> {
  const now = opts.now ?? Date.now()
  try {
    const out = await pruneCacheDir(HOST_ANSWERS_CACHE_DIR, {
      maxAgeMs: opts.maxAgeMs ?? KEPT_DISK_MAX_AGE_MS, maxBytes: opts.maxBytes ?? KEPT_DISK_MAX_BYTES, now,
      entry: (name) => name.endsWith('.jsonl'),
      live: (file) => pending.has(file) || writing.has(file),
      // Gone: the next answer of it is written again, and its side record goes with it.
      removed: (file) => { fileGone(file); void fsp.unlink(sideOf(file)).catch(() => {}) },
    })
    // A write cut by a crash leaves its temporary file: gone once it is surely not being written.
    const names = await fsp.readdir(HOST_ANSWERS_CACHE_DIR).catch(() => [] as string[])
    const copies = new Set(names.filter((name) => name.endsWith('.jsonl')))
    for (const name of names) {
      // A side record whose copy is gone (removed by an older Walnut, which knows no side records).
      if (name.endsWith('.ver') && !copies.has(name.replace(/\.ver$/, '.jsonl'))) {
        const file = path.join(HOST_ANSWERS_CACHE_DIR, name.replace(/\.ver$/, '.jsonl'))
        // Looked at again just before: a copy written since the listing keeps its side record.
        if (!pending.has(file) && !writing.has(file) && !(await fsp.stat(file).then(() => true, () => false))) await fsp.unlink(path.join(HOST_ANSWERS_CACHE_DIR, name)).catch(() => {})
        continue
      }
      if (!ATOMIC_TEMP_RE.test(name)) continue
      const file = path.join(HOST_ANSWERS_CACHE_DIR, name)
      const st = await fsp.stat(file).catch(() => null)
      if (st && now - st.mtimeMs > 10 * 60_000) await fsp.unlink(file).catch(() => {})
    }
    if (out.removed > 0) log.session.info('kept host answers on disk pruned', { ...out })
    return out.removed
  } catch {
    return 0
  }
}

/** Tests: forget the queued writes and their clocks; `files: true` also empties the folder (a fresh install, not a restart). */
export async function _resetKeptAnswersForTesting(o: { files?: boolean } = {}): Promise<void> {
  for (const p of pending.values()) clearTimeout(p.timer)
  pending.clear()
  await Promise.all([...writing.values(), ...loading.values()])
  writing.clear()
  loading.clear()
  lastWriteAt.clear()
  loadedAt.clear()
  lastTouchAt.clear()
  versionOnDisk.clear()
  rowsOnDisk.clear()
  rowsOnDiskWords = 0
  fileGen.clear()
  lastPruneAt = 0
  if (o.files) { try { await fsp.rm(HOST_ANSWERS_CACHE_DIR, { recursive: true, force: true }) } catch { /* none, or no folder in this test's constants */ } }
}
