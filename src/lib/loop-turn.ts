/**
 * A share of each turn of the event loop, for one job done in pieces that run interleaved (the
 * notes tree's directory walks): `spent()` says this turn's share is used up, and `next()` resolves
 * in a later turn, while that turn has share left. The pieces ask one clock, so together they take
 * one share a turn, not one each.
 *
 * A turn starts with the first piece that asks and ends at the loop's next timers phase. The
 * pieces that wait go on there as the next turn, one at a time in the order they came: each runs
 * up to its next wait before the one behind it is let go, and once the share is used up the rest
 * stay for the turn after. Let go together, each would run a piece before any asked again (bun
 * 1.4.4: 40 waiters with 1 ms pieces held the loop 45 ms; on a setImmediate each, 20 waiters with
 * 5 ms pieces held it 101 ms).
 *
 * setTimeout is taken as the runtime gave it, so a test's fake timers never hold the job back.
 */
const realTimeout = globalThis.setTimeout

export interface TurnClock {
  /** This turn's share is used up: wait for `next()` before the next piece. */
  spent(): boolean
  /** Resolves in a later turn of the loop, one with share left. */
  next(): Promise<void>
}

/** The clock a turn is timed on and the way its end is called: the runtime's, or a test's own. */
export interface TurnTiming {
  now(): number
  /** Calls `end` at the loop's next timers phase. */
  atTurnEnd(end: () => void): void
}

const runtimeTiming: TurnTiming = {
  now: () => performance.now(),
  atTurnEnd: (end) => { realTimeout(end, 0) },
}

export function createTurnClock(shareMs: number, timing: TurnTiming = runtimeTiming): TurnClock {
  let open = false
  let startedAt = 0
  const waiting: Array<() => void> = []
  const used = (): boolean => timing.now() - startedAt >= shareMs
  const start = (): void => {
    open = true
    startedAt = timing.now()
    timing.atTurnEnd(close)
  }
  /** Lets the first waiter go, and comes back once it has run up to its next wait. */
  const letGo = (): void => {
    if (waiting.length === 0 || used()) return
    waiting.shift()!()
    queueMicrotask(letGo)
  }
  function close(): void {
    if (waiting.length === 0) {
      open = false
      return
    }
    // The next turn is theirs, and its share counts from here.
    start()
    letGo()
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
      return new Promise<void>((resolve) => { waiting.push(resolve) })
    },
  }
}
