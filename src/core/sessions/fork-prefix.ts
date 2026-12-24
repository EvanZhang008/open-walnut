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
import { joinFork, type ForkJoin } from './fork-join.js'

export interface ForkPrefix {
  messages: SessionHistoryMessage[]
  /** An ancestor was itself read as a window: the joined history is windowed too. */
  windowed: boolean
  finishedAgentIds: string[]
}

const MAX_FORK_DEPTH = 5 // backstop against pathological/cyclic chains

type Queued = ForkJoin<SessionHistoryMessage>['queued']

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
 * A fork's ancestors and rows of its own transcript as one history, and where its own part
 * begins: the one rule of fork-join.ts, with rows joined as one parse of both reads them.
 *   - `window`: the rows are a later stretch of the fork's transcript (an ancestor read as a window);
 *   - `page`: the rows may stop before the fork's copy does (an older page that reached the start);
 *     `next` names the row its reader holds after them.
 * A reader holding only a later stretch of the fork it SHOWS never calls this: the ancestors are
 * older than everything in it, one "Load earlier" away.
 */
export function joinForkPrefix(
  prefix: readonly SessionHistoryMessage[], own: SessionHistoryMessage[],
  o: { window?: boolean; page?: boolean; next?: string } = {},
): ForkJoin<SessionHistoryMessage> {
  return joinFork(prefix, own, {
    ...o,
    // Rows standing for the fork's parse (`of`) are no array a parse made, so nothing is kept
    // beside them: what that parse could not place goes to the reply above it first.
    join: (earlier, later, of) => joinParsedRows(of ? joinParsedRows(earlier, of).slice(0, earlier.length) : earlier, later),
  })
}
