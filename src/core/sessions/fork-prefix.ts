/**
 * A fork's history is its ancestors' transcript followed by its own. Read here for every reader
 * that joins them: the web full read, its older page that reaches the fork's own start, and the
 * /api/v1 rich history.
 *
 * The ancestors are joined only to a read of the fork's own transcript that holds its start.
 * 2026-11-17: two forks past the byte ceiling were served as [parent][4 MB tail of the fork],
 * months of the fork's own turns missing between the two; each new turn moved the tail's start,
 * so every refresh took rows out of the middle of what the reader was looking at.
 */
import { log } from '../../logging/index.js'
import { getSessionByClaudeId } from '../session-tracker.js'
import { rewriteHistoryRemoteImages, type SessionHistoryMessage } from '../session-history.js'
import type { SessionRecord } from '../types.js'
import { joinParsedRows } from '../history-parse.js'

export interface ForkPrefix {
  messages: SessionHistoryMessage[]
  /** An ancestor was itself read as a window: the joined history is windowed too. */
  windowed: boolean
  finishedAgentIds: string[]
}

const MAX_FORK_DEPTH = 5 // backstop against pathological/cyclic chains

/** The sessions a fork descends from, its parent first: a lookup per hop, no transcript read. */
export async function forkAncestorsOf(
  record: Pick<SessionRecord, 'forkedFromSessionId'>, sessionId: string,
  getSession: (sessionId: string) => Promise<SessionRecord | null | undefined> = getSessionByClaudeId,
): Promise<SessionRecord[]> {
  const ancestors: SessionRecord[] = []
  const visited = new Set<string>([sessionId])
  let next = record.forkedFromSessionId
  while (next && !visited.has(next) && ancestors.length < MAX_FORK_DEPTH) {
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
 * Each ancestor is joined as it shows itself, by the join its own panel gets (joinForkPrefix).
 * One that is a fork and ran a turn already holds what it inherited (the CLI copies the resumed
 * prefix into its transcript), and one made by a rewind inherited only up to its rewind point.
 * 2026-12-23: the ancestors' transcripts were laid end to end, whole, and only the newest rewind
 * point cut them. Until its first turn a fork of a fork showed its grandparent twice, with the
 * turns its parent's rewind had taken back.
 *
 * An ancestor that ran no turn has no transcript, and a fork of it is started from the nearest
 * ancestor that has one, whole (providers/untouched-fork.ts forkAgainFrom; the side thread and the
 * chat's copy name that ancestor as their parent themselves). So it passes on what lies above it
 * as it is: its own rewind point cuts what IT shows, never what a fork of it holds.
 */
export async function inheritedRows(chain: readonly ChainRead[], fork: ChainRead['record']): Promise<SessionHistoryMessage[]> {
  const { cutAncestorHistoryAtRewindPoint, rewindCutRowOf } = await import('./session-rewind.js')
  /** What `heir` keeps of the history above it. */
  const keptBy = (rows: SessionHistoryMessage[], heir: ChainRead['record']): SessionHistoryMessage[] => {
    if (!heir.rewoundAtMessageUuid || rows.length === 0) return rows
    const cut = cutAncestorHistoryAtRewindPoint(rows, rewindCutRowOf(heir))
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
  for (const member of chain) {
    if (member.messages.length === 0) continue
    const inherited = keptBy(shown, member.record)
    shown = member.windowed ? underWindow(inherited, member.messages) : joinForkPrefix(inherited, member.messages).messages
  }
  return keptBy(shown, fork)
}

/**
 * What a session shows when its transcript was read as a window (a later stretch of it): what it
 * inherited, then the window. Its transcript starts as the copy of what it inherited, so a window
 * that begins inside that copy takes over at the first row both hold, each row there once. One
 * that begins later leaves the rows between unread (the join says it is windowed). What it
 * inherited stays above either way: a fork of it that went back to one of those rows is cut there.
 *
 * At that first shared row: a read begins at any line and a reply of several lines is one row, so
 * a window that BEGINS with the row may hold only the end of a reply, and the inherited row is
 * the whole one. A window that holds rows above it reaches further up than what was inherited
 * (the source went on after the fork, and a read of it begins later): the window is kept whole.
 */
function underWindow(inherited: SessionHistoryMessage[], window: SessionHistoryMessage[]): SessionHistoryMessage[] {
  if (inherited.length === 0) return window
  const place = new Map<string, number>()
  inherited.forEach((m, i) => { if (m.msgId) place.set(m.msgId, i) })
  const first = window.findIndex((m) => m.msgId !== undefined && place.has(m.msgId))
  if (first < 0) return joinParsedRows(inherited, window)
  const at = place.get(window[first]!.msgId!)!
  return first === 0
    ? joinParsedRows(inherited.slice(0, at + 1), window.slice(1))
    : joinParsedRows(inherited.slice(0, at), window)
}

/**
 * The history a fork inherits, read from its ancestors' transcripts. The pointer walk is serial
 * (a local lookup); the transcripts are read in parallel (the expensive host part).
 */
export async function readForkPrefix(record: SessionRecord, sessionId: string): Promise<ForkPrefix> {
  // Lazy: session-lifecycle reads forks through this module.
  const { readProviderSessionHistory } = await import('./session-lifecycle.js')
  const chain = (await forkAncestorsOf(record, sessionId)).reverse()
  const { normalizeHost } = await import('../transfer/planner.js')
  const fetched = await Promise.all(chain.map(async (ancestor) => {
    // Claude Code forks only in one folder on one host: an ancestor on another host that a move's fork replaced
    // (supersededBy) had its transcript placed in the fork's folder there, so it is read there first and a host that
    // may be gone is never waited on; its own host only when nothing is there. A transfer's fork (staged elsewhere) is
    // read on its parent's host, as before.
    const away = normalizeHost(ancestor.host) !== normalizeHost(record.host) && ancestor.supersededBy === record.claudeSessionId
    const here = away ? { ...ancestor, host: record.host, cwd: record.cwd } : null
    const hereSrc = here ? await readProviderSessionHistory(here.claudeSessionId, here, here.host).catch(() => null) : null
    const sourceRecord = here && hereSrc?.messages.length ? here : ancestor
    const src = sourceRecord === here && hereSrc ? hereSrc : await readProviderSessionHistory(ancestor.claudeSessionId, ancestor, ancestor.host)
    const messages = sourceRecord.host
      // The fork's panel draws these rows: its browser asks for their pictures on the fork's
      // machine and by the fork's id, and those requests are answered from the ancestor's host.
      ? await rewriteHistoryRemoteImages(src.messages, sourceRecord.host, sourceRecord.claudeSessionId, sourceRecord.cwd, { shownBy: { sessionId, host: normalizeHost(record.host) === normalizeHost(undefined) ? '' : record.host! } })
      : src.messages
    return { record: ancestor, messages, windowed: !!src.windowed, finishedAgentIds: src.finishedAgentIds ?? [] }
  }))
  return {
    messages: await inheritedRows(fetched, record),
    windowed: fetched.some((f) => f.windowed),
    finishedAgentIds: fetched.flatMap((f) => f.finishedAgentIds),
  }
}

/**
 * Where the ancestors already sit inside the fork's own rows, or -1. `claude --resume X
 * --fork-session` COPIES the resumed prefix into the fork's JSONL (uuids kept), so a fork that
 * ran a turn already contains its ancestors: prepending them again showed the parent twice.
 * Returns the index of the fork's first own row.
 */
export function embeddedForkBoundary(prefix: readonly SessionHistoryMessage[], own: readonly SessionHistoryMessage[]): number {
  if (prefix.length === 0 || own.length === 0) return -1
  for (let a = prefix.length - 1; a >= 0 && a >= prefix.length - 3; a--) {
    const anchorId = prefix[a]?.msgId
    if (!anchorId) continue
    const idx = own.findIndex((m) => m.msgId === anchorId)
    // A boundary past the rows means the copy's end is not among them (an older page).
    if (idx >= 0) { const at = idx + (prefix.length - 1 - a) + 1; return at <= own.length ? at : -1 }
  }
  return -1
}

/**
 * Join the ancestors to rows read from the START of the fork's own transcript: the rows, and
 * where the fork's own part begins. Callers holding only a later window of the fork never call
 * this: the ancestors are older than everything in it, one "Load earlier" away.
 */
export function joinForkPrefix(prefix: readonly SessionHistoryMessage[], own: SessionHistoryMessage[]): { messages: SessionHistoryMessage[]; forkBoundaryIndex?: number } {
  const embedded = embeddedForkBoundary(prefix, own)
  if (embedded >= 0) return { messages: own, forkBoundaryIndex: embedded }
  // The rows open with the ancestors' own first rows: the fork copied them, and the end of the
  // copy lies past these rows (an older page of a long fork). Nothing to join, no boundary here.
  const headIds = new Set(prefix.slice(0, 3).map((m) => m.msgId).filter(Boolean))
  if (own.slice(0, 3).some((m) => m.msgId && headIds.has(m.msgId))) return { messages: own }
  if (prefix.length === 0) return { messages: own }
  return { messages: joinParsedRows(prefix, own), forkBoundaryIndex: prefix.length }
}
