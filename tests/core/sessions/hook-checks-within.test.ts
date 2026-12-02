import { describe, it, expect, vi } from 'vitest'
import { checksWithin } from '../../../src/core/sessions/hook-checks-within'

describe('checksWithin', () => {
  it('answers every check that settles in time with its own value', async () => {
    const out = await checksWithin('t', { a: async () => 1, b: async () => 'x' }, 1_000)
    expect(out.values).toEqual({ a: 1, b: 'x' })
    expect(out.late).toEqual([])
  })

  it('a check that never settles counts as having found nothing by the deadline, and the others keep their answers', async () => {
    vi.useFakeTimers()
    try {
      const pending = checksWithin('t', { stuck: () => new Promise<string>(() => {}), quick: async () => 'ok' }, 4_000)
      await vi.advanceTimersByTimeAsync(4_000)
      const out = await pending
      expect(out.values).toEqual({ stuck: null, quick: 'ok' })
      expect(out.late).toEqual(['stuck'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a check that throws still fails the call (a broken check is not hidden as "nothing found")', async () => {
    await expect(checksWithin('t', { bad: async () => { throw new Error('boom') } }, 1_000)).rejects.toThrow('boom')
  })
})
