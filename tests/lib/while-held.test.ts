/** A big value is found again while someone uses it, and is not kept by being noted (src/lib/while-held.ts). */
import { describe, expect, it } from 'vitest'
import { WhileHeld } from '../../src/lib/while-held.js'

describe('WhileHeld', () => {
  it('finds the noted value while it is in use, by its key, the newest one noted', () => {
    const held = new WhileHeld<string, Buffer>()
    const a = Buffer.alloc(8, 1)
    const b = Buffer.alloc(8, 2)
    held.note('x', a)
    expect(held.find('x')).toBe(a)
    expect(held.find('y')).toBeUndefined()
    held.note('x', b)
    expect(held.find('x')).toBe(b)
    expect([a.length, b.length]).toEqual([8, 8])
  })

  it('a value nobody uses any more is not found, and its entry goes', () => {
    let used = true
    const held = new WhileHeld<string, Buffer>((value) => ({ deref: () => (used ? value : undefined) }))
    held.note('x', Buffer.alloc(8))
    used = false
    expect(held.find('x')).toBeUndefined()
    used = true
    expect(held.find('x')).toBeUndefined()
  })

  const collect = (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc
  it.skipIf(!collect)('noting a value does not keep it alive', async () => {
    const held = new WhileHeld<number, Buffer>()
    const fill = (): void => { for (let i = 0; i < 50; i++) held.note(i, Buffer.alloc(100_000)) }
    fill()
    let left = 50
    for (let turn = 0; turn < 50 && left > 25; turn++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      collect!(true)
      await new Promise((resolve) => setTimeout(resolve, 0))
      left = Array.from({ length: 50 }, (_, i) => held.find(i)).filter(Boolean).length
    }
    // A stray pointer on the stack may hold a few; most are gone.
    expect(left).toBeLessThanOrEqual(25)
  })
})
