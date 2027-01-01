/** Which card's question took the place of another (web/src/components/org/just-came.ts): only that one is held from a press for a moment. */
import { describe, expect, it } from 'vitest'
import { tookPlace } from '../../web/src/components/org/just-came'

describe('a question that took the place of another', () => {
  it('is one the place did not show before; the first one of a place, and one that stood there beside another, are none', () => {
    expect(tookPlace(undefined, 'pine')).toBe(false)
    expect(tookPlace('pine', 'rose')).toBe(true)
    expect(tookPlace('pine', 'pine')).toBe(false)
    expect(tookPlace('answer-1\nanswer-2', 'answer-2')).toBe(false)
    expect(tookPlace('answer-1', 'answer-1\nrose')).toBe(true)
    expect(tookPlace('pine', '')).toBe(false)
  })
})
