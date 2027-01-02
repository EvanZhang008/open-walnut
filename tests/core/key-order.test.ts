/**
 * Rows of one kind kept by a cache share their hidden shapes (src/lib/key-order.ts): the health
 * monitor's minute rows, whose keys come in a different order in each. Without one order the engine
 * keeps a chain of shapes per row.
 */
import { heapStats } from 'bun:jsc'
import { describe, expect, it } from 'vitest'
import { KeyOrder } from '../../src/lib/key-order.js'
import { HealthMonitor } from '../../src/core/health-monitor/engine.js'
import type { MinuteRow } from '../../src/core/health-monitor/types.js'

/** A fixed sequence of numbers in [0, 1). */
function numbers(seed: number): () => number {
  let s = seed
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function shuffled<T>(list: readonly T[], next: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!] }
  return out
}
/** How many shapes the engine holds, after a moment in which it lets go of what nothing uses. */
async function shapes(): Promise<number> {
  await new Promise((r) => setTimeout(r, 20))
  Bun.gc(true); Bun.gc(true)
  return heapStats().objectTypeCounts.Structure ?? 0
}
const held: { it?: unknown } = {}
const KEYS = Array.from({ length: 30 }, (_, i) => `field${i}`)
const ROWS = 400

describe('KeyOrder', () => {
  it('puts the key most records have first, keeps every value, and returns a record already in order as it is', () => {
    const order = new KeyOrder()
    for (const r of [{ b: 1, a: 1 }, { a: 2, c: 2 }, { c: 3, a: 3 }]) order.count(r)
    order.settle()
    const was = { b: 1, c: undefined, a: null, late: { z: 1, y: 2 } }
    const placed = order.place(was)
    expect(Object.keys(placed)).toEqual(['a', 'c', 'b', 'late'])
    expect(placed).toEqual(was)
    expect(placed.late).toBe(was.late)
    expect(Object.keys(was)).toEqual(['b', 'c', 'a', 'late'])
    expect(order.place(placed)).toBe(placed)
  })
})

describe('the shapes of rows written in many orders', () => {
  it('are a chain a row as parsed, and a few for all of them once placed, also when rows are read again', async () => {
    const next = numbers(11)
    const texts = Array.from({ length: ROWS }, (_, i) => JSON.stringify(Object.fromEntries(shuffled(KEYS, next).map((k) => [k, i]))))
    const read = (): object[] => texts.map((t) => JSON.parse(t) as object)
    const empty = await shapes()
    held.it = read()
    expect((await shapes()) - empty).toBeGreaterThan(ROWS * 10)
    const order = new KeyOrder()
    for (const r of held.it as object[]) order.count(r)
    order.settle()
    held.it = (held.it as object[]).map((r) => order.place(r))
    expect((await shapes()) - empty).toBeLessThan(ROWS)
    expect(held.it).toEqual(read())
    held.it = read().map((r) => order.place(r))
    expect((await shapes()) - empty).toBeLessThan(ROWS)
    held.it = null
  })

  it('the health monitor keeps one order: the minutes it loads and the ones it adds', async () => {
    const next = numbers(12)
    const row = (t: number): MinuteRow => ({ t, v: Object.fromEntries(shuffled(KEYS, next).map((k, i) => [k, t + i])) })
    const now = 1_800_000_000_000
    const minutes = Array.from({ length: ROWS }, (_, i) => row(now - (ROWS - i) * 60_000))
    const copy = structuredClone(minutes)
    const engine = new HealthMonitor({
      now: () => now,
      collector: { start: () => {}, stop: () => {} },
      store: {
        loadRecentMinutes: async () => minutes,
        loadState: async () => ({ version: 1, alarms: {}, overrides: {}, events: [], fixes: [] }),
        loadLogHours: async () => ({ version: 1, hours: {}, meta: {} }),
        saveState: async () => {}, saveLogHours: async () => {},
      },
    } as unknown as ConstructorParameters<typeof HealthMonitor>[0])
    await engine.start({ clock: false })
    const orders = (): Set<string> => new Set(engine.minuteRows.map((r) => Object.keys(r.v).join()))
    expect(engine.minuteRows).toEqual(copy)
    expect(orders().size).toBe(1)
    const added = row(now)
    ;(engine as unknown as { addRow(r: MinuteRow): void }).addRow(added)
    expect(engine.minuteRows.at(-1)).toEqual(added)
    expect(orders().size).toBe(1)
  })
})
