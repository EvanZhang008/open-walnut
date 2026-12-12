/**
 * GET /api/sessions/:id/history of a session on a busy remote host, when this server already holds a
 * copy of the answer in memory (the last whole answer its host gave): the page gets that copy,
 * marked `stale` + `loading`, within COPY_HELD_READ_MS, and the fresh rows on its next ask, from the
 * same read. With no copy the request keeps its whole ceiling (an answer of nothing is worth waiting for).
 *
 * 2026-12-10/11: clouddev's own read took 4 to 100 ms, but its small answers waited behind multi-MB ones
 * on the one relayed link (one-way p90 2.9 s, p95 7.6 s), and 1 in 7 full reads held its request to the
 * 4.5 s ceiling before serving the copy this server had all along.
 *
 * The host here answers pings and is connected; only the read is slow (a busy link, a loop that lags,
 * a huge transcript): it ends when the test lets it.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

/** The whole ceiling, shortened (the real one is 4.5 s); a request with a copy keeps the real COPY_HELD_READ_MS. */
const CEILING_MS = 3_000
/** A ceiling that outlasts the test: a request that should answer its copy and waits its ceiling instead fails on the test's timeout. */
const OUTLASTS_TEST_MS = 10 * 60_000
let ceilingMs = CEILING_MS
vi.mock('../../../src/core/hosts/polled-read-wait.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/hosts/polled-read-wait.js')>()),
  requestReadWait: (at: number) => ({ answerByMs: Math.max(0, at + ceilingMs - Date.now()) }),
}))

vi.mock('../../../src/providers/daemon-connection.js', () => ({
  daemonConnectWouldWait: () => 'connected',
  probeDaemonLiveness: async () => true,
  daemonHeardBytes: () => -1,
  daemonLinkSilent: () => false,
  daemonRoundTripMs: () => 0,
  waitDaemonHandover: async () => false,
}))

let readMs = 0
let readsHeld: Promise<void> | null = null
let letReadsEnd = () => {}
function holdReads(): void { readsHeld = new Promise<void>((r) => { letReadsEnd = r }) }
let reads = 0
const memoryCopy = new Map<string, unknown[]>()
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>()
  return {
    ...actual,
    readSessionHistory: async () => {
      reads++
      const n = reads
      if (readsHeld) await readsHeld
      else await new Promise((r) => setTimeout(r, readMs))
      return [{ role: 'user', text: 'ask' }, { role: 'assistant', text: `fresh #${n}` }]
    },
    getCachedSessionHistory: (sessionId: string) => memoryCopy.get(sessionId),
  }
})

import express from 'express'
import request from 'supertest'
import { sessionsRouter } from '../../../src/web/routes/sessions.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { keptHostReadCount, resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { COPY_HELD_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'
import { flushHistoryCacheWrites, readHistoryCache, writeHistoryCache } from '../../../src/core/history-disk-cache.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { eventually } from '../../helpers/wall-clock-cures.js'

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/sessions', sessionsRouter)
  app.use(errorHandler)
  return app
}

async function timed(path: string): Promise<{ status: number; body: Record<string, unknown>; ms: number }> {
  const t0 = Date.now()
  const res = await request(createApp()).get(path)
  return { status: res.status, body: res.body, ms: Date.now() - t0 }
}

const texts = (body: Record<string, unknown>) => (body.messages as Array<{ text: string }>).map((m) => m.text)
/** The open of a page with nothing of its own to show (useSessionHistory's network open): it shows a loading answer's rows. */
const PAGE = '/api/sessions/sid-busy/history?tail=4&turns=1&loadingOk=1&copyOk=1'
/** Every other full read of a page (a cached open, a rebuild, a stale retry): it shows its own copy meanwhile. */
const CACHED_PAGE = '/api/sessions/sid-busy/history?tail=4&turns=1&loadingOk=1'
/** The copy: 40 rows, 20 turns. */
const COPY = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? { role: 'user', text: `kept ask ${i / 2}` } : { role: 'assistant', text: `kept reply ${(i - 1) / 2}` }))
// The route's modules load on its first request (seconds on a loaded machine): loaded here, so each
// timing below is the request's own.
beforeAll(async () => {
  await createSessionRecord('sid-warm', 'task-warm', 'proj')
  await updateSessionRecord('sid-warm', { host: 'clouddev' } as never)
  memoryCopy.set('sid-warm', COPY)
  await timed('/api/sessions/sid-warm/history?tail=4&turns=1&loadingOk=1&copyOk=1')
})

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  resetSharedHostReadsForTest()
  memoryCopy.clear()
  readMs = 0
  ceilingMs = CEILING_MS
  readsHeld = null
  reads = 0
  await createSessionRecord('sid-busy', 'task-busy', 'proj')
  await updateSessionRecord('sid-busy', { host: 'clouddev' } as never)
})

afterEach(async () => {
  letReadsEnd()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a history read of a busy host answers the copy it holds at once, and the fresh rows follow', () => {
  it('a copy kept in memory: the copy within COPY_HELD_READ_MS, marked loading, then the fresh rows from the same read', async () => {
    expect(COPY_HELD_READ_MS).toBeLessThanOrEqual(500)
    // Waiting its whole ceiling instead of COPY_HELD_READ_MS, a request outlasts the test.
    ceilingMs = OUTLASTS_TEST_MS
    memoryCopy.set('sid-busy', COPY)
    holdReads()
    const first = await timed(PAGE)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ stale: true, loading: { from: expect.any(String) }, total: COPY.length })
    // The window the page asked for, never the whole copy on each ask.
    expect(texts(first.body)).toEqual(texts({ messages: COPY.slice(-4) }))
    // The page asks again each second while the read goes on: each answer is as quick, the same copy, and joins the one read.
    const again = await timed(PAGE)
    expect(again.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    expect(texts(again.body)).toEqual(texts({ messages: COPY.slice(-4) }))
    letReadsEnd()
    await eventually('the cut read keeps its result for the next ask', () => keptHostReadCount() === 1)
    const fresh = await timed(PAGE)
    expect(fresh.status).toBe(200)
    expect(fresh.body.stale).toBeUndefined()
    expect(fresh.body.loading).toBeUndefined()
    expect(texts(fresh.body)).toContain('fresh #1')
    expect(reads).toBe(1)
  })

  it('a copy only in the disk history cache (no kept host answer vouched for): the whole ceiling as before, then that copy, in the window asked for', async () => {
    // Not the kept answer of this read (a host's, with its side record: sessions-history-restart-first-read.test.ts):
    // read from disk on every ask, it would parse MBs each second.
    writeHistoryCache('sid-busy', COPY as never)
    flushHistoryCacheWrites()
    await eventually('the copy is on disk', async () => (await readHistoryCache('sid-busy'))?.messages.length === COPY.length)
    holdReads()
    const first = await timed(PAGE)
    expect(first.status).toBe(200)
    expect(first.ms).toBeGreaterThanOrEqual(CEILING_MS - 100)
    expect(first.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    expect(texts(first.body)).toEqual(texts({ messages: COPY.slice(-4) }))
  })

  it('no copy: the request keeps its whole ceiling, then answers loading with nothing', async () => {
    holdReads()
    const first = await timed(PAGE)
    expect(first.status).toBe(200)
    expect(first.ms).toBeGreaterThanOrEqual(CEILING_MS - 100)
    expect(first.body).toMatchObject({ messages: [], stale: true, loading: { from: expect.any(String) } })
  })

  it('a host that answers within COPY_HELD_READ_MS is answered fresh, with a copy held', async () => {
    memoryCopy.set('sid-busy', COPY)
    readMs = 5
    const res = await timed(PAGE)
    expect(res.status).toBe(200)
    expect(res.body.stale).toBeUndefined()
    expect(texts(res.body)).toContain('fresh #1')
  })

  it('a page that shows its own copy meanwhile (no copyOk: a cached open, a rebuild, an older bundle) keeps the whole ceiling', async () => {
    // Cut early, it would only get its fresh rows later: it shows its own copy, not the loading answer's.
    memoryCopy.set('sid-busy', COPY)
    holdReads()
    const res = await timed(CACHED_PAGE)
    expect(res.status).toBe(200)
    expect(res.ms).toBeGreaterThanOrEqual(CEILING_MS - 100)
    expect(res.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
  })

  it('a cut at the copy\'s wait is no sign the read is slow: a page with no copy that joins it keeps its whole ceiling', async () => {
    ceilingMs = OUTLASTS_TEST_MS
    memoryCopy.set('sid-busy', COPY)
    holdReads()
    const first = await timed(PAGE)
    expect(first.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    // Its copy gone (evicted between asks): the joiner waits as a first ask would, not the 1.5 s of a read known slow.
    ceilingMs = CEILING_MS
    memoryCopy.clear()
    const joiner = await timed(PAGE)
    expect(joiner.ms).toBeGreaterThanOrEqual(CEILING_MS - 100)
    expect(reads).toBe(1)
  })

  it('a bundle without loadingOk keeps the wait it handles, with a copy held', async () => {
    memoryCopy.set('sid-busy', COPY)
    readMs = 900
    const res = await timed('/api/sessions/sid-busy/history?tail=4&turns=1')
    expect(res.status).toBe(200)
    expect(res.body.stale).toBeUndefined()
    expect(texts(res.body)).toContain('fresh #1')
    expect(res.ms).toBeGreaterThanOrEqual(850)
  })

  it('a delta keeps its ceiling: the page holds its own rows, and a cut delta rebuilds in full', async () => {
    memoryCopy.set('sid-busy', COPY)
    holdReads()
    const res = await timed('/api/sessions/sid-busy/history?tail=4&since=3&staleOk=1&loadingOk=1&loadingDeltaOk=1')
    expect(res.status).toBe(200)
    expect(res.ms).toBeGreaterThanOrEqual(CEILING_MS - 100)
    expect(res.body).toMatchObject({ messages: [], delta: true, stale: true, loading: { from: expect.any(String) } })
  })
})
