/**
 * A v1 read of a remote session's transcript while its host is away answers `503 host_reconnecting`
 * with the machine's name, never the route's own failure (src/web/routes/session-read-failed.ts).
 *
 * 2026-12-26 08:42Z: a laptop was asleep and an agent's script read 59 older pages of one of its
 * sessions. The route swallowed the error and answered `page_unavailable` "could not be read right
 * now": 59 warn lines in 41 s, no cause in the log, and the log-spike alarm rang.
 *
 * The class: every kind of error that says the host is away, through every v1 read built from a
 * session's transcript. The read's own failure keeps the route's code, and its cause is logged.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-v1-transcript-host-away'))

/** Per session id: the error its reads throw. */
const failWith = new Map<string, () => Error>()
const throwFor = (sid: string): void => {
  const make = failWith.get(sid)
  if (make) throw make()
}
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>()
  return {
    ...actual,
    readSessionHistory: async (sid: string) => { throwFor(sid); return [] },
    readSessionHistoryTail: async (sid: string) => { throwFor(sid); return [] },
    readSessionHistoryRange: async (sid: string) => { throwFor(sid); return null },
  }
})

import express from 'express'
import request from 'supertest'
import { apiV1Router } from '../../../src/web/routes/api-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { requestLogger } from '../../../src/web/middleware/request-logger.js'
import { resetRouteAwayForTest } from '../../../src/web/middleware/away-repeat.js'
import { HOST_RECONNECTING, HostReconnectingError } from '../../../src/core/hosts/remote-read-bound.js'
import { RemoteReadError } from '../../../src/core/hosts/remote-read-error.js'
import { HistoryReadFailedError } from '../../../src/core/session-history.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { activityRef } from '../../../src/core/activity-detail.js'
import { log } from '../../../src/logging/index.js'
import { WALNUT_HOME } from '../../../src/constants.js'

const HOST = 'sleepy-laptop'
const AWAY: Record<string, () => Error> = {
  "a host-judged read the gate refused (the incident)": () => new HistoryReadFailedError(`the host ${HOST} does not answer reads now`, true, true),
  'a HostReconnectingError': () => new HostReconnectingError(HOST, HOST),
  "a remote read's unreachable failure": () => new RemoteReadError('Remote read failed: connection closed', HOST, 'connection closed', true),
  'a link failure (no answer)': () => markLinkFailure(new Error('daemon command timeout: fs.read (30000ms)'), 'no-answer'),
}

const older = (sid: string, minute = 0): string =>
  `/api/v1/sessions/${sid}/transcript?fresh=1&ids=1&before=2026-01-01T00%3A${String(minute).padStart(2, '0')}%3A00.000Z&wait=15000&visible=200`
/** Every v1 read built from a session's transcript, and the code of its own failure. */
const READS: Array<{ name: string; path: (sid: string) => string; own: string }> = [
  { name: 'an older page', path: older, own: 'page_unavailable' },
  { name: 'the newest page, live, with no saved copy', path: (sid) => `/api/v1/sessions/${sid}/transcript?fresh=1&visible=20`, own: 'transcript_unavailable' },
  { name: 'the newest page, rich, with no saved copy', path: (sid) => `/api/v1/sessions/${sid}/transcript?rich=1&visible=20`, own: 'transcript_unavailable' },
  { name: 'the saved copy, when none was kept', path: (sid) => `/api/v1/sessions/${sid}/transcript`, own: 'transcript_unavailable' },
  { name: "a row's full text", path: (sid) => `/api/v1/activity/detail?ref=${encodeURIComponent(activityRef(sid, 'msg_1', { kind: 'thinking' }) ?? '')}`, own: 'unavailable' },
]

function createApp() {
  const app = express()
  app.use(requestLogger)
  app.use('/api/v1', apiV1Router)
  app.use(errorHandler)
  return app
}

let seq = 0
async function sessionThatFails(make: () => Error): Promise<string> {
  const sid = `70000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  await createSessionRecord(sid, `task-${sid}`, 'proj')
  await updateSessionRecord(sid, { host: HOST, process_status: 'stopped' } as never)
  failWith.set(sid, make)
  return sid
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  failWith.clear()
  resetRouteAwayForTest()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a v1 transcript read while its host is away', () => {
  for (const [kind, make] of Object.entries(AWAY)) {
    for (const read of READS) {
      it(`${kind}: ${read.name}`, async () => {
        const error = vi.spyOn(log.web, 'error')
        const sid = await sessionThatFails(make)
        const res = await request(createApp()).get(read.path(sid))
        expect(res.status, JSON.stringify(res.body)).toBe(503)
        expect(res.body.error.code).toBe(HOST_RECONNECTING)
        expect(res.body.error.message).toContain(HOST)
        expect(error).not.toHaveBeenCalled()
      })
    }
  }

  it('many older pages of one session are one warn line, not one each', async () => {
    const warn = vi.spyOn(log.web, 'warn')
    const sid = await sessionThatFails(AWAY["a host-judged read the gate refused (the incident)"]!)
    const app = createApp()
    for (let i = 0; i < 12; i++) expect((await request(app).get(older(sid, i))).status).toBe(503)
    expect(warn.mock.calls.filter(([line]) => String(line).includes('/transcript'))).toHaveLength(1)
  })

  it('the newest page answered from its saved copy does not start the warnings over', async () => {
    const warn = vi.spyOn(log.web, 'warn')
    const sid = await sessionThatFails(AWAY["a host-judged read the gate refused (the incident)"]!)
    const dir = path.join(WALNUT_HOME, 'sessions', 'transcripts')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, `${sid}.json`), JSON.stringify({
      version: 1, sessionId: sid, exportedAt: '2026-01-01T00:00:00.000Z', truncated: true,
      messages: [{ role: 'user', text: 'hello', timestamp: '2026-01-01T00:00:00.000Z' }],
    }))
    const app = createApp()
    for (let i = 0; i < 4; i++) {
      const newest = await request(app).get(`/api/v1/sessions/${sid}/transcript?fresh=1&visible=20`)
      expect(newest.status, JSON.stringify(newest.body)).toBe(200)
      expect(newest.body.degraded).toMatchObject({ reason: 'source_failed' })
      expect((await request(app).get(older(sid, i))).status).toBe(503)
    }
    expect(warn.mock.calls.filter(([line]) => String(line).includes('/transcript'))).toHaveLength(1)
  })
})

describe("a v1 transcript read that fails for itself", () => {
  for (const read of READS) {
    it(`keeps the route's code and logs the cause: ${read.name}`, async () => {
      const lines = [vi.spyOn(log.web, 'warn'), vi.spyOn(log.web, 'error')]
      const sid = await sessionThatFails(() => new Error('boom in the parser'))
      const res = await request(createApp()).get(read.path(sid))
      expect(res.status, JSON.stringify(res.body)).toBe(503)
      expect(res.body.error.code).toBe(read.own)
      const cause = lines.flatMap((l) => l.mock.calls).filter(([m]) => m === 'session transcript read failed')
      expect(cause).toHaveLength(1)
      expect(cause[0]![1]).toMatchObject({ sessionId: sid, error: 'boom in the parser' })
    })
  }
})
