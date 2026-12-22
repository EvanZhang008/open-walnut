/**
 * isFrozenList (src/lib/frozen-list.ts) answers as Object.isFrozen does, for any input: a list frozen
 * now or later, a list never frozen, and a value that is no object (no throw where a WeakSet would).
 */
import { describe, expect, it } from 'vitest'
import { isFrozenList } from '../../src/lib/frozen-list.js'

describe('isFrozenList', () => {
  it('a frozen list is frozen, every time', () => {
    const list = Object.freeze([1, 2, 3])
    expect(isFrozenList(list)).toBe(true)
    expect(isFrozenList(list)).toBe(true)
  })

  it('a list not frozen is not, until it is frozen', () => {
    const list = [1, 2, 3]
    expect(isFrozenList(list)).toBe(false)
    Object.freeze(list)
    expect(isFrozenList(list)).toBe(true)
  })

  it('a value that is no object answers as Object.isFrozen does, without throwing', () => {
    for (const v of [null, undefined, 0, 'rows', true, Symbol('s'), 10n]) {
      expect(() => isFrozenList(v as never), String(v)).not.toThrow()
      expect(isFrozenList(v as never), String(v)).toBe(Object.isFrozen(v))
    }
  })
})
