/**
 * What the transcript sweep (session-projection.ts exportSessionTranscripts) remembers between
 * its once-a-minute passes, so a pass touches only what moved.
 *
 * 2026-11-24, measured on the Mac's production data (1,063 sessions: 952 stopped, 111 alive):
 * - every pass read and parsed the saved copy of EVERY stopped session (68 MB of JSON a
 *   minute) only to learn when each was exported;
 * - every pass rewrote and pushed the tail of every alive session, about 100 files and 10 MB a
 *   minute, although only `exportedAt` had changed in all 42 rewrites sampled over 30 s.
 *
 * Both are kept by the saved file's stamp (inode, size, mtime): a file anyone else rewrote or
 * removed reads as changed, so nothing here can hide a write it did not make. A tail that still
 * waits for its file (projection-cache.ts TRANSCRIPT_FILE_GAP_MS) has a name of its own instead,
 * which becomes the file's stamp once it is there and is never kept across a restart.
 *
 * 2026-11-30, the same data: the pass still READ every alive session's transcript each minute to
 * learn that nothing had changed (96 alive, 70 of them quiet for over an hour). A remote one is a
 * host answer of about 1 MB of parsed rows each time its kept copy had been pushed out of the
 * shared history budget: about 320 such answers in a server's first 10 minutes, the garbage that
 * grew the heap from 0.9 to 2 GB. So a pass first asks each host for its transcripts' keys (one
 * stat per session there, history-ready-view.ts readyKeysOf) and builds only the tails whose key
 * or row moved since their save (tailSourcesOf, sourceUnchanged). What a save was built from
 * survives a restart (the memo file), so the first pass after a deploy reads only what moved too.
 */
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { writeTextFile } from '../utils/fs.js'
import { isWaitingStamp, onTranscriptLanded, transcriptStamp } from './projection-cache.js'

/**
 * An alive session's tail is built again at least this often even when its source did not move
 * (a tail holds more than the transcript: reply threads, who sent a row). A build that finds the
 * saved tail unchanged writes nothing: it records the confirmation here (confirmedAt), and the
 * copy's reader takes that as its age.
 *
 * 2026-12-10: the confirmation used to be a rewrite of the whole saved copy only to move its
 * `exportedAt`: about 100 alive sessions of about 110 KB each, every 10 minutes, on the Mac's SSD.
 */
export const UNCHANGED_TAIL_REWRITE_MS = 10 * 60_000

/** Sessions remembered at most (a few thousand on a busy machine). */
const MEMO_MAX = 20_000

function bounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key)
  if (map.size >= MEMO_MAX) map.delete(map.keys().next().value as K)
  map.set(key, value)
}

/** The part of a saved copy the stopped-session check reads. */
export interface ArchiveHead {
  exportedAt: string
}

const heads = new Map<string, { stamp: string; head: ArchiveHead | null }>()

/**
 * The saved copy's head, parsed only when the file changed since it was last read here. Null
 * when the copy is absent or not a transcript (`parse` decides, as the full read did).
 */
export async function archiveHeadOf(
  sessionId: string,
  read: () => Promise<{ exportedAt: string } | null>,
): Promise<ArchiveHead | null> {
  await loadWritten()
  const stamp = await transcriptStamp(sessionId)
  if (stamp === null) { if (heads.delete(sessionId)) headsDirty = true; return null }
  const kept = heads.get(sessionId)
  if (kept && kept.stamp === stamp) return kept.head
  const full = await read()
  const head = full ? { exportedAt: full.exportedAt } : null
  // The stamp read before the parse: a write in between reads as changed next time.
  bounded(heads, sessionId, { stamp, head })
  headsDirty = true
  return head
}

interface WrittenTail {
  digest: string
  /** The saved copy's stamp right after this process saved it (projection-cache.ts transcriptStamp). */
  stamp: string
  /** When this tail was saved, or last built and found unchanged (its confirmation). */
  at: number
  /** What the tail was built from (tailSourcesOf), once a second build confirmed it. */
  builtFrom?: string
}
const written = new Map<string, WrittenTail>()
// The tail this memo knows by its waiting name is now the file with this stamp.
onTranscriptLanded((sessionId, token, stamp) => {
  const kept = written.get(sessionId)
  if (kept?.stamp !== token) return
  if (stamp === null) written.delete(sessionId)
  else kept.stamp = stamp
  dirty = true
})
/**
 * A source seen by one build and not yet by a second. A build may join a read that began before
 * its source was asked for (session-history.ts shares an in-flight read), so the first build from
 * a new source may hold older content: only a second build from the same source, a pass later,
 * lets the passes after it skip the read. One extra read per change, never a stale skip.
 */
const unconfirmed = new Map<string, string>()

/** Record that a build from `source` made `kept`: its source is trusted only on the second build. */
function noteBuiltFrom(sessionId: string, kept: WrittenTail, source: string | undefined): void {
  if (source === undefined) return
  if (kept.builtFrom === source) return
  if (unconfirmed.get(sessionId) === source) {
    unconfirmed.delete(sessionId)
    kept.builtFrom = source
  } else {
    bounded(unconfirmed, sessionId, source)
    delete kept.builtFrom
  }
  dirty = true
}

/** The content of a tail without its export time. */
export function tailDigest(t: { truncated: boolean; sinceReached?: boolean; messages: unknown[] }): string {
  return createHash('sha1')
    .update(JSON.stringify([t.truncated, t.sinceReached ?? null, t.messages]))
    .digest('hex')
}

/**
 * True when the tail this pass built is the one this process last saved and the file is still
 * that save: nothing to write. The build confirms the save (its `at` moves to `now`), and the
 * copy's reader takes that confirmation as its age (withConfirmedAge).
 */
export async function tailUnchanged(sessionId: string, digest: string, now = Date.now(), source?: string): Promise<boolean> {
  await loadWritten()
  const kept = written.get(sessionId)
  if (!kept || kept.digest !== digest) return false
  if ((await transcriptStamp(sessionId)) !== kept.stamp) return false
  if (now > kept.at) { kept.at = now; dirty = true }
  // The same tail from this source: once confirmed, the next pass may skip the read (sourceUnchanged).
  noteBuiltFrom(sessionId, kept, source)
  return true
}

/**
 * When the saved copy of a session's tail was last saved or confirmed unchanged by this process
 * (epoch ms), or null when the file is no longer that save (or this process does not remember
 * it: a save older than UNCHANGED_TAIL_REWRITE_MS is not kept across a restart).
 */
export async function confirmedAt(sessionId: string): Promise<number | null> {
  await loadWritten()
  const kept = written.get(sessionId)
  if (!kept) return null
  return (await transcriptStamp(sessionId)) === kept.stamp ? kept.at : null
}

/**
 * A saved copy as `read` gives it, its `exportedAt` the later of its own and confirmedAt. The
 * confirmation is taken before the read: a save landing in between gives a newer copy with an
 * older confirmation, whose own `exportedAt` is then the later one; the other order could date
 * an older copy by a newer save.
 */
export async function withConfirmedAge<T extends { exportedAt: string }>(
  sessionId: string,
  read: () => Promise<T | null>,
): Promise<T | null> {
  const at = await confirmedAt(sessionId)
  const copy = await read()
  if (!copy || at === null || !(at > (Date.parse(copy.exportedAt) || 0))) return copy
  return { ...copy, exportedAt: new Date(at).toISOString() }
}

/** After a save of the tail with `digest`, built from `source` (tailSourcesOf) when known. */
export async function noteTailWritten(sessionId: string, digest: string, now = Date.now(), source?: string): Promise<void> {
  await loadWritten()
  const stamp = await transcriptStamp(sessionId)
  dirty = true
  if (stamp === null) { written.delete(sessionId); return }
  const prior = written.get(sessionId)?.builtFrom
  const kept: WrittenTail = { digest, stamp, at: now, ...(prior !== undefined ? { builtFrom: prior } : {}) }
  bounded(written, sessionId, kept)
  noteBuiltFrom(sessionId, kept, source)
  // The sweep's own write: the head it would parse next is this content's.
  if (heads.delete(sessionId)) headsDirty = true
}

/**
 * True when the session's saved tail was built from `source` (its transcript's key on its host
 * and its row, unchanged since), the file is still that save, and the save or its last
 * confirmation is younger than UNCHANGED_TAIL_REWRITE_MS: the pass needs no read of the transcript at all. Past that age the
 * pass builds the tail as before, which also catches what a tail holds beyond the transcript
 * (the reply threads, who sent a row) within that interval.
 */
export async function sourceUnchanged(sessionId: string, source: string, now = Date.now()): Promise<boolean> {
  await loadWritten()
  const kept = written.get(sessionId)
  if (!kept || kept.builtFrom !== source || now - kept.at >= UNCHANGED_TAIL_REWRITE_MS) return false
  return (await transcriptStamp(sessionId)) === kept.stamp
}

/** Bump when buildSessionTranscript or tailDigest changes what a tail holds: a restart then rebuilds every tail at once. */
const TAIL_BUILDER_VERSION = 1

/** The projection row of an alive session, as far as a tail's source goes. */
export interface TailSourceRow {
  id: string
  last_active_at?: string
  process_status?: string
  message_count?: number
}

/** Each session's transcript key on its host (history-ready-view.ts readyKeysOf); absent when not known. */
type SourceKeys = (sessionIds: string[]) => Promise<Map<string, string>>

async function hostSourceKeys(sessionIds: string[]): Promise<Map<string, string>> {
  const [{ getSessionByClaudeId }, { readyKeysOf }] = await Promise.all([import('./session-tracker.js'), import('./history-ready-view.js')])
  const records = (await Promise.all(sessionIds.map((id) => getSessionByClaudeId(id).catch(() => null))))
    .filter((r): r is NonNullable<typeof r> => !!r)
  // A host slower than this leaves its sessions unknown for this pass: they are read as before.
  return readyKeysOf(records, { timeoutMs: 5_000 })
}
let sourceKeys: SourceKeys = hostSourceKeys

/**
 * What each alive session's tail would be built from, as one string a pass compares with the one
 * its save was built from: the transcript's key on its host (path, size, mtime, cuts) and the
 * row's activity. A session without a key this pass (no link with the capability, not a native
 * transcript, the host did not answer) is absent, and the pass reads it as before. Never throws.
 */
export async function tailSourcesOf(rows: readonly TailSourceRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (rows.length === 0) return out
  let keys: Map<string, string>
  try { keys = await sourceKeys(rows.map((r) => r.id)) } catch { return out }
  for (const r of rows) {
    const key = keys.get(r.id)
    if (key) out.set(r.id, [TAIL_BUILDER_VERSION, key, r.last_active_at ?? '', r.process_status ?? '', r.message_count ?? ''].join('\u0000'))
  }
  return out
}

// ── The saves and heads survive a restart (a deploy restarts the server about every 20 minutes) ──

const memoFile = (): string => path.join(WALNUT_HOME, 'cache', 'transcript-export-memo.json')
/** The stopped sessions' heads, in a file of their own: it changes only when a head does, the tails' file every pass. */
const headsFile = (): string => path.join(WALNUT_HOME, 'cache', 'transcript-archive-heads.json')
let loaded: Promise<void> | null = null
let dirty = false
let headsDirty = false

function loadWritten(): Promise<void> {
  loaded ??= (async () => {
    try {
      const raw = JSON.parse(await fsp.readFile(memoFile(), 'utf8')) as { tails?: Record<string, Partial<WrittenTail>> }
      for (const [sid, t] of Object.entries(raw?.tails ?? {})) {
        if (written.has(sid) || typeof t?.digest !== 'string' || typeof t.stamp !== 'string' || typeof t.at !== 'number') continue
        written.set(sid, { digest: t.digest, stamp: t.stamp, at: t.at, ...(typeof t.builtFrom === 'string' ? { builtFrom: t.builtFrom } : {}) })
      }
    } catch { /* none yet, or unreadable: every tail is built once */ }
    try {
      const raw = JSON.parse(await fsp.readFile(headsFile(), 'utf8')) as { heads?: Record<string, { stamp?: unknown; exportedAt?: unknown }> }
      const saved = raw?.heads && typeof raw.heads === 'object' && !Array.isArray(raw.heads) ? raw.heads : {}
      for (const [sid, h] of Object.entries(saved)) {
        if (heads.has(sid) || typeof h?.stamp !== 'string') continue
        if (h.exportedAt !== null && typeof h.exportedAt !== 'string') continue
        heads.set(sid, { stamp: h.stamp, head: h.exportedAt === null ? null : { exportedAt: h.exportedAt } })
      }
    } catch { /* none yet, or unreadable: every saved copy is read once */ }
  })()
  return loaded
}

/**
 * Write what the saves were built from and the stopped sessions' heads, after a pass that changed
 * them. Only the saves saved or confirmed recently enough to be skipped (UNCHANGED_TAIL_REWRITE_MS)
 * go: an older one is built again anyway. Never throws.
 */
export async function saveTranscriptExportMemo(now = Date.now()): Promise<void> {
  if (dirty) {
    dirty = false
    const tails: Record<string, WrittenTail> = {}
    // A tail only memory holds is not the file's: after a crash its session is built again.
    for (const [sid, t] of written) if (now - t.at < UNCHANGED_TAIL_REWRITE_MS && !isWaitingStamp(t.stamp)) tails[sid] = t
    if (!(await writeAtomically(memoFile(), { version: 1, tails }))) dirty = true // the next pass tries again
  }
  if (headsDirty) {
    headsDirty = false
    // Each stopped session's saved head by its file's stamp: without it the first pass after every
    // restart parsed every stopped session's saved copy (2026-12-04: 6,962 files, 284 MB of JSON,
    // about 50 restarts a day).
    const saved: Record<string, { stamp: string; exportedAt: string | null }> = {}
    for (const [sid, h] of heads) saved[sid] = { stamp: h.stamp, exportedAt: h.head?.exportedAt ?? null }
    if (!(await writeAtomically(headsFile(), { version: 1, heads: saved }))) headsDirty = true
  }
}

async function writeAtomically(file: string, value: unknown): Promise<boolean> {
  try {
    await writeTextFile(file, JSON.stringify(value), { mode: 0o600 })
    return true
  } catch {
    return false
  }
}

/** Tests: the keys a pass gets from the hosts (null: the hosts again). */
export function _setTailSourceKeysForTesting(fn: SourceKeys | null): void {
  sourceKeys = fn ?? hostSourceKeys
}

/** Tests: what a restart keeps (the memo file) and forgets (everything in memory). */
export function _restartTranscriptExportMemoForTesting(): void {
  heads.clear()
  written.clear()
  unconfirmed.clear()
  loaded = null
  dirty = false
  headsDirty = false
}

export async function _resetTranscriptExportMemoForTesting(): Promise<void> {
  _restartTranscriptExportMemoForTesting()
  sourceKeys = hostSourceKeys
  await fsp.rm(memoFile(), { force: true })
  await fsp.rm(headsFile(), { force: true })
}
