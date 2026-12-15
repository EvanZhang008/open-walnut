/**
 * A share of each turn of the event loop, for one job done in pieces that run interleaved (the
 * notes tree's directory walks): `spent()` says this turn's share is used up, and `next()` resolves
 * in a later turn, while that turn has share left. The pieces ask one clock, so together they take
 * one share a turn, not one each.
 *
 * A turn starts with the first piece that asks and ends at the loop's next timers phase. The
 * pieces that wait go on there as the next turn, one at a time in the order they came: the one
 * behind is let go only once the loop has run all that the one before it left due (a
 * setImmediate), so that one's whole piece has run, however deep in async calls its wait sits.
 * Once the share is used up the rest stay for the turn after; the first of them goes whatever the
 * clock says, so a turn with waiters always moves the job on (a share of 0, a clock that stands
 * still). What each other way of letting them go held, on bun 1.4.4:
 *   - all together: each ran a piece before any asked again (40 waiters, 1 ms pieces: 45 ms);
 *   - each on its own setImmediate, with no look at the clock between (20 waiters, 5 ms: 101 ms);
 *   - one behind the other on a microtask: a wait inside an async call let the next go before the
 *     piece had run (tests/lib/loop-turn.test.ts, the nested case).
 * A hop of setImmediate costs about 2 microseconds there.
 *
 * setTimeout and setImmediate are the ones the runtime had when this module loaded: a test's fake
 * timers installed later never hold the job back. A clock a test froze (performance.now) reads no
 * share as used, so the job runs with no slicing, and still ends.
 */
const realTimeout = globalThis.setTimeout
const realImmediate = globalThis.setImmediate

export interface TurnClock {
  /** This turn's share is used up: wait for `next()` before the next piece. */
  spent(): boolean
  /** Resolves in a later turn of the loop, one with share left. */
  next(): Promise<void>
}

/** The clock a turn is timed on and the loop's two hooks: the runtime's, or a test's own. */
export interface TurnTiming {
  now(): number
  /** Calls `end` at the loop's next timers phase. */
  atTurnEnd(end: () => void): void
  /** Calls `look` once the loop has run all that is due now: the piece just let go, up to its next wait. */
  afterPiece(look: () => void): void
}

const runtimeTiming: TurnTiming = {
  now: () => performance.now(),
  atTurnEnd: (end) => { realTimeout(end, 0) },
  afterPiece: (look) => { realImmediate(look) },
}

export function createTurnClock(shareMs: number, timing: TurnTiming = runtimeTiming): TurnClock {
  let open = false
  /** The turns started so far: a waiter goes in a turn after the one it asked in. */
  let turn = 0
  let startedAt = 0
  /** A look at the waiters is on its way (afterPiece): never two. */
  let looking = false
  const waiting: Array<{ go: () => void; askedIn: number }> = []
  const used = (): boolean => timing.now() - startedAt >= shareMs
  const start = (): void => {
    open = true
    turn++
    startedAt = timing.now()
    timing.atTurnEnd(close)
  }
  /** Lets the first waiter go, and looks at the ones behind it once its piece has run. */
  const letOneGo = (): void => {
    waiting.shift()!.go()
    if (looking) return
    looking = true
    timing.afterPiece(look)
  }
  function look(): void {
    looking = false
    if (waiting.length > 0 && waiting[0]!.askedIn < turn && !used()) letOneGo()
  }
  function close(): void {
    if (waiting.length === 0) {
      open = false
      return
    }
    // The next turn is theirs, and its share counts from here.
    start()
    letOneGo()
  }
  return {
    spent() {
      if (!open) {
        start()
        return false
      }
      return used()
    },
    next() {
      // Asked with no turn open: the wait ends in the turn after the one this starts.
      if (!open) start()
      return new Promise<void>((resolve) => { waiting.push({ go: resolve, askedIn: turn }) })
    },
  }
}
