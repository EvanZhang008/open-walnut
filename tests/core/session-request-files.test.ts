/**
 * The reply requests in two files (core/session-request-files.ts): what a day of them writes, and
 * that every way out of this store carries the long settled ones too.
 *
 * 2026-12-22, the live server: session-requests.json (1.15 MB, about 500 rows) was written whole
 * about 1,000 times in a day, 1.2 GB, once for each step of a request (asked, queued, delivered,
 * answered, its answer delivered), while nearly every row in it had been answered for hours.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-request-files'))

import { WALNUT_HOME } from '../../src/constants.js'
import { diskWritesSince, diskWritesTotals } from '../../src/core/observability/disk-writes.js'
import { REQUESTS_KIND } from '../../src/core/replication/kinds/requests.js'
import { REQUEST_SETTLED_MS } from '../../src/core/session-request-files.js'
import { MAX_REQUESTS } from '../../src/core/session-request-retention.js'
import {
  REQUESTS_FILE, clearReplyOutbox, createSessionRequest, getSessionRequest, listAllSessionRequests, markRequestsReached, noteAnswerDelivered,
  deletePendingRequest, restoreRequest, settleNotified, settleReplied, withdrawRequest, type SessionRequest,
} from '../../src/core/session-requests.js'
import { _resetJsonKeptForTesting } from '../../src/utils/json-kept.js'
import { LEAVE_AFTER_MS } from '../../src/utils/json-settled-rows.js'

const SETTLED_FILE = path.join(WALNUT_HOME, 'local', 'session-requests-settled.json')
const HOUR = 3600_000
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const words = (n: number) => 'The marina plan is checked and the ferry times are in it. '.repeat(Math.ceil(n / 58)).slice(0, n)
const inFile = (file: string): SessionRequest[] => (JSON.parse(fs.readFileSync(file, 'utf8')) as { requests: SessionRequest[] }).requests

/** An answered row of the size the live file's rows have (1.15 MB over about 500). */
function answered(i: number, at: number): SessionRequest {
  return {
    id: `rq-${String(i).padStart(12, '0')}`, fromSessionId: `asker-${i % 9}`, toSessionId: `worker-${i % 40}`, toTaskId: `task-${i % 40}`,
    preview: words(160), askText: words(600), status: 'replied', createdAt: new Date(at - 20 * 60_000).toISOString(), deadlineAt: at + HOUR,
    settledAt: new Date(at).toISOString(), answeredAt: new Date(at).toISOString(), reply: { result: words(1000), evidence: [words(120)] },
  }
}

/** One request, every write of it: asked, delivered, answered, the answer out, its outbox cleared. */
async function lifecycle(i: number): Promise<string> {
  const messageId = `qm-${i}`
  const r = await createSessionRequest({ fromSessionId: `asker-${i % 9}`, toSessionId: `worker-${i % 40}`, toTaskId: `task-${i % 40}`, text: words(700), messageId })
  await markRequestsReached([messageId])
  later(60_000)
  await settleReplied(r.id, { result: words(1000), evidence: [words(120)] }, undefined, undefined, () => ({
    to: 'asker', from: 'worker', messageId: `out-${i}`, busText: words(1200), enqueueText: words(1200), source: 'reply', at: new Date().toISOString(),
  }))
  await noteAnswerDelivered(r.id, { digest: `d${i}`, deliveredTo: 'asker' })
  await clearReplyOutbox(r.id, `out-${i}`)
  return r.id
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
})
afterEach(() => {
  vi.useRealTimers()
  _resetJsonKeptForTesting()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('what the reply requests write', () => {
  it('a day of 200 requests on a full store writes a fraction of the whole file each time', async () => {
    const start = Date.now()
    fs.writeFileSync(REQUESTS_FILE, `${JSON.stringify({ requests: Array.from({ length: MAX_REQUESTS }, (_, i) => answered(i, start - (MAX_REQUESTS - i) * 7 * 60_000)) }, null, 2)}\n`)
    const whole = fs.statSync(REQUESTS_FILE).size
    expect(whole).toBeGreaterThan(1_000_000)
    const mark = diskWritesTotals()
    for (let i = 0; i < 200; i++) { await lifecycle(1000 + i); later(24 * HOUR / 200 - 60_000) }
    const took = diskWritesSince(mark).filter((r) => /session-requests/.test(r.kind))
    const bytes = took.reduce((n, r) => n + r.bytes, 0)
    const writes = took.reduce((n, r) => n + r.writes, 0)
    expect(writes).toBeGreaterThanOrEqual(1000)
    // 1,000 whole files before.
    expect(bytes / (writes * whole), JSON.stringify(took)).toBeLessThan(0.2)
    // The cap is applied before the newest is added.
    expect((await listAllSessionRequests()).length).toBe(MAX_REQUESTS + 1)
  }, 120_000)
})

/** A store whose 30 long answered rows have left the live file, with the four that still wait for an answer in it. */
async function moved(): Promise<{ open: string; withdrawn: string; waiting: string[]; old: string[] }> {
  const at = Date.now() - 5 * HOUR
  fs.writeFileSync(REQUESTS_FILE, JSON.stringify({ requests: Array.from({ length: 30 }, (_, i) => answered(i, at)) }))
  const withdrawn = (await createSessionRequest({ fromSessionId: 'asker', toSessionId: 'worker', text: 'Check the ferry times' })).id
  await withdrawRequest(withdrawn)
  const told = (await createSessionRequest({ fromSessionId: 'asker', toSessionId: 'worker', text: 'Book the crane' })).id
  await settleNotified(told, 'completed')
  const overdue = (await createSessionRequest({ fromSessionId: 'asker', toSessionId: 'worker', text: 'Count the berths' })).id
  await settleNotified(overdue, 'timeout')
  const open = (await createSessionRequest({ fromSessionId: 'asker', toSessionId: 'worker', text: 'Plan the marina' })).id
  for (let i = 0; i < 40; i++) { later(REQUEST_SETTLED_MS); await createThenDrop() }
  const waiting = [withdrawn, told, overdue, open]
  expect(inFile(REQUESTS_FILE).map((r) => r.id)).toEqual(waiting)
  return { open, withdrawn, waiting, old: inFile(SETTLED_FILE).map((r) => r.id) }
}
async function createThenDrop(): Promise<void> {
  const r = await createSessionRequest({ fromSessionId: 'a', toSessionId: 'b', text: 'x' })
  await deletePendingRequest(r.id)
}

describe('the long settled requests are part of the store', () => {
  it('a read by id, the leader\'s copy rows and a second answer all reach them', async () => {
    const { withdrawn, waiting, old } = await moved()
    expect(old).toHaveLength(30)
    expect((await getSessionRequest(old[0]!))?.reply?.result).toHaveLength(1000)
    expect((await REQUESTS_KIND.rows()).map((r) => r.id).sort()).toEqual([...old, ...waiting].sort())
    // Its asker's task opened again: the ask waits again, in every read.
    expect((await restoreRequest(withdrawn))?.status).toBe('pending')
    expect((await getSessionRequest(withdrawn))?.status).toBe('pending')
    // A second answer finds the row and never settles it again.
    expect(await settleReplied(old[0]!, { result: 'Second' })).toBeNull()
  })

  it('an older Walnut, which knows the live file alone, still has every request that waits for an answer', async () => {
    const { open, waiting, old } = await moved()
    // What it does with the file: parse it, change a row, write `{ requests }` back.
    const rows = inFile(REQUESTS_FILE).map((r) => (r.id === open ? { ...r, status: 'replied' as const, settledAt: new Date().toISOString() } : r))
    fs.writeFileSync(REQUESTS_FILE, JSON.stringify({ requests: rows }, null, 2))
    expect((await getSessionRequest(open))?.status).toBe('replied')
    expect(await listAllSessionRequests()).toHaveLength(old.length + waiting.length)
  })

  it('leaves the live file whole until the settled file has held its rows long enough', async () => {
    const at = Date.now() - 5 * HOUR
    fs.writeFileSync(REQUESTS_FILE, JSON.stringify({ requests: Array.from({ length: 30 }, (_, i) => answered(i, at)) }))
    await createThenDrop()
    expect(inFile(SETTLED_FILE)).toHaveLength(30)
    later(LEAVE_AFTER_MS - 60_000)
    await createThenDrop()
    expect(inFile(REQUESTS_FILE)).toHaveLength(30)
    later(60_000)
    await createThenDrop()
    expect(inFile(REQUESTS_FILE)).toHaveLength(0)
  })
})
