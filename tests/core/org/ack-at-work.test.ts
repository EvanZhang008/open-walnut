/**
 * An unread answer reads on its own whatever the card's state (threads_reply_is_card, UI fixes after
 * the proof, U1): his Acknowledge of one entry on a card still at work (working, pending, new) is
 * taken, by `ack_answer` with its time or by `ack_answers`, and changes nothing else: the state, the
 * question still owed on holding words, and the node's reply clock stay as they were. With the switch
 * off the same write is what it was. The store runs on a temp home. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ack-at-work'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { threadOverdue, REPLY_DUE_MS } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'node-ack-at-work'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000e00001'
const HOLD = 'Checking the timber yard now.'
/** Two answered questions and a third on holding words, the card in `state`. */
const card = (state: string) => ({
  id: ID, title: 'Fence posts', titled: true, createdAt: at(0), updatedAt: at(14), state, reply: 'Cedar every two metres.', replyAt: at(12), replyIs: 'reply',
  messages: [
    { id: 'tm-e00001', at: at(1), text: 'Which wood for the posts?', via: 'chat', answer: { text: 'Cedar.', at: at(3), part: true } },
    { id: 'tm-e00002', at: at(4), text: 'How far apart?', via: 'chat', readsNothing: true, answer: { text: 'Cedar every two metres.', at: at(12), part: true } },
    { id: 'tm-e00003', at: at(13), text: 'Where do we buy them?', via: 'chat', readsNothing: true, answer: { text: HOLD, at: at(14), part: true, interim: true } },
  ],
})
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const clock = (t: Parameters<typeof threadOverdue>[0]) => threadOverdue(t, Date.parse(at(13)) + REPLY_DUE_MS + 60_000)?.since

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

describe.each(['working', 'pending', 'new'])('a card in state %s', (state) => {
  it('ack_answer with its time reads that answer and changes nothing else', async () => {
    inForce(true)
    await seed([card(state)])
    const before = (await store.readThreads(NODE)).threads[0]!
    const t = await store.patchThread(NODE, ID, { ack_answer: 'tm-e00001', ack_answer_at: at(3) }, 'human')
    expect(t.messages.map((m) => !!m.readAt)).toEqual([true, false, false])
    expect(t.state).toBe(state)
    expect(t.closed).toBeUndefined()
    expect(t.messages[2]!.answer).toMatchObject({ text: HOLD, interim: true })
    expect(clock(t)).toBe(clock(before))
    expect(clock(t)).toBe(at(13))
  })

  it('ack_answers of both answers: read, the card stays as it was', async () => {
    inForce(true)
    await seed([card(state)])
    const t = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'tm-e00001', at: at(3) }, { id: 'tm-e00002', at: at(12) }] }, 'human')
    expect(t.messages.map((m) => !!m.readAt)).toEqual([true, true, false])
    expect(t.state).toBe(state)
    expect(t.closed).toBeUndefined()
  })
})

describe('with the switch off', () => {
  it('the same write on a working card reads the answer and leaves the state', async () => {
    // Off, a later message of his reads the answer before it already (no reading-nothing mark): one question alone.
    const one = card('working')
    await seed([{ ...one, messages: one.messages.slice(0, 1) }])
    const t = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'tm-e00001', at: at(3) }] }, 'human')
    expect(t.messages[0]!.readAt).toBeTruthy()
    expect(t.state).toBe('working')
    expect(t.closed).toBeUndefined()
  })
})
