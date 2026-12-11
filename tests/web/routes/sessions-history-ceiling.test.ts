/**
 * GET /api/sessions/:id/history on a remote session whose host answers but is slow (connected, alive,
 * still working): each request answers by its ceiling (requestReadWait) and the read goes on; asking
 * again gets the read's result once it is in, with no second read. 2026-12-01: these requests waited
 * 5 to 20 s on clouddev just after its link came back.
 *
 *   full read     200 with the kept copy (or nothing) marked `stale` + `loading`; the next ask gets the rows
 *   delta         200 `stale` + `loading` (loadingDeltaOk=1): the client says loading and joins the
 *                 full read; a bundle before 2026-12-05 (no loadingDeltaOk) keeps the 503 `loading`
 *   older page    200 `loading`, and the next ask gets the page
 *
 * Only for a client that joins `loading` (loadingOk=1, every bundle from 2026-12-01): an older one keeps its wait.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { timersRanOut } from '../../helpers/wall-clock-cures.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

/** The ceiling, short here: what is left of 600 ms since the request arrived. */
const CEILING_MS = 600
vi.mock('../../../src/core/hosts/polled-read-wait.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/hosts/polled-read-wait.js')>()),
  requestReadWait: (at: number) => ({ answerByMs: Math.max(0, at + CEILING_MS - Date.now()) }),
}))

// A connected host that answers pings: only the read itself is slow.
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  daemonConnectWouldWait: () => 'connected',
  probeDaemonLiveness: async () => true,
  daemonHeardBytes: () => -1,
  daemonLinkSilent: () => false,
  daemonRoundTripMs: () => 0,
  waitDaemonHandover: async () => false,
}))

const later = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms))
let readMs = 1_500
/** While set, every read ends only once the test lets it (`letReadsEnd`): an answer that waited for one never comes. */
let readsHeld: Promise<void> | null = null
let letReadsEnd = () => {}
function holdReads(): void { readsHeld = new Promise<void>((r) => { letReadsEnd = r }) }
const slowRead = async <T>(v: T): Promise<T> => {
  if (!readsHeld) return later(readMs, v)
  await readsHeld
  return v
}
let reads = 0
let pageReads = 0
/** The `before` of each older page read (the route also reads the next page ahead). */
const pageBefores: string[] = []
const pageWants: Array<Record<string, unknown>> = []
let previewReads = 0
let prefixReads = 0
/** While set, a fork's ancestors' read ends only once the test lets it (`letPrefixEnd`). */
let prefixHeld: Promise<void> | null = null
let letPrefixEnd = () => {}
const cacheBySid = new Map<string, unknown[]>()
/** While set, the whole read answers a tail window (`windowed`), as for a transcript past its ceiling. */
let windowedNext = false
const windowedRows = new WeakSet<object>()
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>()
  return {
    ...actual,
    readSessionHistory: async () => {
      reads++
      if (!windowedNext) return slowRead([{ role: 'assistant', text: `fresh #${reads}` }])
      // A transcript past the full read's ceiling: its tail window (as the reader marks it).
      const rows = [
        { role: 'user', text: 'tail ask', msgId: 'w1', timestamp: '2026-12-01T10:30:00.000Z' },
        { role: 'assistant', text: `fresh #${reads}`, msgId: 'w2', timestamp: '2026-12-01T10:31:00.000Z' },
      ]
      windowedRows.add(rows)
      return slowRead(rows)
    },
    isWindowedHistory: (m: object) => windowedRows.has(m) || actual.isWindowedHistory(m),
    readSessionHistoryTailWindow: async () => { previewReads++; return slowRead([{ role: 'assistant', text: 'preview' }]) },
    hasInPlaceRewinds: async () => false,
    getCachedSessionHistory: (sessionId: string) => cacheBySid.get(sessionId),
  }
})
vi.mock('../../../src/core/session-history-pages.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/session-history-pages.js')>()),
  readSessionHistoryBefore: async (_sid: string, _cwd: unknown, _host: unknown, before: string, want: Record<string, unknown>) => { pageReads++; pageBefores.push(before); pageWants.push({ before, ...want }); return slowRead({ messages: [{ role: 'assistant', text: `older #${pageReads}`, msgId: `o${pageReads}`, timestamp: '2026-12-01T10:00:00.000Z' }], reachedStart: false }) },
}))

// A fork's ancestors, read from the same slow host.
vi.mock('../../../src/core/sessions/fork-prefix.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/sessions/fork-prefix.js')>()),
  readForkPrefix: async () => { prefixReads++; await prefixHeld; return { messages: [{ role: 'user', text: 'ancestor ask', timestamp: '2026-12-01T09:00:00.000Z' }], windowed: false, finishedAgentIds: [] } },
}))

import express from 'express'
import request from 'supertest'
import { sessionsRouter } from '../../../src/web/routes/sessions.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { WALNUT_HOME } from '../../../src/constants.js'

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

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  resetSharedHostReadsForTest()
  cacheBySid.clear()
  readMs = 1_500
  readsHeld = null
  reads = 0
  pageReads = 0
  pageBefores.length = 0
  pageWants.length = 0
  windowedNext = false
  previewReads = 0
  prefixReads = 0
  prefixHeld = null
  await createSessionRecord('sid-slow', 'task-slow', 'proj')
  await updateSessionRecord('sid-slow', { host: 'clouddev' } as never)
})

afterEach(async () => {
  letReadsEnd()
  letPrefixEnd()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('the history route answers a slow host by its request ceiling', () => {
  it('a full read: the kept copy marked loading at the ceiling, then the fresh rows from the same read', async () => {
    cacheBySid.set('sid-slow', [{ role: 'assistant', text: 'kept' }])
    holdReads()
    const first = await timed('/api/sessions/sid-slow/history?tail=400&turns=10&loadingOk=1')
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    expect((first.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['kept'])
    letReadsEnd()
    const next = await timed('/api/sessions/sid-slow/history?tail=400&turns=10&loadingOk=1')
    expect(next.status).toBe(200)
    expect(next.body.stale).toBeUndefined()
    expect((next.body.messages as Array<{ text: string }>).map((m) => m.text)).toContain('fresh #1')
    expect(reads).toBe(1)
  })

  it('a full read with nothing kept: an empty loading answer, never a wait', async () => {
    holdReads()
    const first = await timed('/api/sessions/sid-slow/history?tail=400&turns=10&loadingOk=1')
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ messages: [], stale: true, loading: { from: expect.any(String) } })
  })

  it('a delta: 200 stale with loading at the ceiling, never a 503, so the client joins the full read', async () => {
    // 2026-12-03 and 12-04: six such deltas answered 503 right after clouddev's link came back.
    holdReads()
    const res = await timed('/api/sessions/sid-slow/history?tail=400&since=3&staleOk=1&loadingOk=1&loadingDeltaOk=1')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ messages: [], delta: true, stale: true, loading: { from: expect.any(String) } })
    expect(res.body.cursor).toBeUndefined() // no cursor: the client keeps its own
  })

  it('a delta from a bundle without loadingDeltaOk: the 503 loading it handles', async () => {
    holdReads()
    const res = await timed('/api/sessions/sid-slow/history?tail=400&since=3&staleOk=1&loadingOk=1')
    expect(res.status).toBe(503)
    expect(res.body).toMatchObject({ code: 'host_reconnecting', loading: { from: expect.any(String) } })
  })

  it('an older page asked with loadingOk: loading at the ceiling, then the page from the same read', async () => {
    const q = '/api/sessions/sid-slow/history?before=2026-12-01T11%3A00%3A00.000Z&beforeId=m1&turns=20&loadingOk=1'
    holdReads()
    const first = await timed(q)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ messages: [], reachedStart: false, loading: { from: expect.any(String) } })
    letReadsEnd()
    const next = await timed(q)
    expect(next.status).toBe(200)
    expect(next.body.loading).toBeUndefined()
    expect((next.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['older #1'])
    expect(pageBefores.filter((b) => b === '2026-12-01T11:00:00.000Z')).toHaveLength(1)
  })

  // 2026-12-11: the first "Load earlier" of a 1 GB session on clouddev asked its host 3 to 13 times on
  // the click. The open reads that page ahead, as the console will ask it (its oldest row, 20 turns).
  it('a windowed open reads its first older page ahead, as the console will ask it', async () => {
    readMs = 50
    windowedNext = true
    // A session of its own: each page is read ahead at most once a minute, and other tests read sid-slow's.
    await createSessionRecord('sid-ahead', 'task-ahead', 'proj')
    await updateSessionRecord('sid-ahead', { host: 'clouddev' } as never)
    // No ceiling (an older bundle's wait): the open's whole answer, whatever this machine's speed.
    const res = await timed('/api/sessions/sid-ahead/history?tail=400&turns=20')
    expect(res.status).toBe(200)
    expect(res.body.windowed).toBe(true)
    const oldest = (res.body.messages as Array<{ msgId: string; timestamp: string }>)[0]!
    await vi.waitFor(() => expect(pageWants).toContainEqual(expect.objectContaining({ before: oldest.timestamp, beforeId: oldest.msgId, minMessages: 0, minText: 20 })))
    // The backfill's one window is another read (maxWindows 1); the read ahead is the click's own page.
    expect(pageWants.filter((w) => w.before === oldest.timestamp && w.maxWindows === undefined)).toHaveLength(1)
  })

  it('a full read from a bundle without loadingOk keeps the wait it handles', async () => {
    readMs = 900
    const res = await timed('/api/sessions/sid-slow/history?tail=400&turns=10')
    expect(res.status).toBe(200)
    expect(res.body.stale).toBeUndefined()
    expect((res.body.messages as Array<{ text: string }>).map((m) => m.text)).toContain('fresh #1')
    expect(res.ms).toBeGreaterThanOrEqual(850)
  })

  it('an older page from a bundle without loadingOk keeps the wait it handles', async () => {
    readMs = 900
    const res = await timed('/api/sessions/sid-slow/history?before=2026-12-01T11%3A00%3A00.000Z&turns=20')
    expect(res.status).toBe(200)
    expect((res.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['older #1'])
    expect(res.ms).toBeGreaterThanOrEqual(850)
  })

  it('a read that answers within the ceiling is answered as before', async () => {
    readMs = 50
    const res = await timed('/api/sessions/sid-slow/history?tail=400&turns=10&loadingOk=1')
    expect(res.status).toBe(200)
    expect(res.body.stale).toBeUndefined()
    expect((res.body.messages as Array<{ text: string }>).map((m) => m.text)).toContain('fresh #1')
  })

  it('a fork whose ancestors are still arriving: loading at the ceiling, then the joined history from the same reads', async () => {
    await updateSessionRecord('sid-slow', { forkedFromSessionId: 'sid-parent' } as never)
    // The fork's own read is quick; its ancestors' read ends only when the test lets it: only the ceiling answers.
    readMs = 50
    prefixHeld = new Promise<void>((r) => { letPrefixEnd = r })
    const { outcome, ranOut } = await timersRanOut(() => timed('/api/sessions/sid-slow/history?tail=400&turns=10&loadingOk=1'))
    if (outcome.status === 'rejected') throw outcome.reason
    const first = outcome.value
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ messages: [], stale: true, loading: { from: expect.any(String) } })
    // What held the answer was the request's ceiling (what was left of CEILING_MS), never a longer wait of its own.
    expect(Math.max(...ranOut)).toBeLessThanOrEqual(CEILING_MS)
    letPrefixEnd()
    const next = await timed('/api/sessions/sid-slow/history?tail=400&turns=10&loadingOk=1')
    expect(next.status).toBe(200)
    expect((next.body.messages as Array<{ text: string }>).map((m) => m.text)).toContain('ancestor ask')
    expect(prefixReads).toBe(1)
  })

  it('a first paint on a slow host answers by what is left of the ceiling, for every bundle', async () => {
    // The preview read never ends here: only a bound on it answers.
    holdReads()
    await createSessionRecord('sid-paint', 'task-paint', 'proj')
    await updateSessionRecord('sid-paint', { host: 'clouddev' } as never)
    const { outcome, ranOut } = await timersRanOut(() => timed('/api/sessions/sid-paint/history?source=streams&screen=1&tail=400&turns=10'))
    if (outcome.status === 'rejected') throw outcome.reason
    const res = outcome.value
    expect(res.status).toBe(200)
    expect(res.body.firstPaintSource).toBe('preview')
    // The bound that ran out was what was left of the ceiling: its preview bound alone (HISTORY_OPEN_PREVIEW_MS, 3 s)
    // would have run out at 3 s instead.
    expect(ranOut.length).toBeGreaterThan(0)
    expect(Math.max(...ranOut)).toBeLessThanOrEqual(CEILING_MS)
  })
})
