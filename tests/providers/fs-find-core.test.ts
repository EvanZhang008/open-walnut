/**
 * The bounded folder helpers of src/providers/fs-find-core.ts with controlled completion order:
 * firstInOrder answers the first in ORDER (never the first to finish), forEachBounded keeps its
 * bound and stops on an error (each lane once it has seen it), and findWalk keeps the walks it holds pending bounded on a wide
 * deep tree (reads were bounded already; the walks waiting for a read slot were not).
 */
import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { FIND_WINDOW, WALK_CAP, findWalk, firstInOrder, forEachBounded, type FsFindDirent } from '../../src/providers/fs-find-core.js'

/** Probes that settle only when the test says, newest first (the reverse of their start order). */
function reverseProbes<R>(answer: (i: number) => R | null) {
  let waiting: Array<() => void> = []
  const started: number[] = []
  const probe = (i: number) => new Promise<R | null>((resolve) => { started.push(i); waiting.push(() => resolve(answer(i))) })
  const drive = async <T>(run: Promise<T>): Promise<T> => {
    let done = false
    void run.finally(() => { done = true }).catch(() => {})
    while (!done) {
      await new Promise((r) => setImmediate(r))
      const batch = waiting.reverse(); waiting = []
      for (const f of batch) f()
    }
    return run
  }
  return { probe, drive, started }
}

describe('firstInOrder', () => {
  const items = Array.from({ length: 200 }, (_, i) => i)

  it('hits at 37 and 50, in one window, probes settling in reverse: 37 wins, though 50 settles first', async () => {
    const p = reverseProbes((i) => (i === 37 || i === 50 ? `hit-${i}` : null))
    expect(await p.drive(firstInOrder(items, p.probe, { window: 64 }))).toEqual({ index: 37, value: 'hit-37' })
    // Both were in flight together (so a first-to-finish answer would be 50), and the window
    // bounds what started: nothing beyond 37 + the window.
    expect(p.started).toContain(50)
    expect(Math.max(...p.started)).toBeLessThan(37 + 64 + 1)
  })

  it('a window of 1 is the serial loop: the hit at 150 when 37 is not one', async () => {
    const p = reverseProbes((i) => (i === 150 ? 'late' : null))
    expect(await p.drive(firstInOrder(items, p.probe, { window: 1 }))).toEqual({ index: 150, value: 'late' })
    expect(p.started).toEqual(items.slice(0, 151))
  })

  it('stop: the first item not started for it answers stopped, a hit started before it still wins', async () => {
    let looks = 0
    const stop = () => ++looks > 100
    const after = reverseProbes((i) => (i === 120 ? 'too late' : null))
    expect(await after.drive(firstInOrder(items, after.probe, { window: 64, stop }))).toEqual({ stopped: true })
    expect(Math.max(...after.started)).toBeLessThan(100)
    looks = 0
    const before = reverseProbes((i) => (i === 120 || i === 30 ? `hit-${i}` : null))
    expect(await before.drive(firstInOrder(items, before.probe, { window: 64, stop }))).toEqual({ index: 30, value: 'hit-30' })
  })

  it('a probe that throws is a no; nothing at all is null', async () => {
    const p = reverseProbes<string>(() => null)
    const throwing = (i: number) => (i % 2 ? Promise.reject(new Error('EACCES')) : p.probe(i))
    expect(await p.drive(firstInOrder(items, throwing, { window: 8 }))).toBeNull()
  })
})

describe('forEachBounded', () => {
  it('every item once, at most the window at once, in any completion order', async () => {
    const seen: number[] = []
    let inFlight = 0, widest = 0
    const p = reverseProbes<null>(() => null)
    await p.drive(forEachBounded(Array.from({ length: 100 }, (_, i) => i), async (item, index) => {
      expect(item).toBe(index)
      inFlight++; widest = Math.max(widest, inFlight)
      await p.probe(index)
      inFlight--; seen.push(index)
    }, 7))
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, i) => i))
    expect(widest).toBe(7)
  })

  it('the first error rejects it; each other lane starts at most one call after it', async () => {
    const started: number[] = []
    await expect(forEachBounded(Array.from({ length: 100 }, (_, i) => i), async (i) => {
      started.push(i)
      await new Promise((r) => setImmediate(r))
      if (i === 10) throw new Error('ELOOP at 10')
    }, 4)).rejects.toThrow('ELOOP at 10')
    expect(Math.max(...started)).toBeLessThan(10 + 4 + 1)
  })
})

describe('findWalk on a wide deep tree', () => {
  // 16 folders wide down to depth 4; the one hit is deep in the first branch.
  const ent = (name: string, dir: boolean): FsFindDirent => ({ name, isFile: () => !dir, isDirectory: () => dir })
  const readdir = async (d: string) => {
    await new Promise((r) => setImmediate(r))
    const depth = d === '/r' ? 0 : d.split('/').length - 2
    if (depth >= 4) return d.endsWith('/x3') ? [ent('hit.jsonl', false)] : []
    return Array.from({ length: 16 }, (_, i) => ent('x' + i, true))
  }
  const walk = (walkCap?: number) => findWalk(['/r'], {
    name: 'hit.jsonl', maxDepth: 4, readdir, match: (e, n) => e.includes(n), join: path.posix.join, limit: 1,
    ...(walkCap === undefined ? {} : { walkCap }),
  })

  it('holds at most WALK_CAP x (maxDepth + 1) walks pending; uncapped it held tens of thousands', async () => {
    const capped = await walk()
    expect(capped.found).toEqual(['/r/x0/x0/x0/x3/hit.jsonl'])
    expect(capped.peakWalks).toBeLessThanOrEqual(WALK_CAP * 5)
    const uncapped = await walk(Infinity)
    expect(uncapped.found).toEqual(capped.found)
    expect(uncapped.peakWalks).toBeGreaterThan(WALK_CAP * 5 * 10)
    expect(FIND_WINDOW).toBeLessThanOrEqual(WALK_CAP)
  }, 30_000)
})
