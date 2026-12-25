/**
 * A fork's history is its ancestors' transcript followed by its own. Read here for every reader
 * that joins them: the web full read, its older page that reaches the fork's own start or the
 * start of a source it pages (olderPageSource), and the /api/v1 rich history.
 *
 * The ancestors are joined only to a read of the fork's own transcript that holds its start.
 * 2026-11-17: two forks past the byte ceiling were served as [parent][4 MB tail of the fork],
 * months of the fork's own turns missing between the two; each new turn moved the tail's start,
 * so every refresh took rows out of the middle of what the reader was looking at.
 */
import { log } from '../../logging/index.js'
import { OUTAGE_REPEAT_WINDOW_MS } from '../../logging/outage-repeat.js'
import { storedHistoryFailure, storedHistoryText } from '../history-remote/stored-history-words.js'
import { getSessionByClaudeId } from '../session-tracker.js'
import { readSessionHistoryRange, rewriteHistoryRemoteImages, type SessionHistoryMessage } from '../session-history.js'
import type { SessionRecord } from '../types.js'
import { joinParsedRows } from '../history-parse.js'
import { BudgetLru } from '../budget-lru.js'
import { registerMemoryHolder } from '../observability/memory-ledger.js'
import { stringCharsOf } from '../observability/memory-shape.js'
import { joinFork, forkReadPoints, type ForkJoin } from './fork-join.js'

export interface ForkPrefix {
  messages: SessionHistoryMessage[]
  /** An ancestor was itself read as a window: the joined history is windowed too. */
  windowed: boolean
  finishedAgentIds: string[]
  /**
   * The rows begin inside this ancestor's transcript: it is too long to read whole and was read
   * at the point the session below it began (ForkReadAt), or as a window that holds rows that
   * session copied. What is older than the first row here is on its older pages (the history
   * route's `from`), and its own sources are not among the rows: they come when those pages reach
   * its start.
   */
  older?: { sid: string }
}

/**
 * The rows a fork's sources are read for, when a source too long to read whole is to be read at
 * the fork point: the fork's own rows as read (whole, or with `page` an older page of them that
 * reached its start, whose reader holds a row stamped `nextTime` next).
 */
export interface ForkReadAt {
  rows: readonly SessionHistoryMessage[]
  page?: boolean
  nextTime?: string
  /** The session whose panel draws the rows, when that is not the fork (a page of its source that reached that source's start). */
  shownBy?: { sessionId: string; host: string | undefined }
}

const MAX_FORK_DEPTH = 5 // backstop against pathological/cyclic chains
/** How far an older page's `from` is looked for up a fork's line: each page moves one source up, so further than a prefix read goes. */
const MAX_PAGED_FORK_DEPTH = 40

type Queued = ForkJoin<SessionHistoryMessage>['queued']

/** The sessions a fork descends from, its parent first: a lookup per hop, no transcript read. */
export async function forkAncestorsOf(
  record: Pick<SessionRecord, 'forkedFromSessionId'>, sessionId: string,
  getSession: (sessionId: string) => Promise<SessionRecord | null | undefined> = getSessionByClaudeId,
  depth = MAX_FORK_DEPTH,
): Promise<SessionRecord[]> {
  const ancestors: SessionRecord[] = []
  const visited = new Set<string>([sessionId])
  let next = record.forkedFromSessionId
  while (next && !visited.has(next) && ancestors.length < depth) {
    visited.add(next)
    const source = await getSession(next)
    if (!source) break
    ancestors.push(source)
    next = source.forkedFromSessionId
  }
  return ancestors
}

/** One session of a fork's chain: its row, and the rows of its own transcript as read. */
export interface ChainRead {
  record: Pick<SessionRecord, 'claudeSessionId' | 'rewoundAtMessageUuid' | 'rewoundAtRowId'>
  messages: SessionHistoryMessage[]
  /** Its transcript was read as a window: a later stretch of it. */
  windowed?: boolean
}

/**
 * What a fork inherits from its ancestors (`chain`, root first): the history its parent shows,
 * cut where the fork's own rewind left it. The one place a chain of forks is joined, for every
 * kind of fork (a side thread, a chat's copy, a task's fork, a moved session, a rewind's copy),
 * so that what the fork shows before its first turn is what its CLI holds, each row once.
 *
 * Each ancestor is joined as it shows itself, by the join its own panel gets (joinForkPrefix),
 * read whole or as a window. One that is a fork and ran a turn already holds what it inherited
 * (the CLI copies the resumed prefix into its transcript), and one made by a rewind inherited
 * only up to its rewind point.
 * 2026-12-23: the ancestors' transcripts were laid end to end, whole, and only the newest rewind
 * point cut them. Until its first turn a fork of a fork showed its grandparent twice, with the
 * turns its parent's rewind had taken back.
 *
 * An ancestor that ran no turn has no transcript, and a fork of it is started from what it
 * shows: the nearest ancestor that has one, cut at its rewind point (providers/untouched-fork.ts;
 * the doors that make a copy name that ancestor and that cut on the copy's own row). So it passes
 * on what lies above it cut the same way.
 * 2026-12-23: its rewind point was left out here and at those starts, and a fork of a rewind's
 * copy that nobody had used showed, and held, the turns the rewind had taken back.
 */
export async function inheritedRows(chain: readonly ChainRead[], fork: ChainRead['record']): Promise<SessionHistoryMessage[]> {
  const { cutAncestorHistoryAtRewindPoint, rewindCutRowOf } = await import('./session-rewind.js')
  /** What `heir` keeps of the history above it: `rows`, as the session it was made from shows them. */
  const keptBy = (rows: SessionHistoryMessage[], heir: ChainRead['record'], queued?: Queued): SessionHistoryMessage[] => {
    if (!heir.rewoundAtMessageUuid || rows.length === 0) return rows
    const row = rewindCutRowOf(heir)
    // A copy made before 2026-12-24 could name, as the last row it keeps, a line its source had
    // queued above its own copy (session-rewind.ts lastRowKeptByRewind): the source shows that
    // line below its copy or not at all, so the copy keeps what the source shows above its transcript.
    if (row !== undefined && queued?.ids.includes(row)) return rows.slice(0, queued.above)
    const cut = cutAncestorHistoryAtRewindPoint(rows, row)
    if (!cut.found) {
      log.session.warn('rewind: rewind point not found in the ancestor transcript — history may show rewound turns', {
        sessionId: heir.claudeSessionId, rewoundAt: heir.rewoundAtMessageUuid, row: heir.rewoundAtRowId, ancestorMessages: rows.length,
      })
    } else if (cut.dropped > 0) {
      log.session.debug('rewind: trimmed ancestor transcript at the rewind point', {
        sessionId: heir.claudeSessionId, rewoundAt: heir.rewoundAtMessageUuid, dropped: cut.dropped,
      })
    }
    return cut.messages
  }
  let shown: SessionHistoryMessage[] = []
  /** The lines the session that shows `shown` queued above its copy. */
  let queued: Queued
  for (const member of chain) {
    const inherited = keptBy(shown, member.record, queued)
    if (member.messages.length === 0) {
      shown = inherited
      continue
    }
    const joined = joinForkPrefix(inherited, member.messages, { window: member.windowed })
    shown = joined.messages
    queued = joined.queued
  }
  return keptBy(shown, fork, queued)
}

/**
 * Where a fork's ancestor is read, in order. Claude Code forks only in one folder on one host: an
 * ancestor on another host that a move's fork replaced (supersededBy) had its transcript placed in
 * the fork's folder there, so it is read there first and a host that may be gone is never waited
 * on; its own host only when nothing is there. A transfer's fork (staged elsewhere) is read on its
 * parent's host.
 */
async function ancestorPlaces(record: SessionRecord, ancestor: SessionRecord): Promise<{ here?: SessionRecord; own: SessionRecord }> {
  const { normalizeHost } = await import('../transfer/planner.js')
  const away = normalizeHost(ancestor.host) !== normalizeHost(record.host) && ancestor.supersededBy === record.claudeSessionId
  return { ...(away ? { here: { ...ancestor, host: record.host, cwd: record.cwd } } : {}), own: ancestor }
}

/**
 * The transcript an older page of a fork is read from when its reader names one (`from`: the
 * session itself, or the source an earlier answer named as `olderFrom`): the session it belongs
 * to, and where it is read, in order. Null when `from` is neither the session nor one it descends
 * from: a page reaches no other session's transcript, as the prefix read reaches none.
 */
export async function olderPageSource(record: SessionRecord, sessionId: string, from: string): Promise<{ target: SessionRecord; places: SessionRecord[] } | null> {
  if (from === sessionId) return { target: record, places: [record] }
  const line = [record, ...await forkAncestorsOf(record, sessionId, getSessionByClaudeId, MAX_PAGED_FORK_DEPTH)]
  const at = line.findIndex((r, i) => i > 0 && r.claudeSessionId === from)
  if (at < 0) return null
  // Placed as the session made from it reads it (readForkPrefix of that session).
  const { here, own } = await ancestorPlaces(line[at - 1]!, line[at]!)
  return { target: line[at]!, places: here ? [here, own] : [own] }
}

/** The session whose panel draws a fork's inherited rows, and the machine it runs on (`''`: this one). */
type ShownBy = { sessionId: string; host: string }

async function shownByOf(by: { sessionId: string; host: string | undefined }): Promise<ShownBy> {
  const { normalizeHost } = await import('../transfer/planner.js')
  return { sessionId: by.sessionId, host: normalizeHost(by.host) === normalizeHost(undefined) ? '' : by.host! }
}

/**
 * A source's rows as the fork's panel draws them: its browser asks for their pictures on the
 * fork's machine and by the fork's id, and those requests are answered from the source's host.
 */
async function shownRows(rows: SessionHistoryMessage[], place: SessionRecord, shownBy: ShownBy): Promise<SessionHistoryMessage[]> {
  return place.host ? rewriteHistoryRemoteImages(rows, place.host, place.claudeSessionId, place.cwd, { shownBy }) : rows
}

/** An older page of a source's transcript (read at `place`), as the panel of the fork that pages it (`by`) draws it. */
export async function sourcePageShownBy(rows: SessionHistoryMessage[], place: SessionRecord, by: { sessionId: string; host: string | undefined }): Promise<SessionHistoryMessage[]> {
  return shownRows(rows, place, await shownByOf(by))
}

/** One source of a fork as read: where it was read, and its rows. */
interface SourceRead extends ChainRead {
  record: SessionRecord
  place: SessionRecord
  windowed: boolean
  finishedAgentIds: string[]
}

/**
 * The history a fork inherits, read from its ancestors' transcripts. The pointer walk is serial
 * (a local lookup); the transcripts are read in parallel (the expensive host part).
 *
 * With `at` (the fork's own rows), a source too long to read whole is read at the fork point
 * (sourcesAtForkPoint) and `older` names the transcript the rest is paged from. Without it every
 * source is read as before, whole or as its end: a reader that cannot page on into a source (a
 * page open since before 2026-12-24, which sends no `from`) keeps the answer it knows.
 * 2026-12-24: such a source was only ever read as its last 4 MB, which a fork made before that
 * stretch shares no row with: the fork showed none of what it inherited, and no page had it.
 */
export async function readForkPrefix(record: SessionRecord, sessionId: string, at?: ForkReadAt): Promise<ForkPrefix> {
  // Lazy: session-lifecycle reads forks through this module.
  const { readProviderSessionHistory } = await import('./session-lifecycle.js')
  const chain = (await forkAncestorsOf(record, sessionId)).reverse()
  const shownBy = await shownByOf(at?.shownBy ?? { sessionId, host: record.host })
  const fetched: SourceRead[] = await Promise.all(chain.map(async (ancestor) => {
    const { here } = await ancestorPlaces(record, ancestor)
    const hereSrc = here ? await readProviderSessionHistory(here.claudeSessionId, here, here.host).catch(() => null) : null
    const place = here && hereSrc?.messages.length ? here : ancestor
    const src = place === here && hereSrc ? hereSrc : await readProviderSessionHistory(ancestor.claudeSessionId, ancestor, ancestor.host)
    return { record: ancestor, place, messages: await shownRows(src.messages, place, shownBy), windowed: !!src.windowed, finishedAgentIds: src.finishedAgentIds ?? [] }
  }))
  const read: { from: number; older?: { sid: string } } = at ? await sourcesAtForkPoint(fetched, at, shownBy) : { from: 0 }
  const kept = fetched.slice(read.from)
  // The sources were read: a failure told of this fork before (forkSourcesUnread) is over.
  sourcesUnread.delete(sessionId)
  return {
    messages: await inheritedRows(kept, record),
    windowed: kept.some((f) => f.windowed),
    finishedAgentIds: kept.flatMap((f) => f.finishedAgentIds),
    ...(read.older ? { older: read.older } : {}),
  }
}

/** What a fork's reader is told when its sources could not be read now and the failure names no cause a person can act on. */
export const FORK_SOURCES_UNREAD = 'The original session could not be read. Its messages show here by themselves once it can be read.'
const SOURCES_UNREAD_MAX = 200
/** The forks whose sources could not be read at their last ask: the words their reader got, and when the failure was last told. */
const sourcesUnread = new Map<string, { words: string; toldAt: number }>()

/**
 * A fork's sources could not be read now (their host away, their storage not answering, a read at
 * the fork point that failed): the words for its reader, and whether this failure repeats one
 * already told. The words are the storage's own sentence (stored-history-words.ts), else the
 * host's (`away`: "Reconnecting to <host>"), else FORK_SOURCES_UNREAD: never the error's own
 * text, which can be a whole ssh command.
 * The page that shows the fork asks again every few seconds while this lasts, and its older page
 * at every "Load earlier" (web/src/hooks/useSessionHistory.ts), so the route that logs the failure
 * tells it once and writes its repeats below warn, as the logger does for the outages it knows
 * (logging/outage-repeat.ts): the same words for the same fork, until a read of its sources works
 * (readForkPrefix) or the logger's window is over.
 */
export function forkSourcesUnread(sessionId: string, err: unknown, away?: string, now = Date.now()): { reason: string; repeated: boolean } {
  const reason = storedHistoryText(err) ?? away ?? FORK_SOURCES_UNREAD
  // The sentence, not the raw reason some of the storage's failures carry after it: that part can differ at every ask.
  const words = storedHistoryFailure(reason)?.words ?? reason
  const told = sourcesUnread.get(sessionId)
  const repeated = told?.words === words && now - told.toldAt < OUTAGE_REPEAT_WINDOW_MS
  if (!repeated) {
    sourcesUnread.delete(sessionId)
    if (sourcesUnread.size >= SOURCES_UNREAD_MAX) sourcesUnread.delete(sourcesUnread.keys().next().value!)
    sourcesUnread.set(sessionId, { words, toldAt: now })
  }
  return { reason, repeated }
}

/** Where the last row of `a` that `b` holds too (by its id) stands in `a`; -1 when the two share no row. */
function lastShared(a: readonly SessionHistoryMessage[], b: readonly SessionHistoryMessage[]): number {
  const ids = new Set<string>()
  if (a.length > 0) for (const m of b) if (m.msgId !== undefined) ids.add(m.msgId)
  for (let i = a.length - 1; ids.size > 0 && i >= 0; i--) if (a[i]!.msgId !== undefined && ids.has(a[i]!.msgId!)) return i
  return -1
}

/**
 * Read at the fork point the sources that came back as a window, from the fork's side up
 * (`fetched` is root first, and is changed in place). Answers where the rows now begin: the first
 * source kept (`from`), and that source (`older`) when what is above its rows is on its older pages.
 *
 * A source read whole joins by its ids, as ever. One read as a window:
 *   - that holds a row the session below it copied joins by those ids as it is;
 *   - else is read again up to the point that session began (fork-join.ts forkReadPoints), as one
 *     older page of it is read (session-history-pages.ts readSessionHistoryBefore): bounded in
 *     windows and in time, through the host reads an older page makes, so a host too old to
 *     answer those degrades as its own older pages do;
 *   - and when it cannot be read so at all (it went back in place, a journal), or is kept only
 *     in remote storage (onlyInRemoteStorage), every source stays as it was read: the join's
 *     clock then leaves out what the source wrote after the fork and says where the earlier part
 *     is (fork-join.ts `earlierInSource`);
 *   - a session with no row to read a point from (a copy nobody used: what it shows is its
 *     source's end) keeps that source as it was read, and names it for what is above.
 *     2026-12-25: it named none, so the copy's reader asked its older pages of the copy's own
 *     transcript: none until the copy's first turn, and after it that transcript's start, with
 *     the copy's first message a second time above the copy and the divider beside it.
 * A read that FAILS (its host away, its storage not answering) is no such case: it throws, as a
 * failed read of a source does, and the reader that asked answers for it.
 * Sources older than one that still begins inside its transcript are left out: they stood above
 * a stretch they do not touch, months missing between the two, with what the first wrote after
 * the second was made. They come when the pages of that one reach its start.
 */
async function sourcesAtForkPoint(fetched: SourceRead[], at: ForkReadAt, shownBy: ShownBy): Promise<{ from: number; older?: { sid: string } }> {
  /** The rows of the nearest session below the source looked at that has any. */
  let below: Pick<ForkReadAt, 'rows' | 'page' | 'nextTime'> = at
  for (let i = fetched.length - 1; i >= 0; i--) {
    const source = fetched[i]!
    if (source.windowed && await onlyInRemoteStorage(source.place)) return { from: 0 }
    if (source.windowed && lastShared(source.messages, below.rows) < 0) {
      const points = forkReadPoints(below.rows, below)
      if (points.length === 0) return { from: i, older: { sid: source.record.claudeSessionId } }
      const part = await sourcePartAt(source.place, points, below.rows, shownBy)
      if (!part) return { from: 0 }
      source.messages = part.rows
      source.windowed = !part.reachedStart
    }
    if (source.windowed) return { from: i, older: { sid: source.record.claudeSessionId } }
    if (source.messages.length > 0) below = { rows: source.messages }
  }
  return { from: 0 }
}

/**
 * Whether a source's transcript is kept only in remote storage on this machine: one compressed
 * object, which answers a range by being read from its start (providers/transcript-read-through.ts).
 * A read at a fork point looks at several places of the file, each such a read of up to the whole
 * object (35 to 272 MB among the sources of real forks, 2026-12-24), and neither that read nor
 * its older pages are worth that inside a history request: such a source stays as it was read,
 * and the fork says where its earlier part is. Its own chat loads it as a whole, with its notice.
 */
async function onlyInRemoteStorage(place: SessionRecord): Promise<boolean> {
  if (place.host) return false
  const { remoteOnlyHere } = await import('../history-remote/loading.js')
  return remoteOnlyHere(place.claudeSessionId, place.cwd)
}

/** A source's rows up to a fork point (as read, or as the session that shows them draws them), and whether they begin with its first row. */
interface SourcePart { rows: SessionHistoryMessage[]; reachedStart: boolean }

/** What one read at a fork point takes: a page's worth of rows, from at most two windows. */
const SOURCE_PART_ROWS = 400
const SOURCE_PART_WINDOWS = 2
/** Most characters of a part that is kept. */
const SOURCE_PART_CHARS = 1024 * 1024
const SOURCE_PARTS_MAX = 8
const SOURCE_PARTS_IDLE_MS = 30 * 60_000

/**
 * The parts read at a fork point, as read, by the session that shows them, the transcript read, the
 * points and where the copy below ends (`copyEnd`: a read made while the CLI still wrote that copy is
 * cut further up, and is not this part). A fork's sources are joined again at every turn's end (the
 * history route's delta), and a part is the same each time: a transcript only grows at its end, and the
 * part ends at a fixed time or at the last row the fork copied. So it crosses to its host once, not at every turn.
 * Bounded: at most SOURCE_PARTS_MAX parts, each at most SOURCE_PART_ROWS rows within
 * SOURCE_PART_CHARS characters (about 2 MB a part, 16 MB in all), and a part nobody read for
 * SOURCE_PARTS_IDLE_MS goes. One that is gone, or too large to keep, costs its read again.
 */
const sourceParts = new BudgetLru<SourcePart>({ maxEntries: SOURCE_PARTS_MAX })
registerMemoryHolder({
  name: 'fork-prefix.source-parts',
  budgetBytes: SOURCE_PARTS_MAX * SOURCE_PART_CHARS * 2,
  read: () => ({ entries: sourceParts.size, chars: sourceParts.chars }),
})

/** Test seam: forget every part read at a fork point, and every failed read told. */
export function _resetSourcePartsForTests(): void {
  sourceParts.clear()
  sourcesUnread.clear()
}

/**
 * `place`'s transcript up to the first of `points` whose rows the session below (`below`) shares
 * one with, else up to the last: a page's worth there, as the session that shows them draws them.
 * Null when it cannot be read so at all; a read that fails throws (and is not kept: the next asks again).
 */
async function sourcePartAt(place: SessionRecord, points: readonly string[], below: readonly SessionHistoryMessage[], shownBy: ShownBy): Promise<SourcePart | null> {
  if (points.length === 0) return null
  const copyEnd = points.length > 1 ? [...below].reverse().find((m) => Date.parse(m.timestamp) < Date.parse(points[0]!))?.msgId ?? '' : ''
  const key = [shownBy.sessionId, shownBy.host, place.host ?? '', place.claudeSessionId, ...points, copyEnd].join('\u0000')
  const part = sourceParts.get(key) ?? await readSourcePart(place, points, below, key)
  // A kept part is the rows as read: their pictures are planned at every read of the fork, as
  // those of a source read whole are (a plan that left comes back; the host is not asked here).
  return part && { rows: await shownRows(part.rows, place, shownBy), reachedStart: part.reachedStart }
}

/** That part as read from the transcript's host, kept under `key` when it is small enough. */
async function readSourcePart(place: SessionRecord, points: readonly string[], below: readonly SessionHistoryMessage[], key: string): Promise<SourcePart | null> {
  const { readSessionHistoryBefore } = await import('../session-history-pages.js')
  const want = { minMessages: SOURCE_PART_ROWS, minText: 0, maxWindows: SOURCE_PART_WINDOWS, isText: (m: SessionHistoryMessage) => m.text.trim() !== '' }
  let page: Awaited<ReturnType<typeof readSessionHistoryBefore>> = null
  for (const point of points) {
    page = await readSessionHistoryBefore(place.claudeSessionId, place.cwd, place.host, point, want)
    // Not readable in windows (it went back in place, a journal), or nothing read though rows are left.
    if (!page || (page.messages.length === 0 && !page.reachedStart)) return null
    if (lastShared(page.messages, below) >= 0) break
  }
  const rows = page!.messages
  // The part ends at the last row the session below copied and is counted back from there: what its source
  // holds after that row is not its own (fork-join.ts rule 2). 2026-12-24: counted from the page's end, the
  // part of a rewind's copy cut far back held no row of the copy, which said its earlier part was in its source.
  const end = lastShared(rows, below) + 1 || rows.length // no row shared: the page's end
  let chars = 0
  let from = end
  while (from > 0 && end - from < SOURCE_PART_ROWS) {
    const more = stringCharsOf(rows[from - 1])
    if (from < end && chars + more > SOURCE_PART_CHARS) break
    chars += more
    from--
  }
  const part: SourcePart = { rows: rows.slice(from, end), reachedStart: page!.reachedStart && from === 0 }
  if (chars <= SOURCE_PART_CHARS) {
    sourceParts.set(key, part, chars)
    sourceParts.fit(SOURCE_PARTS_MAX * SOURCE_PART_CHARS)
    sourceParts.dropIdle(() => SOURCE_PARTS_IDLE_MS)
  }
  return part
}

/** Whether the rows a fork shows begin with one it inherited (`prefix`), not with one of its own transcript. */
export function beginsInherited(rows: readonly SessionHistoryMessage[], prefix: readonly SessionHistoryMessage[]): boolean {
  const top = rows[0]?.msgId
  return top !== undefined && prefix.some((m) => m.msgId === top)
}

/** How much of a source's transcript answers whether it holds anything older than a fork. */
export const SOURCE_HEAD_BYTES = 256 * 1024
const HOLDS_EARLIER_MAX = 500
/** What sourceHoldsEarlier found, by fork and by when it began: an append-only file keeps its head. */
const holdsEarlier = new Map<string, boolean>()

/** The time of the oldest row at the head of a transcript; undefined when it cannot be read or no row there says. */
async function oldestAtHead(places: readonly SessionRecord[]): Promise<number | undefined> {
  for (const at of places) {
    let head: Awaited<ReturnType<typeof readSessionHistoryRange>> = null
    try {
      head = await readSessionHistoryRange(at.claudeSessionId, at.cwd, at.host, 0, SOURCE_HEAD_BYTES)
    } catch (err) {
      // Its host is away or still sending it: the place after it may hold another copy.
      log.session.debug('fork: head of a source unreadable', { sessionId: at.claudeSessionId, error: err instanceof Error ? err.message : String(err) })
    }
    // Every row, not the first: a source that is a fork begins with the lines it queued, newer than the copy below them.
    let oldest = Infinity
    for (const m of head?.messages ?? []) {
      const t = m.timestamp ? Date.parse(m.timestamp) : NaN
      if (t < oldest) oldest = t
    }
    if (oldest !== Infinity) return oldest
  }
  return undefined
}

/**
 * Whether a source of the fork holds anything older than the fork's first row (`began`, fork-join.ts
 * forkBeganAt), asked when the join left out everything it inherited (`earlierInSource`). A fork
 * made before its source's first compaction copied the conversation from its first message: such a
 * fork is whole, however far its source went on.
 *
 * Read from the heads of the sources' transcripts, a small range each. A head that cannot be read
 * (its host away, a source that went back in place, one that ran no turn and has no transcript)
 * is not known, and so is a chain not walked to its end (deeper than forkAncestorsOf goes, or a
 * source whose row is gone): a source nobody asked may hold the older part. Not known counts as
 * true: the fork's reader is then told of a part that may be there, never that nothing is. Only
 * what was read is remembered. A line with no time is no such case: the parser stamps it with the
 * time it is read (history-parse.ts), so it reads as not older.
 * 2026-12-24: without this question a fork that held its whole conversation said its earlier
 * messages were in its source, and there were none.
 */
export async function sourceHoldsEarlier(record: SessionRecord, sessionId: string, began: number | undefined): Promise<boolean> {
  if (began === undefined) return true
  const key = `${sessionId}\u0000${began}`
  const known = holdsEarlier.get(key)
  if (known !== undefined) return known
  const ancestors = await forkAncestorsOf(record, sessionId)
  const oldest = await Promise.all(ancestors.map(async (ancestor) => {
    const { here, own } = await ancestorPlaces(record, ancestor)
    return oldestAtHead(here ? [here, own] : [own])
  }))
  const found = oldest.some((t) => t !== undefined && t < began)
  // The last source reached names one of its own that was not asked: "none older" is not known.
  const unasked = !!ancestors[ancestors.length - 1]?.forkedFromSessionId
  if (!found && (oldest.length === 0 || oldest.includes(undefined) || unasked)) return true
  if (holdsEarlier.size >= HOLDS_EARLIER_MAX) holdsEarlier.delete(holdsEarlier.keys().next().value!)
  holdsEarlier.set(key, found)
  return found
}

/**
 * A fork's ancestors and rows of its own transcript as one history, and where its own part
 * begins: the one rule of fork-join.ts, with rows joined as one parse of both reads them.
 *   - `window`: the rows are a later stretch of the fork's transcript (an ancestor read as a window);
 *   - `page`: the rows may stop before the fork's copy does (an older page that reached the start);
 *     `next` names the row its reader holds after them, and `nextTime` its time.
 * What the join says beside the rows (`earlierInSource`: nothing inherited is older than the fork)
 * is passed on as it is; sourceHoldsEarlier says whether there is an older part at all.
 * A reader holding only a later stretch of the fork it SHOWS never calls this: the ancestors are
 * older than everything in it, one "Load earlier" away.
 */
export function joinForkPrefix(
  prefix: readonly SessionHistoryMessage[], own: SessionHistoryMessage[],
  o: { window?: boolean; page?: boolean; next?: string; nextTime?: string } = {},
): ForkJoin<SessionHistoryMessage> {
  return joinFork(prefix, own, {
    ...o,
    // Rows standing for the fork's parse (`of`) are no array a parse made, so nothing is kept
    // beside them: what that parse could not place goes to the reply above it first.
    join: (earlier, later, of) => joinParsedRows(of ? joinParsedRows(earlier, of).slice(0, earlier.length) : earlier, later),
  })
}
