/**
 * One reply is one thing on the card, for every client (2026-12-05, the user on his phone: "why is
 * this duplicated? the same thing in two places"; a card with one question and its answer showed the
 * answer and, under it, "<lead>'s update" with the same words). The phone reads the list with
 * `answer_max` and decides itself whether the summary is one of the answers, by comparing texts: the
 * answer the summary is was cut (it was neither unread nor the card's own summary exchange), so the
 * compare failed and the summary became a box of its own. The server now
 *   1. never cuts the answer the summary is (holding words too), and
 *   2. says which entry it is (`reply_of`: his first message of that exchange), judged on the whole
 *      texts, in the list read and the single read, so no client compares cut copies;
 *   3. a summary that is an answer he read is read (summaryHost): such a card is not listed again.
 * Invented orchard data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-summary-one-thing'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let base = ''
let leadId = ''
const HOUR = 3600_000
const T0 = Date.now()
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString()
const FENCE = `The north fence is done: ${'every post is set in gravel and the wire is tight along the whole row. '.repeat(8).trim()}`
const HOLD = `Still looking at the gate hinges: ${'the old ones are rusted through and I am checking which size the farm shop has in stock. '.repeat(4).trim()}`

type Row = OrgThread & { shown: boolean; reply_of?: string; messages: Array<{ id: string; answer?: { text: string; clipped?: true } }> }

/** The summary is the answer of the FIRST of two exchanges, both read; and a card whose summary is its holding words. */
function fixture(): OrgThread[] {
  return [
    {
      id: 'th-b00001', title: 'The north fence', titled: true, state: 'answered', replyIs: 'reply',
      reply: FENCE, replyAt: iso(HOUR), createdAt: iso(5 * HOUR), updatedAt: iso(HOUR), by: 'task:lead',
      messages: [
        { id: 'tm-b0000101', at: iso(4 * HOUR), text: 'Is the north fence done?', via: 'chat', readAt: iso(30 * 60_000), answer: { text: FENCE, at: iso(HOUR), part: true } },
        { id: 'tm-b0000102', at: iso(3 * HOUR), text: 'And the gate?', via: 'chat', readAt: iso(30 * 60_000), answer: { text: 'The gate swings freely now.', at: iso(2 * HOUR), part: true } },
      ],
    },
    {
      id: 'th-b00002', title: 'Gate hinges', titled: true, state: 'working', replyIs: 'reply',
      reply: HOLD, replyAt: iso(HOUR), createdAt: iso(3 * HOUR), updatedAt: iso(HOUR), by: 'task:lead',
      messages: [{ id: 'tm-b0000201', at: iso(2 * HOUR), text: 'Which hinges for the gate?', via: 'chat', readAt: iso(30 * 60_000), answer: { text: HOLD, at: iso(HOUR), part: true, interim: true } }],
    },
  ] as OrgThread[]
}

beforeAll(async () => {
  leadId = (await ensureProjectLead('Orchard')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: fixture() }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 60_000)

afterAll(async () => { await stopServer() })

describe('the summary and the answer it is are one entry, for every client', () => {
  it('the cut list read keeps that answer whole and names it (reply_of); holding words too', async () => {
    const { threads } = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads?open=1&answer_max=40`)).json()) as { threads: Row[] }
    const fence = threads.find((t) => t.id === 'th-b00001')!
    expect(fence.reply_of).toBe('tm-b0000101')
    expect(fence.messages[0]!.answer).toMatchObject({ text: FENCE })
    expect(fence.messages[0]!.answer!.clipped).toBeUndefined()
    // The other answer, read and not the summary, is still cut as before.
    expect(fence.messages[1]!.answer!.text.length).toBeLessThanOrEqual(41)
    const hinges = threads.find((t) => t.id === 'th-b00002')!
    expect(hinges.reply_of).toBe('tm-b0000201')
    expect(hinges.messages[0]!.answer).toMatchObject({ text: HOLD })
    expect(hinges.messages[0]!.answer!.clipped).toBeUndefined()
  })

  it('the whole list read and the single read carry the same fact', async () => {
    const { threads } = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads`)).json()) as { threads: Row[] }
    expect(threads.find((t) => t.id === 'th-b00001')!.reply_of).toBe('tm-b0000101')
    const one = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/th-b00001`)).json()) as { thread: Row }
    expect(one.thread.reply_of).toBe('tm-b0000101')
  })

  it('a summary that is an answer he read is read: the card is not listed for him', async () => {
    const { threads } = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads?open=1`)).json()) as { threads: Row[] }
    expect(threads.find((t) => t.id === 'th-b00001')!.shown).toBe(false)
  })
})
