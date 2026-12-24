/**
 * A fork whose CLI ended before its first line wrote no transcript: Claude Code writes a fork's
 * `<new id>.jsonl` only with the first stdin line (real CLI 2.1.322, 2026-11-29: an idle
 * `--resume <P> --fork-session --session-id <N>` ran 9 s and left nothing; lane-fork.ts says the
 * same of a lane). Resuming such a session dies with "No conversation found", and starting it
 * fresh under its id loses the conversation it was forked to carry (a moved org node's whole
 * history). So its next start forks again from the parent it names (`forkedFromSessionId`, cut at
 * `rewoundAtMessageUuid` when it was a rewind), found in the same folder on the same host (a
 * move's placed copy is there too). Every fork goes this way: a lane, a side thread, a rewind, a
 * move.
 *
 * A copy of a session that holds no conversation has none to copy either, so it is made of what
 * that session SHOWS: the nearest session above it that holds one, cut where the rewind nearest
 * to the copy left it. Two walks find it, by the same rule: the runner's, by the transcripts in
 * the folder, for a fork it forks again (forkAgainFrom), and a door's, by the rows, for a copy it
 * is asked to make of such a session (copySourceOf: a task's fork, a side thread, a chat's copy).
 * 2026-12-23: the runner, the side thread and the chat's copy each went up to the source and left
 * the cut behind, so a fork of a rewind's copy that nobody had used held the turns the rewind had
 * taken back; a task's fork of one named the copy itself, and its first start found no conversation.
 */
import { turnEvidenceAt } from '../core/sessions/turn-evidence.js'
import type { SessionRecord } from '../core/types.js'

const MAX_HOPS = 5

/** What the walks read of a session's row. */
export type ForkLine = Pick<SessionRecord, 'forkedFromSessionId' | 'rewoundAtMessageUuid' | 'rewoundAtRowId'>
  & Partial<Pick<SessionRecord, 'firstTurnAt' | 'lastTurnSpeed' | 'promptCache' | 'contextTokens'>>

/** Where a rewind left a copy: the line its CLI resumes at, and the last history row it keeps. */
export interface RewindCut { rewoundAtMessageUuid: string; rewoundAtRowId?: string }

/** The session a copy is made from, the cut it is made at, and that session's row when it has one. */
export interface CopyFrom<R = unknown> { from: string; cut?: RewindCut; row?: R }

export interface ForkAgain { parent: string; rewoundAt?: string }

const cutOf = (row: ForkLine): RewindCut | undefined => (row.rewoundAtMessageUuid
  ? { rewoundAtMessageUuid: row.rewoundAtMessageUuid, ...(row.rewoundAtRowId ? { rewoundAtRowId: row.rewoundAtRowId } : {}) }
  : undefined)

/** A row whose facts show a turn ran. */
export const ranATurn = (row: ForkLine): boolean => !!row.firstTurnAt || !!turnEvidenceAt(row)

/** A row with no sign that a process of it ever started: it surely holds no conversation of its own. */
export const neverSpawned = (row: Pick<SessionRecord, 'consumedOffset' | 'pid' | 'outputFile'>): boolean =>
  row.consumedOffset === undefined && row.pid == null && !row.outputFile

/** What a copy's row and its start carry of a cut (the start names the line `resumeSessionAtMessageUuid`). */
export const cutFields = (cut: RewindCut | undefined): Partial<RewindCut> => (cut
  ? { rewoundAtMessageUuid: cut.rewoundAtMessageUuid, ...(cut.rewoundAtRowId ? { rewoundAtRowId: cut.rewoundAtRowId } : {}) }
  : {})

/**
 * The parent an untouched fork forks again from, or null: not a fork, a scoped session (never
 * forked), or no ancestor's transcript in the folder. An ancestor with no transcript there passes
 * on what it shows: its own source, cut at its rewind point. A rewind point names a line of the
 * session right above the row that holds it, so past that session it is no use and the walk ends.
 */
export async function forkAgainFrom(
  record: (ForkLine & Pick<SessionRecord, 'profile'>) | null | undefined,
  o: { found: (sid: string) => Promise<boolean>; rowOf: (sid: string) => Promise<ForkLine | null | undefined> },
): Promise<ForkAgain | null> {
  if (!record?.forkedFromSessionId || record.profile?.areaId) return null
  const seen = new Set<string>()
  let cut = cutOf(record)
  let sid: string | undefined = record.forkedFromSessionId
  for (let hop = 0; sid && !seen.has(sid) && hop < MAX_HOPS; hop++) {
    seen.add(sid)
    if (await o.found(sid).catch(() => false)) return { parent: sid, ...(cut ? { rewoundAt: cut.rewoundAtMessageUuid } : {}) }
    if (cut) return null
    const row: ForkLine | null | undefined = await o.rowOf(sid).catch(() => undefined)
    if (!row) return null
    cut = cutOf(row)
    sid = row.forkedFromSessionId
  }
  return null
}

/**
 * What a copy of `source` is made from, for a door that makes one: `source` itself when it holds
 * a conversation, else what it shows. `holds` answers for one session: false only when it is
 * proven to hold none (a copy of anything else is made of it, as before). Null: nothing to copy
 * (`source` holds none and nothing above it does, or the session a rewind point names holds none
 * any more). A session above with no row is named as it is.
 */
export async function copySourceOf<R extends ForkLine & Pick<SessionRecord, 'claudeSessionId'>>(
  source: R,
  o: { holds: (row: R) => Promise<boolean | undefined>; rowOf: (sid: string) => Promise<R | null | undefined> },
): Promise<CopyFrom<R> | null> {
  const seen = new Set<string>()
  let cut: RewindCut | undefined
  let row = source
  for (let hop = 0; hop <= MAX_HOPS && !seen.has(row.claudeSessionId); hop++) {
    seen.add(row.claudeSessionId)
    if ((await o.holds(row).catch(() => undefined)) !== false) return { from: row.claudeSessionId, row, ...(cut ? { cut } : {}) }
    if (cut) return null
    cut = cutOf(row)
    const above = row.forkedFromSessionId
    if (!above) return null
    const next: R | null | undefined = await o.rowOf(above).catch(() => undefined)
    if (!next) return { from: above, ...(cut ? { cut } : {}) }
    row = next
  }
  return null
}

/** `--resume <own>` becomes `--resume <parent> --fork-session --session-id <own>` (with the rewind's cut). */
export function forkAgainArgs(args: string[], own: string, again: ForkAgain): void {
  const cut = args.indexOf('--resume-session-at')
  if (cut !== -1) args.splice(cut, 2)
  const at = args.indexOf('--resume')
  const fork = ['--resume', again.parent, '--fork-session', '--session-id', own, ...(again.rewoundAt ? ['--resume-session-at', again.rewoundAt] : [])]
  if (at !== -1) args.splice(at, 2, ...fork)
  else args.push(...fork)
}
