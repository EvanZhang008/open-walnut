/**
 * What the threads route sends so a client tells whether a message of his still waits with no rule
 * of its own (`result_since`, additive, src/web/routes/org-threads-v1.ts; the rule is
 * src/core/org/still-waits.ts stillWaits, judged on the whole thread): the list read, its cut read
 * (answer_max, the phone's) and the single read carry it on holding words the node answered past,
 * never on a message a result filed for an earlier one ended (the queued-message race), never on
 * holding words nothing came after. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-still-waits-route'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let base = ''
let leadId = ''
const HOUR = 3600_000
const T0 = Date.now()
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString()
const HOLD = 'Looking into which bed gets the most sun, back with it soon.'
const RESULT = 'The north bed gets six hours of sun; the tomatoes go there and the beans beside them.'

type Row = OrgThread & { messages: Array<{ id: string; result_since?: true }> }

function fixture(): OrgThread[] {
  const card = (k: string, state: string, messages: object[]) => ({
    id: `th-0${k}0001`, title: `Garden ${k}`, titled: true, state, tasks: [],
    createdAt: iso(20 * HOUR), updatedAt: iso(HOUR), by: 'task:lead', messages,
  })
  return [
    // Holding words, then a later question of his answered with the result: the first no longer waits as he is told.
    card('a', 'answered', [
      { id: 'tm-0a000101', at: iso(19 * HOUR), text: 'where do the tomatoes go?', via: 'chat', answer: { text: HOLD, at: iso(19 * HOUR - 60_000), part: true, interim: true } },
      { id: 'tm-0a000102', at: iso(3 * HOUR), text: 'and the beans?', via: 'chat', answer: { text: RESULT, at: iso(HOUR), part: true } },
    ]),
    // He sent the second while the turn answering the first ran; that answer was filed after: the second still waits.
    card('b', 'working', [
      { id: 'tm-0b000101', at: iso(2 * HOUR), text: 'when do the beans go in?', via: 'chat', answer: { text: RESULT, at: iso(2 * HOUR - 90_000), part: true } },
      { id: 'tm-0b000102', at: iso(2 * HOUR - 30_000), text: 'and the peas?', via: 'chat' },
    ]),
    // Holding words nothing came after: they still wait.
    card('c', 'working', [
      { id: 'tm-0c000101', at: iso(2 * HOUR), text: 'is the pond pump worn?', via: 'chat', answer: { text: HOLD, at: iso(2 * HOUR - 60_000), part: true, interim: true } },
    ]),
  ] as unknown as OrgThread[]
}

beforeAll(async () => {
  leadId = (await ensureProjectLead('Garden')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: fixture() }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 60_000)

afterAll(async () => { await stopServer() })

const marks = (t: Row | undefined) => t!.messages.map((m) => m.result_since ?? false)

describe('the route says which messages of his no longer wait as he is told', () => {
  it('the list read, the cut read and the single read: only holding words the node answered past', async () => {
    for (const q of ['', '?open=1&answer_max=40']) {
      const { threads } = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads${q}`)).json()) as { threads: Row[] }
      expect(marks(threads.find((t) => t.id === 'th-0a0001')), q).toEqual([true, false])
      expect(marks(threads.find((t) => t.id === 'th-0b0001')), q).toEqual([false, false])
      expect(marks(threads.find((t) => t.id === 'th-0c0001')), q).toEqual([false])
    }
    const one = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/th-0a0001`)).json()) as { thread: Row }
    expect(marks(one.thread)).toEqual([true, false])
  })

  it('the mark is never stored: the node\'s own file carries none', async () => {
    const stored = await fs.readFile(path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`), 'utf8')
    expect(stored).not.toContain('result_since')
  })
})
