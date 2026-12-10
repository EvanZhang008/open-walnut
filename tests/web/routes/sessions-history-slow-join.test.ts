/**
 * GET /api/sessions/:id/history on a remote session whose host read is slow (a host or leader restart
 * re-warming it): the first poll waits its whole ceiling (POLLED_HOST_READ_MS) and answers the copy
 * kept here marked `loading`; a poll that joins that same read, known slow now, answers by
 * POLLED_JOIN_SLOW_READ_MS (src/core/hosts/remote-read-bound.ts joinCeiling) and joins it, and the
 * read's rows reach the next poll with no second read. A delta poll of a session read here (no shared
 * bound read) keeps its whole ceiling; a host-judged one is covered where its host read is joined
 * (tests/core/sessions/host-history-reads-slow-join.test.ts).
 *
 * 2026-12-10: after clouddev's server updated at 15:49Z, and again after the Mac's restart at 15:50Z,
 * two open pages' polls each waited the whole 4.5 s, about 7 each in a row, to serve the same kept
 * copy, while every read on the host took 13 to 27 s.
 *
 * Which ceiling a poll took is read off the bound's own line ('answered at its request ceiling', its
 * answerByMs), never off the wall clock. The host's reads never end until the test lets them.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

// A connected host that answers pings: only the read itself is slow.
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  daemonConnectWouldWait: () => 'connected',
  probeDaemonLiveness: async () => true,
  daemonHeardBytes: () => -1,
  daemonLinkSilent: () => false,
  daemonRoundTripMs: () => 0,
  waitDaemonHandover: async () => false,
}))

let readsHeld: Promise<void> = Promise.resolve()
let letReadsEnd = () => {}
function holdReads(): void { readsHeld = new Promise<void>((r) => { letReadsEnd = r }) }
let reads = 0
const cacheBySid = new Map<string, unknown[]>()
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>()
  return {
    ...actual,
    readSessionHistory: async () => { reads++; const n = reads; await readsHeld; return [{ role: 'assistant', text: `fresh #${n}` }] },
    hasInPlaceRewinds: async () => false,
    getCachedSessionHistory: (sessionId: string) => cacheBySid.get(sessionId),
  }
})

import express from 'express'
import request from 'supertest'
import { sessionsRouter } from '../../../src/web/routes/sessions.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { POLLED_JOIN_SLOW_READ_MS } from '../../../src/core/hosts/polled-read-wait.js'
import { log } from '../../../src/logging/index.js'
import { WALNUT_HOME } from '../../../src/constants.js'

const HOST = 'clouddev'
const POLL = '/api/sessions/sid-busy/history?tail=400&turns=10&loadingOk=1'
const DELTA = '/api/sessions/sid-busy/history?tail=400&since=3&staleOk=1&loadingOk=1&loadingDeltaOk=1'

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/sessions', sessionsRouter)
  app.use(errorHandler)
  return app
}

/** One poll, and the ceiling its host read answered by (undefined: it answered without hitting one). */
async function poll(path = POLL): Promise<{ status: number; body: Record<string, unknown>; ceilingMs: number | undefined }> {
  const info = vi.spyOn(log.web, 'info')
  try {
    const res = await request(createApp()).get(path)
    const cut = info.mock.calls.find(([msg]) => typeof msg === 'string' && msg.startsWith('host read answered at its request ceiling'))
    return { status: res.status, body: res.body, ceilingMs: (cut?.[1] as { answerByMs?: number } | undefined)?.answerByMs }
  } finally {
    info.mockRestore()
  }
}
const texts = (body: Record<string, unknown>) => (body.messages as Array<{ text: string }>).map((m) => m.text)

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  resetSharedHostReadsForTest()
  cacheBySid.clear()
  readsHeld = Promise.resolve()
  reads = 0
  await createSessionRecord('sid-busy', 'task-busy', 'proj')
  await updateSessionRecord('sid-busy', { host: HOST } as never)
  cacheBySid.set('sid-busy', [{ role: 'assistant', text: 'kept' }])
})

afterEach(async () => {
  letReadsEnd()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a page\'s poll that joins a read known slow answers its kept copy by the shorter ceiling', () => {
  it('the first poll waits its whole ceiling; the next joins the same read and answers by POLLED_JOIN_SLOW_READ_MS; then the fresh rows, one read', async () => {
    holdReads()
    const first = await poll()
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    expect(texts(first.body)).toEqual(['kept'])
    expect(first.ceilingMs).toBeGreaterThan(POLLED_JOIN_SLOW_READ_MS)
    // The same read, still running: known slow now.
    const second = await poll()
    expect(second.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    expect(texts(second.body)).toEqual(['kept'])
    expect(second.ceilingMs).toBeLessThanOrEqual(POLLED_JOIN_SLOW_READ_MS)
    // A delta poll of this session (read here, not by its host) keeps its own whole ceiling.
    const delta = await poll(DELTA)
    expect(delta.body).toMatchObject({ stale: true, loading: { from: expect.any(String) } })
    expect(delta.ceilingMs).toBeGreaterThan(POLLED_JOIN_SLOW_READ_MS)
    letReadsEnd()
    const next = await poll()
    expect(next.status).toBe(200)
    expect(next.body.stale).toBeUndefined()
    expect(texts(next.body)).toContain('fresh #1')
    expect(reads).toBe(2) // the full read, and the delta's own
  })

  it('a read that lands within the ceiling is answered as before', async () => {
    const res = await poll()
    expect(res.status).toBe(200)
    expect(res.body.stale).toBeUndefined()
    expect(texts(res.body)).toContain('fresh #1')
    expect(res.ceilingMs).toBeUndefined()
  })
})
