/**
 * A byte range of a host-judged transcript that its host answered `final`, answered from the copy
 * this leader keeps (in memory or on its disk) with no call to the host: the bytes of a transcript
 * Claude Code appends to never change below its end, so once every byte the answer depends on is
 * written the host's answer is the same every time it is asked (session-history.ts HistoryRange:
 * `fileSize` is the range's end plus one, and `final` says the line across its end, the line after
 * and a reply's lookahead were all whole).
 *
 * Why (2026-12-11, a 1 GB session on a host reached through the user's relay): each older page
 * (session-history-pages.ts) asked its host 3 to 4 times, a probe of the file's size and a window or
 * three, and each ask costs a stream open and a request on the link, 250 to 450 ms however small the
 * answer: 1.2 to 1.8 s a page with every answer already kept here (`same`). After a leader restart the
 * window index is gone, and finding the page's window took 5 to 14 asks: 3 to 4.3 s, and the page's
 * time budget ran out with 13 rows where the next try showed 237.
 *
 * Served only while the file is the one that answer came from and nothing rewound it in place: the
 * session's own size probe (the zero-length range, which a session with in-place rewinds answers
 * null) was answered by the host within RANGE_PROBE_FRESH_MS and names the same file incarnation
 * (`epoch`). Every older page asks (or reuses) such a probe before its windows. A copy served this way
 * is asked again in the background at most every FINAL_RANGE_RECHECK_MS, so an answer the host now
 * makes differently (its parser changed in an update) replaces the kept one for the next read.
 */
import type { SessionHistoryMessage } from '../session-history.js'
import { kept, heldFromDisk, hostReadKey, usedLately, vouchedCopy, type KeptAnswer } from './host-history-kept.js'
import { countForPage, currentPageProbe } from '../hosts/read-progress.js'
import { isUnsettledRow } from '../history-delta.js'
import { rowPlace } from '../transcript-row-place.js'
import { sameStreamEpoch } from '../../providers/stream-epoch-core.js'

/** How long a size probe the host answered stands for the file it names. */
export const RANGE_PROBE_FRESH_MS = 60_000
/** How long the probe an older page started with stands for that page's ranges (above the 60 s it
 *  was fresh by at the start): a page's budget is a few seconds, and its reads go on past it only
 *  while a window is on its way. */
export const PAGE_PROBE_HOLD_MS = 10_000
/** A final range served from its copy is asked of the host again at most this often. */
export const FINAL_RANGE_RECHECK_MS = 10 * 60_000
const RECHECKS_MAX = 2_000

const MEMBER = 'readSessionHistoryRange'
const rangeKey = (sid: string, start: number, end: number): string => hostReadKey(sid, MEMBER, [start, end])
const probeKey = (sid: string): string => rangeKey(sid, 0, 0)

interface RangeValue { fileSize?: unknown; epoch?: unknown; final?: unknown }
const rangeOf = (v: unknown): RangeValue | null => (v && typeof v === 'object' ? v as RangeValue : null)

/** When the host last answered (or confirmed) each kept answer this run. */
const confirmedAt = new Map<string, number>()
/** The host answered `key` (whole, or `same`): its kept copy is current now. */
export function noteHostConfirmed(key: string, at = Date.now()): void {
  confirmedAt.delete(key)
  confirmedAt.set(key, at)
  if (confirmedAt.size > RECHECKS_MAX * 2) confirmedAt.delete(confirmedAt.keys().next().value!)
}

/** Whether the host answered (or confirmed) `key` at `at` or later. */
export function hostConfirmedSince(key: string, at: number): boolean {
  return (confirmedAt.get(key) ?? -1) >= at
}

/**
 * The session's size probe as its host answered it within `maxAgeMs` (undefined: none that recent,
 * or the host answered null). An older page may plan from it instead of asking again.
 */
export function recentRangeProbe(sid: string, maxAgeMs = RANGE_PROBE_FRESH_MS): { fileSize: number; epoch?: string } | undefined {
  const key = probeKey(sid)
  const at = confirmedAt.get(key)
  if (at === undefined || Date.now() - at > maxAgeMs) return undefined
  const v = rangeOf(kept.peek(key)?.value)
  if (!v || typeof v.fileSize !== 'number') return undefined
  return { fileSize: v.fileSize, ...(typeof v.epoch === 'string' ? { epoch: v.epoch } : {}) }
}

/** When the host last answered (or confirmed) the session's size probe this run, if it has. */
export function rangeProbeConfirmedAt(sid: string): number | undefined {
  return confirmedAt.get(probeKey(sid))
}

/** recentRangeProbe for an older page to plan from: none for a session rewound in place (its ranges answer null). */
export async function recentPageProbe(sid: string): Promise<{ fileSize: number; epoch?: string } | undefined> {
  const probe = recentRangeProbe(sid)
  return probe && !(await rewoundInPlace(sid)) ? probe : undefined
}

/**
 * The kept answer of the range [start, end] of `sid` the host answered within `maxAgeMs`, of file
 * incarnation `epoch`, whether or not the range is final: the rows it held then are still the file's
 * rows up to where it ended (the file only grows), which is what an older page takes of the window
 * its held row is in (session-history-pages.ts).
 */
export function recentRangeCopy(sid: string, start: number, end: number, epoch: string | undefined, maxAgeMs = RANGE_PROBE_FRESH_MS): RangeCopy | undefined {
  if (epoch === undefined) return undefined
  const key = rangeKey(sid, start, end)
  const at = confirmedAt.get(key)
  if (at === undefined || Date.now() - at > maxAgeMs) return undefined
  return rangeCopyOf(kept.peek(key)?.value, epoch)
}

/** A kept range answer's rows and the file they were read from. */
export interface RangeCopy { messages: SessionHistoryMessage[]; fileSize: number; epoch?: string; firstTimestamp?: string }
function rangeCopyOf(value: unknown, epoch: string): RangeCopy | undefined {
  const v = value as { messages?: unknown; fileSize?: unknown; epoch?: unknown } | undefined
  if (!v || !Array.isArray(v.messages) || typeof v.fileSize !== 'number' || typeof v.epoch !== 'string' || !sameStreamEpoch(v.epoch, epoch)) return undefined
  return v as RangeCopy
}

/**
 * Whether rows parsed from an older end of the file are what a parse of it now makes of them: none
 * a later line still changes (history-delta.ts isUnsettledRow: a row still in the CLI's queue, which
 * moves to where the CLI takes it; a turn's reply, which can gain lines; a tool waiting for its
 * result; a background agent run not yet proven stopped), and none queued. Rows that pass are the
 * same however far the file grew.
 */
export function rowsFrozen(rows: readonly SessionHistoryMessage[]): boolean {
  return rows.every((m) => !m.queued && !isUnsettledRow(m))
}

/**
 * The held row (`rows[at]`) is a compaction's boundary or the summary after it. The CLI writes the
 * boundary, the summary, then the `/compact` line, which is shown above the boundary
 * (history-parse.ts floatCompactCommands): a copy taken between those writes lacks a row the page
 * shows, and an older page is never asked again. No flag on a row says the line is still to come,
 * so a page held there asks its host.
 */
export function heldAtCompaction(rows: readonly SessionHistoryMessage[], at: number): boolean {
  const boundary = (m: SessionHistoryMessage | undefined) => m?.role === 'system' && m.systemVariant === 'compact'
  return boundary(rows[at]) || boundary(rows[at - 1])
}

/**
 * The window that holds an older page's held row (`beforeId`, stamped `before`) from a copy kept
 * here, or undefined (the page asks its host): one the host answered moments ago (within
 * `recentMs`, of incarnation `epoch`), else, for the window still being written as a probe the host
 * answered now or moments ago says (`confirmed`), a copy answered longer ago (heldRangeCopy) whose
 * rows up to the held one inclusive are frozen (rowsFrozen: a held row floated to the end as still
 * queued would land after rows written since) and whose held row is not at a compaction
 * (heldAtCompaction). Each counted on the page's tally.
 */
export async function heldRowWindow(o: {
  host: string; sid: string; start: number; end: number; epoch: string | undefined; recentMs: number
  probe: { fileSize: number; epoch?: string }; confirmed: boolean; beforeId: string; before: string
}): Promise<RangeCopy | undefined> {
  const recent = recentRangeCopy(o.sid, o.start, o.end, o.epoch, o.recentMs)
  if (recent) {
    if (rowPlace(recent.messages, o.beforeId, o.before) < 0) return undefined
    countForPage((t) => { t.recentCopies++ })
    return recent
  }
  if (!o.confirmed || o.probe.fileSize > o.end) return undefined
  const kept = await heldRangeCopy(o.host, o.sid, o.start, o.end, o.probe)
  const at = kept ? rowPlace(kept.messages, o.beforeId, o.before) : -1
  if (at < 0 || !rowsFrozen(kept!.messages.slice(0, at + 1)) || heldAtCompaction(kept!.messages, at)) return undefined
  countForPage((t) => { t.heldCopies++ })
  return kept
}

/**
 * The kept answer of the range [start, end] of `sid` of any age, for a page whose size probe the host
 * answered now or moments ago (`probe`, host-confirmed): the copy the host answered this run, or its
 * copy on disk whose side record vouches for it (host-history-kept.ts vouchedCopy). The file only grows
 * in one incarnation, so every row it held is still the file's up to where it ended; the page takes
 * only the rows before the row it holds, so a copy that holds that row answers the page exactly
 * (2026-12-12 on the Mac, after restarts: a first older page asked the window still being written,
 * 687 and 1399 ms, though its copy on disk held every row the page showed). Not one last used more
 * than KEPT_ANSWER_IDLE_MS ago, nor one of another
 * incarnation, nor one longer than the file is now (cut since and written again), nor of a session
 * rewound in place. The caller checks that it holds the row, and that the rows up to it are frozen
 * (rowsFrozen): a row a later line still changes is read fresh.
 */
export async function heldRangeCopy(host: string, sid: string, start: number, end: number, probe: { fileSize: number; epoch?: string }): Promise<RangeCopy | undefined> {
  if (probe.epoch === undefined) return undefined
  const key = rangeKey(sid, start, end)
  const held = await vouchedCopy(host, sid, MEMBER, key)
  // None in memory and none on disk that its side record vouches for. The host's confirmation of
  // this run (confirmedAt) outlives the copy (the idle drop, the budget) and is no copy by itself.
  if (!held) return undefined
  // Used (confirmed by its host, in this run or before it) as lately as a copy in memory is kept: an
  // old copy may be of a file cut and grown back in the same incarnation, or of an older parser.
  // The page that takes it keeps the window fresh (host-history-probe-keep.ts keepWindowFresh), so
  // the host's answer replaces it within a round.
  const usedAt = held.diskUsedAt ?? confirmedAt.get(key)
  // As lately as any copy in memory, not a one-off read's: a restart comes every 30 to 60 minutes.
  if (usedAt === undefined || !usedLately(usedAt)) return undefined
  const copy = rangeCopyOf(held.value, probe.epoch)
  if (!copy || copy.fileSize > probe.fileSize) return undefined
  return (await rewoundInPlace(sid)) ? undefined : copy
}

const recheckedAt = new Map<string, number>()

async function rewoundInPlace(sid: string): Promise<boolean> {
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    return ((await getSessionByClaudeId(sid))?.inPlaceRewinds?.length ?? 0) > 0
  } catch {
    return true
  }
}

/**
 * The kept answer of the range `extra` ([start, end]) of `sid` when it is final (see the header),
 * else undefined: the caller asks the host as before. `recheck` asks the host in the background.
 */
export async function finalRangeAnswer(host: string, sid: string, key: string, extra: readonly unknown[], recheck: () => void): Promise<unknown> {
  const [start, end] = extra
  if (typeof start !== 'number' || typeof end !== 'number' || !(end > start)) return undefined
  // An older page's probe holds for the whole page (hosts/read-progress.ts runWithPageProbe), for at
  // most PAGE_PROBE_HOLD_MS: a page cut by its request's ceiling reads on behind it, maybe for minutes.
  // A probe the host answered since comes first (it may name another file).
  const held = currentPageProbe(sid)
  const probe = recentRangeProbe(sid) ?? (held && Date.now() - held.at <= PAGE_PROBE_HOLD_MS ? held : undefined)
  if (!probe) return missed('no-fresh-probe')
  if (probe.epoch === undefined) return missed('probe-no-epoch')
  if (probe.fileSize <= end) return missed('reaches-end')
  const entry: KeptAnswer | undefined = kept.peek(key) ?? await heldFromDisk(host, sid, MEMBER, key)
  const v = rangeOf(entry?.value)
  if (!entry || !v) return missed('no-copy')
  // Final as its host read it (session-history.ts HistoryRange; a host before that answers none), of the same file incarnation.
  if (v.final !== true) return missed('not-final')
  // Answered while the file ended inside the range: the window was still being written then.
  if (typeof v.fileSize !== 'number' || v.fileSize <= end) return missed('copy-short')
  if (typeof v.epoch !== 'string' || !sameStreamEpoch(v.epoch, probe.epoch)) return missed('epoch-differs')
  // A rewind in place since (this side's record of it): the host answers such a session's ranges null now.
  if (await rewoundInPlace(sid)) return missed('rewound')
  kept.get(key)
  countForPage((t) => { t.finalCopies++ })
  // Last asked here, or confirmed by the host this run, or (a copy loaded back after a restart) when
  // the host last confirmed the copy on disk.
  const last = recheckedAt.get(key) ?? confirmedAt.get(key) ?? entry.diskUsedAt
  if (last === undefined || Date.now() - last >= FINAL_RANGE_RECHECK_MS) {
    recheckedAt.delete(key)
    recheckedAt.set(key, Date.now())
    if (recheckedAt.size > RECHECKS_MAX) recheckedAt.delete(recheckedAt.keys().next().value!)
    recheck()
  }
  return entry.value
}

/**
 * Why a range was not answered from its copy, counted for the older page asking (the history route's
 * "older page answered" line): no size probe recent enough, a probe without the file's incarnation,
 * a range reaching the end of the file (the window still being written), no copy kept, a copy the
 * host did not answer final, a copy answered while the file ended inside the range, a copy of
 * another incarnation, a session rewound in place.
 */
export type FinalCopyMiss = 'no-fresh-probe' | 'probe-no-epoch' | 'reaches-end' | 'no-copy' | 'not-final' | 'copy-short' | 'epoch-differs' | 'rewound'
function missed(why: FinalCopyMiss): undefined {
  countForPage((t) => { t.copyMissed[why] = (t.copyMissed[why] ?? 0) + 1 })
  return undefined
}

/** Tests: forget when anything was confirmed or asked again. */
export function _resetFinalRangesForTesting(): void {
  confirmedAt.clear()
  recheckedAt.clear()
}
