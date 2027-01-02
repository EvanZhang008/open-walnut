/**
 * When each session here last went to work, came to rest and ended, as this process manager saw it: what a
 * row's `status_history` gains while the primary, which writes that history, is away (follower-entry-core.ts
 * sessions, replica/away-live-rows.ts). A caller that sent a message reads from it that the turn has ended,
 * and when.
 *
 * Read off each snapshot that differs from the one before (daemon-session-snapshot.ts), the one place every
 * change of a turn or a process passes. In memory: after a restart of this process manager a session whose
 * process it only took over has no time for the state it was found in, and says none.
 */
import { sameStreamEpoch } from './stream-epoch-core.js'

export type MoveState = 'working' | 'idle' | 'stopped'
/** How the last turn that ended did. */
export type TurnEnd = 'completed' | 'interrupted' | 'failed'
export interface TurnMove { at: string; state: MoveState; end?: TurnEnd }
/** What a move is read from (daemon-fold.ts SessionSnapshot). */
export interface MoveSnapshot {
  cliState: string
  turnActive: boolean
  streamEpoch?: string | null
  lastResult: { isError: boolean; endOffset: number; aborted?: boolean } | null
}

/** The moves kept of one session, and the sessions kept: a row shows ten moves (session-tracker.ts). */
const MOVES = 6
const SESSIONS = 1_000

/** How a turn ended by its result; undefined: none, or folded before the fold kept it. */
export const turnEndOf = (r: { isError: boolean; aborted?: boolean } | null | undefined): TurnEnd | undefined =>
  (!r ? undefined : r.isError ? 'failed' : r.aborted === undefined ? undefined : r.aborted ? 'interrupted' : 'completed')

export function createTurnMoves(now: () => number = Date.now) {
  interface Seen { state: MoveState; epoch: string | null; result: number | null; moves: TurnMove[] }
  const seen = new Map<string, Seen>()

  /** `began`: this process manager started that process, so the first state seen of it began now. */
  function note(sid: string, snap: MoveSnapshot, began: boolean): void {
    const was = seen.get(sid)
    const state: MoveState = snap.cliState === 'dead' ? 'stopped' : snap.turnActive ? 'working' : 'idle'
    const epoch = snap.streamEpoch ?? null
    const result = snap.lastResult?.endOffset ?? null
    const at = new Date(now()).toISOString()
    const end = state === 'idle' ? turnEndOf(snap.lastResult) : undefined
    const moves = was?.moves ?? []
    // A whole turn between two looks: its result is another one in the same file.
    const whole = was?.state === 'idle' && state === 'idle' && result !== null && result !== was.result && sameStreamEpoch(epoch, was.epoch)
    if (whole) moves.unshift({ at, state: 'working' })
    if (was ? whole || state !== was.state : began) moves.unshift({ at, state, ...(end ? { end } : {}) })
    seen.delete(sid)
    seen.set(sid, { state, epoch, result, moves: moves.slice(0, MOVES) })
    if (seen.size > SESSIONS) seen.delete(seen.keys().next().value!)
  }

  /** A session's moves, newest first; none known: empty. */
  const of = (sid: string): readonly TurnMove[] => seen.get(sid)?.moves ?? []

  return { note, of, endOf: turnEndOf }
}

export type TurnMoves = ReturnType<typeof createTurnMoves>
