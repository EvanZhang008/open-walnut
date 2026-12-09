/**
 * A page's read of a remote session's history while its host is away answers the page clearly,
 * never a 5xx that reads as Walnut's own error (src/core/hosts/remote-read-bound.ts hostAwayAnswer).
 *
 * 2026-12-09 01:55Z: clouddev's link was reconnecting, its stream opens timed out ("the request did
 * not reach the host clouddev: no answer from the follower within 10s"), and 26 history reads of its
 * sessions (tail=400&turns=10, tail=400&turns=0&raw=1) answered 502: the error was neither a
 * HostReconnectingError nor marked unreachable, so the route took it for its own failure and the
 * real-use recorder rang "A request fails on the server".
 *
 * The class: every kind of error that says the host is away (a HostReconnectingError, a reader's
 * `unreachable` error, a request that never left, a link failure), thrown by the read, through every
 * history read a page makes (full, tail, raw, delta, a client that takes a stale delta, an older page,
 * find, a subagent). Each answers either 200 marked stale with a reason the page shows as
 * "Reconnecting", or the designed 503 whose code real use counts as unreachable (HOST_AWAY_CODES).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

/** Per session id: the error its reads throw. */
const failWith = new Map<string, () => Error>()
/** Per session id: the error the step after its read throws (the image rewrite, outside the request bound). */
const rewriteFailWith = new Map<string, () => Error>()
const ROW = { role: 'assistant', text: 'hello from the host', timestamp: '2026-11-30T10:00:00.000Z' }
const throwFor = (sid: string): void => {
  const make = failWith.get(sid)
  if (make) throw make()
}
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>()
  return {
    ...actual,
    readSessionHistory: async (sid: string) => { throwFor(sid); return rewriteFailWith.has(sid) ? [{ ...ROW }] : [] },
    readSingleSubagentHistory: async (sid: string) => { throwFor(sid); return [] },
    getCachedSessionHistory: () => undefined,
    rewriteHistoryRemoteImages: async (rows: unknown[], _host: string, sid: string) => {
      const make = rewriteFailWith.get(sid)
      if (make) throw make()
      return rows
    },
  }
})
vi.mock('../../../src/core/session-history-pages.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history-pages.js')>()
  return {
    ...actual,
    readSessionHistoryBefore: async (sid: string) => {
      throwFor(sid)
      return rewriteFailWith.has(sid) ? { messages: [{ ...ROW }], reachedStart: false } : null
    },
  }
})

import express from 'express'
import request from 'supertest'
import { sessionsRouter } from '../../../src/web/routes/sessions.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { HOST_AWAY_CODES } from '../../../src/web/middleware/host-unreachable-answer.js'
import { HostReconnectingError, resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js'
import { HostRequestNotSent } from '../../../src/core/session-channel/leader-links.js'
import { RemoteReadError } from '../../../src/core/hosts/remote-read-error.js'
import { HistoryReadFailedError } from '../../../src/core/session-history.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { WALNUT_HOME } from '../../../src/constants.js'

/** Every kind of error that says the host is away now. */
const AWAY: Record<string, () => Error> = {
  'a HostReconnectingError': () => new HostReconnectingError('clouddev', 'Dev box'),
  'a request that never left (the incident)': () => new HostRequestNotSent('clouddev', new Error('no answer from the follower within 10s; the link was still hearing frames (last 0s ago)')),
  "a host-judged read's unreachable failure": () => new HistoryReadFailedError('the host clouddev did not answer the read: the link closed', true),
  "a remote read's unreachable failure": () => new RemoteReadError('Remote read failed (Dev box): connection closed', 'clouddev', 'connection closed', true),
  'a link failure (no answer)': () => markLinkFailure(new Error('daemon command timeout: fs.read (30000ms) [traceId=abc]'), 'no-answer'),
}

/** Every history read a page makes, and the answer it must get. */
const READS: Array<{ name: string; path: (sid: string) => string; answer: 'stale' | 'designed-503' | 'stale-delta' }> = [
  { name: 'full', path: (sid) => `/api/sessions/${sid}/history`, answer: 'stale' },
  { name: 'tail with turns (the page\'s open)', path: (sid) => `/api/sessions/${sid}/history?tail=400&turns=10&loadingOk=1`, answer: 'stale' },
  { name: 'tail, raw', path: (sid) => `/api/sessions/${sid}/history?tail=400&turns=0&raw=1`, answer: 'stale' },
  { name: 'delta', path: (sid) => `/api/sessions/${sid}/history?since=3`, answer: 'designed-503' },
  { name: 'delta that takes a stale answer', path: (sid) => `/api/sessions/${sid}/history?since=3&staleOk=1`, answer: 'stale-delta' },
  { name: 'older page', path: (sid) => `/api/sessions/${sid}/history?before=2026-12-01T00:00:00.000Z&turns=10`, answer: 'designed-503' },
  { name: 'find', path: (sid) => `/api/sessions/${sid}/find?q=hello`, answer: 'designed-503' },
  { name: 'subagent', path: (sid) => `/api/sessions/${sid}/subagent/a5d7e0c1f2b3/history`, answer: 'designed-503' },
]

/** The words a HostReconnectingError says (remote-read-bound.ts): what the page's banner shows. */
const RECONNECTING_WORDS = /^(Reconnecting to .+|.+ is not answering|.+ did not answer in time|Can't reach .+ right now\.)$/

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/sessions', sessionsRouter)
  app.use(errorHandler)
  return app
}

let seq = 0
async function awaySession(make: () => Error): Promise<string> {
  const sid = `60000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  await createSessionRecord(sid, `task-${sid}`, 'proj')
  await updateSessionRecord(sid, { host: 'clouddev' } as never)
  failWith.set(sid, make)
  return sid
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  failWith.clear()
  rewriteFailWith.clear()
  resetSharedHostReadsForTest()
})
afterEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a history read while the host is away never answers a 5xx of its own', () => {
  for (const [kind, make] of Object.entries(AWAY)) {
    for (const read of READS) {
      it(`${kind}: ${read.name}`, async () => {
        const sid = await awaySession(make)
        const res = await request(createApp()).get(read.path(sid))
        const body = res.body as { code?: string; error?: string; stale?: boolean; staleReason?: string; messages?: unknown[]; cursor?: unknown }
        // The guard: a host away is never the route's own 5xx (only the designed 503 real use counts as unreachable).
        if (res.status >= 500) expect(res.status === 503 && HOST_AWAY_CODES.has(body.code ?? ''), `${res.status} ${JSON.stringify(body)}`).toBe(true)
        if (read.answer === 'stale' || read.answer === 'stale-delta') {
          expect(res.status, JSON.stringify(body)).toBe(200)
          expect(body.stale).toBe(true)
          // Nothing kept: no rows, and the reason is the sentence the banner shows ("Reconnecting to Dev box"),
          // never the lower layer's words about the stream that timed out.
          expect(body.messages).toEqual([])
          expect(body.staleReason).toMatch(RECONNECTING_WORDS)
          if (read.answer === 'stale-delta') expect(body.cursor).toBeUndefined()
        } else {
          expect(res.status, JSON.stringify(body)).toBe(503)
          expect(body.code).toBe('host_reconnecting')
          expect(body.error).toMatch(RECONNECTING_WORDS)
          // A designed answer the page handles: never an endpoint incident card.
          expect(res.headers['x-walnut-handled-failure']).toBe('1')
        }
      })
    }
  }

  it('a host away met after the read (outside the request bound) still answers the designed 503, never a 500 or 502', async () => {
    for (const [kind, make] of Object.entries(AWAY)) {
      for (const path of [(sid: string) => `/api/sessions/${sid}/history?before=2026-12-01T00:00:00.000Z&turns=10`, (sid: string) => `/api/sessions/${sid}/history?tail=400&turns=10`]) {
        seq++
        const sid = `60000000-0000-4000-8000-${String(seq).padStart(12, '0')}`
        await createSessionRecord(sid, `task-${sid}`, 'proj')
        await updateSessionRecord(sid, { host: 'clouddev' } as never)
        rewriteFailWith.set(sid, make)
        const res = await request(createApp()).get(path(sid))
        expect(res.status, `${kind} ${path(sid)}: ${JSON.stringify(res.body)}`).toBe(503)
        expect(res.body.code).toBe('host_reconnecting')
      }
    }
  })

  it('a read that failed for itself is still the route\'s own error (the guard is not a blanket)', async () => {
    const sid = await awaySession(() => new HistoryReadFailedError('the reader threw on the host', false))
    const res = await request(createApp()).get(`/api/sessions/${sid}/history?since=3`)
    expect(res.status).toBe(502)
    expect(res.body.code).toBeUndefined()
  })
})
