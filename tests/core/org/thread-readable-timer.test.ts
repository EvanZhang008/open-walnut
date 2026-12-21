/**
 * The readable version's wait for his next line (src/core/org/thread-readable-write.ts noteNewWords)
 * is kept per node and request, never per thread: a request a Branch out moved keeps its number, so
 * his next line in the sub-thread resets the same wait and one version is made, not two (two model
 * calls, the daily cap counted twice). The store is a stub; only the reads are counted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const readThreads = vi.fn(async () => ({ threads: [] }))
vi.mock('../../../src/core/org/threads-store.js', () => ({ readThreads, setRequestReadable: vi.fn(async () => true) }))

import { _resetReadableForTesting, noteNewWords } from '../../../src/core/org/thread-readable-write.js'
import { setThreadsReadable } from '../../../src/core/org/thread-readable-switch.js'

describe('the readable version waits per node and request', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    readThreads.mockClear()
    setThreadsReadable(true)
    _resetReadableForTesting(1_000)
  })
  afterEach(() => {
    _resetReadableForTesting()
    setThreadsReadable(false)
    vi.useRealTimers()
  })

  const words = (id: string) => ({ messageId: id, at: new Date().toISOString() })

  it('his line in the sub-thread a Branch out moved the request into resets the wait: one version is made', async () => {
    noteNewWords('node-pond', 'th-aaaa00000001', 5, undefined, words('tm-aaaa000001'))
    await vi.advanceTimersByTimeAsync(600)
    noteNewWords('node-pond', 'th-bbbb00000002', 5, undefined, words('tm-aaaa000002'))
    await vi.advanceTimersByTimeAsync(600)
    expect(readThreads, 'the first wait was reset, not left to fire').not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(600)
    expect(readThreads).toHaveBeenCalledTimes(1)
  })

  it('another request, or another node, waits on its own', async () => {
    noteNewWords('node-pond', 'th-aaaa00000001', 5, undefined, words('tm-aaaa000003'))
    noteNewWords('node-pond', 'th-aaaa00000001', 6, undefined, words('tm-aaaa000004'))
    noteNewWords('node-hedge', 'th-aaaa00000001', 5, undefined, words('tm-aaaa000005'))
    await vi.advanceTimersByTimeAsync(1_200)
    expect(readThreads).toHaveBeenCalledTimes(3)
  })
})
