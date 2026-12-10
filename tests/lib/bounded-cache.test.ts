/**
 * The one bounded text cache (src/lib/bounded-cache.ts): least recently used first out, bounded by
 * entries and by characters, and memoByText answering as its function does, asking it once per text.
 */
import { describe, expect, it } from 'vitest'
import { BoundedCache, memoByText } from '../../src/lib/bounded-cache'

describe('BoundedCache', () => {
  it('drops the least recently used entry past its entries', () => {
    const c = new BoundedCache<string>(2)
    c.set('a', '1')
    c.set('b', '2')
    expect(c.get('a')).toBe('1') // a is now the most recent
    c.set('c', '3')
    expect(c.get('b')).toBeUndefined()
    expect(c.get('a')).toBe('1')
    expect(c.get('c')).toBe('3')
    expect(c.size).toBe(2)
  })

  it('drops the oldest entries past its characters, keys and string values counted', () => {
    const c = new BoundedCache<string>(100, 10)
    c.set('ab', 'cd') // 4
    c.set('ef', 'gh') // 8
    c.set('ij', 'kl') // 12: ab goes
    expect(c.get('ab')).toBeUndefined()
    expect(c.get('ef')).toBe('gh')
    c.set('ef', 'ghijkl') // ef counted again at its new weight (8), ij (4): 12, ij goes
    expect(c.get('ij')).toBeUndefined()
    expect(c.get('ef')).toBe('ghijkl')
  })

  it('counts a value equal to its key once', () => {
    const c = new BoundedCache<string>(100, 10)
    c.set('abcd', 'abcd') // 4, not 8
    c.set('efgh', 'efgh') // 8
    expect(c.get('abcd')).toBe('abcd')
    expect(c.get('efgh')).toBe('efgh')
  })

  it('holds no entry larger than its characters, and keeps the rest', () => {
    const c = new BoundedCache<string>(100, 10)
    c.set('ab', 'cd')
    c.set('x'.repeat(20), 'y')
    expect(c.get('x'.repeat(20))).toBeUndefined()
    expect(c.get('ab')).toBe('cd')
    expect(c.size).toBe(1)
    c.set('ab', 'z'.repeat(20)) // a held key grown past the bound goes, and is not counted
    expect(c.get('ab')).toBeUndefined()
    c.set('ef', 'gh')
    c.set('ij', 'kl')
    expect(c.size).toBe(2)
  })

  it('holds nothing after clear', () => {
    const c = new BoundedCache<number>(10, 10)
    c.set('abcdefgh', 1)
    c.clear()
    expect(c.size).toBe(0)
    c.set('abcdefgh', 2) // the characters were reset too: it fits
    expect(c.get('abcdefgh')).toBe(2)
  })
})

describe('memoByText', () => {
  it('answers as its function does and asks it once per text while remembered', () => {
    let calls = 0
    const len = memoByText((t) => { calls += 1; return t.length }, 2)
    expect(len('abc')).toBe(3)
    expect(len('abc')).toBe(3)
    expect(calls).toBe(1)
    expect(len('')).toBe(0)
    expect(len('')).toBe(0)
    expect(calls).toBe(2)
    expect(len('de')).toBe(2) // 'abc' is the oldest and goes
    expect(len('abc')).toBe(3)
    expect(calls).toBe(4)
  })

  it('answers a big text it cannot hold, every time', () => {
    let calls = 0
    const len = memoByText((t) => { calls += 1; return t.length }, 10, 10)
    expect(len('z'.repeat(50))).toBe(50)
    expect(len('z'.repeat(50))).toBe(50)
    expect(calls).toBe(2)
  })

  it('answers a value that is not a string without remembering it', () => {
    const typed = memoByText((t) => (t as unknown as string | undefined) ?? 'none')
    expect(typed(undefined as unknown as string)).toBe('none')
  })

  it('remembers false answers too', () => {
    let calls = 0
    const no = memoByText(() => { calls += 1; return false })
    no('x')
    no('x')
    expect(calls).toBe(1)
  })
})
