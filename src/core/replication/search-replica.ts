/**
 * The primary's side of the followers' copies of the search index
 * (docs/plan/walnut-control-plane.md "The companion's copy of the search
 * index"; a follower's side is search-replica-store.ts). A follower is any
 * other Walnut server: the cloud companion, or a server on a host
 * (replica-targets.ts lists them and carries each one's requests).
 *
 * One round per follower, up to three steps over its /bridge/replica (kind
 * 'search'):
 *   status  the setting (`search.companion_semantic`), this Mac's model and
 *           its digest; the follower answers whether its copy is on and its
 *           own digest. Off, or the digests equal: the round ends there.
 *   sync    the docs' keys and values → the keys the follower lacks. Once
 *           both sides matched, only what changed since (and the keys removed
 *           since); the whole manifest (under 1 MB for 12k docs) only when that
 *           is unknown or did not bring the follower level.
 *   put     those docs with their vectors, about 256 KB per request; the last
 *           one carries the digest, so the follower knows it is complete.
 *
 * A doc's value is its content hash and its vector state, kept in memory and
 * refreshed only for the docs a write touched (the index's change listener):
 * a round with nothing new reads no index row. The whole table is walked once
 * after boot and then hourly, in small slices, because reading a doc's hash
 * reads its body's overflow pages (3 s for 12k docs cold, in one go). That map
 * is shared; what each follower last matched, its rest after an older build
 * and its status are kept per follower. Followers go one after another, so a
 * first copy (about 126 MB gzipped) is never sent to two at once.
 */

import { meteredWork } from '../observability/work-memory.js'
import { WALNUT_HOME } from '../../constants.js'
import { notesRoot } from '../notes/note-paths.js'
import { log } from '../../logging/index.js'
import type { SearchIndex } from '../../lib/hybrid-search/index.js'
import { isFollower, type FollowerKind } from '../server-role.js'
import type { ReplicaTarget } from './replica-targets.js'
import { refOfReplicaKey, replicaKey } from '../search/replica-refs.js'
import { sha12 } from './kind.js'
import { DigestMap } from './search-digest.js'
import { localFaultSince, noteLocalFault, noteLocalFaultEnded, noteRoundFailure, noteRoundReached, noteWriteTaken } from './round-outage.js'
import { companionKeepOf } from './companion-keep.js'
import { searchNoteKeyPrefix } from './search-replica-keep.js'
import { onHostPrivacyChange } from './host-private.js'
import { RULE_RESTARTS, RULE_RESTLESS, ruleWord, underRule } from './rule-gate.js'
import { searchCopyBegins, searchCopyFilterFor, type SearchCopyFilterDeps } from './search-copy-filter.js'
import { createSearchEmbedLeader } from './search-embed-leader.js'
import { setSearchEmbedElsewhere } from '../search/embed-elsewhere.js'
import {
  companionSearchMode, manifestValue, type CompanionSearchMode, type CompanionSearchReason, type WireDoc,
} from './search-replica-wire.js'

const ROUND_MS = 2 * 60_000
const FIRST_ROUND_MS = 60_000
const CONFIG_ROUND_MS = 3_000
const FULL_SCAN_MS = 60 * 60_000
/** Rows per slice of the full walk: a cold slice reads its long bodies' overflow pages (64 rows: 72 ms worst on the real 12k-doc index). */
const SCAN_SLICE = 32
/**
 * A put's size. A relay to a host ends the connection under an upload every couple of MB
 * (2026-11-12), and a put cut partway is lost whole: at the paced 10 to 20 KB/s a 1 MB put was
 * in flight 50 s, half the life of the connection. What a put stored stays stored.
 */
const PUT_BATCH_BYTES = 256 * 1024
const PUT_TIMEOUT_MS = 60_000
/**
 * Docs a round exports in one read on the index's export worker; the round yields (pause) between.
 * 16: on the Mac a cold doc read on the loop took up to 572 ms after a wake (its stall lines of
 * 2026-12-16), so a batch is estimated at up to 16 x 572 ms, about 9 s, against the read's 30 s
 * deadline (index.ts EXPORT_READ_DEADLINE_MS); an estimate, the export worker was not timed on the
 * Mac. Its one read snapshot, which holds the WAL's checkpoint back, stays as short. Measured on
 * clouddev: 16 cold docs in 0.4 to 0.6 s on the export worker, its start included.
 */
export const EXPORT_BATCH = 16
/** A follower that does not know kind 'search' is asked again after this. */
const UNSUPPORTED_REST_MS = 30 * 60_000

export interface SearchReplicaDeps extends SearchCopyFilterDeps {
  /** This Mac's index, or null when it has none (search off). */
  index: () => SearchIndex | null
  /** Its semantic lane's model; null = keyword only, nothing worth copying. */
  model: () => string | null
  home: string
  mode: () => Promise<CompanionSearchMode>
  /** The followers to keep level, in the order Settings lists them. */
  targets: () => ReplicaTarget[]
  /** Wait between slices of a walk (the event loop's turn). */
  pause?: () => Promise<void>
  /**
   * The least time between two synced rounds of one follower (0 or absent: every round).
   * A host follower rests HOST_REST_MS: its copy answers searches only while the Mac is
   * away, and a session's doc goes whole with every vector each time it changes, which
   * every 2 minutes kept its stream to the host at the paced rate (2026-11-12).
   */
  restMs?: (target: ReplicaTarget) => number
  now?: () => number
}

/** How long a host follower's copy may lag behind after a synced round. */
export const HOST_REST_MS = 10 * 60_000

/** A follower's rest: a host's copy may lag HOST_REST_MS; the companion's (HTTPS, no relay) none. */
export function searchReplicaRestFor(target: Pick<ReplicaTarget, 'kind'>): number {
  return target.kind === 'companion' ? 0 : HOST_REST_MS
}

/** What Settings shows about one follower's copy. */
export interface FollowerSearchStatus {
  id: string
  kind: FollowerKind
  label: string
  mode: CompanionSearchMode
  state: 'unavailable' | 'unsupported' | 'mac-keyword-only' | 'off' | 'memory' | 'model' | 'syncing' | 'ready' | 'error'
  reason?: CompanionSearchReason
  totalMb?: number
  /** Absent from an older follower. */
  cpus?: number
  needMb?: number
  autoMinMb?: number
  docs?: number
  vectored?: number
  /** Docs still to send in the round in flight. */
  pending?: number
  syncedAt?: number | null
  checkedAt: number
  error?: string
  /** The copy waits for this machine, which could not read the docs to copy (its export worker) since then; `error` says why. */
  waitingSince?: number
}

interface FollowerState {
  /** What the follower held the last time both digests matched (key → value). */
  confirmed: Map<string, string> | null
  unsupportedUntil: number
  status: FollowerSearchStatus | null
  /** When its last round synced (0: none yet, or the last one failed). */
  syncedAt: number
  /** It matches the docs left out by the hash of their keys (its status says so). */
  dropByHash: boolean
  /** What the rule kept off it when it last took its copy whole (rule-gate.ts ruleWord; '': nothing, or not known). */
  rule: string
}

const followers = new Map<string, FollowerState>()

function stateOf(id: string): FollowerState {
  let s = followers.get(id)
  if (!s) {
    s = { confirmed: null, unsupportedUntil: 0, status: null, syncedAt: 0, dropByHash: false, rule: '' }
    followers.set(id, s)
  }
  return s
}

/** Every follower's last round, for Settings; one that left the list is gone. */
export function followerSearchStatuses(targets?: ReplicaTarget[]): FollowerSearchStatus[] {
  const order = targets?.map((t) => t.id) ?? [...followers.keys()]
  const out: FollowerSearchStatus[] = []
  for (const id of order) {
    const st = followers.get(id)?.status
    if (st) out.push(st)
  }
  return out
}

const map = new DigestMap()
let mapBuiltAt = 0
let allDirty = true
const dirty = new Set<number>()

/** The index's change listener. */
export function noteSearchDocChange(docId: number | null): void {
  if (docId === null) allDirty = true
  else dirty.add(docId)
}

const defaultPause = () => new Promise<void>((resolve) => setImmediate(resolve))

async function refreshMap(index: SearchIndex, home: string, pause: () => Promise<void>): Promise<void> {
  if (allDirty || Date.now() - mapBuiltAt >= FULL_SCAN_MS) {
    allDirty = false
    dirty.clear()
    const seen = new Set<number>()
    for (let after = 0; ;) {
      const rows = index.replica.states(after, SCAN_SLICE)
      if (rows.length === 0) break
      for (const r of rows) {
        const key = replicaKey(r.kind, r.ref, home)
        if (!key) continue
        map.set(r.id, key, manifestValue(r.hash, r.vec))
        seen.add(r.id)
      }
      after = rows[rows.length - 1]!.id
      await pause()
    }
    for (const e of map.entries()) if (!seen.has(e.id)) map.delete(e.id)
    mapBuiltAt = Date.now()
    return
  }
  if (dirty.size === 0) return
  const ids = [...dirty]
  dirty.clear()
  for (let i = 0; i < ids.length; i += SCAN_SLICE) {
    const slice = ids.slice(i, i + SCAN_SLICE)
    const found = new Set<number>()
    for (const r of index.replica.statesOf(slice)) {
      const key = replicaKey(r.kind, r.ref, home)
      if (!key) continue
      map.set(r.id, key, manifestValue(r.hash, r.vec))
      found.add(r.id)
    }
    for (const id of slice) if (!found.has(id)) map.delete(id)
    await pause()
  }
}

class StepFailed extends Error {
  /** `answered`: the follower's own reply carried the error (round-outage.ts reads it as a fault, never a wait). */
  constructor(readonly outcome: 'failed' | 'unsupported', message: string, readonly answered = false) { super(message) }
}

async function step(target: ReplicaTarget, payload: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> {
  const r = await target.post({ kind: 'search', ...payload }, timeoutMs ? { timeoutMs } : undefined)
  if (r.ok) {
    if (r.reply.ok !== true) throw new StepFailed('failed', typeof r.reply.error === 'string' ? r.reply.error : 'refused', true)
    return r.reply
  }
  // An older follower: the route answers 400 for an op or kind it does not know.
  if (r.error === 'unknown_op' || r.error === 'unknown_kind') throw new StepFailed('unsupported', r.error)
  throw new StepFailed(r.outcome, r.error ?? (r.status ? `HTTP ${r.status}` : r.outcome))
}

function toWire(doc: ReturnType<SearchIndex['replica']['exportDocs']>[number], key: string, value: string): WireDoc {
  return {
    k: key, h: value, title: doc.title, summary: doc.summary, note: doc.note, meta: doc.meta,
    updatedAt: doc.updatedAt, hash: doc.hash, idents: doc.idents,
    ...(doc.names?.length ? { names: doc.names } : {}),
    vectors: doc.vectors.map((v) => ({ s: v.seq, b: v.vec.toString('base64'), ...(v.pkey ? { p: v.pkey } : {}) })),
  }
}

function wireBytes(doc: WireDoc): number {
  let n = 200 + doc.title.length + doc.summary.length + doc.note.length + doc.meta.length + doc.k.length
  for (const t of doc.idents) n += t.length + 3
  for (const t of doc.names ?? []) n += t.length + 3
  for (const v of doc.vectors) n += v.b.length + 12 + (v.p ? v.p.length + 7 : 0)
  return n
}

/** One manifest step and the puts it asks for; the last put carries the digest. */
async function sendManifest(
  deps: SearchReplicaDeps,
  target: ReplicaTarget,
  fs: FollowerState,
  index: SearchIndex,
  snapshot: Map<string, string>,
  digest: string,
  whole: boolean,
  pause: () => Promise<void>,
  dropped: ReadonlySet<string>,
): Promise<{ need: number; sent: number; removed: number; inSync: boolean; kb: number }> {
  let payload: Record<string, unknown>
  if (whole || !fs.confirmed) {
    payload = { op: 'sync', entries: [...snapshot].map(([k, h]) => ({ k, h })) }
    // The docs this follower's choice leaves out go even when they are most of its copy. Which of them it holds is not
    // known here, so a follower that can match them is told no name of one it never had.
    if (dropped.size > 0) Object.assign(payload, fs.dropByHash ? { dropHashes: [...dropped].map(sha12) } : { drop: [...dropped] })
  } else {
    const was = fs.confirmed
    const entries = [...snapshot].filter(([k, h]) => was.get(k) !== h).map(([k, h]) => ({ k, h }))
    const removes = [...was.keys()].filter((k) => !snapshot.has(k))
    payload = { op: 'sync', partial: true, entries, removes }
    const drop = removes.filter((k) => dropped.has(k))
    if (drop.length > 0) payload.drop = drop
  }
  let up = Buffer.byteLength(JSON.stringify(payload))
  const synced = await step(target, payload)
  const need = Array.isArray(synced.need) ? (synced.need as unknown[]).filter((k): k is string => typeof k === 'string') : []
  const removed = Number(synced.removed) || 0
  fs.status = { ...fs.status!, pending: need.length }
  let sent = 0
  let inSync = false
  let batch: WireDoc[] = []
  let bytes = 0
  const flush = async (last: boolean): Promise<void> => {
    if (batch.length === 0 && !last) return
    const r = await step(target, { op: 'put', docs: batch, ...(last ? { digest } : {}) }, PUT_TIMEOUT_MS)
    sent += Number(r.stored) || 0
    up += bytes
    if (last) inSync = r.inSync === true
    batch = []
    bytes = 0
    fs.status = { ...fs.status!, pending: Math.max(0, need.length - sent) }
  }
  // EXPORT_BATCH docs a read, on the index's export worker (index.ts exportOffLoop): read here, a
  // doc's rows with their pages out of the OS cache held the loop up to 245 ms (2026-12-11 to 14).
  // A read the worker cannot do rejects: the round ends there (its docs not yet put are dropped,
  // no digest goes) and the next round sends what the follower still needs.
  for (let at = 0; at < need.length; at += EXPORT_BATCH) {
    // Another machine may hold less from now on: it goes first, and this one's rest after it (what was put stays).
    if (yields) return { need: need.length, sent, removed, inSync: false, kb: Math.round(up / 1024) }
    const wanted: Array<{ key: string; value: string; kind: string; ref: string }> = []
    for (const key of need.slice(at, at + EXPORT_BATCH)) {
      const ref = refOfReplicaKey(key, deps.home)
      const value = snapshot.get(key)
      if (ref && value) wanted.push({ key, value, ...ref })
    }
    const docs = await index.replica.exportDocsOffLoop(wanted.map(({ kind, ref }) => ({ kind, ref })))
    // A worker read docs: a fault of no worker starting ends. An export of no keys reads nothing on
    // a worker, so it proves nothing.
    if (wanted.length > 0) noteLocalFaultEnded(log.memory, MACHINE_FAULT)
    const byRef = new Map(docs.map((d) => [`${d.kind}\u0000${d.ref}`, d]))
    for (const w of wanted) {
      const doc = byRef.get(`${w.kind}\u0000${w.ref}`)
      if (!doc) continue // removed since the manifest: the next round says so
      const wire = toWire(doc, w.key, w.value)
      const size = wireBytes(wire)
      if (batch.length > 0 && bytes + size > PUT_BATCH_BYTES) {
        await flush(false)
        // A put that answers at once (a follower on this machine) resolves in a microtask: without a
        // turn of the loop between puts, a whole batch's conversions and puts ran in one turn.
        await pause()
      }
      batch.push(wire)
      bytes += size
    }
    if (at + EXPORT_BATCH < need.length) await pause()
  }
  await flush(true)
  return { need: need.length, sent, removed, inSync, kb: Math.round(up / 1024) }
}

type RoundOutcome =
  | { action: 'unavailable' | 'unsupported' | 'keyword-only' | 'off' | 'in-sync' | 'resting' }
  | { action: 'synced'; need: number; sent: number; removed: number; inSync: boolean }
  /**
   * `local`: this machine failed (its export worker), not the follower, and why (search-reader.ts
   * SearchWorkerError). 'unavailable' (no worker can start) fails every follower alike, so the
   * round's others wait for the next round; 'failed' or 'late' was one read of this follower's
   * docs, and the others run their rounds.
   */
  | { action: 'failed'; error: string; local?: LocalFaultReason }

export type SearchReplicaRoundResult = { target: string } & RoundOutcome

type LocalFaultReason = 'unavailable' | 'failed' | 'late'

/** The outage scope of a fault of this machine that fails every follower (no export worker can start). */
const MACHINE_FAULT = 'search replica'
/** The outage scope of a fault of this machine in one follower's reads (a read failed or was late). */
const readFaultOf = (targetId: string): string => `search replica (${targetId})`

/** States in which a follower holds or takes a copy: a local fault makes its copy wait. */
const COPYING: ReadonlySet<FollowerSearchStatus['state']> = new Set(['ready', 'syncing', 'error'])

/**
 * A follower whose copy waits for this machine (its export worker: a local fault): its status says
 * so and since when, and keeps what it showed before the round (`last`: its docs, its last sync). A bare 'syncing'
 * dropped them, and a follower the round skipped went on saying 'ready' while its copy fell behind
 * (review of 2026-12-16). A follower that takes no copy now (off, unreachable, an older build)
 * keeps its status. The next round that gets through writes its status anew.
 */
function waitsOnThisMachine(fs: FollowerState, last: FollowerSearchStatus | null, target: ReplicaTarget, mode: CompanionSearchMode, error: string, since: number): void {
  if (last && !COPYING.has(last.state)) { fs.status = last; return }
  const first: FollowerSearchStatus = { id: target.id, kind: target.kind, label: target.label, mode, checkedAt: 0, state: 'syncing' }
  const { error: _error, pending: _pending, waitingSince: _since, ...kept } = last ?? first
  fs.status = { ...kept, mode, checkedAt: Date.now(), state: 'syncing', waitingSince: since, error }
}

let running: Promise<SearchReplicaRoundResult[]> | null = null
/** The urgent round that runs right after the one running now. */
let after: Promise<SearchReplicaRoundResult[]> | null = null
/** Which machines are shared changed while a round runs: it ends at its next batch, for `after`. */
let yields = false

export interface SearchRoundAsk {
  /** A change of what a follower keeps, or a new follower, which no rest holds back. */
  now?: boolean
  /** Which machines other people use changed: no copy of another machine goes before the one that must give docs up. */
  hosts?: boolean
}

/**
 * One round for every follower, one after another; a round asked for while one runs shares it, but an urgent one
 * runs right after it: the docs in flight were listed before its reason came. Never throws.
 */
export function syncSearchReplica(deps: SearchReplicaDeps, opts: SearchRoundAsk = {}): Promise<SearchReplicaRoundResult[]> {
  if (running && opts.now) {
    if (opts.hosts) yields = true
    return after ??= running.then(() => { after = null; return syncSearchReplica(deps, { now: true }) })
  }
  if (running) return running
  yields = false
  running = meteredWork('copies search', () => roundAll(deps, opts.now === true)).finally(() => { running = null })
  return running
}

/** The followers in the order they are served: one whose copy was made by another rule than holds now first, it may hold what it must not. */
async function inTurn(deps: SearchReplicaDeps): Promise<ReplicaTarget[]> {
  const first: ReplicaTarget[] = []
  const then: ReplicaTarget[] = []
  for (const target of deps.targets()) {
    const word = await ruleWord(target, deps.privacy).catch(() => null)
    ;(word !== null && word !== stateOf(target.id).rule ? first : then).push(target)
  }
  return [...first, ...then]
}

async function roundAll(deps: SearchReplicaDeps, urgent: boolean): Promise<SearchReplicaRoundResult[]> {
  const targets = await inTurn(deps)
  // A follower that left the list (a host server removed) leaves Settings too.
  for (const id of [...followers.keys()]) if (!targets.some((t) => t.id === id)) followers.delete(id)
  const out: SearchReplicaRoundResult[] = []
  let noWorker: string | null = null
  for (const target of targets) {
    if (yields) break
    // No export worker can start on this machine: every other follower would meet the same, so it
    // waits for the next round, and its status says why.
    if (noWorker !== null) {
      const skipped = stateOf(target.id)
      // Resting, it would be sent nothing this round: its copy waits for nothing, and its next round
      // after the fault ended returns 'resting' without writing a status (review of 2026-12-17: a
      // host showed "Waiting" up to its 10 minutes' rest after the fault ended). If the fault outlasts
      // its rest, a later round marks it.
      if (restsNow(deps, target, skipped, urgent)) { out.push({ target: target.id, action: 'resting' }); continue }
      waitsOnThisMachine(skipped, skipped.status, target, await deps.mode(), noWorker, localFaultSince(MACHINE_FAULT) ?? Date.now())
      out.push({ target: target.id, action: 'failed', error: noWorker, local: 'unavailable' })
      continue
    }
    try {
      const r = await round(deps, target, urgent)
      if (r.action === 'failed' && r.local === 'unavailable') noWorker = r.error
      out.push({ target: target.id, ...r })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      out.push({ target: target.id, action: 'failed', error })
    }
  }
  return out
}

/** `target` is not due this round: it synced within its rest, and nothing urgent asks for it. */
function restsNow(deps: SearchReplicaDeps, target: ReplicaTarget, fs: FollowerState, urgent: boolean): boolean {
  const rest = deps.restMs?.(target) ?? 0
  return !urgent && rest > 0 && fs.syncedAt > 0 && (deps.now ?? Date.now)() - fs.syncedAt < rest
}

async function round(deps: SearchReplicaDeps, target: ReplicaTarget, urgent = false, restarts = 0): Promise<RoundOutcome> {
  const pause = deps.pause ?? defaultPause
  const fs = stateOf(target.id)
  /** What Settings showed for it before this round (a local fault keeps it if it was a copy's: waitsOnThisMachine). */
  const shown = fs.status
  const mode = await deps.mode()
  const base = { id: target.id, kind: target.kind, label: target.label, mode, checkedAt: Date.now() }
  if (Date.now() < fs.unsupportedUntil) return { action: 'unsupported' }
  const now = deps.now ?? Date.now
  if (restsNow(deps, target, fs, urgent)) return { action: 'resting' }
  if (!(await target.available())) {
    fs.status = { ...base, state: 'unavailable' }
    return { action: 'unavailable' }
  }
  const index = deps.index()
  const model = deps.model()
  if (!index || !model) {
    fs.status = { ...base, state: 'mac-keyword-only' }
    return { action: 'keyword-only' }
  }
  /** What this follower may hold moved while its docs went: nothing more went (rule-gate.ts). */
  let moved = (): boolean => false
  try {
    // Shared by every follower; after the first one it reads only what changed meanwhile.
    await refreshMap(index, deps.home, pause)
    // A follower gets only the docs its copy may hold; what it holds of the others goes.
    const rule = await ruleWord(target, deps.privacy)
    const ruled = underRule(target, async () => rule, () => ruleWord(target, deps.privacy))
    moved = ruled.moved
    const took = await searchCopyBegins(deps, target)
    const { mayHold } = await searchCopyFilterFor(deps, target)
    const snapshot = new Map<string, string>()
    const dropped = new Set<string>()
    for (const e of map.entries()) {
      if (mayHold(e.key)) snapshot.set(e.key, e.value)
      else dropped.add(e.key)
    }
    const manifestDigest = dropped.size > 0 ? map.digestWhere((k) => snapshot.has(k)) : map.digest
    const reply = await step(ruled.target, { op: 'status', mode, model, digest: manifestDigest })
    noteRoundReached(log.memory, 'search replica', target.id)
    fs.dropByHash = reply.dropByHash === true
    const info = {
      reason: reply.reason as CompanionSearchReason | undefined,
      totalMb: Number(reply.totalMb) || undefined,
      cpus: Number(reply.cpus) || undefined,
      needMb: Number(reply.needMb) || undefined,
      autoMinMb: Number(reply.autoMinMb) || undefined,
      syncedAt: typeof reply.syncedAt === 'number' ? reply.syncedAt : null,
    }
    if (reply.enabled !== true) {
      const state = info.reason === 'memory' ? 'memory' : info.reason === 'model' ? 'model' : 'off'
      fs.status = { ...base, ...info, state }
      fs.rule = rule
      await took?.()
      return { action: 'off' }
    }
    const counts = { docs: Number(reply.docs) || 0, vectored: Number(reply.vectored) || 0 }
    if (reply.inSync === true || reply.digest === manifestDigest) {
      fs.confirmed = snapshot
      fs.rule = rule
      fs.syncedAt = now()
      fs.status = { ...base, ...info, ...counts, state: 'ready' }
      noteLocalFaultEnded(log.memory, readFaultOf(target.id))
      await took?.()
      return { action: 'in-sync' }
    }
    fs.status = { ...base, ...info, ...counts, state: 'syncing' }
    // What changed since both sides last matched; the whole manifest when that
    // is unknown, or when the delta did not bring the follower level.
    let totals = { need: 0, sent: 0, removed: 0 }
    let kb = 0
    let inSync = false
    for (const whole of fs.confirmed ? [false, true] : [true]) {
      const r = await sendManifest(deps, ruled.target, fs, index, snapshot, manifestDigest, whole, pause, dropped)
      totals = { need: totals.need + r.need, sent: totals.sent + r.sent, removed: totals.removed + r.removed }
      kb += r.kb
      inSync = r.inSync
      if (inSync || yields) break
    }
    if (inSync) { fs.confirmed = snapshot; fs.rule = rule; await took?.() }
    fs.syncedAt = inSync ? now() : 0
    fs.status = {
      ...base, ...info, state: inSync ? 'ready' : 'syncing', docs: snapshot.size, pending: 0,
      ...(inSync ? { syncedAt: Date.now() } : {}),
    }
    log.memory.info('search replica: round', { target: target.id, entries: snapshot.size, ...totals, inSync, sentKB: kb })
    noteWriteTaken(log.memory, 'search replica', target.id)
    // Every read of this follower's docs went through: a fault of its reads ends (at the round's
    // end, not a batch's: a bad doc in a later batch fails the round every time).
    noteLocalFaultEnded(log.memory, readFaultOf(target.id))
    return { action: 'synced', ...totals, inSync }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    if (err instanceof StepFailed && err.outcome === 'unsupported') {
      fs.unsupportedUntil = Date.now() + UNSUPPORTED_REST_MS
      fs.status = { ...base, state: 'unsupported' }
      log.memory.info('search replica: this follower keeps no search copy yet (older build), asking again in 30 minutes', { target: target.id })
      return { action: 'unsupported' }
    }
    fs.syncedAt = 0
    if (moved()) {
      // The list is another one now: made again at once, whole, since it holds docs put after the last match.
      fs.confirmed = null
      if (restarts < RULE_RESTARTS) return round(deps, target, true, restarts + 1)
      fs.status = { ...base, state: 'syncing' }
      return { action: 'failed', error: RULE_RESTLESS }
    }
    // This machine's export worker, not the follower: one warn for the outage (no worker can start:
    // for every follower; a read failed or late: for this follower's reads), and the follower's
    // status says its copy waits for this machine.
    const local = err as { localFault?: unknown; reason?: unknown } | null
    if (local?.localFault === true) {
      const reason: LocalFaultReason = local.reason === 'late' || local.reason === 'failed' ? local.reason : 'unavailable'
      const scope = reason === 'unavailable' ? MACHINE_FAULT : readFaultOf(target.id)
      noteLocalFault(log.memory, scope, error, reason === 'unavailable'
        ? { message: 'search replica: this machine cannot read the docs to copy (its export worker), the rounds wait for it' }
        : { message: 'search replica: this machine could not read docs a follower needs (its export worker), its next round tries again', fields: { target: target.id, reason } })
      // Kept only when it showed a copy before: this round reached it, and it answered that it takes
      // one (enabled, a need list), so a status from before (unavailable, off, an older build) is
      // no longer true; the status this round wrote has its own docs and last sync (review of
      // 2026-12-17: a host that came up hid itself as 'unavailable' while its copy waited).
      waitsOnThisMachine(fs, shown && COPYING.has(shown.state) ? shown : fs.status, target, mode, error, localFaultSince(scope) ?? Date.now())
      return { action: 'failed', error, local: reason }
    }
    fs.status = { ...base, state: 'error', error }
    noteRoundFailure(log.memory, 'search replica', target.id, error, {}, { answered: err instanceof StepFailed && err.answered })
    return { action: 'failed', error }
  }
}

async function defaultDeps(): Promise<SearchReplicaDeps> {
  const [wiring, targets, { getConfig }] = await Promise.all([
    import('../search/wiring.js'), import('./replica-targets.js'), import('../config-manager.js'),
  ])
  return {
    index: () => (wiring.isSearchV2Enabled() ? wiring.getSearchV2Index() : null),
    model: () => wiring.currentEmbedModelId(),
    home: WALNUT_HOME,
    mode: async () => companionSearchMode((await getConfig()).search?.companion_semantic),
    targets: targets.replicaTargets,
    keep: async (target) => {
      const hr = await import('../host-replica.js')
      const hostKey = target.kind === 'companion' ? hr.COMPANION_REPLICA_HOST : target.id.replace(/^host:/, '')
      const k = hr.hostKeepFor(await getConfig(), hostKey, { companion: target.kind === 'companion' })
      return { notes: k.notes, memory: k.memory, skills: k.skills, notesExclude: k.notesExclude }
    },
    notePrefix: searchNoteKeyPrefix(WALNUT_HOME, notesRoot()),
    restMs: searchReplicaRestFor,
  }
}

/** The followers whose vectors differ from this index's (search-embed-leader.ts `verdicts`), kept over a restart. */
const EMBED_VERDICTS_META_KEY = 'walnut.embed-verdicts.v1'

/**
 * The leader only: a first round a minute after boot, one every 2 minutes (a host
 * follower that synced rests HOST_REST_MS), one a few seconds after the setting
 * changes or a follower joins, which no rest holds back.
 */
export function startSearchReplicaSync(given?: SearchReplicaDeps): { stop: () => void } {
  if (isFollower()) return { stop: () => {} }
  let stopped = false
  let deps: SearchReplicaDeps | null = given ?? null
  const unlisten: Array<() => void> = []
  let wired = false
  // The followers whose copy is on embed for this index too (search-embed-leader.ts); none is known
  // before the first round, and until then the index embeds everything itself.
  const embedFrom = (d: SearchReplicaDeps): void => {
    unlisten.push(setSearchEmbedElsewhere(createSearchEmbedLeader({
      targets: d.targets,
      statuses: followerSearchStatuses,
      off: async () => (await d.mode()) === 'off',
      filterFor: (target) => searchCopyFilterFor(d, target),
      storedPassages: async (limit, allow) => (await d.index()?.storedPassages(limit, allow)) ?? [],
      takesBackground: async (target) => target.kind === 'companion'
        || (await import('../hosts/capability-reader.js')).hostStaysOn(target.id.replace(/^host:/, '')),
      verdicts: {
        read: () => d.index()?.readHostMeta(EMBED_VERDICTS_META_KEY) ?? null,
        write: (value) => d.index()?.writeHostMeta(EMBED_VERDICTS_META_KEY, value),
      },
      home: d.home,
    })))
  }
  const run = (urgent = false, hosts = false): void => {
    if (stopped) return
    void (async () => {
      deps ??= await defaultDeps()
      if (stopped) return
      const starting = !wired
      wired = true
      if (starting) embedFrom(deps)
      if (starting && !given) {
        unlisten.push((await import('../search/wiring.js')).onSearchIndexDocChange(noteSearchDocChange))
        unlisten.push((await import('./replica-targets.js')).onReplicaTargetsChanged(() => soonRound()))
        // A task kept or no longer kept: its docs leave or return now, past a host's rest (host-private.ts).
        unlisten.push(onHostPrivacyChange((change) => soonRound(change.hosts)))
      }
      await syncSearchReplica(deps, { now: urgent, hosts })
    })().catch((err) => log.memory.warn('search replica: round crashed', { error: err instanceof Error ? err.message : String(err) }))
  }
  let soon: ReturnType<typeof setTimeout> | null = null
  let soonHosts = false
  function soonRound(hosts = false): void {
    soonHosts ||= hosts
    if (stopped || soon) return
    soon = setTimeout(() => { soon = null; run(true, soonHosts); soonHosts = false }, CONFIG_ROUND_MS)
    soon.unref?.()
  }
  const first = setTimeout(() => run(), FIRST_ROUND_MS)
  first.unref?.()
  const every = setInterval(() => run(), ROUND_MS)
  every.unref?.()
  const name = 'search-replica-config'
  // What each replica keeps, as one string: a change starts a round (the first one after boot too).
  const keepsOf = (config: { hosts?: Record<string, { keep?: unknown } | undefined>; cloud_bridge?: { keep?: unknown } }): string =>
    JSON.stringify([companionKeepOf(config as Parameters<typeof companionKeepOf>[0]) ?? null, Object.entries(config.hosts ?? {}).filter(([, h]) => h?.keep).map(([k, h]) => [k, h!.keep])])
  let lastKeeps: string | null = null
  void import('../config-manager.js').then(({ getConfig }) => getConfig()).then((c) => { lastKeeps ??= keepsOf(c as Parameters<typeof keepsOf>[0]) }).catch(() => {})
  void import('../event-bus.js').then(({ bus }) => {
    if (stopped) return
    bus.subscribe(name, (event) => {
      // A Settings save carries the whole merged config; only a new mode is news here.
      const config = (event.data as { config?: { search?: { companion_semantic?: unknown }; hosts?: Record<string, { keep?: unknown }>; cloud_bridge?: { keep?: unknown } } } | undefined)?.config
      if (!config) return
      const next = companionSearchMode(config.search?.companion_semantic)
      // What each replica keeps decides which docs it holds (search-replica-keep.ts).
      const keeps = keepsOf(config)
      const keepChanged = lastKeeps !== null && keeps !== lastKeeps
      lastKeeps = keeps
      const seen = followerSearchStatuses()
      if (!keepChanged && seen.length > 0 && seen.every((s) => s.mode === next)) return
      soonRound()
    }, { global: true, interest: ['config:changed'] })
  })
  return {
    stop: () => {
      stopped = true
      clearTimeout(first)
      clearInterval(every)
      if (soon) clearTimeout(soon)
      for (const u of unlisten.splice(0)) u()
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe(name)).catch(() => {})
    },
  }
}

/** Tests only. */
export function _resetSearchReplicaForTesting(): void {
  map.clear()
  mapBuiltAt = 0
  allDirty = true
  dirty.clear()
  followers.clear()
  running = null
  after = null
  yields = false
}
