/**
 * What the threads route sends so a client draws a held question the result of its request answered
 * as answered, with no rule of its own (`hold_replaced`, src/web/routes/org-threads-v1.ts; the rule is
 * src/core/org/thread-answer-facts.ts holdReplaced, asked of every message, a hand-off row that is no
 * holding part too): the list read, its cut read and the single read carry it where a later result
 * names the request the hand-off made, never where the result is another request's; and a row stored
 * before rows named their requests is read against the request record first (thread-handed-settle.ts):
 * its result fills it. Invented bakery data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-handed-result-route'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { REQUESTS_FILE, createSessionRequest, settleReplied } from '../../src/core/session-requests.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let base = ''
let leadId = ''
const HOUR = 3600_000
const T0 = Date.now()
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString()
const HOLD = 'Handed to the oven task, it is checking the thermostat.'
const RESULT = 'The thermostat was replaced; the oven holds 220 degrees and bakes rye as well.'

type Row = OrgThread & { messages: Array<{ id: string; hold_replaced?: true }> }

const RQ = 'rq-0000000a0001'
const LEAD_SID = 'sess-route-bakery-lead'
function fixture(): OrgThread[] {
  const thread = (k: string, tasks: string[], hold: object, resultOfAsks?: string[]) => ({
    id: `th-0${k}0001`, title: `Oven ${k}`, titled: true, state: 'answered', replyIs: 'reply', tasks,
    reply: RESULT, replyAt: iso(HOUR), lineState: iso(HOUR), createdAt: iso(20 * HOUR), updatedAt: iso(HOUR), by: 'task:lead',
    messages: [
      { id: `tm-0${k}000101`, at: iso(19 * HOUR), text: 'when will the oven work again?', via: 'chat', answer: { text: HOLD, at: iso(19 * HOUR - 60_000), handedTo: ['task-oven'], ...hold } },
      { id: `tm-0${k}000102`, at: iso(19 * HOUR - 9 * 60_000), text: 'and can it bake rye too?', via: 'chat', answer: { text: RESULT, at: iso(HOUR), part: true, ...(resultOfAsks ? { resultOfAsks } : {}) } },
    ],
  })
  const held = { part: true, interim: true, handedAsks: [RQ] }
  return [
    // The result of the request the hand-off made.
    thread('a', ['task-oven'], held, [RQ]),
    // The result of another request.
    thread('b', ['task-oven', 'task-flour'], held, ['rq-0000000b0001']),
    // The reported card as stored: its row names no request.
    thread('c', ['task-oven'], { part: true, interim: true }),
    // A hand-off row that is no holding part (a whole reply that handed on), then the result of its request.
    thread('d', ['task-oven'], { handedAsks: [RQ] }, [RQ]),
    // Stored before rows named their requests: the node's own request in that turn, answered hours before the result.
    thread('e', ['task-oven'], { part: true, interim: true, sid: LEAD_SID }),
  ] as unknown as OrgThread[]
}

beforeAll(async () => {
  leadId = (await ensureProjectLead('Bakery')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: fixture() }))
  // Its record, dated as that turn made it and the task answered it (thread 'e').
  const rq = await createSessionRequest({ fromSessionId: LEAD_SID, toTaskId: 'task-oven', text: 'check the oven thermostat' })
  await settleReplied(rq.id)
  const store = JSON.parse(await fs.readFile(REQUESTS_FILE, 'utf8')) as { requests: Array<{ id: string; createdAt: string; settledAt?: string }> }
  for (const r of store.requests) if (r.id === rq.id) { r.createdAt = iso(19 * HOUR - 30_000); r.settledAt = iso(10 * HOUR) }
  await fs.writeFile(REQUESTS_FILE, JSON.stringify(store))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 60_000)

afterAll(async () => { await stopServer() })

const marks = (t: Row | undefined) => t!.messages.map((m) => m.hold_replaced ?? false)

describe('the route says which held words a later result replaced', () => {
  it('the list read, the cut read and the single read: only where the result names the request', async () => {
    for (const q of ['', '?open=1&answer_max=40']) {
      const { threads } = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads${q}`)).json()) as { threads: Row[] }
      expect(marks(threads.find((t) => t.id === 'th-0a0001')), q).toEqual([true, false])
      expect(marks(threads.find((t) => t.id === 'th-0b0001')), q).toEqual([false, false])
      expect(marks(threads.find((t) => t.id === 'th-0c0001')), q).toEqual([false, false])
      expect(marks(threads.find((t) => t.id === 'th-0d0001')), q).toEqual([true, false])
      // Read against its record before the read: the result fills the handed question, one answer under both.
      const e = threads.find((t) => t.id === 'th-0e0001')!
      expect(e.messages.map((m) => (m as { answer?: { text?: string } }).answer?.text), q).toEqual([RESULT, RESULT])
    }
    const one = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/th-0a0001`)).json()) as { thread: Row }
    expect(marks(one.thread)).toEqual([true, false])
  })
})
