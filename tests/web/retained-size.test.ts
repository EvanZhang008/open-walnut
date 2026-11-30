import { describe, expect, it } from 'vitest'
import { retainedChars, retainedKB } from '../../web/src/utils/retained-size'

describe('retainedChars: the text a store holds, for the page vitals line', () => {
  it('counts every string reachable through objects and arrays, keys left out', () => {
    expect(retainedChars({ a: 'abc', b: ['de', { c: 'f' }], n: 5, z: null })).toBe(6)
  })

  it('counts a value shared twice, or a cycle, once', () => {
    const shared = { text: 'x'.repeat(10) }
    const loop: Record<string, unknown> = { shared, again: shared }
    loop.self = loop
    expect(retainedChars(loop)).toBe(10)
  })

  it('stops at its object budget, so a huge store keeps the sample cheap', () => {
    const many = Array.from({ length: 1000 }, () => ({ t: 'ab' }))
    expect(retainedChars(many, 11)).toBe(20)
  })

  it('gives kilobytes of UTF-16 text, wide characters included', () => {
    expect(retainedKB(['\u4e2d'.repeat(1024)])).toBe(2)
  })
})
