/**
 * One press on a card with more unread answers than an Acknowledge used to take (50): "Acknowledge all" of a card with 66
 * was refused whole, and one that named its messages read 50 of the replies and dropped the rest without a word
 * (2026-12-26). It is one write, so the card greys once and its one Undo brings every answer back. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-ack-many'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { ACK_ANSWERS_MAX, parseAckAnswers } from '../../../src/core/org/thread-answer-ack.js'
import { ACK_REPLIES_MAX, parseAckReplies, requestsOf } from '../../../src/core/org/thread-requests.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { updateConfig } from '../../../src/core/config-manager.js'

const NODE = 'node-ack-many', MANY = 66
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { threads_ack_stays: true } })
    _resetThreadsBackendForTesting(db)
    setThreadsRequests(true)
  })
  afterAll(async () => {
    setThreadsRequests(false)
    _resetThreadsBackendForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  /** A card with MANY questions of his, each answered and none read. */
  async function manyAnswered() {
    const first = await store.fileThreadMessage(NODE, { text: 'Is bed 1 dug?', via: 'chat', at: ago(300) })
    const ids = [first.message.id]
    for (let i = 1; i < MANY; i++) ids.push((await store.fileThreadMessage(NODE, { text: `Is bed ${i + 1} dug?`, via: 'chat', at: ago(300 - i), threadId: first.thread.id })).message.id)
    await store.setThreadAnswers(NODE, new Map(ids.map((id, i) => [id, { text: `Bed ${i + 1} is dug and raked.`, at: ago(200 - i) }])))
    return first.thread.id
  }
  const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
  const unread = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies).filter((r) => !r.acted).length

  it.each(['by its answers', 'by its replies'])('one press reads all of them, named %s, and its one Undo brings them all back', async (how) => {
    const id = await manyAnswered(), t = await read(id)
    expect(await unread(id)).toBe(MANY)
    // As the page sends it, through what the route takes.
    const named = how === 'by its answers'
      ? { ack_answers: parseAckAnswers(t.messages.map((m) => ({ id: m.id, at: m.answer!.at })))! }
      : { ack_replies: parseAckReplies(requestsOf(t).flatMap((r) => r.replies.map((x) => ({ req: r.no, name: x.name }))))! }
    expect(Object.values(named)[0]).toHaveLength(MANY)
    const pressed = await store.patchThread(NODE, id, named, 'human')
    expect(await unread(id)).toBe(0)
    const rec = pressed.ackUndo!.at(-1)!
    expect(pressed.ackUndo).toHaveLength(1)
    await store.patchThread(NODE, id, { unack: { at: rec.at, boxes: [...rec.boxes] } }, 'human')
    expect(await unread(id)).toBe(MANY)
  })
})

it('still refuses a press that names more than any card holds', () => {
  expect(parseAckAnswers(Array.from({ length: ACK_ANSWERS_MAX + 1 }, () => ({ id: 'tm-a70001', at: ago(1) })))).toBeNull()
  expect(parseAckReplies(Array.from({ length: ACK_REPLIES_MAX + 1 }, () => ({ req: 1, name: 'A1' })))).toBeNull()
})

it('one name sent many times in a press counts once: each builds the card anew', () => {
  expect(parseAckAnswers(Array.from({ length: ACK_ANSWERS_MAX }, () => ({ id: 'tm-a70001', at: '2026-12-26T16:00:00.000Z' })))).toHaveLength(1)
})
