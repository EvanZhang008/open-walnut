/**
 * The cache the parsed-transcript holders share (src/core/budget-lru.ts): a character budget, an
 * entry cap and an idle age, with the entry read last always kept.
 */
import { describe, expect, it } from 'vitest'
import { BudgetLru, describeLruStats } from '../../src/core/budget-lru.js'

const MIN = 60_000

function lruWithClock<V>(opts: { maxEntries?: number } = {}) {
  const clock = { at: 1_000_000 }
  const dropped: string[] = []
  const lru = new BudgetLru<V>({ ...opts, now: () => clock.at, onDrop: (k, _v, why) => dropped.push(`${k}:${why}`) })
  return { lru, clock, dropped }
}

describe('fit', () => {
  it('drops the least recently read first, until the budget holds', () => {
    const { lru, dropped } = lruWithClock<string>()
    lru.set('a', 'A', 40)
    lru.set('b', 'B', 40)
    lru.set('c', 'C', 40)
    lru.get('a') // a is now the most recently read
    expect(lru.fit(100)).toBe(1)
    expect(lru.keys()).toEqual(['c', 'a'])
    expect(lru.chars).toBe(80)
    expect(dropped).toEqual(['b:budget'])
  })

  it('keeps the entry read last even when it alone is over the budget', () => {
    const { lru } = lruWithClock<string>()
    lru.set('small', 's', 10)
    lru.set('whale', 'w', 500)
    lru.fit(100)
    expect(lru.keys()).toEqual(['whale'])
    expect(lru.chars).toBe(500)
  })

  it('counts what another holder sharing the budget keeps, and names the shed as its own drop', () => {
    const { lru, dropped } = lruWithClock<string>()
    lru.set('a', 'A', 30)
    lru.set('b', 'B', 30)
    lru.fit(100, 50, 'shed')
    expect(lru.keys()).toEqual(['b'])
    expect(dropped).toEqual(['a:shed'])
  })

  it('holds the entry cap', () => {
    const { lru } = lruWithClock<string>({ maxEntries: 2 })
    for (const k of ['a', 'b', 'c']) lru.set(k, k, 1)
    lru.fit(1000)
    expect(lru.keys()).toEqual(['b', 'c'])
  })

  it('spares the key it is told to, not the newest', () => {
    const { lru } = lruWithClock<string>()
    lru.set('mine', 'm', 60)
    lru.set('other', 'o', 60)
    lru.fit(70, 0, 'budget', 'mine')
    expect(lru.keys()).toEqual(['mine'])
  })
})

describe('idle age', () => {
  it('drops what nobody read for longer than its idle age, never the newest', () => {
    const { lru, clock, dropped } = lruWithClock<{ idle: number }>()
    lru.set('quick', { idle: 5 * MIN }, 1)
    lru.set('slow', { idle: 60 * MIN }, 1)
    lru.set('newest', { idle: 5 * MIN }, 1)
    clock.at += 10 * MIN
    expect(lru.dropIdle((v) => v.idle)).toBe(1)
    expect(lru.keys()).toEqual(['slow', 'newest'])
    clock.at += 120 * MIN
    expect(lru.dropIdle((v) => v.idle)).toBe(1)
    expect(lru.keys()).toEqual(['newest'])
    expect(dropped).toEqual(['quick:idle', 'slow:idle'])
  })

  it('a read renews the age, a peek does not', () => {
    const { lru, clock } = lruWithClock<string>()
    lru.set('read', 'r', 1)
    lru.set('peeked', 'p', 1)
    lru.set('untouched', 'u', 1)
    clock.at += 8 * MIN
    lru.get('read')
    lru.peek('peeked')
    lru.set('last', 'l', 1)
    clock.at += 8 * MIN
    lru.dropIdle(() => 10 * MIN)
    expect(lru.keys()).toEqual(['read', 'last'])
  })

  it('an entry set again starts its age over', () => {
    const { lru, clock } = lruWithClock<string>()
    lru.set('a', '1', 5)
    lru.set('b', 'x', 1)
    clock.at += 8 * MIN
    lru.set('a', '2', 7)
    lru.set('c', 'y', 1)
    clock.at += 8 * MIN
    lru.dropIdle(() => 10 * MIN)
    expect(lru.keys()).toEqual(['a', 'c'])
    expect(lru.chars).toBe(8)
  })
})

describe('accounting and counters', () => {
  it('a replace or a delete is no drop, and the total follows', () => {
    const { lru, dropped } = lruWithClock<string>()
    lru.set('a', 'A', 10)
    lru.set('a', 'A2', 25)
    expect(lru.chars).toBe(25)
    expect(lru.delete('a')).toBe(true)
    expect(lru.chars).toBe(0)
    expect(dropped).toEqual([])
    expect(lru.stats.drops).toEqual({ budget: 0, shed: 0, idle: 0 })
  })

  it('counts a hit by how long the entry sat unread, and a drop by why', () => {
    const { lru, clock } = lruWithClock<string>()
    lru.set('a', 'A', 1)
    lru.get('a')
    clock.at += 5 * MIN
    lru.get('a')
    clock.at += 20 * MIN
    lru.get('a')
    clock.at += 90 * MIN
    lru.get('a')
    expect(lru.get('missing')).toBeUndefined()
    expect(lru.stats.hitsByAge).toEqual([1, 1, 1, 1])
    lru.set('b', 'B', 1)
    lru.fit(0)
    expect(describeLruStats(lru.stats)).toBe('hits<1m=1 <10m=1 <30m=1 older=1 drops=budget:1,shed:0,idle:0')
  })

  it('tallies what is held by a label', () => {
    const { lru } = lruWithClock<string>()
    lru.set('1', 'x', 10)
    lru.set('2', 'x', 20)
    lru.set('3', 'y', 5)
    expect([...lru.tally((v) => v)]).toEqual([['x', { entries: 2, chars: 30 }], ['y', { entries: 1, chars: 5 }]])
  })
})

describe('fit drops the entries `first` names before any other', () => {
  // 2026-12-10 on the Mac: one-off range answers of a thread read pushed out the tails a poll reads
  // every few seconds (293 drops in 11 minutes, each tail pulled whole from its host again).
  it('a one-off goes before an older polled entry; the rest still go least recently read first', () => {
    let t = 0
    const lru = new BudgetLru<{ oneOff: boolean }>({ now: () => t })
    lru.set('tail-a', { oneOff: false }, 10); t += 1
    lru.set('range-1', { oneOff: true }, 10); t += 1
    lru.set('tail-b', { oneOff: false }, 10); t += 1
    lru.set('range-2', { oneOff: true }, 10); t += 1
    lru.set('tail-c', { oneOff: false }, 10)
    expect(lru.fit(30, 0, 'budget', undefined, (v) => v.oneOff)).toBe(2)
    expect(lru.keys()).toEqual(['tail-a', 'tail-b', 'tail-c'])
    // Past the one-offs, the least recently read goes next, as before.
    expect(lru.fit(20, 0, 'budget', undefined, (v) => v.oneOff)).toBe(1)
    expect(lru.keys()).toEqual(['tail-b', 'tail-c'])
  })

  it('an entry that stays is dropped for no room, one-off or not, and goes under memory pressure', () => {
    const lru = new BudgetLru<{ oneOff: boolean }>({ stays: (key) => key.startsWith('held') })
    lru.set('held-range', { oneOff: true }, 10)
    lru.set('held-tail', { oneOff: false }, 10)
    lru.set('tail-a', { oneOff: false }, 10)
    lru.set('tail-b', { oneOff: false }, 10)
    expect(lru.fit(10, 0, 'budget', undefined, (v) => v.oneOff)).toBe(1)
    expect(lru.keys()).toEqual(['held-range', 'held-tail', 'tail-b'])
    expect(lru.fit(10, 0, 'shed', undefined, (v) => v.oneOff)).toBe(2)
    expect(lru.keys()).toEqual(['tail-b'])
  })

  it('the spare stays even when it is a one-off', () => {
    const lru = new BudgetLru<{ oneOff: boolean }>()
    lru.set('tail-a', { oneOff: false }, 10)
    lru.set('range-1', { oneOff: true }, 10)
    expect(lru.fit(10, 0, 'budget', 'range-1', (v) => v.oneOff)).toBe(1)
    expect(lru.keys()).toEqual(['range-1'])
  })

  it('the host history reads evict their one-off answers first', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/sessions/host-history-kept.ts'), 'utf8')
    const body = src.slice(src.indexOf('function evict('), src.indexOf('function evict(') + 300)
    expect(body).toMatch(/kept\.fit\([^)]*isOneOff\)/)
  })
})
