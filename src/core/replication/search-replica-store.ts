/**
 * A follower's side of its copy of the leader's search index
 * (docs/plan/walnut-control-plane.md "The companion's copy of the search
 * index"; the leader's side is search-replica.ts, the wire is
 * search-replica-wire.ts, the route web/routes/bridge-replica.ts). A follower
 * is the cloud companion or a server on a host (core/server-role.ts).
 *
 * The leader embeds every passage once; this box takes its docs and vectors
 * as they are and only ever embeds a query, so while the Mac is away the phone
 * still runs semantic search: tasks, sessions, notes, memory and skills.
 *
 * On or off is the primary's setting (`search.companion_semantic`, sent in
 * every status step) and this box's memory (companionSearchDecision). Off, the
 * index is closed and its model stopped; nothing is sent. The copy lives in
 * cache/search-replica.sqlite and survives a restart, so only what changed
 * meanwhile comes again.
 *
 * Each copied doc carries the primary's manifest value as its stamp. A task
 * written on this box while the Mac is away is written into the copy too (by
 * keyword; its unchanged passages keep their vectors), which drops its stamp,
 * so the primary's own version replaces it once the Mac has the write.
 */

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { writeJsonFile } from '../../utils/fs.js'
import { log } from '../../logging/index.js'
import type { SearchIndex } from '../../lib/hybrid-search/index.js'
import { checkpointOffThread } from '../sqlite-wal-checkpoint.js'
import { removeCleanCopy, writeCleanCopy } from '../../lib/sqlite-clean-copy.js'
import { setCompanionSearchReady } from '../search/companion-ready.js'
import { isFollower, leaderAnswers, onLeaderPresence } from '../server-role.js'
import { refOfReplicaKey, replicaKey } from '../search/replica-refs.js'
import { sha12 } from './kind.js'
import { DigestMap } from './search-digest.js'
import {
  AUTO_MIN_TOTAL_MB, MANIFEST_VALUE_RE, MODEL_FOOTPRINT_MB, companionSearchDecision, companionSearchMode, wireDocOf,
  type CompanionSearchMode, type CompanionSearchReason,
} from './search-replica-wire.js'
import type { ReplicaStepResult } from './task-replica-store.js'

const STATE_FILE = () => path.join(WALNUT_HOME, 'cache', 'search-replica.json')
/** From this many docs on, a manifest that would remove more than half of them is refused. */
const MASS_REMOVE_FLOOR = 200
/**
 * The incremental read asks for the stamps of up to this many written docs in one read. On the
 * worker that one read is up to 364 ms on a host's copy with its pages out of the OS cache, and a
 * search's probes on the same worker wait behind it; read on the loop (the worker failed), it goes
 * 25 ids a call with the loop free between (index.ts stampsOfHere).
 */
const SCAN_SLICE = 500
/**
 * The full pass after open reads this many stamps per slice. It runs at a host server's boot, when
 * the copy's pages are cold and the box is busy, so the slices are read on the index's kept reader
 * (index.ts stampsOffLoop): on the loop, 500 a slice held a clouddev swap's loop 3.4 s of every 5 s
 * (2026-12-05), and 50 a slice still 0.6 to 2.4 s of every 5 s for 40 s after a start (2026-12-13),
 * while history reads waited 15 to 25 s. Small, so a search's probes on the same worker wait behind
 * one slice of the pass at most (8.5 ms cold through doc_head), and so that, read on the loop (the
 * worker failed, or refuses in its backoff), each slice is one short call with the loop free between.
 */
export const FULL_PASS_SLICE = 50
/** While the Mac is away, the query worker is kept loaded: re-warmed this often (its idle reap is 10 min). */
const WARM_EVERY_MS = 4 * 60_000
const TICK_MS = 30_000

interface State {
  v: 1
  mode: CompanionSearchMode | null
  /** Last time this copy matched the primary's index (ms epoch). */
  syncedAt: number | null
  /**
   * The text of docs the user's choice took out of this copy, still in its file
   * (wipeDroppedText below): `owed` until a wipe finished, `done` after. Absent: an older build's state,
   * which never wiped.
   */
  wipe?: 'owed' | 'done'
}

export interface SearchReplicaStoreDeps {
  totalMb: () => number
  /** The Mac does not answer right now (default: the follower's leader presence). */
  macAway: () => Promise<boolean>
  /** This box's embedding model id (default: the wiring's); the copy is on only when it equals the primary's. */
  model?: () => string | null
}

const defaultMacAway = async (): Promise<boolean> => !leaderAnswers()

let deps: SearchReplicaStoreDeps = {
  totalMb: () => Math.round(os.totalmem() / (1024 * 1024)),
  macAway: defaultMacAway,
}

let state: State | null = null
let enabled = false
let reason: CompanionSearchReason = 'off'
const map = new DigestMap()
let mapBuilt = false
let allDirty = true
const dirty = new Set<number>()
let unlisten: (() => void) | null = null
let lastWarmAt = 0
let warmedOnce = false

async function wiring() {
  return import('../search/wiring.js')
}

async function loadState(): Promise<State> {
  if (state) return state
  let s: State = { v: 1, mode: null, syncedAt: null }
  try {
    const raw = JSON.parse(await fsp.readFile(STATE_FILE(), 'utf8')) as Partial<State>
    if (raw && raw.v === 1) {
      s = { v: 1, mode: raw.mode ? companionSearchMode(raw.mode) : null, syncedAt: typeof raw.syncedAt === 'number' ? raw.syncedAt : null, ...(raw.wipe === 'owed' || raw.wipe === 'done' ? { wipe: raw.wipe } : {}) }
    }
  } catch { /* none yet: off until the primary says */ }
  state = s
  return s
}

async function saveState(): Promise<void> {
  if (state) await writeJsonFile(STATE_FILE(), state)
}

let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => {})
  return run
}

const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve))
/**
 * After one doc's write on the loop: let it go for as long as the write held it, at least one turn.
 * A write whose pages the disk must fetch took 270 ms on average on a dev host with a full disk
 * (2026-12-30); one after the other, even with a turn between, they leave the loop to nobody else.
 */
const REST_MAX_MS = 1_000
const letGo = (heldMs: number, maxMs = REST_MAX_MS) => heldMs < 5
  ? yieldLoop()
  : new Promise<void>((resolve) => setTimeout(resolve, Math.min(heldMs, maxMs)))
/** The rest between two docs of a put: short, as the primary waits at most a minute for a put. */
const PUT_REST_MAX_MS = 100
/** Docs of a bodies put one transaction takes (searchReplicaPut). */
export const PUT_SLICE_DOCS = 1

/**
 * The copy's stamps, current: a full pass after open, then only the docs a write touched.
 *
 * Each slice is read off the loop, from its own snapshot of committed rows, while this box may
 * write the copy between and during the reads (its own task writes, which run outside the round's
 * serial chain; the round's own writes, a put's or a manifest's, are done before it refreshes).
 * Every write reports its doc (onSearchIndexDocChange), and the report lands in `dirty` after the
 * clear below: a write the read did not see is read again by the next refresh, as between two slices
 * on the loop before. A read that fails (the copy closed mid-pass) leaves the map to be built again.
 */
async function refreshMap(index: SearchIndex): Promise<void> {
  try {
    if (allDirty || !mapBuilt) {
      allDirty = false
      mapBuilt = false
      dirty.clear()
      map.clear()
      for (let after = 0; ;) {
        const rows = await index.replica.tags(after, FULL_PASS_SLICE)
        if (rows.length === 0) break
        for (const r of rows) {
          const key = replicaKey(r.kind, r.ref, WALNUT_HOME)
          if (key) map.set(r.id, key, r.tag)
        }
        after = rows[rows.length - 1]!.id
        // A read on the loop (the worker failed) answers in a microtask: the loop is let go here.
        await yieldLoop()
      }
      mapBuilt = true
      return
    }
    if (dirty.size === 0) return
    const ids = [...dirty]
    dirty.clear()
    for (let i = 0; i < ids.length; i += SCAN_SLICE) {
      if (i > 0) await yieldLoop()
      const slice = ids.slice(i, i + SCAN_SLICE)
      let rows
      try {
        rows = await index.replica.tagsOf(slice)
      } catch (err) {
        // Not read: these and the slices after them are read again next time.
        for (const id of ids.slice(i)) dirty.add(id)
        throw err
      }
      const found = new Set<number>()
      for (const r of rows) {
        const key = replicaKey(r.kind, r.ref, WALNUT_HOME)
        if (!key) continue
        map.set(r.id, key, r.tag)
        found.add(r.id)
      }
      for (const id of slice) if (!found.has(id)) map.delete(id)
    }
  } catch (err) {
    if (!mapBuilt) allDirty = true
    throw err
  }
}

async function openIndex(): Promise<SearchIndex> {
  const w = await wiring()
  if (!unlisten) {
    unlisten = w.onSearchIndexDocChange((id) => {
      if (id === null) allDirty = true
      else dirty.add(id)
    })
  }
  if (!w.searchV2IndexOpen()) { allDirty = true; mapBuilt = false }
  return w.getSearchV2Index()
}

async function closeIndex(): Promise<void> {
  const w = await wiring()
  if (w.searchV2IndexOpen()) {
    await w.closeSearchV2Index()
    log.memory.info('search replica: copy closed, model stopped', { reason })
  }
  map.clear()
  mapBuilt = false
  allDirty = true
}

function publishReady(): void {
  const ready = enabled && mapBuilt && map.size > 0 && state?.syncedAt != null
  setCompanionSearchReady(ready, ready ? state!.syncedAt : null)
}

async function markInSync(): Promise<void> {
  const s = await loadState()
  const first = s.syncedAt === null
  s.syncedAt = Date.now()
  await saveState()
  publishReady()
  if (first) log.memory.info('search replica: the copy matches the primary', { docs: map.size })
  // Fetch and load the model once now, so the first search with the Mac away
  // does not wait for a 600 MB download.
  if (!warmedOnce) {
    warmedOnce = true
    void warm('first sync')
  }
}

async function warm(why: string): Promise<void> {
  lastWarmAt = Date.now()
  try {
    const w = await wiring()
    if (!w.searchV2IndexOpen()) return
    const started = Date.now()
    const index = w.getSearchV2Index()
    const ok = await index.warmQueryWorker()
    // Not warmed but a worker up: its model loads in the background (a load longer than the warm's
    // wait is not waited for, hybrid-search embedder.ts), which is no failure.
    const loading = !ok && index.embedShortTexts.running().query
    log.memory.info('search replica: query worker warmed', { why, ok, ms: Date.now() - started, ...(loading ? { loading: true } : {}) })
  } catch (err) {
    log.memory.warn('search replica: warm failed', { why, error: err instanceof Error ? err.message : String(err) })
  }
}

/** The status step: the primary's setting and digest in, this box's decision and digest out. */
export function searchReplicaStatus(body: Record<string, unknown>): Promise<ReplicaStepResult> {
  return serial(async () => {
    if (!isFollower()) return { ok: false, status: 400, error: 'not_a_replica' }
    const s = await loadState()
    const mode = companionSearchMode(body.mode)
    if (s.mode !== mode) { s.mode = mode; await saveState() }
    const totalMb = deps.totalMb()
    const w = await wiring()
    const model = deps.model ? deps.model() : w.currentEmbedModelId()
    let decision = companionSearchDecision(mode, totalMb)
    if (decision.enabled && (typeof body.model !== 'string' || body.model !== model)) {
      decision = { enabled: false, reason: 'model' }
    }
    const was = enabled
    enabled = decision.enabled
    reason = decision.reason
    if (!enabled) {
      await closeIndex()
      publishReady()
      if (was) log.memory.info('search replica: off', { reason, totalMb })
      return { ok: true, enabled: false, reason, totalMb, needMb: MODEL_FOOTPRINT_MB, autoMinMb: AUTO_MIN_TOTAL_MB, model, digest: null, inSync: false, syncedAt: s.syncedAt }
    }
    const index = await openIndex()
    await refreshMap(index)
    const inSync = typeof body.digest === 'string' && body.digest === map.digest
    if (inSync) { await markInSync(); await oweOldWipe() }
    else publishReady()
    if (!was) log.memory.info('search replica: on', { reason, totalMb, docs: map.size })
    return {
      ok: true, enabled: true, reason, totalMb, cpus: os.cpus().length, needMb: MODEL_FOOTPRINT_MB, autoMinMb: AUTO_MIN_TOTAL_MB, model,
      digest: map.digest, inSync, syncedAt: s.syncedAt, dropByHash: true,
      // From the stamps, not a COUNT over doc_vec (a walk of ~100 MB of pages).
      docs: map.size, vectored: map.countValues((v) => !v.endsWith('n')),
    }
  })
}

/**
 * The manifest step: the keys this copy lacks or holds at another value.
 * Whole (`partial` absent): stamped docs it no longer names go. Partial: only
 * the entries that changed since the last time both sides matched, and the
 * keys removed since (`removes`).
 */
export function searchReplicaSync(body: Record<string, unknown>): Promise<ReplicaStepResult> {
  return serial(async () => {
    if (!isFollower()) return { ok: false, status: 400, error: 'not_a_replica' }
    if (!enabled) return { ok: false, status: 400, error: 'search_copy_off' }
    if (!Array.isArray(body.entries)) return { ok: false, status: 400, error: 'bad_entries' }
    const partial = body.partial === true
    const wanted = new Map<string, string>()
    for (const e of body.entries) {
      const k = (e as { k?: unknown })?.k
      const h = (e as { h?: unknown })?.h
      if (typeof k !== 'string' || !k || typeof h !== 'string' || !MANIFEST_VALUE_RE.test(h)) {
        return { ok: false, status: 400, error: 'bad_entries' }
      }
      wanted.set(k, h)
    }
    const removes = partial && Array.isArray(body.removes)
      ? new Set(body.removes.filter((k): k is string => typeof k === 'string' && k.length > 0))
      : null
    // Docs the user's choice leaves out of this copy (search-replica-keep.ts): they go, however many.
    // `dropHashes`: the same by the hash of each key, from a leader that does not know what is held here: the path
    // of a doc says what a task is about, and this machine may never have had it.
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string' && k.length > 0) : [])
    const named = new Set(list(body.drop))
    const hashed = new Set(list(body.dropHashes))
    const isDrop = (k: string): boolean => named.has(k) || (hashed.size > 0 && hashed.has(sha12(k)))
    const index = await openIndex()
    await refreshMap(index)
    const need: string[] = []
    for (const [k, h] of wanted) if (map.valueOfKey(k) !== h) need.push(k)
    const remove = partial
      ? map.entries().filter((e) => (removes?.has(e.key) || isDrop(e.key)) && !wanted.has(e.key))
      : map.entries().filter((e) => !wanted.has(e.key))
    // A primary whose index was emptied (a damaged file, a rebuild in its first
    // seconds) must not empty this copy, which may be the only one that works.
    const dropped = new Set(remove.filter((e) => isDrop(e.key)).map((e) => e.key))
    const unchosen = remove.length - dropped.size
    if (map.size >= MASS_REMOVE_FLOOR && unchosen * 2 > map.size) {
      log.memory.warn('search replica: refused a manifest that removes most docs', { entries: wanted.size, local: map.size, removing: remove.length })
      return { ok: false, status: 400, error: 'manifest_removes_most_docs' }
    }
    // One doc, then the loop let go: 1,695 removes with a turn after each 200 held a dev host's loop
    // up to 43 s at a stretch and its Walnut server was ended for want of a heartbeat (2026-12-30).
    // All of them in this round all the same, those the user keeps off this machine first.
    if (dropped.size > 0) remove.sort((a, b) => Number(dropped.has(b.key)) - Number(dropped.has(a.key)))
    // Owed on disk before the first row goes: a stop in between must not leave their text with nobody to wipe it.
    const chosen = dropped.size > 0
    if (chosen) await oweWipe()
    const w = await wiring()
    let removed = 0
    try {
      for (const e of remove) {
        const at = refOfReplicaKey(e.key, WALNUT_HOME)
        if (!at) continue
        const started = performance.now()
        if (index.remove(at.kind, at.ref)) removed++
        await letGo(performance.now() - started)
        if (!w.searchV2IndexOpen() || w.getSearchV2Index() !== index) {
          log.memory.info('search replica: the copy closed during a manifest; the rest comes next round', { removed, of: remove.length })
          return { ok: false, status: 400, error: 'search_copy_off' }
        }
      }
    } finally {
      if (removed > 0) void forgetSearchMemo()
      // The quiet minute counts from the last row: a slow disk takes many minutes for a few thousand.
      if (chosen) await oweWipe()
    }
    if (need.length > 0 || removed > 0) {
      log.memory.info('search replica: manifest', { entries: wanted.size, partial, need: need.length, removed })
    }
    return { ok: true, need, removed }
  })
}

/**
 * What the user turned off here (notes, a folder, memory) leaves the copy's rows at once, but SQLite
 * keeps the text, in free pages, in the unused part of used ones, in full-text segments and in the
 * write-ahead log, where a plain read of the file still finds it. So the copy's file is replaced by a
 * clean one (lib/sqlite-clean-copy.ts) once the removals stopped coming for WIPE_AFTER_MS. The state file
 * says `owed` from before the first row goes until that is done, so a restart, a full disk or a failure
 * leaves it owed, and a later round asks again. A copy an older build took the notes out of is owed one
 * too (oweOldWipe).
 *
 * The clean file is the copy as it stood when the work began, minutes ago on a big one. What the rounds
 * changed since comes again: this copy's digest is the old one, and the primary's next round sends what
 * differs. What no round would put right ends the work instead (cleanCopyStands): docs the user turned
 * off meanwhile, which it would bring back, and this box's own task writes, which come from no round
 * while the Mac is away.
 */
const WIPE_AFTER_MS = 60_000
/** From one attempt to the next, finished or not: each writes the copy twice. */
const WIPE_GAP_MS = 30 * 60_000
/** Free space left over once both copies are written, or the work waits. */
const WIPE_SPARE_BYTES = 2 * 1024 ** 3
let wipeTimer: ReturnType<typeof setTimeout> | null = null
let wiping: Promise<void> | null = null
let wipeNotBefore = 0
/** Since the wipe that runs began: docs the user turned off left, or this box wrote a task of its own. */
let droppedSince = false
let wroteHereSince = false
let stopping = false
const cleanCopyStands = (): boolean => !droppedSince && !wroteHereSince && !stopping && enabled

async function oweWipe(): Promise<void> {
  const s = await loadState()
  droppedSince = true
  if (s.wipe !== 'owed') { s.wipe = 'owed'; await saveState() }
  scheduleWipe(true)
}

/** `again`: more docs left meanwhile, so the quiet minute starts over. */
function scheduleWipe(again = false): void {
  if (wipeTimer && !again) return
  if (wipeTimer) clearTimeout(wipeTimer)
  wipeTimer = setTimeout(() => { wipeTimer = null; void wipeDroppedText() }, Math.max(WIPE_AFTER_MS, wipeNotBefore - Date.now()))
  wipeTimer.unref?.()
}

/** One wipe now, when one is owed and the copy is open; a second ask joins the one that runs. */
export function wipeDroppedText(): Promise<void> {
  wiping ??= replaceByCleanCopy().catch((err) => {
    log.memory.warn('search replica: the text this copy no longer keeps is still in its file; a later round tries again', { error: err instanceof Error ? err.message : String(err) })
  }).finally(() => { wiping = null })
  return wiping
}

async function replaceByCleanCopy(): Promise<void> {
  const s = await loadState()
  const w = await wiring()
  if (s.wipe !== 'owed' || stopping || !w.searchV2IndexOpen() || await deps.macAway()) return
  const file = w.searchV2IndexPath()
  const clean = `${file}.clean`
  const old = `${file}.old`
  const started = Date.now()
  // Between two rounds: a manifest halfway through its removals would leave the rest in the clean copy.
  await serial(async () => { droppedSince = false; wroteHereSince = false })
  wipeNotBefore = Date.now() + WIPE_GAP_MS
  try {
    await clearCleanCopies(file)
    const before = (await fsp.stat(file)).size
    const disk = await fsp.statfs(path.dirname(file))
    if (disk.bavail * disk.bsize < 2 * before + WIPE_SPARE_BYTES) throw new Error('not enough free disk space to write the copy anew')
    await writeCleanCopy(file, clean, ['doc_fts'])
    // In the rounds' chain, so none is halfway through a manifest or a put.
    const swapped = await serial(async () => {
      if (await deps.macAway() || !cleanCopyStands()) return false
      // The close copies what the log still holds into the file, on the loop: a worker does it first.
      const cp = await checkpointOffThread(file)
      if (!cp.ok || cp.busy !== 0 || (cp.checkpointed ?? 0) < (cp.log ?? 0)) throw new Error(`the copy's log could not be emptied first (${cp.message ?? 'in use'})`)
      // A second name for the old file: the rename then frees none of its space on the loop.
      await fsp.link(file, old).catch(() => { /* a disk without links: the rename frees it */ })
      const did = await w.swapSearchV2IndexFile(clean, cleanCopyStands)
      if (did) { s.wipe = 'done'; await saveState() }
      // Opened anew, on either file: the stamps are read from it again, and this copy answers searches as before.
      if (w.searchV2IndexOpen()) {
        allDirty = true
        await refreshMap(await openIndex())
        publishReady()
      }
      return did
    })
    if (!swapped) throw new Error('the copy changed in a way no round puts right, or the Mac went away, while it was written anew')
    log.memory.info('search replica: the copy was written anew without the text it no longer keeps', { ms: Date.now() - started, mbBefore: Math.round(before / 1e6), mb: Math.round((await fsp.stat(file)).size / 1e6) })
  } finally {
    await clearCleanCopies(file)
  }
}

/** What an attempt a stop cut short left beside the copy: each file may hold the text it was to remove, and gigabytes. */
async function clearCleanCopies(file: string): Promise<void> {
  await Promise.all([removeCleanCopy(`${file}.clean`), fsp.rm(`${file}.old`, { force: true })])
}

/** Each round: a wipe still owed is asked for again, and a copy with no note left that never wiped owes one. */
async function oweOldWipe(): Promise<void> {
  const s = await loadState()
  if (s.wipe === undefined && map.size > 0 && !map.entries().some((e) => e.key.startsWith('note:'))) { await oweWipe(); return }
  if (s.wipe === 'owed' && !wiping) scheduleWipe()
}

/** The search memo (core/search.ts) holds answers for 20 s; a changed copy must not be hidden behind it. */
async function forgetSearchMemo(): Promise<void> {
  try {
    const { clearSearchResultCache } = await import('../search.js')
    clearSearchResultCache()
  } catch { /* the memo expires on its own */ }
}

/** This box's copy, when it is on and open: what embeds for the leader (search-embed-follower.ts). It opens nothing. */
export async function searchCopyIndex(): Promise<SearchIndex | null> {
  if (!isFollower() || !enabled) return null
  const w = await wiring()
  return w.searchV2IndexOpen() ? w.getSearchV2Index() : null
}

/** The bodies step: docs as the primary has them, vectors included. */
export function searchReplicaPut(body: Record<string, unknown>): Promise<ReplicaStepResult> {
  return serial(async () => {
    if (!isFollower()) return { ok: false, status: 400, error: 'not_a_replica' }
    if (!enabled) return { ok: false, status: 400, error: 'search_copy_off' }
    if (!Array.isArray(body.docs)) return { ok: false, status: 400, error: 'bad_docs' }
    const docs = []
    let skipped = 0
    for (const raw of body.docs) {
      const d = wireDocOf(raw)
      const at = d ? refOfReplicaKey(d.k, WALNUT_HOME) : null
      if (!d || !at) { skipped++; continue }
      docs.push({
        kind: at.kind, ref: at.ref, title: d.title, summary: d.summary, note: d.note, meta: d.meta,
        updatedAt: d.updatedAt, hash: d.hash, idents: d.idents, ...(d.names ? { names: d.names } : {}), tag: d.h,
        vectors: d.vectors.map((v) => ({ seq: v.s, vec: Buffer.from(v.b, 'base64'), ...(v.p ? { pkey: v.p } : {}) })),
      })
    }
    const index = await openIndex()
    const w = await wiring()
    // One doc a transaction, the loop free between: a put is up to 256 KB of docs and their
    // vectors, and the whole of it in one transaction held a busy dev host's loop 26 to 86 ms warm
    // and 160 to 290 ms with its pages cold (4 docs, 87 vectors), 98 s of its loop in 15 hours
    // (2026-12-13). Each doc and its stamp are one transaction, so a stop between docs leaves
    // whole docs, and the next round sends the rest again. The index closed between two docs (a
    // shutdown, memory pressure): the put ends there, refused as a copy that is off.
    const r = { stored: 0, keptVectors: 0 }
    try {
      let heldMs = 0
      for (let i = 0; i < docs.length; i += PUT_SLICE_DOCS) {
        if (i > 0) {
          await letGo(heldMs, PUT_REST_MAX_MS)
          if (!w.searchV2IndexOpen() || w.getSearchV2Index() !== index) {
            log.memory.info('search replica: the copy closed during a put; the rest comes next round', { stored: r.stored, left: docs.length - i })
            return { ok: false, status: 400, error: 'search_copy_off' }
          }
        }
        const started = performance.now()
        const part = index.replica.importDocs(docs.slice(i, i + PUT_SLICE_DOCS))
        heldMs = performance.now() - started
        r.stored += part.stored
        r.keptVectors += part.keptVectors
      }
    } finally {
      // Whatever ended the put: the docs it stored must not hide behind the memo.
      if (r.stored > 0) void forgetSearchMemo()
    }
    let inSync = false
    if (typeof body.digest === 'string') {
      await refreshMap(index)
      inSync = body.digest === map.digest
      if (inSync) await markInSync()
    }
    return { ok: true, stored: r.stored, keptVectors: r.keptVectors, skipped, inSync }
  })
}

// ── this box's own task writes, while the copy is on ──

/**
 * Only while the Mac is away: while it answers, its own rounds bring every
 * change (this box's writes reach it first), and a local write here would only
 * drop a stamp and cost the next round a whole manifest.
 */
async function syncLocalTasks(ids: string[]): Promise<void> {
  const w = await wiring()
  if (!enabled || !w.searchV2IndexOpen() || !(await deps.macAway())) return
  const [{ listTasksByIds }, { taskDocForIndex }] = await Promise.all([import('../task-manager.js'), import('../search/build.js')])
  const index = w.getSearchV2Index()
  for (const id of ids) {
    const [task] = await listTasksByIds([id])
    const doc = task ? await taskDocForIndex(index, task) : null
    // Read again right before the write: a task that left this machine meanwhile must not come back.
    const here = (await listTasksByIds([id])).length > 0
    if (!w.searchV2IndexOpen()) break // off: the rounds bring it all once it is on again
    if (w.getSearchV2Index() !== index) throw new Error('the search copy was opened again') // the queue sends them again
    const started = performance.now()
    wroteHereSince = true
    if (doc && here) index.upsert(doc)
    else index.remove('task', id)
    await letGo(performance.now() - started)
  }
  void forgetSearchMemo()
}

/**
 * A follower only: answer the steps, keep the copy current for this box's own
 * task writes, keep the model loaded while the Mac is away (loaded at once when
 * the leader stops answering), and give it back under memory pressure. Returns
 * the stop.
 */
export function startSearchReplicaStore(options: Partial<SearchReplicaStoreDeps> = {}): { stop: () => Promise<void> } {
  if (!isFollower()) return { stop: async () => {} }
  deps = { ...deps, ...options }
  let stopped = false
  stopping = false
  void wiring().then((w) => clearCleanCopies(w.searchV2IndexPath())).catch(() => { /* the next wipe clears them */ })
  const name = 'search-replica-local-tasks'
  const unsubs: Array<() => void> = []
  // A restart opens the copy at once when it was on, so semantic search
  // answers before the primary's next round (if the Mac is away, there is none).
  void (async () => {
    const s = await loadState()
    if (!s.mode || stopped) return
    const decision = companionSearchDecision(s.mode, deps.totalMb())
    if (!decision.enabled) return
    await serial(async () => {
      enabled = true
      reason = decision.reason
      await refreshMap(await openIndex())
      publishReady()
    })
  })().catch((err) => log.memory.warn('search replica: reopen failed', { error: err instanceof Error ? err.message : String(err) }))

  void Promise.all([import('../search/incremental-queue.js'), import('../event-bus.js'), import('./task-replica-store.js'), import('../memory-pressure.js')])
    .then(([{ createIncrementalQueue }, { bus }, { TASK_REPLICA_SOURCE }, mp]) => {
      if (stopped) return
      const queue = createIncrementalQueue({ debounceMs: 2_000, dispatch: syncLocalTasks })
      unsubs.push(() => { void queue.stop() })
      bus.subscribe(name, (event) => {
        if (!enabled || event.source === TASK_REPLICA_SOURCE) return
        const data = event.data as { task?: { id?: unknown } | null; taskIds?: unknown } | undefined
        const ids = typeof data?.task?.id === 'string' ? [data.task.id]
          : Array.isArray(data?.taskIds) ? data.taskIds.filter((v): v is string => typeof v === 'string') : []
        for (const id of ids) queue.enqueue(id, event.name === 'task:deleted' ? 'delete' : 'sync')
      }, { global: true, interest: ['task:created', 'task:updated', 'task:completed', 'task:deleted'] })
      unsubs.push(() => bus.unsubscribe(name))
      unsubs.push(mp.onMemoryPressureChange((shedding, level) => {
        void wiring().then((w) => {
          if (!w.searchV2IndexOpen()) return
          const index = w.getSearchV2Index()
          if (shedding) {
            void index.suspendEmbedder().then(() => log.memory.warn('search replica: model released under memory pressure', { level }))
          } else {
            index.resumeEmbedder()
          }
        })
      }))
    })
    .catch((err) => log.memory.warn('search replica: local writes not wired', { error: err instanceof Error ? err.message : String(err) }))

  // The leader just stopped answering: the next search is this copy's, so load the model now.
  unsubs.push(onLeaderPresence((answers) => {
    if (stopped || answers || !enabled || state?.syncedAt == null) return
    void warm('leader away')
  }))

  const tick = setInterval(() => {
    void (async () => {
      if (stopped || !enabled || state?.syncedAt == null) return
      if (Date.now() - lastWarmAt < WARM_EVERY_MS) return
      if (!(await deps.macAway())) return
      await warm('mac away')
    })().catch(() => {})
  }, TICK_MS)
  tick.unref?.()

  return {
    stop: async () => {
      stopped = true
      stopping = true
      if (wipeTimer) clearTimeout(wipeTimer)
      wipeTimer = null
      clearInterval(tick)
      for (const u of unsubs.splice(0)) u()
      unlisten?.()
      unlisten = null
    },
  }
}

/** Tests only. */
export function _resetSearchReplicaStoreForTesting(overrides: Partial<SearchReplicaStoreDeps> = {}): void {
  state = null
  enabled = false
  reason = 'off'
  map.clear()
  mapBuilt = false
  allDirty = true
  dirty.clear()
  unlisten?.()
  unlisten = null
  lastWarmAt = 0
  warmedOnce = false
  if (wipeTimer) clearTimeout(wipeTimer)
  wipeTimer = null
  wiping = null
  wipeNotBefore = 0
  droppedSince = false
  wroteHereSince = false
  stopping = false
  chain = Promise.resolve()
  deps = { totalMb: () => Math.round(os.totalmem() / (1024 * 1024)), macAway: defaultMacAway, ...overrides }
  setCompanionSearchReady(false, null)
}
