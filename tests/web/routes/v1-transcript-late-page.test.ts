/**
 * Older transcript pages of one slow host: each late one answers 503 "retry", and they are one
 * condition in the log, not one warn line each.
 *
 * An agent reading many sessions of a host behind a slow link gets one late page after another; a warn
 * line for each rings the log-spike alarm for one condition. Some never start, waiting behind the
 * same agent's other reads, and those say so.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-v1-transcript-late-page'))

const SLOW = 'slow-box'
const FAST = 'fast-box'
const hangs = new Set<string>()
let release: Array<() => void> = []
const read = async (sid: string): Promise<void> => {
  if (hangs.has(sid)) await new Promise<void>((r) => { release.push(r) })
}
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>()
  return {
    ...actual,
    readSessionHistory: async (sid: string) => { await read(sid); return [] },
    readSessionHistoryTail: async (sid: string) => { await read(sid); return [] },
    readSessionHistoryRange: async (sid: string) => { await read(sid); return null },
  }
})
vi.mock('../../../src/core/sessions/host-history-reads.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/sessions/host-history-reads.js')>(),
  readGoesToHost: async () => true,
}))

import express from 'express'
import request from 'supertest'
import { apiV1Router } from '../../../src/web/routes/api-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { requestLogger } from '../../../src/web/middleware/request-logger.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { _resetTranscriptBuildSlotsForTesting, TRANSCRIPT_HOST_BUILDS_PER_CALLER } from '../../../src/core/transcript-build-slots.js'
import { _resetPageShareForTests } from '../../../src/core/transcript-page-share.js'
import { log } from '../../../src/logging/index.js'
import { WALNUT_HOME } from '../../../src/constants.js'

let seq = 0
async function session(host: string): Promise<string> {
  const sid = `71000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  await createSessionRecord(sid, `task-${sid}`, 'proj')
  await updateSessionRecord(sid, { host, process_status: 'stopped' } as never)
  if (host === SLOW) hangs.add(sid)
  return sid
}

const app = express()
app.use(requestLogger)
app.use('/api/v1', apiV1Router)
app.use(errorHandler)
const page = (sid: string, caller: string) => request(app)
  .get(`/api/v1/sessions/${sid}/transcript?fresh=1&ids=1&before=2026-01-01T00%3A00%3A00.000Z&wait=15000&visible=100`)
  .set('x-walnut-caller-sid', caller)

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  _resetTranscriptBuildSlotsForTesting()
  _resetPageShareForTests()
  process.env.WALNUT_TRANSCRIPT_READ_DEADLINE_MS = '3000'
  // The hour the late reads are counted in never turns during a test.
  const began = Date.now()
  const hour = Math.floor(began / 3_600_000) * 3_600_000 + 60_000
  const real = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => hour + (real() - began))
})
afterEach(async () => {
  delete process.env.WALNUT_TRANSCRIPT_READ_DEADLINE_MS
  release.forEach((r) => r())
  release = []
  hangs.clear()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('older pages of a slow host', () => {
  it('all come back as retry, one of each kind warns, and another host is read at once', async () => {
    // The route loads its modules on the first read: that load is not part of any deadline here.
    process.env.WALNUT_TRANSCRIPT_READ_DEADLINE_MS = '60000'
    expect((await page(await session(FAST), 'warm-up')).status).toBe(200)
    process.env.WALNUT_TRANSCRIPT_READ_DEADLINE_MS = '3000'
    const warn = vi.spyOn(log.web, 'warn')
    const slow = await Promise.all(Array.from({ length: TRANSCRIPT_HOST_BUILDS_PER_CALLER + 3 }, () => session(SLOW)))
    const fast = await session(FAST)
    const late = slow.map((sid) => page(sid, 'agent-loop').then((r) => r))
    const quick = await page(fast, 'agent-loop')
    expect(quick.status, JSON.stringify(quick.body)).toBe(200)
    const answers = await Promise.all(late)
    for (const a of answers) {
      expect(a.status).toBe(503)
      expect(a.body.error).toMatchObject({ code: 'page_unavailable', retryAfter: 1 })
    }
    // A read that never started says it waited behind others, so its caller asks for fewer at once.
    expect(answers.filter((a) => /did not start in time/.test(a.body.error.message)).length).toBe(3)
    const lines = () => warn.mock.calls.filter(([m]) => String(m).includes('/transcript?')).length
    expect(lines()).toBe(2) // one that never started, one its source was slow for
    // The slow host is one condition for every caller; each caller's own queue is its own.
    _resetTranscriptBuildSlotsForTesting()
    await Promise.all(slow.map((sid) => page(sid, 'agent-two').then((r) => r)))
    expect(lines()).toBe(2)
    const more = await Promise.all(Array.from({ length: TRANSCRIPT_HOST_BUILDS_PER_CALLER + 1 }, () => session(SLOW)))
    _resetTranscriptBuildSlotsForTesting()
    await Promise.all(more.map((sid) => page(sid, 'agent-two').then((r) => r)))
    expect(lines()).toBe(3)
  }, 90_000)
})
