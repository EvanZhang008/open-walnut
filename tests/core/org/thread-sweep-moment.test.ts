/**
 * The moment the sweep came on follows its switch (src/core/org/thread-sweep-moment.ts
 * sweepMomentAfter, experiment threads_sweep): what config.yaml gets after a write of the switches.
 * The routes and the config write on a real server: tests/e2e/thread-sweep-layers.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { sweepMomentAfter } from '../../../src/core/org/thread-sweep-moment'

const NOW = '2026-12-15T10:00:00.000Z'
const FIRST = '2026-12-14T08:00:00.000Z'
const SENT = '2026-12-15T09:00:00.000Z'

describe('sweepMomentAfter', () => {
  it('turned on: records now, whatever an earlier time it was on left recorded', () => {
    expect(sweepMomentAfter(false, true, undefined, undefined, NOW)).toEqual({ since: NOW, write: NOW })
    // Off and on again: the first moment is not this one's.
    expect(sweepMomentAfter(false, true, FIRST, undefined, NOW)).toEqual({ since: NOW, write: NOW })
    // A null sent with the switch is no moment: the server records its own.
    expect(sweepMomentAfter(false, true, undefined, null, NOW)).toEqual({ since: NOW, write: NOW })
  })

  it('turned on by a write that set the moment itself: that one is kept', () => {
    expect(sweepMomentAfter(false, true, SENT, SENT, NOW)).toEqual({ since: SENT })
  })

  it('turned off: the moment is taken off; with none recorded nothing is written', () => {
    expect(sweepMomentAfter(true, false, FIRST, undefined, NOW)).toEqual({ since: undefined, write: null })
    expect(sweepMomentAfter(true, false, undefined, undefined, NOW)).toEqual({ since: undefined })
    // Off before and after, a moment left behind: taken off too.
    expect(sweepMomentAfter(false, false, FIRST, undefined, NOW)).toEqual({ since: undefined, write: null })
  })

  it('on before and after: the recorded moment stays; one that is no time is replaced', () => {
    expect(sweepMomentAfter(true, true, FIRST, undefined, NOW)).toEqual({ since: FIRST })
    expect(sweepMomentAfter(true, true, undefined, undefined, NOW)).toEqual({ since: NOW, write: NOW })
    expect(sweepMomentAfter(true, true, 'soon', undefined, NOW)).toEqual({ since: NOW, write: NOW })
  })
})
