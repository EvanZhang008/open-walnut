/**
 * A polled request that joins a shared host read an earlier request already gave up waiting on answers
 * by POLLED_JOIN_SLOW_READ_MS (src/core/hosts/remote-read-bound.ts joinCeiling), not its whole ceiling:
 * the read is known slow and goes on for the next request either way. A read nobody gave up on, and a
 * request with no ceiling, keep their waits as before.
 *
 * 2026-12-10: after clouddev's server updated at 15:49Z and the Mac restarted at 15:50Z, two open
 * pages' history polls each waited the whole 4.5 s, about 7 each in a row, joining reads that took
 * 13 to 27 s, to serve the copy they already had.
 *
 * No wall clock is held to a number: the joined reads never end, and the joining requests' own ceilings
 * outlast the test, so only the shorter join ceiling can answer them.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-read-slow-join'))

import { HostStillLoadingError, boundSharedHostRead, resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { POLLED_HOST_READ_MS, POLLED_JOIN_SLOW_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'
import { log } from '../../../src/logging/index.js'
import { never } from '../../helpers/wall-clock-cures.js'

const label = async (h: string) => h
const pool = { silent: () => false, roundTrip: () => 0, reason: async () => undefined }
const connected = { wouldWait: () => 'connected' as const, quietMs: 1_000, probe: async () => true, heard: () => 0, idleMs: 600_000, label, ...pool, waitHandover: async () => false }
/** Far past the test's own timeout: a request bounded only by it never answers within the test. */
const FOREVER_MS = 600_000

describe('a polled request joining a read known slow answers by the shorter ceiling', () => {
  it('the second request joins the read the first gave up on and answers by POLLED_JOIN_SLOW_READ_MS; no second read', async () => {
    resetSharedHostReadsForTest()
    let reads = 0
    const read = () => { reads++; return never<string>() }
    const first = await boundSharedHostRead('devbox', 'history:slow', read, { ...connected, answerByMs: 200, preferCopy: true }).catch((e) => e)
    expect(first).toBeInstanceOf(HostStillLoadingError)
    const info = vi.spyOn(log.web, 'info')
    try {
      const second = await boundSharedHostRead('devbox', 'history:slow', read, { ...connected, answerByMs: FOREVER_MS, preferCopy: true }).catch((e) => e)
      expect(second).toBeInstanceOf(HostStillLoadingError)
      const cut = info.mock.calls.find(([m]) => typeof m === 'string' && m.startsWith('host read answered at its request ceiling'))
      expect((cut?.[1] as { answerByMs: number }).answerByMs).toBeLessThanOrEqual(POLLED_JOIN_SLOW_READ_MS)
    } finally {
      info.mockRestore()
    }
    expect(reads).toBe(1)
  })

  it('a read nobody gave up on keeps each request\'s own ceiling, and its result reaches the joiner', async () => {
    resetSharedHostReadsForTest()
    let end: (v: string) => void = () => {}
    const read = () => new Promise<string>((r) => { end = r })
    const a = boundSharedHostRead('devbox', 'history:fresh', read, { ...connected, answerByMs: FOREVER_MS, preferCopy: true })
    const b = boundSharedHostRead('devbox', 'history:fresh', read, { ...connected, answerByMs: FOREVER_MS, preferCopy: true })
    // Neither is cut early: both get the rows when the read lands, however long it took.
    setTimeout(() => end('rows'), POLLED_JOIN_SLOW_READ_MS + 300)
    expect(await a).toBe('rows')
    expect(await b).toBe('rows')
  })

  it('a request with no ceiling (an older bundle) joining a read known slow keeps waiting for it', async () => {
    resetSharedHostReadsForTest()
    let end: (v: string) => void = () => {}
    const read = () => new Promise<string>((r) => { end = r })
    const first = await boundSharedHostRead('devbox', 'history:old', read, { ...connected, answerByMs: 200, preferCopy: true }).catch((e) => e)
    expect(first).toBeInstanceOf(HostStillLoadingError)
    const older = boundSharedHostRead('devbox', 'history:old', read, { ...connected, preferCopy: true })
    setTimeout(() => end('rows'), POLLED_JOIN_SLOW_READ_MS + 300)
    expect(await older).toBe('rows')
  })

  it('the join ceiling is well under the polled one', () => {
    expect(POLLED_JOIN_SLOW_READ_MS * 2).toBeLessThan(POLLED_HOST_READ_MS)
  })
})
