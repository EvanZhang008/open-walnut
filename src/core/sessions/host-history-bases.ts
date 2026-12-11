/**
 * The host's delta bases: the row hashes of each version it answered lately (newest last), what a
 * delta is found against (host-history-answer.ts `deltas`, host-history-delta.ts findRowDelta). Bounded
 * by rows (8 bytes each, typed arrays the version memo already holds: under 2 MB), and by versions.
 *
 * Each version belongs to the read that answered it (its owner: session, reader, arguments), and an
 * owner keeps only its newest ROW_HASH_PER_OWNER: a leader holds one version per read, the last it
 * took, so only the newest few of a read can be asked about. Past a bound, a version of an owner
 * that holds more than one goes first (the oldest such), so a quiet session keeps its one base
 * while live ones churn. 2026-12-11: clouddev's 256 versions were full 30 minutes after its server
 * restarted, with 46k of 200k rows: every poll of a live session made a version, a quiet session's
 * base was gone within minutes, and 54 reads in that half hour answered whole (59 MB on its link).
 *
 * Kept on this host's disk too (WALNUT_HOME/cache/host-history-bases.bin), so a restart of this
 * host's server (a host-server update, a crash) still answers a leader's held version as a delta.
 * The version is a hash of the answer itself, so it means the same thing after the restart; only
 * the row hashes to find the shared run were lost. 2026-12-10: after clouddev's server updated at
 * 15:49Z, every page's read of a session that had moved on answered whole (616 KB to 1 MB each, four
 * at once on the link back to the leader), and each took 19 to 27 s to arrive.
 *
 * The file is a cache, never the truth: the leader checks every rebuilt delta against the host's
 * version (host-history-delta.ts askHostRead) and reads whole on a mismatch, so a base that is
 * wrong for any reason costs one whole read, never a wrong row. Writes are coalesced
 * (BASES_WRITE_EVERY_MS) and the server's stop writes what is due (flushAnswerBases). The first
 * lookup of a version not in memory waits for the one load of the file (a few ms); a file that
 * cannot be read or is not this format is ignored. Walnut-owned bookkeeping: an older Walnut never
 * reads it.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { registerMemoryHolder } from '../observability/memory-ledger.js'
import { writeFileAtomic } from '../config-file-io.js'
import { ROW_HASH_WORDS } from './host-history-delta.js'

export const ROW_HASH_MAX_VERSIONS = 4_096
export const ROW_HASH_MAX_TOTAL = 200_000
/** The versions one read (owner) keeps: its newest, and a few before it for a leader whose last answer was lost. */
export const ROW_HASH_PER_OWNER = 3
/**
 * A read whose one version nobody asked about or answered for this long (a session long over) goes
 * first past a bound, before a live read gives up the versions before its newest.
 */
export const ROW_HASH_SINGLE_IDLE_MS = 6 * 3600_000
/** The file format; a file with any other is ignored. */
export const BASES_FORMAT = 1
/** How the row hashes were made (host-history-delta.ts putRowHash): bases of another scheme are ignored. */
export const ROW_HASH_SCHEME = 'sha1-64'
/** A change is written at most this often (and at the server's stop): a crash costs at most this much of it. */
export const BASES_WRITE_EVERY_MS = 30_000
/** The first write after a change waits this long, so the answers of a burst are written once. */
export const BASES_FIRST_WRITE_MS = 2_000

/** `at`: when it was last answered, confirmed or used as a base (kept in the file, so a restart keeps it). */
interface Base { hashes: Uint32Array; owner: string; at: number }
const answeredRows = new Map<string, Base>()
let answeredRowsTotal = 0
/** How many versions each owner holds now. */
const ownerCount = new Map<string, number>()
registerMemoryHolder({ name: 'host-history.row-hashes', budgetBytes: ROW_HASH_MAX_TOTAL * ROW_HASH_WORDS * 4, read: () => ({ entries: answeredRows.size, chars: answeredRowsTotal * ROW_HASH_WORDS * 4 }) })

const basesFile = (): string => path.join(WALNUT_HOME, 'cache', 'host-history-bases.bin')

/**
 * The file: a 4-byte length (little-endian), a JSON header of that length ({ f, h, versions: [[version,
 * rows, owner, at], ...] }, oldest first), then each version's row hashes in that order, as this machine's
 * Uint32Array bytes (the file never leaves the machine). No row data passes through JSON, so a load
 * is one small parse and a copy. `owner` is a short hash of the read and `at` its last use (both
 * absent in files written before them: each such version is its own owner, used at its load; a
 * reader before them ignores them).
 */
function encodeBases(): Buffer {
  const versions: Array<[string, number, string, number]> = []
  const parts: Buffer[] = []
  for (const [v, { hashes: h, owner, at }] of answeredRows) {
    versions.push([v, h.length / ROW_HASH_WORDS, owner, at])
    parts.push(Buffer.from(h.buffer, h.byteOffset, h.byteLength))
  }
  const header = Buffer.from(JSON.stringify({ f: BASES_FORMAT, h: ROW_HASH_SCHEME, versions }))
  const size = Buffer.alloc(4)
  size.writeUInt32LE(header.length, 0)
  return Buffer.concat([size, header, ...parts])
}

/** The entries of a file encodeBases wrote, oldest first; null for any other file. */
function decodeBases(buf: Buffer): Array<[string, Uint32Array, string, number | undefined]> | null {
  if (buf.length < 4) return null
  const headerLength = buf.readUInt32LE(0)
  if (headerLength > buf.length - 4) return null
  let header: { f?: unknown; h?: unknown; versions?: unknown }
  try { header = JSON.parse(buf.subarray(4, 4 + headerLength).toString('utf8')) as typeof header } catch { return null }
  if (!header || header.f !== BASES_FORMAT || header.h !== ROW_HASH_SCHEME || !Array.isArray(header.versions)) return null
  const out: Array<[string, Uint32Array, string, number | undefined]> = []
  let at = 4 + headerLength
  for (const item of header.versions) {
    if (!Array.isArray(item) || typeof item[0] !== 'string' || !Number.isInteger(item[1]) || (item[1] as number) < 1) return null
    const bytes = (item[1] as number) * ROW_HASH_WORDS * 4
    if (at + bytes > buf.length) return null
    // A copy aligned for the typed array (the file's offset may not be).
    const hashes = new Uint32Array(bytes / 4)
    new Uint8Array(hashes.buffer).set(buf.subarray(at, at + bytes))
    // A file from before owners: each version is its own owner (never evicted for another's sake).
    // `at` from before it (or a clock that ran back past it): used at its load.
    const usedAt = typeof item[3] === 'number' && Number.isFinite(item[3]) && item[3] <= Date.now() ? item[3] : undefined
    out.push([item[0], hashes, typeof item[2] === 'string' ? item[2] : `v:${item[0]}`, usedAt])
    at += bytes
  }
  return at === buf.length ? out : null
}

let loading: Promise<void> | null = null
let dirty = false
let writeTimer: ReturnType<typeof setTimeout> | null = null
let lastWriteAt = 0
let writing: Promise<void> = Promise.resolve()

function drop(version: string): void {
  const b = answeredRows.get(version)
  if (!b) return
  answeredRows.delete(version)
  answeredRowsTotal -= b.hashes.length / ROW_HASH_WORDS
  const n = (ownerCount.get(b.owner) ?? 1) - 1
  if (n > 0) ownerCount.set(b.owner, n)
  else ownerCount.delete(b.owner)
}

/** `usedAt`: when it was last used, for a version that comes back (the file, a merge); else now. */
function put(version: string, hashes: Uint32Array, owner: string, usedAt?: number): void {
  const now = Date.now()
  const had = answeredRows.get(version)
  if (had) {
    // Newest last: a version answered again is moved to the end, never counted twice.
    answeredRows.delete(version)
    had.at = now
    answeredRows.set(version, had)
    return
  }
  answeredRows.set(version, { hashes, owner, at: usedAt ?? now })
  answeredRowsTotal += hashes.length / ROW_HASH_WORDS
  const mine = (ownerCount.get(owner) ?? 0) + 1
  ownerCount.set(owner, mine)
  // This read's oldest past its own few (a live session's poll makes a version every turn).
  if (mine > ROW_HASH_PER_OWNER) {
    for (const [v, b] of answeredRows) if (b.owner === owner) { drop(v); break }
  }
  while (answeredRows.size > ROW_HASH_MAX_VERSIONS || answeredRowsTotal > ROW_HASH_MAX_TOTAL) {
    // First the oldest lone version idle for ROW_HASH_SINGLE_IDLE_MS (a session long over), then the
    // oldest version of a read that holds more than one, then the oldest of all.
    let idleSingle: string | undefined
    let ofMany: string | undefined
    let oldest: string | undefined
    for (const [v, b] of answeredRows) {
      if (v === version) continue
      oldest ??= v
      const many = (ownerCount.get(b.owner) ?? 0) > 1
      if (many) ofMany ??= v
      else if (now - b.at >= ROW_HASH_SINGLE_IDLE_MS) { idleSingle = v; break }
    }
    const victim = idleSingle ?? ofMany ?? oldest
    if (victim === undefined) break
    drop(victim)
  }
}

const usable = (hashes: Uint32Array | undefined): hashes is Uint32Array => {
  const rows = hashes ? hashes.length / ROW_HASH_WORDS : 0
  return rows > 0 && rows <= ROW_HASH_MAX_TOTAL
}

/** The owner of a read's versions: a short hash of its session, reader and arguments (they never leave the host). */
export function baseOwnerOf(sid: string, member: string, args: readonly unknown[]): string {
  return crypto.createHash('sha1').update(`${sid}\u0000${member}\u0000${JSON.stringify(args)}`).digest('base64url').slice(0, 16)
}

/**
 * A version this host just answered (or confirmed `same`) for `owner` (baseOwnerOf): its rows'
 * hashes are a base for the next delta.
 */
export function noteAnswered(version: string, hashes: Uint32Array | undefined, owner: string = `v:${version}`): void {
  if (!usable(hashes)) return
  const isNew = !answeredRows.has(version)
  put(version, hashes, owner)
  // A new version is written soon. One answered again (a `same`) only moves to the newest end: that
  // order goes with the next write or the server's stop (what a restart loads, and evicts from the
  // oldest end), never a write of its own for every poll of an idle session.
  if (isNew) markDirty()
  else dirty = true
}

/**
 * The row hashes of `version` when this host answered it lately (this run, or the one before its
 * restart). A version found is a base in use: it moves to the newest end, so a leader whose answers
 * since were lost (a burst of timeouts on a slow link) still gets a delta of the one it holds.
 */
export async function answeredRowsOf(version: string): Promise<Uint32Array | undefined> {
  if (!answeredRows.has(version)) await loadBases()
  const b = answeredRows.get(version)
  if (!b) return undefined
  put(version, b.hashes, b.owner)
  dirty = true
  return b.hashes
}

/** Read the file once: the bases the server before this one kept. A version answered meanwhile stays newer. */
function loadBases(): Promise<void> {
  loading ??= (async () => {
    let entries: Array<[string, Uint32Array, string, number | undefined]> | null = null
    try { entries = decodeBases(await fsp.readFile(basesFile())) } catch { return }
    if (!entries) return
    // Older ones first, then the ones this run answered already, so those stay the newest.
    const mine = [...answeredRows]
    answeredRows.clear()
    answeredRowsTotal = 0
    ownerCount.clear()
    for (const [v, h, owner, usedAt] of entries) if (usable(h)) put(v, h, owner, usedAt)
    for (const [v, b] of mine) {
      drop(v)
      put(v, b.hashes, b.owner, b.at)
    }
  })()
  return loading
}

function markDirty(): void {
  dirty = true
  if (writeTimer) return
  const wait = Math.max(BASES_FIRST_WRITE_MS, lastWriteAt + BASES_WRITE_EVERY_MS - Date.now())
  writeTimer = setTimeout(() => { writeTimer = null; void flushAnswerBases() }, wait)
  writeTimer.unref?.()
}

/** Write the bases now if they changed since the last write (the server's stop calls it). */
export function flushAnswerBases(): Promise<void> {
  if (writeTimer) { clearTimeout(writeTimer); writeTimer = null }
  if (!dirty) return writing
  dirty = false
  lastWriteAt = Date.now()
  writing = writing.then(async () => {
    // What the server before kept is merged first: a version it answered may be the one a leader holds.
    await loadBases()
    await fsp.mkdir(path.dirname(basesFile()), { recursive: true, mode: 0o700 })
    await writeFileAtomic(basesFile(), encodeBases(), 0o600)
  }).catch(() => { dirty = true; markDirty() })
  return writing
}

/**
 * Tests: forget the answered versions' row hashes. `restartOnly`: as a restart of this server does
 * (the memory goes, the file stays, and the next lookup loads it; flush first, as the stop does);
 * otherwise the file goes too, as for a host that never kept one.
 */
export function _forgetAnswerBasesForTesting(o: { restartOnly?: boolean } = {}): void {
  if (writeTimer) { clearTimeout(writeTimer); writeTimer = null }
  answeredRows.clear()
  answeredRowsTotal = 0
  ownerCount.clear()
  dirty = false
  lastWriteAt = 0
  if (o.restartOnly === true) { loading = null; return }
  // Nothing to load, and the file goes after any write still running.
  loading = Promise.resolve()
  writing = writing.then(() => fsp.rm(basesFile(), { force: true })).catch(() => {})
}
