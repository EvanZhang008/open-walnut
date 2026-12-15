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

/** A clock the pieces advance by what they cost, and a loop the test turns by hand. */
function handTiming() {
  let now = 0
  let end: (() => void) | null = null
  const looks: Array<() => void> = []
  const timing: TurnTiming = {
    now: () => now,
    atTurnEnd: (run) => { expect(end, 'one end asked a turn').toBeNull(); end = run },
    afterPiece: (look) => { looks.push(look) },
  }
  /** Every promise job that is due, run. */
  const drain = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
  /** What the loop runs before its next timers phase: the promise jobs, then each look with the jobs it leaves due. */
  const settle = async () => {
    await drain()
    while (looks.length > 0) {
      looks.shift()!()
      await drain()
    }
  }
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

  it('a wait inside async calls: the one behind goes only after the whole piece ran, at any depth', async () => {
    // The share is 6 and a piece 4: a turn holds two pieces, 8 ms. Let go on a microtask, the one
    // behind went before the piece ran once the wait sat inside an async call (16 ms one call
    // deep, 24 ms three deep: the review of 2026-12-15).
    for (const depth of [0, 1, 3]) {
      const hand = handTiming()
      const clock = createTurnClock(SHARE_MS, hand.timing)
      const share = async (calls: number): Promise<void> => {
        if (calls > 0) return share(calls - 1)
        if (clock.spent()) await clock.next()
      }
      // Each waits first, so no piece runs before a turn of its own lets it go.
      const jobs = Array.from({ length: 12 }, async () => {
        await clock.next()
        for (let i = 0; i < 3; i++) {
          hand.work(4)
          await share(depth)
        }
      })
      const perTurn = await turnsOf(hand, jobs)
      expect({ depth, total: perTurn.reduce((a, b) => a + b, 0) }).toEqual({ depth, total: 144 })
      expect({ depth, longest: Math.max(...perTurn) }).toEqual({ depth, longest: 8 })
    }
  })

  it('a share of 0 still lets one waiter go each turn, so the job ends', async () => {
    const hand = handTiming()
    const clock = createTurnClock(0, hand.timing)
    const jobs = Array.from({ length: 3 }, async () => { for (let i = 0; i < 4; i++) { if (clock.spent()) await clock.next(); hand.work(1) } })
    const perTurn = await turnsOf(hand, jobs)
    expect(perTurn.reduce((a, b) => a + b, 0)).toBe(12)
    expect(Math.max(...perTurn)).toBe(1)
  })

  it('a wait asked in a turn ends in a later one, even while that turn has share left', async () => {
    const hand = handTiming()
    const clock = createTurnClock(SHARE_MS, hand.timing)
    const went: string[] = []
    const a = clock.next().then(() => { went.push('a'); void clock.next().then(() => { went.push('a again') }) })
    await hand.settle()
    await hand.nextTurn()
    // 'a' went in this turn and asked again in it: nothing was used, and its second wait still stays.
    expect(went).toEqual(['a'])
    await hand.nextTurn()
    expect(went).toEqual(['a', 'a again'])
    await a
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
