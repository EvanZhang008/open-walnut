/**
 * The answers this leader keeps of its hosts' history reads (sessions/host-history-reads.ts): the
 * store in memory under the budget it shares with the parsed history cache, and its glue to the
 * copies on disk (host-history-kept-disk.ts), so a read this server forgot (a restart, the budget,
 * the idle drop) still asks its host with the version it last had. The reads module decides where
 * a read goes and asks the host; this one holds what came back.
 */
import { BudgetLru } from '../budget-lru.js'
import type { HostHistoryRead } from '../session-channel/host-calls.js'
import type { SessionHistoryMessage } from '../session-history.js'
import type { HistoryWire } from './host-history-answer.js'
import { ONE_OFF_READS, slowLineDue } from './host-history-delta.js'
import { _resetKeptAnswersForTesting, flushKeptAnswers, forgetKeptAnswer, keptAnswerDropped, keptOnDisk, keptVersionOnDisk, loadKeptAnswer } from './host-history-kept-disk.js'
import { currentReadAsk } from '../hosts/read-progress.js'
import { isHeldOpenOf, isHeldResident } from './history-held-proof.js'

/**
 * The kept answers share the budget of this server's parsed history cache (session-history.ts
 * shares it through shareHistoryBudget): a host-judged session's rows are held here instead of
 * there, so one budget bounds the parsed history this server holds, whichever end parsed it.
 */
let budgetNow: () => { budget: number; other: number } = () => ({ budget: 64 * 1024 * 1024, other: 0 })

/** Time to leave a request after the wait, for the degraded answer to reach it. */
export const STALE_ANSWER_MARGIN_MS = 500

/**
 * `diskUsedAt`: a copy loaded back from disk that the host has not confirmed yet, last used then
 * (host-history-kept-disk.ts). `rewound`: such a copy of a session rewound in place (loadHeld).
 * `chars`: its size by the shared budget (set by keep).
 */
export interface KeptAnswer { sid: string; member: HostHistoryRead; version: string; value: unknown; diskUsedAt?: number; rewound?: true; chars?: number }

/**
 * How long a kept answer may sit unread. A poll that finds the version unchanged is answered `same`
 * with no body, so an answer read at all is read often, and one unread for half an hour is a session
 * nobody watches: its next read pulls the whole answer again over the link (a read the history
 * route's first paint covers from its disk copy). The readers below are asked once per exact
 * argument list (a byte range, a tool result, a subagent, an anchor, an indexing body): unless the
 * same page is asked again within minutes, its answer is never read again.
 */
export const KEPT_ANSWER_IDLE_MS = 30 * 60_000
export const KEPT_ONE_OFF_IDLE_MS = 5 * 60_000
const keptIdleMs = (e: KeptAnswer): number => (ONE_OFF_READS.has(e.member) ? KEPT_ONE_OFF_IDLE_MS : KEPT_ANSWER_IDLE_MS)

/** The answers kept here: key (sid, reader, arguments) -> the host's version and the decoded value. Least recently read first. */
export const kept = new BudgetLru<KeptAnswer>({ stays: (key) => isHeldResident(key), onDrop: (key) => { staleLoad(key); keptAnswerDropped(key) } })
/** Disk loads in flight, by key: an answer kept or dropped meanwhile makes the load's copy out of date. */
const diskLoads = new Map<string, { stale: boolean; done: Promise<void>; at: number }>()
export const loadingFromDisk = (key: string): boolean => diskLoads.has(key)
export const staleLoad = (key: string): void => { const l = diskLoads.get(key); if (l) l.stale = true }

/**
 * How long a read waits for its copy on disk before it goes on without one (a few ms to 0.1 s for
 * MBs, measured), and never past what its request has left (ReadAsk) less the margin its answer needs.
 * An open that may be answered from a held page (history-held-proof.ts) waits for a load twice, for the page and
 * then for its ask of the host: both are counted from the load's start, so it asks no later than any other.
 * A request with no room left is answered by its own ceiling whatever the read does (remote-read-bound.ts
 * cuts it), and the read goes on for the next ask: it takes all of DISK_LOAD_MS, as its copy makes the
 * host's answer `same` or a delta, not the whole answer. 2026-12-11 on the Mac: a shared read cut at its
 * request's ceiling (and the read ahead started after an answer) skipped every copy, so each window
 * it read crossed whole.
 */
export const DISK_LOAD_MS = 1_000
const diskWaitMs = (): number => {
  const left = (currentReadAsk()?.answerByAt ?? Infinity) - Date.now() - STALE_ANSWER_MARGIN_MS
  return left > 0 ? Math.min(DISK_LOAD_MS, left) : DISK_LOAD_MS
}

/**
 * The copy of this read kept on disk, held here again, marked with when it was last used until the
 * host confirms it (undefined: none, not the version it says, or not loaded in time; one that comes
 * later is still held for the next read).
 */
export async function heldFromDisk(host: string, sid: string, member: HostHistoryRead, key: string): Promise<KeptAnswer | undefined> {
  return (await loadHeld(host, sid, member, key, false)).held
}

/** The key a read's kept answer is held by: its session, reader and arguments past the session's own. */
export const hostReadKey = (sid: string, member: HostHistoryRead, extra: readonly unknown[]): string => `${sid}\u0000${member}\u0000${JSON.stringify(extra)}`

/**
 * The kept answer of a read that a page may be shown before its host answers: one the host answered
 * in this run, or its copy on disk loaded back (waiting as heldFromDisk does) whose side record names
 * the same version (host-history-kept-disk.ts keptVersionOnDisk). A copy with no side record, with one
 * of another copy (an older Walnut wrote the copy since), or with one a crash left between the two
 * writes is not shown: its read waits for the host as before. Undefined: none that may be shown.
 *
 * 2026-12-12 on the Mac: production restarts on every deploy, and after each the first read of a
 * session held a copy only on disk; its first older page asked the host for the window still being
 * written (687 and 1399 ms), and a page's open waited for its host, not for its copy.
 */
export async function vouchedCopy(host: string, sid: string, member: HostHistoryRead, key: string): Promise<KeptAnswer | undefined> {
  // A read of it (`get`): a copy shown on every ask is not the first the budget lets go of.
  const held = kept.get(key) ?? (await loadHeld(host, sid, member, key, true)).held
  if (!held) return undefined
  if (held.diskUsedAt === undefined) return held
  // Refused before at this version: not checked again on every ask (three small reads each).
  if (refused.get(key)?.copy === held.version) return undefined
  const version = await keptVersionOnDisk(host, key).catch(() => null)
  if (version === held.version) return held
  // Remembered only when the side record names another copy. One that could not be read (none
  // yet, a write under way, no descriptor left) may be there on the next ask: remembered, it would
  // refuse a good copy for the life of the process.
  if (version !== null) {
    refused.delete(key)
    refused.set(key, { copy: held.version, side: version })
    if (refused.size > REFUSALS_MAX) refused.delete(refused.keys().next().value!)
  }
  return undefined
}
/**
 * Whether the copy of (host, key) on disk is likely to be vouched for, without loading it: its side
 * record names a version of this copy (keptVersionOnDisk, a few small reads) that was not refused
 * before. vouchedCopy decides; this only says whether waiting for it is worth a cut.
 */
export async function vouchedOnDisk(host: string, key: string): Promise<boolean> {
  const version = await keptVersionOnDisk(host, key).catch(() => null)
  return version !== null && refused.get(key)?.side !== version
}
/**
 * Each kept answer whose side record did not vouch for it (vouchedCopy), newest last: the copy's
 * version, which vouchedCopy meets again, and the version its side record named, which is all
 * vouchedOnDisk reads.
 */
const refused = new Map<string, { copy: string; side: string }>()
const REFUSALS_MAX = 500

/**
 * A kept answer's version known from beside its copy on disk (host-history-kept-disk.ts
 * keptVersionOnDisk) while the copy is still loading: an ask may name it, and takes the copy for the
 * host's `same` or delta once `loading` ends (none kept then: the copy was not that version after all).
 */
export interface PendingKept extends KeptAnswer { loading: Promise<void> }

/**
 * heldFromDisk for an ask of the host: when the copy is not loaded in time but its side record names
 * its version, that version, the copy still loading (2026-12-12: after a wake, with the loop held for
 * seconds, three reads asked with no version and the host answered 0.6 to 9.8 MB whole).
 */
export async function heldForAsk(host: string, sid: string, member: HostHistoryRead, key: string): Promise<KeptAnswer | PendingKept | undefined> {
  if (!keptOnDisk(member)) return undefined
  // Beside the load, from its start: a few hundred bytes, never the copy.
  const side = keptVersionOnDisk(host, key).catch(() => null)
  const { held, withinMs, landed } = await loadHeld(host, sid, member, key, true)
  if (held) return held
  const version = await side
  const now = kept.peek(key)
  if (now) return now
  // Loaded, with no copy to keep (none, or not its version): nothing was late.
  if (landed) return undefined
  const loading = diskLoads.get(key)?.done
  const n = slowLineDue(`diskLate\u0000${sid}\u0000${member}`)
  if (version && loading) {
    if (n) (await import('../../logging/index.js')).log.session.info('host history read asked with its version from beside the copy: the copy was not loaded in time', { host, sessionId: sid, member, waitedMs: withinMs, ...(n > 1 ? { lines: n } : {}) })
    return { sid, member, version, value: undefined, loading }
  }
  if (n) (await import('../../logging/index.js')).log.session.info('host history read asked without its copy on disk: the load was not done in time', { host, sessionId: sid, member, waitedMs: withinMs, ...(n > 1 ? { lines: n } : {}) })
  return undefined
}

async function loadHeld(host: string, sid: string, member: HostHistoryRead, key: string, quiet: boolean): Promise<{ held: KeptAnswer | undefined; withinMs: number; landed: boolean }> {
  if (!keptOnDisk(member)) return { held: undefined, withinMs: 0, landed: true }
  const under = diskLoads.get(key)
  const withinMs = under && isHeldOpenOf(sid) ? Math.min(diskWaitMs(), Math.max(0, under.at + DISK_LOAD_MS - Date.now())) : diskWaitMs()
  let loaded = under?.done
  if (!loaded) {
    const load = { stale: false, done: Promise.resolve(), at: Date.now() }
    // Asked beside the load, not after it: one row read (servesWhileAway says what it is for).
    const rewound = rewoundInPlace(sid)
    load.done = loadKeptAnswer(host, key)
      .then(async (copy) => (copy ? { copy, value: await fromWire(copy.wire), rewound: await rewound } : null), () => null)
      .then((got) => {
        // An answer kept or dropped meanwhile (a read that landed, its eviction, a reset, a rewind) is newer than the disk.
        if (got && !load.stale && !kept.has(key)) keep(key, { sid, member, version: got.copy.version, value: got.value, diskUsedAt: got.copy.usedAt, ...(got.rewound ? { rewound: true as const } : {}) }, got.copy.chars)
      })
      .finally(() => { if (diskLoads.get(key) === load) diskLoads.delete(key) })
    diskLoads.set(key, load)
    loaded = load.done
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let landed = false
  const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, withinMs) })
  await Promise.race([loaded.then(() => { landed = true }), late]).finally(() => clearTimeout(timer))
  // Asked without its version, so the host answers whole: said (throttled), as a cause of whole answers.
  if (!landed && !quiet) {
    const n = slowLineDue(`diskLate\u0000${sid}\u0000${member}`)
    if (n) (await import('../../logging/index.js')).log.session.info('host history read asked without its copy on disk: the load was not done in time', { host, sessionId: sid, member, waitedMs: withinMs, ...(n > 1 ? { lines: n } : {}) })
  }
  return { held: kept.peek(key), withinMs, landed }
}

/**
 * Whether a kept answer may stand in for a host that does not answer: one held here, or one from
 * disk used as lately as a copy in memory would still be held (KEPT_ANSWER_IDLE_MS), never one days
 * old, and never one of a session rewound in place: a rewind drops the copies this server holds in
 * memory with their files, but one kept on disk under arguments nothing here held then stays, and
 * nothing on it says which side of the rewind it is from. Shown, it would bring back the turn he
 * took back. It still gives the ask its version, and serves once the host says `same`.
 */
export function servesWhileAway(e: KeptAnswer | undefined): e is KeptAnswer {
  if (!e) return false
  return e.diskUsedAt === undefined || (!e.rewound && usedLately(e.diskUsedAt, e.member))
}

/** The kept answer of a read that may stand in for its host now (servesWhileAway), from memory or its copy on disk. */
export async function copyWhileAway(host: string, sid: string, member: HostHistoryRead, extra: readonly unknown[] = []): Promise<KeptAnswer | undefined> {
  const key = hostReadKey(sid, member, extra)
  const held = kept.peek(key) ?? await heldFromDisk(host, sid, member, key)
  return servesWhileAway(held) ? held : undefined
}

/**
 * Whether `sid` was ever rewound in place, by its row here (the host's cuts are on the leader's copy:
 * session-tracker.ts applyHostChannelBatch, host-judged-controls.ts takeAnsweredCuts).
 * session-history.ts gives its own reader of the row's cuts (shareRewoundCheck), the one its parse
 * filters by: this module reads no row itself. Never rejects.
 */
let rewoundCheck: (sid: string) => Promise<boolean> = async () => false
const rewoundInPlace = (sid: string): Promise<boolean> => rewoundCheck(sid).catch(() => false)

/** session-history.ts: whether a session's row holds an in-place rewind cut. */
export function shareRewoundCheck(read: (sid: string) => Promise<boolean>): void {
  rewoundCheck = read
}

/**
 * Whether a kept answer last used at `usedAt` was used as lately as a copy in memory is still held:
 * KEPT_ANSWER_IDLE_MS, or KEPT_ONE_OFF_IDLE_MS for a one-off read `member` (none: the longer).
 */
export function usedLately(usedAt: number, member?: string): boolean {
  const oneOff = member !== undefined && ONE_OFF_READS.has(member)
  return Date.now() - usedAt <= (oneOff ? KEPT_ONE_OFF_IDLE_MS : KEPT_ANSWER_IDLE_MS)
}

export function keep(key: string, entry: KeptAnswer, chars: number): void {
  staleLoad(key)
  entry.chars = chars
  kept.set(key, entry, chars)
  evict('budget', key)
}

/**
 * Drop the least recently read kept answers (never `spare`) until this and the parse cache fit their
 * one budget, the one-off reads first (ONE_OFF_READS: a byte range, a tool result, an anchor: asked
 * once per argument list). 2026-12-10 on the Mac: a thread read paging back through a lead's chat
 * filled the budget with range answers and pushed out the tails the transcript sweep polls, 293
 * drops in 11 minutes, each dropped tail pulled whole from its host again (176 MB of tail answers).
 * The pages held for a click (history-held-proof.ts isHeldResident, a bounded part of the budget) are
 * not dropped for room: fetched before the click, they are the least recently read of all. Under
 * memory pressure they go as any other.
 */
function evict(why: 'budget' | 'shed', spare?: string): void {
  const { budget, other } = budgetNow()
  kept.fit(budget, other, why, spare, isOneOff)
}
const isOneOff = (e: KeptAnswer): boolean => ONE_OFF_READS.has(e.member)

/** session-history.ts: the budget its parse cache and these answers share, and what its cache holds. */
export function shareHistoryBudget(read: () => { budget: number; other: number }): void {
  budgetNow = read
}

export async function fromWire(wire: HistoryWire): Promise<unknown> {
  if (!wire || typeof wire !== 'object') return null
  if (wire.k === 'v') return wire.value
  const { markHistoryRows } = await import('../session-history.js')
  const rows = Array.isArray(wire.rows) ? wire.rows : []
  markHistoryRows(rows, wire.meta)
  return wire.k === 'rows' ? rows : { ...wire.value, messages: rows }
}

/**
 * The newest whole history the host answered for `sid` (a stale copy for a failed read's caller), if
 * kept. `confirmed`: only one the host answered in this run, never a copy loaded back from disk.
 */
export function keptHostHistoryOf(sid: string, o: { confirmed?: boolean } = {}): SessionHistoryMessage[] | undefined {
  let found: SessionHistoryMessage[] | undefined
  for (const k of kept.keys()) {
    const e = kept.peek(k)
    if (!e || (o.confirmed && e.diskUsedAt !== undefined)) continue
    if (e.sid === sid && e.member === 'readSessionHistory' && Array.isArray(e.value) && servesWhileAway(e)) found = e.value as SessionHistoryMessage[]
  }
  return found
}

/**
 * `sid`'s history means something else now though its transcript's bytes are the same (an in-place
 * rewind: session-history.ts invalidateSessionHistoryCaches): every answer kept of it is wrong, and
 * goes from memory and from disk. A kept answer is the history a failed read's caller finds
 * (keptHostHistoryOf) and what stands in for the host while it is away, so the turn he took back
 * would be shown again. A copy still loading from disk is not kept when it lands. A copy on disk
 * under arguments nothing here holds now stays (the files are named by a hash of their key, none by
 * its session): loaded later, it is marked as a rewound session's and shown to nobody until the host
 * says it is still its answer (loadHeld, servesWhileAway).
 */
export function dropKeptHostHistoryOf(host: string, sid: string): number {
  let dropped = 0
  for (const key of kept.keys()) {
    if (kept.peek(key)?.sid !== sid) continue
    kept.delete(key)
    staleLoad(key)
    forgetKeptAnswer(host, key)
    dropped++
  }
  // hostReadKey begins with the session's id.
  for (const key of diskLoads.keys()) if (key.startsWith(`${sid}\u0000`)) staleLoad(key)
  return dropped
}

/** Memory pressure (session-history.ts setHistoryCacheShedding lowered the shared budget): fit it, the newest kept. */
export function shedKeptHostHistory(): void {
  evict('shed', kept.newestKey())
  // The copies still waiting for their write hold their rows too: written now, they let them go.
  void flushKeptAnswers()
}

/** Drop the answers nobody read for their idle age (KEPT_ANSWER_IDLE_MS, KEPT_ONE_OFF_IDLE_MS); the newest stays. */
export function dropIdleKeptHostHistory(now = Date.now()): number {
  return kept.dropIdle(keptIdleMs, now)
}

/** What is kept now (the memory ledger reads it). */
export function keptHostHistoryState(): { entries: number; chars: number } {
  // A copy waiting for its write holds the same rows as its kept answer (until a shed writes it): not counted twice.
  return { entries: kept.size, chars: kept.chars }
}

/** What is kept, by reader, and how the cache has been used (the memory sample's note, history-cache-idle.ts). */
export function keptHostHistoryUse(): { byMember: Map<string, { entries: number; chars: number }>; stats: typeof kept.stats } {
  return { byMember: kept.tally((e) => e.member), stats: kept.stats }
}

/** Tests: forget the kept answers; a restart (`restartOnly`) keeps the copies on disk, a fresh test starts with none. */
export async function _resetKeptHostAnswersForTesting(o: { restartOnly?: boolean } = {}): Promise<void> {
  refused.clear()
  for (const key of diskLoads.keys()) staleLoad(key)
  await Promise.all([...diskLoads.values()].map((l) => l.done))
  await _resetKeptAnswersForTesting({ files: o.restartOnly !== true })
  kept.clear()
}
