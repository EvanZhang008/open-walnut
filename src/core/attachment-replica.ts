/**
 * The Mac's side of every replica's copy of the pictures and files in the notes: each
 * host daemon (capability 'attachment-copy-v1') and the cloud companion keep the same
 * copy (providers/attachment-copy-core.ts), so a note's pictures show wherever the
 * notes do. A target that keeps no notes keeps no attachments either
 * (`hosts.<key>.keep.attachments`, on unless set false; core/host-replica.ts).
 *
 * Why a copy and not a relay to the Mac: a picture read happens in bursts (one note
 * fires 20 to 40 at once), must work while the Mac is away, and file bytes do not ride
 * the bridge (docs/reference/cloud-sync.md, "Why bulk uploads leave the bridge"). A copy
 * answers every read on the replica at disk speed and costs it the files' size once
 * (1.5 GB for the measured vault, 1,395 files); only changed files go again, found by a
 * stat cache, and each chunk is its own short request, so a damaged one costs one retry
 * and a broken upload resumes where the replica says it stopped.
 *
 * One round per target: walk the vault for the files the attachment route serves (by
 * extension, at most 50 MB each; the targets' rounds share one walk), hash what changed
 * since the last walk (read in slices: a large file never holds the loop), keep the
 * newest within the byte budget, send the manifest, then send the files the target lacks,
 * at most ROUND_BYTES a round; a round that stops there runs again 15 s later. The
 * manifest is not sent again while it stays the same and the target says it holds it.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { WALNUT_HOME } from '../constants.js'
import { notesRoot } from './notes/note-paths.js'
import { log } from '../logging/index.js'
import { MAX_UPLOAD_FRAME_BYTES } from '../providers/ssh-upload-budget.js'
import { leftOutBy } from './replication/keep-rule.js'
import { leaveOutInSteps } from './replication/left-out-steps.js'
import { moveInTwoSteps, recordMoves } from './replication/manifest-moves.js'
import { meteredWork } from './observability/work-memory.js'
import { CONFIRM_AFTER_REFUSALS, manifestKeysHashOf, refusalWarnsNow, refusedMost } from './replication/kind.js'

const MAX_FILES = 20_000
const MAX_FILE_BYTES = 50 * 1024 * 1024
/** The copy at most: the newest files within it (the measured vault is 1.5 GB). */
const BUDGET_BYTES = 8 * 1024 * 1024 * 1024
/** What one round uploads at most, so the notes rounds never wait an hour behind a first fill. */
export const ROUND_BYTES = 128 * 1024 * 1024
/** One frame the paced bulk link carries before a daemon's keepalive runs out (ssh-upload-budget.ts). */
const CHUNK_BYTES = MAX_UPLOAD_FRAME_BYTES
const PUT_TIMEOUT_MS = 60_000
const NEXT_ROUND_MS = 15_000
/** A manifest the copy refused and is held back is tried again this often. */
const REFUSED_RECHECK_MS = 6 * 60 * 60 * 1000
const MEMO_MS = 30 * 60_000

export interface AttachmentEntry { k: string; h: string; n: number; mtimeMs: number }

type Send = (cmd: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>
/** Where a round goes: a host's daemon link or the companion's door (core/host-replica.ts ReplicaTarget). */
/** `moves`: the target takes `renamed` beside the manifest (core/replication/manifest-moves.ts). */
export interface AttachmentTarget { hostKey: string; send: Send; moves?: boolean }
export interface AttachmentKeep { on: boolean; exclude: string[] }

/** A file's hash and the stat it was read at: any write, copy or swap moves size, mtime, ctime or inode. */
interface HashedFile { size: number; mtimeMs: number; ctimeMs: number; ino: number; h: string }
const statCache = new Map<string, HashedFile>()
/** The same bytes as when hashed: a copy that keeps the mtime (cp -p, rsync -t, a restore) or a
 *  rename over the file still moves ctime or the inode. */
const sameStat = (row: HashedFile, st: { size: number; mtimeMs: number; ctimeMs: number; ino: number }) =>
  row.size === st.size && row.mtimeMs === st.mtimeMs && row.ctimeMs === st.ctimeMs && row.ino === st.ino

/**
 * The stat cache, kept across restarts in cache/ (not synced, not backed up). Held in memory
 * only, every restart hashed the whole vault again on the first walk (1.5 GB measured), and the
 * Mac restarts for every land: in the live stall profiles of 2026-11-25 that sha256 was 4.3 s of
 * 395 s of loop CPU. A file is hashed again only when its stat moved (sameStat). Version 1 of
 * the file keyed by size and mtime alone and is not read.
 */
const hashesFile = () => path.join(WALNUT_HOME, 'cache', 'attachment-hashes.json')
let hashesLoaded: Promise<void> | null = null
let hashesDirty = false

function loadHashes(): Promise<void> {
  return hashesLoaded ??= (async () => {
    try {
      const parsed = JSON.parse(await fsp.readFile(hashesFile(), 'utf8')) as { v?: number; files?: Record<string, unknown> }
      if (parsed?.v !== 2 || !parsed.files || typeof parsed.files !== 'object') return
      const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
      for (const [abs, row] of Object.entries(parsed.files)) {
        if (statCache.has(abs) || !Array.isArray(row) || row.length !== 5) continue
        const [size, mtimeMs, ctimeMs, ino, h] = row as unknown[]
        if (!num(size) || !num(mtimeMs) || !num(ctimeMs) || !num(ino) || typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h)) continue
        statCache.set(abs, { size, mtimeMs, ctimeMs, ino, h })
      }
    } catch { /* none kept yet, or unreadable: the walk hashes what it finds */ }
  })()
}

/** Saves in turn: walks for targets with other folder rules may end together. */
let saving: Promise<void> = Promise.resolve()
function saveHashes(): Promise<void> {
  if (!hashesDirty) return saving
  hashesDirty = false
  const file = hashesFile()
  const body = JSON.stringify({ v: 2, files: Object.fromEntries([...statCache].map(([abs, r]) => [abs, [r.size, r.mtimeMs, r.ctimeMs, r.ino, r.h]])) })
  saving = saving.then(async () => {
    try {
      await fsp.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp-${process.pid}`
      await fsp.writeFile(tmp, body)
      await fsp.rename(tmp, file)
    } catch (err) {
      log.session.debug('attachments copy: file hashes not kept', { error: err instanceof Error ? err.message : String(err) })
    }
  })
  return saving
}

async function hashFile(abs: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(abs, { highWaterMark: 256 * 1024 })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Walks in progress: the targets' rounds a note edit starts together share one walk of the vault. */
const walking = new Map<string, Promise<AttachmentEntry[]>>()

/** Every file the attachment route serves, within the budget, in path order. */
export function attachmentEntries(exclude: string[], root = notesRoot()): Promise<AttachmentEntry[]> {
  const key = JSON.stringify([root, exclude])
  const running = walking.get(key)
  if (running) return running
  const p = walkAttachments(exclude, root).finally(() => walking.delete(key))
  walking.set(key, p)
  return p
}

async function walkAttachments(exclude: string[], root: string): Promise<AttachmentEntry[]> {
  const { isServedAttachment } = await import('../web/routes/notes-v2.js')
  const out: AttachmentEntry[] = []
  const seen = new Set<string>()
  await loadHashes()
  // A folder left out leaves its pictures and files out (replication/keep-rule.ts, the notes' own rule).
  const inFolder = leftOutBy(exclude)
  const walk = async (dir: string, relDir: string): Promise<void> => {
    let names: fs.Dirent[]
    try { names = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const d of names) {
      if (d.name.startsWith('.') || d.name.startsWith('~$')) continue
      const rel = relDir ? `${relDir}/${d.name}` : d.name
      if (inFolder(rel)) continue
      const abs = path.join(dir, d.name)
      if (d.isDirectory()) { await walk(abs, rel); continue }
      if (!d.isFile() || /\.md$/i.test(d.name) || !isServedAttachment(d.name)) continue
      let st: fs.Stats
      try { st = await fsp.stat(abs) } catch { continue }
      if (st.size > MAX_FILE_BYTES) continue
      seen.add(abs)
      let row = statCache.get(abs)
      if (!row || !sameStat(row, st)) {
        try { row = { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, h: await hashFile(abs) } } catch { continue }
        statCache.set(abs, row)
        hashesDirty = true
      }
      out.push({ k: rel, h: row.h, n: row.size, mtimeMs: row.mtimeMs })
    }
  }
  await walk(root, '')
  // A file gone since the last walk leaves the cache; one in a folder this walk left out stays (another target keeps it).
  for (const abs of statCache.keys()) {
    if (!abs.startsWith(root + path.sep) || seen.has(abs)) continue
    if (!inFolder(path.relative(root, abs).split(path.sep).join('/'))) { statCache.delete(abs); hashesDirty = true }
  }
  await saveHashes()
  out.sort((a, b) => b.mtimeMs - a.mtimeMs || a.k.localeCompare(b.k))
  const kept: AttachmentEntry[] = []
  let bytes = 0
  for (const e of out) {
    if (kept.length >= MAX_FILES || bytes + e.n > BUDGET_BYTES) break
    bytes += e.n
    kept.push(e)
  }
  if (kept.length < out.length) log.session.info('attachments copy: the copy keeps the newest files within its budget', { kept: kept.length, of: out.length })
  // In path order: a file touched without a change keeps the manifest (and its memo) as it was.
  return kept.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
}

/** Upload one file from `from`; the bytes sent, or -1 when it stopped (the next round goes on). */
async function upload(target: AttachmentTarget, root: string, e: AttachmentEntry, from: number): Promise<number> {
  const abs = path.join(root, e.k)
  let fh: fsp.FileHandle
  try { fh = await fsp.open(abs, 'r') } catch { return -1 }
  let sent = 0
  try {
    const st = await fh.stat()
    // Changed since the manifest: the next round sends the new bytes.
    if (st.size !== e.n || st.mtimeMs !== e.mtimeMs) return -1
    let offset = Math.min(Math.max(0, from), e.n)
    for (;;) {
      const len = Math.min(CHUNK_BYTES, e.n - offset)
      const buf = Buffer.alloc(len)
      if (len > 0) await fh.read(buf, 0, len, offset)
      const r = await target.send('attachments.put', { home: WALNUT_HOME, k: e.k, h: e.h, offset, data: buf.toString('base64') }, PUT_TIMEOUT_MS)
      if (r.ok !== true) {
        if (r.errorKind === 'offset' && typeof r.have === 'number' && r.have < offset) { offset = r.have; continue }
        log.session.warn('attachments copy: a file did not go', { host: target.hostKey, path: e.k, error: r.error })
        return -1
      }
      sent += len
      if (r.stored === true) return sent
      offset += len
      if (offset >= e.n) return -1
    }
  } finally {
    await fh.close()
  }
}

interface TargetState {
  memo: { hash: string; at: number } | null
  dropped: boolean
  running: boolean
  again: ReturnType<typeof setTimeout> | null
  unsupportedUntil: number
  /** The one tree's moves went with a manifest the target took (on this connection). */
  movesTaken: boolean
  /**
   * The half rule's refusals in a row of one manifest (its keys, the moves capability and the
   * exclusions): from the third it is not sent again before `until` (a recheck, or 0 once the
   * target's connection, build or box changed), as host-replica.ts holds the notes.
   */
  refused: { manifest: string; count: number; until: number } | null
  /**
   * The keep the last round was asked with. What a host keeps can change while a long fill runs or waits for
   * its next part: the files left are then another list's, and some may be no business of the host any more.
   */
  asked: AttachmentKeep | null
  /** The list the target took last on this run of the server: the only file names an older copy is told go (left-out-steps.ts). */
  taken: readonly AttachmentEntry[] | null
}
const states = new Map<string, TargetState>()
function stateOf(hostKey: string): TargetState {
  let s = states.get(hostKey)
  if (!s) { s = { memo: null, dropped: false, running: false, again: null, unsupportedUntil: 0, movesTaken: false, refused: null, asked: null, taken: null }; states.set(hostKey, s) }
  return s
}

/** `asked`: an `unchanged` round whose status step the host answered (a dropped copy's `unchanged` asks nothing). */
export interface AttachmentRoundResult { action: 'synced' | 'unchanged' | 'dropped' | 'skipped' | 'failed'; entries?: number; sent?: number; bytes?: number; more?: boolean; error?: string; asked?: boolean }

/**
 * One round of `target`'s attachments copy. `keep` is the target's keep settings
 * (config hosts.<key>.keep: on while notes and attachments are kept). Never throws;
 * one round per target at a time.
 */
export function syncAttachments(target: AttachmentTarget, keep: AttachmentKeep, root = notesRoot()): Promise<AttachmentRoundResult> {
  return meteredWork('copies attachments', () => attachmentRound(target, keep, root))
}

async function attachmentRound(target: AttachmentTarget, keep: AttachmentKeep, root: string): Promise<AttachmentRoundResult> {
  const s = stateOf(target.hostKey)
  if (!isDeepStrictEqual(s.asked, keep)) s.asked = keep
  const asked = s.asked
  if (s.running) return { action: 'skipped' }
  if (Date.now() < s.unsupportedUntil) return { action: 'skipped' }
  s.running = true
  const home = WALNUT_HOME
  try {
    if (!keep.on) {
      if (s.dropped) return { action: 'unchanged' }
      const r = await target.send('attachments.drop', { home })
      if (r.ok !== true) return { action: 'failed', error: String(r.error ?? 'refused') }
      s.dropped = true
      s.memo = null
      s.taken = null
      return { action: 'dropped' }
    }
    s.dropped = false
    const st = await target.send('attachments.status', { home })
    if (st.ok !== true) {
      // An older replica answers the command it does not know: ask again in 10 minutes.
      if (st.errorKind === 'bad_request' || st.errorKind === 'unsupported') s.unsupportedUntil = Date.now() + 10 * 60_000
      return { action: 'failed', error: String(st.error ?? 'no status') }
    }
    if (st.asOf == null || (s.memo && Date.now() - s.memo.at > MEMO_MS)) s.memo = null
    const entries = await attachmentEntries(keep.exclude, root)
    const manifest = entries.map(({ k, h, n }) => ({ k, h, n }))
    const hash = crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
    if (s.memo?.hash === hash) return { action: 'unchanged', entries: entries.length, asked: true }
    // The one tree's moves (notes_unified): a file the move put elsewhere moves in the copy too,
    // so the half rule counts only files really gone. The leader keeps no manifest per target
    // here, so the record names them; once taken they go no more on this connection.
    const renamed = target.moves && !s.movesTaken ? recordMoves(manifest) : []
    // Refused as it is three rounds in a row and nothing changed since: not sent this round. An
    // empty copy (no asOf) takes anything, so it is never held from one.
    const holdHash = crypto.createHash('sha256').update(JSON.stringify([manifestKeysHashOf(manifest), target.moves === true, keep.exclude ?? null])).digest('hex')
    if (st.asOf != null && s.refused?.manifest === holdHash && s.refused.count >= CONFIRM_AFTER_REFUSALS && Date.now() < s.refused.until) {
      return { action: 'skipped', entries: entries.length }
    }
    // `exclude`: the folders the user left out, so the copy drops them however many files they hold.
    const sync = (list: typeof manifest) => target.send('attachments.sync', { home, entries: list, asOf: Date.now(), exclude: keep.exclude, ...(renamed.length ? { renamed } : {}) })
    let reply = await sync(manifest)
    // A copy that takes no `exclude`, or only part of a long one, refused what goes by it: those files go in steps its
    // own half rule takes. What they are is walked for only then, unless this run knows what it sent.
    if (reply.ok !== true && refusedMost(reply) && keep.exclude.length) {
      const excluded = leftOutBy(keep.exclude)
      const off = (s.taken ?? await attachmentEntries([], root)).filter((e) => excluded(e.k)).map(({ k, h, n }) => ({ k, h, n }))
      reply = await leaveOutInSteps({
        refusal: reply, entries: manifest, off, sent: s.taken !== null, sync: (list) => sync(list),
        say: (level, message, data) => log.session[level](message, { host: target.hostKey, kind: 'attachments', ...data }),
      }) ?? reply
    }
    // A copy that cannot take moves refused a move: it goes in two steps its own half rule judges
    // (manifest-moves.ts bridgeEntries); a file kept under both keys is stored once, so none goes again.
    if (reply.ok !== true && refusedMost(reply) && !target.moves) {
      reply = await moveInTwoSteps({
        entries: manifest, pairs: recordMoves(manifest), sync: (list) => sync(list),
        say: (level, message, data) => log.session[level](message, { host: target.hostKey, kind: 'attachments', ...data }),
      }) ?? reply
    }
    if (reply.ok !== true) {
      if (refusedMost(reply)) {
        const count = s.refused?.manifest === holdHash ? s.refused.count + 1 : 1
        const hadRefusal = !!s.refused
        s.refused = { manifest: holdHash, count, until: Date.now() + REFUSED_RECHECK_MS }
        // The pictures have no Settings row of their own: this is where a refusal is seen.
        if (refusalWarnsNow(hadRefusal, count)) {
          log.session.warn('host replica: the host refused a picture list that removes most of its copy', { host: target.hostKey, entries: manifest.length, refusals: count })
        }
      }
      return { action: 'failed', error: String(reply.error ?? 'refused') }
    }
    s.refused = null
    s.taken = entries
    if (renamed.length) s.movesTaken = true
    const need = Array.isArray(reply.need) ? (reply.need as unknown[]).filter((k): k is string => typeof k === 'string') : []
    const have = (reply.have && typeof reply.have === 'object' ? reply.have : {}) as Record<string, unknown>
    const byKey = new Map(entries.map((e) => [e.k, e]))
    let bytes = 0
    let sent = 0
    let short = false
    for (const k of need) {
      const e = byKey.get(k)
      if (!e) { short = true; continue }
      if (bytes >= ROUND_BYTES || s.asked !== asked) { short = true; break }
      const n = await upload(target, root, e, typeof have[k] === 'number' ? have[k] as number : 0)
      if (n < 0) { short = true; continue }
      bytes += n
      sent++
    }
    s.memo = short ? null : { hash, at: Date.now() }
    if (short) scheduleAgain(target, root)
    return { action: 'synced', entries: entries.length, sent, bytes, ...(short ? { more: true } : {}) }
  } catch (err) {
    s.memo = null
    return { action: 'failed', error: err instanceof Error ? err.message : String(err) }
  } finally {
    s.running = false
    // Another keep came meanwhile: its round answered `skipped`, so it is this one's to start.
    if (s.asked !== asked) scheduleAgain(target, root)
  }
}

/** The next part of a fill, by what the host keeps by then. */
function scheduleAgain(target: AttachmentTarget, root: string): void {
  const s = stateOf(target.hostKey)
  if (s.again) return
  s.again = setTimeout(() => {
    s.again = null
    if (s.asked) void syncAttachments(target, s.asked, root).then((r) => {
      if (r.action !== 'unchanged' && r.action !== 'skipped') log.session.info('attachments copy: round', { host: target.hostKey, ...r })
    })
  }, NEXT_ROUND_MS)
  s.again.unref?.()
}

/** `hostKey` changed connection, build or box: its next round asks and sends the manifest again. */
export function forgetAttachments(hostKey: string): void {
  const s = states.get(hostKey)
  if (!s) return
  s.memo = null
  s.dropped = false
  s.unsupportedUntil = 0
  s.movesTaken = false
  // A held manifest goes once more; the count stays, so another refusal holds it again at once.
  if (s.refused) s.refused.until = 0
}

/** Tests: no state, no round armed. */
export function _resetAttachmentReplicaForTesting(): void {
  for (const s of states.values()) if (s.again) clearTimeout(s.again)
  states.clear()
  statCache.clear()
  walking.clear()
  hashesLoaded = null
  hashesDirty = false
}
