/**
 * The browser specs' one reader of an event's time (tests/e2e/browser/event-start.ts): a stamp on
 * the page's clock is the start; any other (zero, later than now past STAMP_AHEAD_MS, not a finite
 * number) falls back to the listener's now, and says so. The page's copy is the same function, run
 * from its source. Then what a budget makes of a listener start: its upper bound, and no conclusion
 * when only the lower bound holds.
 */
import { describe, expect, it } from 'vitest'
import {
  COARSE_MS, EVENT_START_SCRIPT, STAMP_AHEAD_MS, STAMP_RATE_SHARE, anchoredUppers, apart, boundsFrom, endWithoutConclusion, eventStart, judgeUnder, startNote, unconcluded, upperFromAnchor,
  type EventStart, type PageEventStart,
} from '../e2e/browser/event-start'
import { parseTrial } from '../e2e/browser/event-start-trial'
import { gapCause, worstKey } from '../e2e/browser/typing-round-judge'

/** EVENT_START_SCRIPT run as the page runs it, on a page whose clock reads `now`, with a trial switch as installEventStart sets it. */
function pageStart(now: number, trial?: { shift?: number; stallAfter?: number }): (e: { timeStamp: number }) => PageEventStart {
  const win: { __walnutEventStart?: (e: { timeStamp: number }) => PageEventStart; __walnutEventTrial?: unknown } = { __walnutEventTrial: trial }
  new Function('window', 'performance', EVENT_START_SCRIPT)(win, { now: () => now })
  return win.__walnutEventStart!
}

describe('an event\'s start on the page\'s clock', () => {
  const cases: Array<[string, number, EventStart]> = [
    ['a stamp earlier than now is the start', 900, { t0: 900, from: 'event' }],
    ['a stamp of now itself is the start', 5_000, { t0: 5_000, from: 'event' }],
    ['a stamp a rounding step ahead of now is the event\'s, at now', 5_000.6, { t0: 5_000, from: 'event' }],
    [`a stamp STAMP_AHEAD_MS (${STAMP_AHEAD_MS} ms) ahead of now is still the event's`, 5_000 + STAMP_AHEAD_MS, { t0: 5_000, from: 'event' }],
    ['a stamp just past STAMP_AHEAD_MS ahead is the listener\'s now', 5_000 + STAMP_AHEAD_MS + 0.01, { t0: 5_000, from: 'listener' }],
    ['a zero stamp (no stamp) is the listener\'s now', 0, { t0: 5_000, from: 'listener' }],
    ['a negative stamp is the listener\'s now', -1, { t0: 5_000, from: 'listener' }],
    ['a stamp far ahead (another clock\'s origin) is the listener\'s now', 1e12, { t0: 5_000, from: 'listener' }],
    ['NaN is the listener\'s now', Number.NaN, { t0: 5_000, from: 'listener' }],
    ['Infinity is the listener\'s now', Number.POSITIVE_INFINITY, { t0: 5_000, from: 'listener' }],
    ['-Infinity is the listener\'s now', Number.NEGATIVE_INFINITY, { t0: 5_000, from: 'listener' }],
  ]
  for (const [name, stamp, want] of cases) {
    it(name, () => {
      expect(eventStart(stamp, 5_000)).toEqual(want)
      // The page's copy, from the script installEventStart puts on the page: the same start, and the stamp as it was.
      expect(pageStart(5_000)({ timeStamp: stamp })).toEqual({ ...want, stamp })
    })
  }

  it('the trial switch moves the page\'s stamps a clock away, so the start is the listener\'s', () => {
    const trial = parseTrial('foreign')
    expect(pageStart(5_000, trial)({ timeStamp: 4_990 })).toEqual({ t0: 5_000, from: 'listener', stamp: 4_990 + 1e12 })
  })
})

describe('an upper bound for an input timed from the listener', () => {
  it('one input: from the anchor read before the send to the frame, with the rounding margin', () => {
    expect(upperFromAnchor(1_250, 1_000)).toBe(250 + COARSE_MS)
  })

  // A page that runs keys in a row as the runner sends them (each once the one before was handled,
  // then KEY_GAP), with the main thread held 900 ms when the fifth key comes: it waits that long
  // before its listener. The stamps are on another clock (a whole clock ahead), so each key's start
  // is the listener's.
  const KEY_GAP = 110
  const anchor = 999
  function stalledRow(): Array<{ t0: number; from: 'listener'; stamp: number; at: number; sent: number }> {
    const keys: Array<{ t0: number; from: 'listener'; stamp: number; at: number; sent: number }> = []
    let sent = 1_000
    for (let i = 0; i < 8; i++) {
      const handled = i === 4 ? sent + 900 : sent
      keys.push({ sent, t0: handled, from: 'listener', stamp: sent + 1e12, at: handled + 16 })
      sent = handled + KEY_GAP
    }
    return keys
  }

  it('keys in a row: each placed by its stamp\'s distance from the first, never under its real time, and keeping the wait behind the page', () => {
    const keys = stalledRow()
    const upper = anchoredUppers(keys, anchor)
    for (const [i, k] of keys.entries()) {
      const real = k.at - k.sent
      const span = k.stamp - keys[0]!.stamp
      expect(upper[i]).toBeGreaterThanOrEqual(real)
      // Over the real time by the first key's own send (1 ms here) and the margin only.
      expect(upper[i]).toBeCloseTo(real + 1 + 2 * COARSE_MS + STAMP_RATE_SHARE * span, 6)
    }
    // The key that waited: its lower bound (from the listener) leaves the 900 ms out, its upper bound keeps it.
    expect(keys[4]!.at - keys[4]!.t0).toBe(16)
    expect(upper[4]).toBeGreaterThan(900)
  })

  it('the stall is the page\'s, not the runner\'s: the gap by the stamps and the worst key by its upper bound (review r1 B2)', () => {
    const keys = stalledRow()
    let widest = 0
    for (let i = 1; i < keys.length; i++) widest = Math.max(widest, keys[i]!.stamp - keys[i - 1]!.stamp)
    // The gap by the stamps is right on another clock: its offset cancels.
    expect(widest).toBe(900 + KEY_GAP)
    const lowerWorst = Math.max(...keys.map((k) => k.at - k.t0))
    // What typing-holds-list.spec.ts gives gapCause: the same function.
    const { worstKeyMs: upperWorst } = worstKey(lowerWorst, anchoredUppers(keys, anchor), keys.length)
    expect(worstKey(40, [40, 30], 0), 'every key from the event: its own time').toEqual({ worstKeyMs: 40 })
    // From the listener's times alone the page's stall reads as the runner's, and the round would be typed again and thrown away.
    expect(gapCause({ widestGapMs: widest, worstKeyMs: lowerWorst, longestTaskMs: 0, keyGapMs: KEY_GAP })).toBe('runner')
    expect(gapCause({ widestGapMs: widest, worstKeyMs: upperWorst, longestTaskMs: 0, keyGapMs: KEY_GAP })).toBe('page')
  })

  it('no bound where none is known: no anchor, stamps of both kinds in a row, or a key placed after its own listener ran', () => {
    const keys = stalledRow()
    expect(anchoredUppers(keys, Number.NaN).every((u) => u === Number.POSITIVE_INFINITY)).toBe(true)
    const mixed = keys.map((k, i) => (i === 3 ? { ...k, from: 'event' as const, stamp: k.sent } : k))
    expect(anchoredUppers(mixed, anchor)[5]).toBe(Number.POSITIVE_INFINITY)
    // An anchor read after the keys were sent (a clock that ran off): the keys land after their listeners.
    expect(anchoredUppers(keys, 5_000)[1]).toBe(Number.POSITIVE_INFINITY)
    // A key with no frame yet reads -1; a key from the event its own time.
    expect(anchoredUppers([{ t0: 10, from: 'listener', stamp: 1e12, at: -1 }], 5)).toEqual([-1])
    expect(anchoredUppers([{ t0: 10, from: 'event', stamp: 10, at: 40 }], 5)).toEqual([30])
  })
})

describe('a budget held only on lower bounds has no conclusion', () => {
  const fakeTest = (errors: unknown[] = []) => {
    const t = { annotations: [] as Array<{ type: string; description?: string }>, skipped: '' }
    return { t, api: { info: () => ({ errors, annotations: t.annotations }), skip: (c: boolean, d: string) => { if (c) t.skipped = d } } }
  }

  it('holds at the hard end too, or every start the event\'s: nothing added, and the test ends as it is', () => {
    const reasons: string[] = []
    unconcluded(reasons, 'a switch', true, true, '{}')
    expect(reasons).toEqual([])
    const { t, api } = fakeTest()
    endWithoutConclusion(api, reasons)
    expect(t.skipped).toBe('')
  })

  it('holds on the lower bounds only: skipped with NO CONCLUSION and the readings, never passed', () => {
    const reasons: string[] = []
    unconcluded(reasons, 'home>org drawn', true, false, '{"shown":60,"shownUpper":180}')
    const { t, api } = fakeTest()
    endWithoutConclusion(api, reasons)
    expect(t.skipped).toMatch(/^NO CONCLUSION on the budget, read from the listener: home>org drawn: .*"shownUpper":180/)
    expect(t.annotations[0]?.type).toBe('no-conclusion')
  })

  it('a click that waited 150 ms before its handler and drew 60 ms after it, with 200 ms allowed: no conclusion from the listener, red from the event', () => {
    const listener: string[] = []
    // Sent at 1000, handled at 1150, drawn at 1210.
    judgeUnder(listener, 'the copy', boundsFrom({ t0: 1_150, from: 'listener' }, 1_210, 1_000), 200)
    expect(listener).toHaveLength(1)
    expect(listener[0]).toContain('60 to 211 ms, under 200 ms')
    expect(() => judgeUnder([], 'the copy', boundsFrom({ t0: 1_000, from: 'event' }, 1_210, 1_000), 200)).toThrow(/210/)
    // Slow after the handler: red from the listener too, and no reason added.
    const slow: string[] = []
    expect(() => judgeUnder(slow, 'the copy', boundsFrom({ t0: 1_150, from: 'listener' }, 1_400, 1_000), 200)).toThrow(/250/)
    expect(slow).toEqual([])
    // Inside at both ends: judged, nothing added. No read before the send: never passed.
    const quick: string[] = []
    judgeUnder(quick, 'the copy', boundsFrom({ t0: 1_010, from: 'listener' }, 1_070, 1_000), 200)
    expect(quick).toEqual([])
    judgeUnder(quick, 'the copy', boundsFrom({ t0: 1_010, from: 'listener' }, 1_070, undefined), 200)
    expect(quick).toHaveLength(1)
  })

  it('how far a time is from the input, either side of it: the nearest and the farthest its bounds allow', () => {
    expect(apart({ lower: -5, upper: 12 })).toEqual({ lower: 0, upper: 12 })
    expect(apart({ lower: 30, upper: 42 })).toEqual({ lower: 30, upper: 42 })
    expect(apart({ lower: -150, upper: -120 })).toEqual({ lower: 120, upper: 150 })
  })

  it('failed at the easy end (the lower bound over the budget): a red, and no reason added', () => {
    const reasons: string[] = []
    unconcluded(reasons, 'home>org drawn', false, false, '{"shown":900,"shownUpper":910}')
    expect(reasons).toEqual([])
  })

  it('a test that failed already stays failed: no skip over its red', () => {
    const { t, api } = fakeTest([new Error('over the budget')])
    endWithoutConclusion(api, ['x: held on lower bounds only'])
    expect(t.skipped).toBe('')
  })

  it('a budget\'s printed note names the listener starts and is empty with none', () => {
    expect(startNote(['event', 'event'])).toBe('')
    expect(startNote(['event', 'listener', 'listener'])).toMatch(/^; START: 2 of 3 timed from the listener .*lower bounds/)
  })
})
