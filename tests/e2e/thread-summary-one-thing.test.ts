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
import { replyKeyOf } from '../../src/core/org/thread-reply-view.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'

let base = ''
let leadId = ''
const HOUR = 3600_000
const T0 = Date.now()
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString()
const FENCE = `The north fence is done: ${'every post is set in gravel and the wire is tight along the whole row. '.repeat(8).trim()}`
const NOTE = 'The first plan put the gate on the east side.'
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
    {
      id: 'th-b00003', title: 'The gate side', titled: true, state: 'answered', replyIs: 'reply',
      reply: `The gate goes on the west side.\n\n**Earlier on this card:** ${NOTE}`, replyAt: iso(HOUR), createdAt: iso(3 * HOUR), updatedAt: iso(HOUR), by: 'task:lead',
      messages: [{ id: 'tm-b0000301', at: iso(2 * HOUR), text: 'Which side for the gate?', via: 'chat', answer: { text: 'The gate goes on the west side.', at: iso(HOUR), part: true } }],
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

/** threads_reply_is_card in force, or not (with the card lines and one matter it needs). */
async function switches(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_reply_is_card: on, threads_reply_tag: on, threads_one_matter: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(on) }, { timeout: 5000 })
}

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

  it('a client\'s read sends the summary without its carried earlier note, the note in its own field; an agent\'s read, and every read with the switch off, keep the stored text', async () => {
    type Drawn = Row & { reply?: string; replyEarlier?: string; replyKey?: string }
    const list = async () => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads?open=1`)).json()) as { threads: Drawn[] }).threads.find((t) => t.id === 'th-b00003')!
    // The switch off: as stored, the note inside the summary (the card without the reply option draws it there).
    expect((await list()).reply).toContain(NOTE)
    await switches(true)
    const { threads } = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads?open=1&answer_max=40`)).json()) as { threads: Drawn[] }
    const gate = threads.find((t) => t.id === 'th-b00003')!
    expect(gate.reply).toBe('The gate goes on the west side.')
    expect(gate.replyEarlier).toBe(NOTE)
    expect(gate.replyKey).toBe(replyKeyOf(gate.reply))
    expect(gate.reply_of).toBe('tm-b0000301')
    const one = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/th-b00003`)).json()) as { thread: Drawn }
    expect(one.thread).toMatchObject({ reply: 'The gate goes on the west side.', replyEarlier: NOTE })
    const agent = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads`, { headers: { 'x-walnut-caller-sid': 'sid-not-a-session' } })).json()) as { threads?: Drawn[] }
    const stored = agent.threads?.find((t) => t.id === 'th-b00003')
    expect(stored?.reply).toContain(NOTE)
    // An agent's call with no session (a trigger script, a plugin job) says so by its kind: the stored text too (review F2).
    const job = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads?open=1`, { headers: { 'x-walnut-caller-kind': 'agent' } })).json()) as { threads?: Drawn[] }
    expect(job.threads?.find((t) => t.id === 'th-b00003')?.reply).toContain(NOTE)
    const jobOne = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/th-b00003`, { headers: { 'x-walnut-caller-kind': 'agent' } })).json()) as { thread: Drawn }
    expect(jobOne.thread.reply).toContain(NOTE)
    await switches(false)
    expect((await list()).reply).toContain(NOTE)
  })

  it('his press on the box of the summary that carries the earlier note, through the PATCH route: both read, and the card with nothing else on it closes', async () => {
    await switches(true)
    try {
      const read = async () => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/th-b00003`)).json()) as { thread: Row & { closed?: unknown } }).thread
      const before = await read()
      // The new web sends exactly the item of that box; an older client the same: the note has no item of its own.
      const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/th-b00003`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ack_answers: [{ id: 'tm-b0000301', at: before.messages[0]!.answer!.at }] }) })
      expect(res.status).toBe(200)
      const after = await read()
      expect(after.closed).toBeTruthy()
      // An item for the note alone is no item at all (review round 2 of 2026-12-06: the note has no read state of its own).
      const own = await fetch(`${base}/api/v1/tasks/${leadId}/threads/th-b00001`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ack_answers: [{ id: 'earlier', at: before.replyAt }] }) })
      expect(own.status).toBe(400)
    } finally {
      // Off whatever happened above, so a failure here never fails the next case too (review round 3, F13).
      await switches(false)
    }
  })

  it('a summary that is an answer he read is read: the card is not listed for him', async () => {
    const { threads } = (await (await fetch(`${base}/api/v1/tasks/${leadId}/threads?open=1`)).json()) as { threads: Row[] }
    expect(threads.find((t) => t.id === 'th-b00001')!.shown).toBe(false)
  })
})
