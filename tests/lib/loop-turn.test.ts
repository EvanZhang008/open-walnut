/**
 * The turn clock (src/lib/loop-turn.ts): pieces of one job that run interleaved take one share of
 * a turn of the event loop between them. The failure it is written against: pieces that wait for
 * the next turn and are let go together each run a piece of work before any asks the clock again,
 * so a turn holds as many pieces as there are waiters (40 waiters of 1 ms held the loop 45 ms).
 *
 * The clock and the turn's end are the test's own here, so every number is exact on any machine.
 */
import { describe, expect, it } from 'vitest'
import { createTurnClock, type TurnTiming } from '../../src/lib/loop-turn.js'

const SHARE_MS = 6

/** A clock the pieces advance by what they cost, and turns the test ends by hand. */
function handTiming() {
  let now = 0
  let end: (() => void) | null = null
  const timing: TurnTiming = { now: () => now, atTurnEnd: (run) => { expect(end, 'one end asked a turn').toBeNull(); end = run } }
  /** Every promise job that is due, run. */
  const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
  return {
    timing,
    work: (ms: number) => { now += ms },
    now: () => now,
    settle,
    /** Ends the turn (the loop's timers phase) and runs what goes on in the next; false with no turn open. */
    nextTurn: async (): Promise<boolean> => {
      const run = end
      end = null
      if (!run) return false
      run()
      await settle()
      return true
    },
  }
}

/** Runs `jobs` (started on this clock at 0) to their end, turn by turn, and returns the work each turn held, ms. */
async function turnsOf(hand: ReturnType<typeof handTiming>, jobs: Array<Promise<void>>): Promise<number[]> {
  let done = false
  void Promise.all(jobs).then(() => { done = true })
  const perTurn: number[] = []
  // From 0: the jobs ran up to their first wait as they were made.
  let at = 0
  await hand.settle()
  for (let turn = 0; turn < 10_000; turn++) {
    perTurn.push(hand.now() - at)
    at = hand.now()
    if (done) return perTurn.filter((ms) => ms > 0)
    expect(await hand.nextTurn(), 'a job still waits, so a turn is open').toBe(true)
  }
  throw new Error('the jobs never ended')
}

describe('the turn clock', () => {
  it('one job in pieces: a turn holds the share and the piece that ran over it', async () => {
    const hand = handTiming()
    const clock = createTurnClock(SHARE_MS, hand.timing)
    const job = (async () => { for (let i = 0; i < 16; i++) { if (clock.spent()) await clock.next(); hand.work(5) } })()
    const perTurn = await turnsOf(hand, [job])
    expect(perTurn.reduce((a, b) => a + b, 0)).toBe(80)
    expect(Math.max(...perTurn)).toBe(10)
  })

  it('many jobs that wait at once: each turn still holds one share, not a piece a waiter', async () => {
    const hand = handTiming()
    const clock = createTurnClock(SHARE_MS, hand.timing)
    const order: number[] = []
    const jobs = Array.from({ length: 40 }, async (_, id) => {
      for (let i = 0; i < 3; i++) {
        if (clock.spent()) await clock.next()
        hand.work(1)
        order.push(id)
      }
    })
    const perTurn = await turnsOf(hand, jobs)
    expect(perTurn.reduce((a, b) => a + b, 0)).toBe(120)
    // The share, and nothing over it: every piece is 1 ms and the share a whole number of them.
    expect(Math.max(...perTurn)).toBe(SHARE_MS)
    // In the order they came: a job that waited goes on before one that came after it.
    expect(order.filter((id, at) => order.indexOf(id) === at)).toEqual(Array.from({ length: 40 }, (_, id) => id))
  })

  it('a waiter that goes on and waits on something else lets the one behind it go in the same turn', async () => {
    const hand = handTiming()
    const clock = createTurnClock(SHARE_MS, hand.timing)
    let release!: () => void
    const other = new Promise<void>((resolve) => { release = resolve })
    const ran: string[] = []
    const first = (async () => { hand.work(SHARE_MS); ran.push('opens the turn'); expect(clock.spent()).toBe(false); hand.work(SHARE_MS) })()
    const a = (async () => { if (clock.spent()) await clock.next(); ran.push('a goes on'); await other; ran.push('a ends') })()
    const b = (async () => { if (clock.spent()) await clock.next(); ran.push('b goes on') })()
    await hand.settle()
    expect(ran).toEqual(['opens the turn'])
    await hand.nextTurn()
    expect(ran).toEqual(['opens the turn', 'a goes on', 'b goes on'])
    release()
    await Promise.all([first, a, b])
    // Nobody waits now: the turn ends, and the next piece to ask starts a new one with its share whole.
    await hand.nextTurn()
    expect(await hand.nextTurn()).toBe(false)
    expect(clock.spent()).toBe(false)
  })

  it('next() asked with no turn open waits one turn', async () => {
    const hand = handTiming()
    const clock = createTurnClock(SHARE_MS, hand.timing)
    let went = false
    void clock.next().then(() => { went = true })
    await hand.settle()
    expect(went).toBe(false)
    await hand.nextTurn()
    expect(went).toBe(true)
  })
})
