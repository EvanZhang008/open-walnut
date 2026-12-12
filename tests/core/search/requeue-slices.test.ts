/**
 * After a rebuild the tasks he wrote in are requeued a slice at a time (src/core/search/wiring.ts
 * requeueInSlices): a change he makes meanwhile waits behind one slice, never the whole list (review
 * of 2026-12-12: about 155 cold spelling lookups in one batch held every later change for minutes).
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-requeue-slices'))

import { requeueInSlices } from '../../../src/core/search/wiring.js'

describe('the requeue after a rebuild', () => {
  it('requeues a slice, waits for the queue\'s batch to end, then the next', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => `mtq1slic-${i}`)
    const requeued: string[] = []
    const ends: Array<() => void> = []
    const done = requeueInSlices(ids, (id) => requeued.push(id), () => new Promise<void>((resolve) => ends.push(resolve)), 10)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(requeued).toEqual(ids.slice(0, 10))
    ends.shift()!()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(requeued).toEqual(ids.slice(0, 20))
    ends.shift()!()
    await done
    expect(requeued).toEqual(ids)
    // The last slice waits for nothing.
    expect(ends).toEqual([])
  })
})
