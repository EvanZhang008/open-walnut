/**
 * The browser specs' one reader of an event's time (tests/e2e/browser/event-start.ts): a stamp on
 * the page's clock is the start; any other (zero, later than now, not a finite number) falls back
 * to the listener's now, and says so. The page's copy is the same function, run from its source.
 */
import { describe, expect, it } from 'vitest'
import { EVENT_START_SCRIPT, eventStart, listenerNote, startNote, type EventStart } from '../e2e/browser/event-start'

/** EVENT_START_SCRIPT run as the page runs it, on a page whose clock reads `now`. */
function pageStart(now: number): (e: { timeStamp: number }) => EventStart {
  const win: { __walnutEventStart?: (e: { timeStamp: number }) => EventStart } = {}
  new Function('window', 'performance', EVENT_START_SCRIPT)(win, { now: () => now })
  return win.__walnutEventStart!
}

describe('an event\'s start on the page\'s clock', () => {
  const cases: Array<[string, number, EventStart]> = [
    ['a stamp earlier than now is the start', 900, { t0: 900, from: 'event' }],
    ['a stamp of now itself is the start', 5_000, { t0: 5_000, from: 'event' }],
    ['a zero stamp (no stamp) is the listener\'s now', 0, { t0: 5_000, from: 'listener' }],
    ['a negative stamp is the listener\'s now', -1, { t0: 5_000, from: 'listener' }],
    ['a stamp later than now (another clock) is the listener\'s now', 5_000.5, { t0: 5_000, from: 'listener' }],
    ['a stamp far ahead (another clock\'s origin) is the listener\'s now', 1e12, { t0: 5_000, from: 'listener' }],
    ['NaN is the listener\'s now', Number.NaN, { t0: 5_000, from: 'listener' }],
    ['Infinity is the listener\'s now', Number.POSITIVE_INFINITY, { t0: 5_000, from: 'listener' }],
    ['-Infinity is the listener\'s now', Number.NEGATIVE_INFINITY, { t0: 5_000, from: 'listener' }],
  ]
  for (const [name, stamp, want] of cases) {
    it(name, () => {
      expect(eventStart(stamp, 5_000)).toEqual(want)
      // The page's copy, from the script installEventStart puts on the page: the same answer.
      expect(pageStart(5_000)({ timeStamp: stamp })).toEqual(want)
    })
  }

  it('a budget\'s note names the listener starts and says they are lower bounds, and is empty with none', () => {
    expect(startNote(['event', 'event'])).toBe('')
    expect(startNote([])).toBe('')
    expect(startNote(['event', 'listener', 'listener'])).toMatch(/^; START: 2 of 3 timed from the listener .*lower bounds/)
    expect(listenerNote(0, 12)).toBe('')
    expect(listenerNote(12, 12)).toMatch(/^; START: 12 of 12 timed from the listener/)
  })
})
