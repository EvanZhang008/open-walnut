/**
 * A card that owes him an answer never reads finished (threads_reply_is_card, the last item of
 * review round 3). An answered card with a question of his on holding words: after his Acknowledge
 * reads every answer it draws, only the owed question is left, so the store writes it back to
 * `working` in that same write (thread-answer-ack.ts ackLeavesOwed, threads-store.ts ackLastIsClose),
 * and the node's reply clock runs from the held question's time. With the switch off nothing
 * changes. The store runs on a temp home. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-held-owed-not-finished'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { ackAnswersOn, ackLeavesOwed } from '../../../src/core/org/thread-answer-ack.js'
import { threadOverdue, REPLY_DUE_MS } from '../../../src/core/org/thread-view.js'
import { threadRecheckBody, threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'node-held-owed'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000b00001'
const HOLD = 'Checking the farm shop now; back with it shortly.'
/** Case S: q2 answered by an answered part, then q1 asked and held by a working part, the thread answered. (A held question from before an answer the node gave is answered by it: thread-status5.ts coveredIn.) */
const caseS = (state = 'answered') => ({
  id: ID, title: 'Hinge pins', titled: true, createdAt: at(0), updatedAt: at(12), state, reply: 'The farm shop has them.', replyAt: at(3), replyIs: 'reply',
  messages: [
    { id: 'tm-b00002', at: at(1), text: 'Where do we get them?', via: 'chat', answer: { text: 'The farm shop has them.', at: at(3), part: true } },
    { id: 'tm-b00001', at: at(10), text: 'How long are the hinge pins?', via: 'chat', readsNothing: true, answer: { text: HOLD, at: at(12), part: true, interim: true } },
  ],
})
const PLAIN = () => ({ ...caseS(), messages: caseS().messages.map((m) => ({ ...m, answer: { text: m.answer.text, at: m.answer.at } })) })

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => inForce(false))
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his Acknowledge leaves only the owed question: the card is worked on again', () => {
  it('Acknowledge of the card (close: acked): the answer is read, nothing closes, the state is working', async () => {
    inForce(true)
    await seed([caseS()])
    const t = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    expect(t.closed).toBeUndefined()
    expect(t.state).toBe('working')
    expect(t.messages.map((m) => !!m.readAt)).toEqual([true, false])
    expect(t.messages[1]!.answer).toMatchObject({ text: HOLD, interim: true })
  })

  it('Acknowledge all (ack_answers): the same write sets working', async () => {
    inForce(true)
    await seed([caseS()])
    const t = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'tm-b00002', at: at(3) }] }, 'human')
    expect(t.state).toBe('working')
    expect(t.closed).toBeUndefined()
  })

  it('a done card (answered with a done line) goes back to working too, its done line gone', async () => {
    inForce(true)
    await seed([{ ...caseS(), doneAt: at(12) }])
    const t = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    expect(t.state).toBe('working')
    expect(t.doneAt).toBeUndefined()
  })

  it('an answer still unread on it keeps the state', async () => {
    inForce(true)
    const three = caseS()
    three.messages.push({ id: 'tm-b00003', at: at(2), text: 'And the washers?', via: 'chat', answer: { text: 'Those too.', at: at(4), part: true } } as never)
    await seed([three])
    const t = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'tm-b00002', at: at(3) }] }, 'human')
    expect(t.state).toBe('answered')
  })

  it('the rule (pure): owed only when everything else is read and a question is held', () => {
    inForce(true)
    const t = caseS() as never
    const acked = ackAnswersOn(t, [{ id: 'tm-b00002', at: at(3) }], at(20))
    expect(acked.ok && acked.last).toBe(false)
    expect(ackLeavesOwed(caseS(), acked as never)).toBe(true)
    expect(ackLeavesOwed(caseS('needs'), acked as never)).toBe(false)
  })

  it('after it, the node is reminded of the held question by its words, the clock from when he asked it', async () => {
    inForce(true)
    await seed([caseS()])
    const t = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    const now = Date.parse(at(10)) + REPLY_DUE_MS + 60_000
    const o = threadOverdue(t, now)
    expect(o).toMatchObject({ why: 'reply', since: at(10), holding: true })
    const due = threadsDueRecheck([t], now)
    expect(due.map((d) => d.thread.id)).toEqual([ID])
    expect(threadRecheckBody(due, now)).toContain('his question "How long are the hinge pins?" has only your holding words')
  })
})

describe('with the switch off nothing changes', () => {
  it('Acknowledge of an answered card closes it as before', async () => {
    await seed([PLAIN()])
    const t = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    expect(t.closed?.how).toBe('acked')
    expect(t.state).toBe('answered')
  })

  it('ack_answers of the last answer closes it as before, the state as it was', async () => {
    await seed([PLAIN()])
    const t = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'tm-b00001', at: at(12) }] }, 'human')
    expect(t.closed?.how).toBe('acked')
    expect(t.state).toBe('answered')
  })

  it('the reply clock of a card with no held question runs from its last word, as before', () => {
    const t = { ...PLAIN(), state: 'working' }
    const o = threadOverdue(t as never, Date.parse(at(12)) + REPLY_DUE_MS + 60_000)
    expect(o?.since).toBe(at(12))
  })
})
