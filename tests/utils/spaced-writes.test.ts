/**
 * Writes of a file kept apart in time (src/utils/spaced-writes.ts): the first ask writes at once,
 * the asks of the next `gapMs` are one write when the gap is up, and a flush (the server's stop)
 * writes what waits.
 *
 * 2026-12-10: files written whole for each small change (the task list 15 to 29 times in ten
 * minutes, a session's view for each of its turns) were most of what the live server still wrote.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSpacedWrites } from '../../src/utils/spaced-writes.js'

const GAP = 60_000

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function writer(opts: { settleMs?: number; fail?: () => boolean } = {}) {
  const wrote: string[] = []
  const errors: string[] = []
  const spaced = createSpacedWrites<string>({
    gapMs: GAP,
    ...(opts.settleMs !== undefined ? { settleMs: opts.settleMs } : {}),
    write: async (key) => { if (opts.fail?.()) throw new Error('disk full'); wrote.push(key) },
    onError: (key, err) => { errors.push(`${key}: ${(err as Error).message}`) },
  })
  return { spaced, wrote, errors }
}

describe('spaced writes', () => {
  it('the first ask is written at once, a burst after it is one write when the gap is up', async () => {
    const { spaced, wrote } = writer()
    // Nothing holds the first one back.
    expect(spaced.ask('a')).toBe(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrote).toEqual(['a'])
    // The next one waits out the gap, and an ask behind it joins it.
    expect(spaced.ask('a')).toBe(GAP)
    expect(spaced.ask('a')).toBeNull()
    for (let i = 0; i < 50; i++) { spaced.ask('a'); await vi.advanceTimersByTimeAsync(1_000) }
    // 50 s of asks: still inside the gap of the first write.
    expect(wrote).toEqual(['a'])
    expect(spaced.waiting('a')).toBe(true)
    await vi.advanceTimersByTimeAsync(GAP)
    expect(wrote).toEqual(['a', 'a'])
    expect(spaced.waiting('a')).toBe(false)
  })

  it('a steady stream of asks is at most one write per gap, and one more once it ends', async () => {
    const { spaced, wrote } = writer()
    // An ask every 5 s for 10 gaps.
    for (let t = 0; t < 10 * GAP; t += 5_000) { spaced.ask('a'); await vi.advanceTimersByTimeAsync(5_000) }
    expect(wrote.length).toBeLessThanOrEqual(11)
    expect(wrote.length).toBeGreaterThanOrEqual(10)
    const before = wrote.length
    await vi.advanceTimersByTimeAsync(GAP)
    expect(wrote.length - before).toBeLessThanOrEqual(1)
    expect(spaced.waiting('a')).toBe(false)
  })

  it('keys do not hold each other back', async () => {
    const { spaced, wrote } = writer()
    spaced.ask('a')
    await vi.advanceTimersByTimeAsync(10_000)
    spaced.ask('b')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrote).toEqual(['a', 'b'])
  })

  it('a first write waits its settle time, so a burst before it is one write', async () => {
    const { spaced, wrote } = writer({ settleMs: 2_000 })
    spaced.ask('a'); spaced.ask('a')
    await vi.advanceTimersByTimeAsync(1_999)
    expect(wrote).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(wrote).toEqual(['a'])
  })

  it('a flush writes what waits now, of one key or of all, and nothing when nothing waits', async () => {
    const { spaced, wrote } = writer()
    for (const key of ['a', 'b', 'c']) spaced.ask(key)
    await vi.advanceTimersByTimeAsync(0)
    for (const key of ['a', 'b']) spaced.ask(key)
    await spaced.flush('a')
    expect(wrote).toEqual(['a', 'b', 'c', 'a'])
    await spaced.flush()
    expect(wrote).toEqual(['a', 'b', 'c', 'a', 'b'])
    await spaced.flush()
    expect(wrote).toHaveLength(5)
    // No timer is left to write them a second time.
    await vi.advanceTimersByTimeAsync(10 * GAP)
    expect(wrote).toHaveLength(5)
  })

  it('a flush waits for a write under way', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const done: string[] = []
    const spaced = createSpacedWrites<string>({ gapMs: GAP, write: async (key) => { await held; done.push(key) } })
    spaced.ask('a')
    await vi.advanceTimersByTimeAsync(0)
    const flushed = spaced.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toEqual([])
    release()
    await flushed
    expect(done).toEqual(['a'])
  })

  it('the writes of one key run one after another', async () => {
    const order: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let n = 0
    const spaced = createSpacedWrites<string>({
      gapMs: GAP,
      write: async () => { const mine = ++n; order.push(`start ${mine}`); if (mine === 1) await held; order.push(`end ${mine}`) },
    })
    spaced.ask('a')
    await vi.advanceTimersByTimeAsync(0)
    spaced.ask('a')
    const flushed = spaced.flush('a')
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(['start 1'])
    release()
    await flushed
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2'])
  })

  it('a dropped key is not written, and its next ask is a first one', async () => {
    const { spaced, wrote } = writer()
    spaced.ask('a')
    await vi.advanceTimersByTimeAsync(0)
    spaced.ask('a')
    spaced.drop('a')
    await vi.advanceTimersByTimeAsync(2 * GAP)
    expect(wrote).toEqual(['a'])
    spaced.ask('a')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrote).toEqual(['a', 'a'])
  })

  it('a write that throws is reported and the next ask writes', async () => {
    let failing = true
    const { spaced, wrote, errors } = writer({ fail: () => failing })
    spaced.ask('a')
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toEqual(['a: disk full'])
    failing = false
    spaced.ask('a')
    await spaced.flush()
    expect(wrote).toEqual(['a'])
  })

  it('a flush writes again a key whose last write failed, with no ask in between: a stop leaves the newest on disk', async () => {
    let failing = true
    const { spaced, wrote, errors } = writer({ fail: () => failing })
    spaced.ask('a')
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toHaveLength(1)
    expect(spaced.waiting('a')).toBe(false)
    expect(spaced.busy('a')).toBe(true)
    failing = false
    await spaced.flush()
    expect(wrote).toEqual(['a'])
    expect(spaced.busy('a')).toBe(false)
    // Written once: a second flush has nothing to do.
    await spaced.flush()
    expect(wrote).toEqual(['a'])
  })

  it('a key is busy while its write waits or is under way, and no longer once it ended', async () => {
    let release!: () => void
    const wrote: string[] = []
    const spaced = createSpacedWrites<string>({ gapMs: GAP, write: () => new Promise<void>((resolve) => { release = () => { wrote.push('a'); resolve() } }) })
    expect(spaced.busy('a')).toBe(false)
    spaced.ask('a')
    expect(spaced.busy('a')).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    // The timer fired: nothing waits, the write is under way.
    expect(spaced.waiting('a')).toBe(false)
    expect(spaced.busy('a')).toBe(true)
    release()
    await spaced.flush()
    expect(wrote).toEqual(['a'])
    expect(spaced.busy('a')).toBe(false)
  })
})
