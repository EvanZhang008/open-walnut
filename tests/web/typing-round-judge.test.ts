/**
 * How the typing spec in the browser judges a round (tests/e2e/browser/typing-round-judge.ts),
 * on made-up rounds. Review r3 R3-I3: a stall the page itself caused was excused as the runner's
 * and the round typed again unjudged; the key budget was scaled to a slower machine with no limit.
 */
import { describe, expect, it } from 'vitest'
import { MAX_BUDGET_SCALE, ONE_BURST_MS, gapCause, roundUse, timeIsJudged } from '../e2e/browser/typing-round-judge'

const KEY_GAP_MS = 110

describe('who left a gap between two keys', () => {
  it('keys closer than one burst: nobody', () => {
    expect(gapCause({ widestGapMs: ONE_BURST_MS - 1, worstKeyMs: 700, longestTaskMs: 700, keyGapMs: KEY_GAP_MS })).toBe('none')
  })

  it('a page that held its main thread: the key that waited took about the gap less the runner\'s wait', () => {
    // A task of 900 ms begun right after a key: the next key waits 790 ms, and the one after it comes 900 ms after that one.
    expect(gapCause({ widestGapMs: 900, worstKeyMs: 790, longestTaskMs: 0, keyGapMs: KEY_GAP_MS })).toBe('page')
    // The same told by the page's own long task, where a key's time was not read.
    expect(gapCause({ widestGapMs: 900, worstKeyMs: 30, longestTaskMs: 880, keyGapMs: KEY_GAP_MS })).toBe('page')
    // The runner's wait ran late as well (110 ms taken for 200): still the page's.
    expect(gapCause({ widestGapMs: 990, worstKeyMs: 790, longestTaskMs: 0, keyGapMs: KEY_GAP_MS })).toBe('page')
  })

  it('a runner that stalled: no key waited, and the page logged no long task', () => {
    expect(gapCause({ widestGapMs: 1_400, worstKeyMs: 38, longestTaskMs: 0, keyGapMs: KEY_GAP_MS })).toBe('runner')
    expect(gapCause({ widestGapMs: 1_400, worstKeyMs: 240, longestTaskMs: 310, keyGapMs: KEY_GAP_MS })).toBe('runner')
  })
})

describe('whether a round\'s key times are judged', () => {
  it('on a quiet machine whose reference draw is within the scale, and on no other', () => {
    expect(timeIsJudged(true, 53, 53)).toBe(true)
    expect(timeIsJudged(true, 53 * MAX_BUDGET_SCALE, 53)).toBe(true)
    expect(timeIsJudged(true, 53 * MAX_BUDGET_SCALE + 1, 53), 'a reference slower than the budget scales to').toBe(false)
    expect(timeIsJudged(false, 53, 53), 'a busy machine').toBe(false)
    expect(MAX_BUDGET_SCALE, 'the scale is a written number, pinned here: raising it loosens the key budget').toBe(3)
  })
})

describe('whether a round is judged or typed again', () => {
  it('a round with no gap is judged, on any machine', () => {
    expect(roundUse({ cause: 'none', timeJudged: false, notMeant: false })).toEqual({ judge: true })
  })

  it('a gap the page made on a machine whose times are judged is judged: it is the page\'s fault, never typed away', () => {
    expect(roundUse({ cause: 'page', timeJudged: true, notMeant: false })).toEqual({ judge: true })
  })

  it('a gap the runner left, a gap on a machine too busy to tell, and frames the spec did not send are typed again, each with its own reason', () => {
    const runner = roundUse({ cause: 'runner', timeJudged: true, notMeant: false })
    const busy = roundUse({ cause: 'page', timeJudged: false, notMeant: false })
    const frames = roundUse({ cause: 'none', timeJudged: true, notMeant: true })
    expect([runner.judge, busy.judge, frames.judge]).toEqual([false, false, false])
    expect(runner).toMatchObject({ why: expect.stringContaining('the runner left a gap') })
    expect(busy).toMatchObject({ why: expect.stringContaining('the page held a key') })
    expect(busy).toMatchObject({ why: expect.not.stringContaining('the runner left') })
    expect(frames).toMatchObject({ why: expect.stringContaining('took what the spec did not send') })
  })
})
