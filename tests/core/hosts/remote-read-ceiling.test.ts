/**
 * A request's own ceiling on a host read (remote-read-bound.ts `answerByMs`): a read the page polls or
 * waits on answers "still loading" by then, whatever the read is doing (computing, streaming, a probe in
 * flight, a daemon swap, a dial), and the read goes on; a shared read keeps its result for the next
 * request. 2026-12-01: the history route's reads held requests 5 to 20 s on a loaded host just after
 * its link came back.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-read-ceiling'))

import {
  HostReconnectingError, HostStillLoadingError, boundHostRead, boundSharedHostRead, resetSharedHostReadsForTest,
} from '../../../src/core/hosts/remote-read-bound.js'
import { COPY_HELD_READ_MS, POLLED_HOST_READ_MS, copyHeldWait, requestReadWait } from '../../../src/core/hosts/polled-read-wait.js'
import { currentReadAsk } from '../../../src/core/hosts/read-progress.js'
import { never } from '../../helpers/wall-clock-cures.js'

const label = async (h: string) => h
const later = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms))
const noSwap = async () => false
/** The pool's own hooks, so no test waits on the pool module's first import. */
const pool = { silent: () => false, roundTrip: () => 0, reason: async () => undefined }

describe('a host read answers by its request ceiling', () => {
  it('a host that answers pings but is still computing: still loading at the ceiling, not at the idle bound', async () => {
    // The read never answers and the idle bound outlasts any test: only the ceiling can end it.
    const t0 = Date.now()
    const err = await boundHostRead('devbox', () => never(), {
      wouldWait: () => 'connected', quietMs: 1_000, probe: async () => true, heard: () => 0, idleMs: 600_000, label,
      ...pool, waitHandover: noSwap, answerByMs: 300,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(HostStillLoadingError)
    expect(err).toBeInstanceOf(HostReconnectingError)
    expect(err.from).toBe('devbox')
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290)
  })

  it('a read still streaming: still loading at the ceiling, long before the stream cap', async () => {
    let bytes = 0
    const feed = setInterval(() => { bytes += 10_000 }, 20)
    try {
      // The read never answers and the stream cap outlasts any test: only the ceiling can end it.
      const err = await boundHostRead('devbox', () => never(), {
        wouldWait: () => 'connected', quietMs: 100, probe: async () => true, heard: () => bytes, streamCapMs: 600_000, label,
        ...pool, waitHandover: noSwap, answerByMs: 350,
      }).catch((e) => e)
      expect(err).toBeInstanceOf(HostStillLoadingError)
    } finally { clearInterval(feed) }
  })

  it('a probe still out when the ceiling passes does not hold the request', async () => {
    // The read and the probe never answer: only the ceiling can end it.
    const err = await boundHostRead('devbox', () => never(), {
      wouldWait: () => 'connected', quietMs: 50, probe: () => never(), heard: () => 0, label,
      ...pool, waitHandover: noSwap, answerByMs: 250,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(HostStillLoadingError)
  })

  it('a read that answers before the ceiling is an ordinary read', async () => {
    expect(await boundHostRead('devbox', () => later(60, 'rows'), {
      wouldWait: () => 'connected', quietMs: 1_000, label, ...pool, waitHandover: noSwap, answerByMs: 500,
    })).toBe('rows')
  })

  it('a read that failed over a link that never dropped runs once; one whose link dropped under it runs again', async () => {
    // 2026-12-05: a read failed because the host's server did not answer reads yet, over a link that
    // stayed up; it waited again, ran again and logged "waited out a daemon swap" with no swap at all.
    const failing = () => { runs++; return Promise.reject(new HostReconnectingError('devbox', 'devbox')) }
    let runs = 0
    let epoch = 7
    const base = { wouldWait: () => 'connected' as const, quietMs: 1_000, label, ...pool, waitHandover: async () => true, linkEpoch: () => epoch }
    expect(await boundHostRead('devbox', failing, base).catch((e) => e)).toBeInstanceOf(HostReconnectingError)
    expect(runs).toBe(1)
    runs = 0
    const dropped = () => { runs++; if (runs === 1) { epoch++; return Promise.reject(new HostReconnectingError('devbox', 'devbox')) } return Promise.resolve('rows') }
    expect(await boundHostRead('devbox', dropped, base)).toBe('rows')
    expect(runs).toBe(2)
  })

  it('a daemon swap is waited out only within the ceiling', async () => {
    const asked: number[] = []
    const waitHandover = async (_h: string, ms: number) => { asked.push(ms); await later(ms, null); return false }
    // The read never answers and the idle bound outlasts any test: only the ceiling can end it.
    const err = await boundHostRead('devbox', () => never(), {
      wouldWait: () => 'connected', quietMs: 1_000, probe: async () => true, heard: () => 0, idleMs: 600_000, label, ...pool, waitHandover, answerByMs: 300,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(HostReconnectingError)
    expect(asked[0]).toBeLessThanOrEqual(300)
  })

  it('a page read that takes a copy never waits on a daemon swap, before the read or after it fails', async () => {
    // 2026-12-05: during a clouddev daemon swap (the link down 13 to 18 s) a page read spent its whole
    // 4.5 s ceiling waiting on the handover, then answered from the copy it could have given at once.
    const asked: number[] = []
    const waitHandover = async (_h: string, ms: number) => { asked.push(ms); await later(ms, null); return false }
    let epoch = 3
    const swapped = () => { epoch++; return Promise.reject(new HostReconnectingError('devbox', 'devbox')) }
    const err = await boundHostRead('devbox', swapped, {
      wouldWait: () => 'connected', quietMs: 1_000, label, ...pool, waitHandover, linkEpoch: () => epoch,
      answerByMs: POLLED_HOST_READ_MS, preferCopy: true,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(HostReconnectingError)
    // No wait was asked for at all, before the read or before a rerun: the copy answers at once.
    expect(asked).toEqual([])
    // The same read for a caller that takes no copy still waits the swap out within its ceiling.
    await boundHostRead('devbox', () => Promise.resolve('rows'), {
      wouldWait: () => 'connected', quietMs: 1_000, label, ...pool, waitHandover, linkEpoch: () => epoch, answerByMs: 200,
    })
    expect(asked).toEqual([200])
  })

  it('a host still connecting: the dial is waited on only within the ceiling', async () => {
    // The dial never ends and its cap outlasts any test: only the ceiling can end the wait.
    const err = await boundHostRead('devbox', () => never(), {
      wouldWait: () => 'cold', capMs: 600_000, label, ...pool, waitHandover: noSwap, answerByMs: 200,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(HostReconnectingError)
  })

  it('a shared read cut by the ceiling goes on and hands its result to the next request, with no second read', async () => {
    resetSharedHostReadsForTest()
    let reads = 0
    const read = async () => { reads++; await later(500, null); return `rows #${reads}` }
    const deps = { wouldWait: () => 'connected' as const, quietMs: 1_000, probe: async () => true, heard: () => 0, label, ...pool, waitHandover: noSwap, answerByMs: 150 }
    const cut = await boundSharedHostRead('devbox', 'history:a', read, deps).catch((e) => e)
    expect(cut).toBeInstanceOf(HostStillLoadingError)
    // Asked again while it runs: the request joins it, and is cut again at its own ceiling.
    const joined = await boundSharedHostRead('devbox', 'history:a', read, deps).catch((e) => e)
    expect(joined).toBeInstanceOf(HostStillLoadingError)
    await later(400, null)
    // The kept result, not a new read: the first read's rows, and no second read began.
    expect(await boundSharedHostRead('devbox', 'history:a', read, deps)).toBe('rows #1')
    expect(reads).toBe(1)
  })

  it('a shared read that settles while its cut request is still being answered keeps its result', async () => {
    resetSharedHostReadsForTest()
    let reads = 0
    const read = async () => { reads++; await later(200, null); return `rows #${reads}` }
    // The label takes longer than the read has left: the read settles before the cut is thrown.
    const slowLabel = async (h: string) => { await later(150, null); return h }
    const deps = { wouldWait: () => 'connected' as const, quietMs: 1_000, probe: async () => true, heard: () => 0, label: slowLabel, ...pool, waitHandover: noSwap, answerByMs: 120 }
    const cut = await boundSharedHostRead('devbox', 'history:race', read, deps).catch((e) => e)
    expect(cut).toBeInstanceOf(HostStillLoadingError)
    // The kept result, not a new read: the first read's rows, and no second read began.
    expect(await boundSharedHostRead('devbox', 'history:race', read, deps)).toBe('rows #1')
    expect(reads).toBe(1)
  })

  it('requestReadWait is what is left of the polled wait since the request arrived', () => {
    // The clock held still, so what is left is exact: no time passes between the reads and the asks.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const now = Date.now()
      expect(requestReadWait(now).answerByMs).toBe(POLLED_HOST_READ_MS)
      expect(requestReadWait(now - 1_000).answerByMs).toBe(POLLED_HOST_READ_MS - 1_000)
      expect(requestReadWait(now - 60_000).answerByMs).toBe(0)
      vi.setSystemTime(now + 400) // and it counts down with the clock
      expect(requestReadWait(now).answerByMs).toBe(POLLED_HOST_READ_MS - 400)
    } finally {
      vi.useRealTimers()
    }
  })

  it('copyHeldWait is what is left of COPY_HELD_READ_MS since the request arrived, well under the whole ceiling', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const now = Date.now()
      expect(COPY_HELD_READ_MS).toBeLessThan(POLLED_HOST_READ_MS)
      expect(copyHeldWait(now).copyHeldMs).toBe(COPY_HELD_READ_MS)
      vi.setSystemTime(now + 300)
      expect(copyHeldWait(now).copyHeldMs).toBe(COPY_HELD_READ_MS - 300)
      vi.setSystemTime(now + 5_000)
      expect(copyHeldWait(now).copyHeldMs).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a caller holding a copy: still loading at copyHeldMs on a connected link, while the read keeps the whole ceiling', async () => {
    // The read's own waits (its copy on disk, a host back soon) read the ReadAsk: they keep answerByMs.
    let askedBy = 0
    const t0 = Date.now()
    const err = await boundHostRead('devbox', () => { askedBy = currentReadAsk()?.answerByAt ?? 0; return never() }, {
      wouldWait: () => 'connected', quietMs: 1_000, probe: async () => true, heard: () => 0, idleMs: 600_000, label,
      // A ceiling that outlasts the test: a read that waited it instead of copyHeldMs fails on the test's timeout.
      ...pool, waitHandover: noSwap, answerByMs: 600_000, preferCopy: true, copyHeldMs: 150,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(HostStillLoadingError)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140)
    expect(askedBy - t0).toBeGreaterThanOrEqual(599_000)
  })

  it('a caller holding a copy on a link still being dialled keeps the whole ceiling (its degraded answer is no copy-and-loading)', async () => {
    const t0 = Date.now()
    const err = await boundHostRead('devbox', () => never(), {
      wouldWait: () => 'cold', capMs: 400, label, ...pool, waitHandover: noSwap, answerByMs: 5_000, preferCopy: true, copyHeldMs: 50,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(HostReconnectingError)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(390)
  })

  it('a shared read cut at copyHeldMs hands its result to the next request, with no second read', async () => {
    resetSharedHostReadsForTest()
    let reads = 0
    let land = () => {}
    const read = () => { reads++; return new Promise<string>((r) => { land = () => r(`rows #${reads}`) }) }
    const deps = { wouldWait: () => 'connected' as const, quietMs: 1_000, probe: async () => true, heard: () => 0, label, ...pool, waitHandover: noSwap, answerByMs: 5_000, preferCopy: true, copyHeldMs: 100 }
    expect(await boundSharedHostRead('devbox', 'history:copy', read, deps).catch((e) => e)).toBeInstanceOf(HostStillLoadingError)
    land()
    await later(10, null)
    expect(await boundSharedHostRead('devbox', 'history:copy', read, deps)).toBe('rows #1')
    expect(reads).toBe(1)
  })
})
