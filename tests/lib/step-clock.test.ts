import { describe, it, expect } from 'vitest'
import { stepClock } from '../../src/lib/step-clock'

describe('stepClock', () => {
  it('answers nothing for a fast run', () => {
    let t = 0
    const c = stepClock(() => t)
    t = 10; c.mark('a')
    expect(c.slow(1000)).toBeUndefined()
  })

  it('names the step that held a slow run, adding repeats and the tail', () => {
    let t = 100
    const c = stepClock(() => t)
    t = 130; c.mark('turn')
    t = 1630; c.mark('hints')
    t = 1650; c.mark('turn')
    t = 1700
    expect(c.slow(1000)).toEqual({ totalMs: 1600, steps: { turn: 50, hints: 1500, rest: 50 } })
  })
})
