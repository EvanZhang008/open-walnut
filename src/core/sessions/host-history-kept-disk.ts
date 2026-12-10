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
 * value that is not rows is one line, so only small ones are kept). Only the readers a page polls and
 * the byte ranges of older pages are kept (KEPT_ON_DISK): a one-off read is never asked again.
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
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { HOST_ANSWERS_CACHE_DIR } from '../../constants.js'
import { log } from '../../logging/index.js'
import { noteDiskWrite, noteDiskWriteSkipped } from '../observability/disk-writes.js'
import { pruneCacheDir } from '../cache-dir-prune.js'
import { ATOMIC_TEMP_RE, writeFileAtomic } from '../config-file-io.js'
import type { HistoryWire, HistoryWireHead } from './host-history-answer.js'
import { ONE_OFF_READS, versionHash, versionOf, versionOfRows, versionOfValueJson } from './host-history-delta.js'

/** The file format; a file with any other is dropped. */
export const KEPT_DISK_FORMAT = 1
/** An answer of rows larger than this (characters of its JSON) is not written: loading it back would cost more than it saves. */
export const KEPT_DISK_MAX_CHARS = 8 * 1024 * 1024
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
/** How much JSON is made or read between two turns of the event loop. */
const SLICE_CHARS = 1024 * 1024
/** A clock map past this many files forgets the ones it no longer needs. */
const CLOCKS_MAX = 2_000

/** Whether a reader's answers are kept on disk: the ones a page polls, and the byte ranges older pages read again. */
export function keptOnDisk(member: string): boolean {
  return !ONE_OFF_READS.has(member) || member === 'readSessionHistoryRange'
}

export interface KeptOnDisk { version: string; chars: number; wire: HistoryWire }
/** A copy loaded back, with when it was last used (written, or confirmed by the host's `same`). */
export interface LoadedKept extends KeptOnDisk { usedAt: number }

interface Header { f: number; host: string; key: string; version: string; chars: number; head: HistoryWireHead; value?: unknown; rows?: number }

const fileOf = (host: string, key: string): string =>
  path.join(HOST_ANSWERS_CACHE_DIR, `${crypto.createHash('sha1').update(`${host}\u0000${key}`).digest('hex')}.jsonl`)
const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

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
function fileGone(file: string): void {
  versionOnDisk.delete(file)
  fileChanged(file)
}
function noteVersionOnDisk(file: string, version: string): void {
  versionOnDisk.delete(file)
  versionOnDisk.set(file, version)
  // The oldest go first: forgetting one costs at most one write of what the file holds.
  if (versionOnDisk.size > CLOCKS_MAX) versionOnDisk.delete(versionOnDisk.keys().next().value!)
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
  try {
    usedAt = (await fsp.stat(file)).mtimeMs
    text = await fsp.readFile(file, 'utf8')
  } catch {
    return null
  }
  try {
    const copy = await decode(text, host, key)
    if (copy) {
      // The file holds this copy: its next write is due an interval from now, as after a write
      // (the stop before a restart wrote it, and the first poll after the start changes it).
      if (fileGen.get(file) === gen) noteVersionOnDisk(file, copy.version)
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
  void (writing.get(file) ?? Promise.resolve()).then(() => { fileGone(file); return fsp.unlink(file) }).catch(() => {})
}

/** The file is going: nothing was written or read back that a next write could wait on. */
function forgetClocks(file: string): void {
  lastWriteAt.delete(file)
  loadedAt.delete(file)
  fileGone(file)
}

async function decode(text: string, host: string, key: string): Promise<KeptOnDisk | null> {
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const header = JSON.parse(lines[0] ?? 'null') as Header | null
  if (!header || header.f !== KEPT_DISK_FORMAT || header.host !== host || header.key !== key || typeof header.version !== 'string') return null
  if (header.head.k === 'v') {
    if (lines.length !== 1) return null
    const json = JSON.stringify(header.value ?? null)
    if (versionOfValueJson(json) !== header.version) return null
    return { version: header.version, chars: header.chars, wire: { k: 'v', value: header.value ?? null } }
  }
  if (header.rows !== lines.length - 1) return null
  const rows: unknown[] = new Array(header.rows)
  let slice = 0
  for (let i = 1; i < lines.length; i++) {
    rows[i - 1] = JSON.parse(lines[i]!)
    slice += lines[i]!.length
    if (slice >= SLICE_CHARS) { slice = 0; await yieldLoop() }
  }
  const head = header.head
  // The rows must be the ones the host hashed for this version (a file written after a consumer edited
  // a kept row in place, or cut short, is not), else the host's `same` would serve rows it never sent.
  if (await versionOfRows(head, rows as never) !== header.version) return null
  return { version: header.version, chars: header.chars, wire: { ...head, rows } as HistoryWire }
}

/** The file's text, and whether what it holds is the copy's version (the host's hash of it, as decode checks). */
async function encode(host: string, key: string, copy: KeptOnDisk): Promise<{ text: string; isVersion: boolean }> {
  const { wire } = copy
  if (wire.k === 'v') {
    const value = wire.value ?? null
    const text = `${JSON.stringify({ f: KEPT_DISK_FORMAT, host, key, version: copy.version, chars: copy.chars, head: { k: 'v' }, value } satisfies Header)}\n`
    return { text, isVersion: versionOfValueJson(JSON.stringify(value)) === copy.version }
  }
  const { rows, ...head } = wire
  const parts = [JSON.stringify({ f: KEPT_DISK_FORMAT, host, key, version: copy.version, chars: copy.chars, head: head as HistoryWireHead, rows: rows.length } satisfies Header)]
  const hash = versionHash(JSON.stringify(head))
  let slice = 0
  for (const row of rows) {
    const one = JSON.stringify(row)
    parts.push(one)
    hash.update('\n').update(one)
    slice += one.length
    if (slice >= SLICE_CHARS) { slice = 0; await yieldLoop() }
  }
  return { text: `${parts.join('\n')}\n`, isVersion: versionOf(hash) === copy.version }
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
      const { text, isVersion } = await encode(entry.host, entry.key, entry.copy)
      await fsp.mkdir(HOST_ANSWERS_CACHE_DIR, { recursive: true })
      await writeFileAtomic(file, text, 0o600)
      fileChanged(file)
      if (isVersion) noteVersionOnDisk(file, entry.copy.version)
      else fileGone(file)
      noteDiskWrite(file, Buffer.byteLength(text))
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
      // Gone: the next answer of it is written again.
      removed: fileGone,
    })
    // A write cut by a crash leaves its temporary file: gone once it is surely not being written.
    for (const name of await fsp.readdir(HOST_ANSWERS_CACHE_DIR).catch(() => [] as string[])) {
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
  fileGen.clear()
  lastPruneAt = 0
  if (o.files) { try { await fsp.rm(HOST_ANSWERS_CACHE_DIR, { recursive: true, force: true }) } catch { /* none, or no folder in this test's constants */ } }
}
