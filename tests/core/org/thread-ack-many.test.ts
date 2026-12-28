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
import { ACK_ANSWERS_MAX, ackAnswerOn, ackAnswersOn, parseAckAnswers } from '../../../src/core/org/thread-answer-ack.js'
import { cardsWorkedOut, exchangesWorkedOut, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { ACK_REPLIES_MAX, parseAckReplies, requestsOf } from '../../../src/core/org/thread-requests.js'
import { unrecordedOf } from '../../../src/core/org/thread-unrecorded.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _setRacyMsForTest } from '../../../src/utils/json-kept.js'

const NODE = 'node-ack-many', MANY = 66
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { threads_ack_stays: true } })
    _resetThreadsBackendForTesting(db)
    // A file written under 100 ms ago is read, never kept, so the work counted below hung on how long the host took to get to the press.
    _setRacyMsForTest(0)
  })
  afterAll(async () => {
    _setRacyMsForTest(null)
    _resetThreadsBackendForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  /** A card with MANY questions of his, each answered and none read. */
  async function manyAnswered(many = MANY) {
    const first = await store.fileThreadMessage(NODE, { text: 'Is bed 1 dug?', via: 'chat', at: ago(300) })
    const ids = [first.message.id]
    for (let i = 1; i < many; i++) ids.push((await store.fileThreadMessage(NODE, { text: `Is bed ${i + 1} dug?`, via: 'chat', at: ago(300 - i), threadId: first.thread.id })).message.id)
    await store.setThreadAnswers(NODE, new Map(ids.map((id, i) => [id, { text: `Bed ${i + 1} is dug and raked.`, at: ago(200 - i) }])))
    return first.thread.id
  }
  const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
  const unread = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies).filter((r) => !r.acted).length

  // As the page sends it, through what the route takes.
  const pressOf = (t: Awaited<ReturnType<typeof read>>, how: string) => (how === 'by its answers'
    ? { ack_answers: parseAckAnswers(t.messages.map((m) => ({ id: m.id, at: m.answer!.at })))! }
    : how === 'by its replies' ? { ack_replies: parseAckReplies(requestsOf(t).flatMap((r) => r.replies.map((x) => ({ req: r.no, name: x.name }))))! }
      : { ack_answers: parseAckAnswers(requestsOf(t).flatMap((r) => r.replies.map((x) => ({ id: x.id, at: x.at }))))! })

  // 2026-12-26: each name built the card anew, before the write and again under its lock, so 200 names held the server 2.5 s.
  it.each(['by its answers', 'by its replies', 'by the ids of its replies'])('a press builds the card as often for forty names as for ten, named %s, and so does its Undo', async (how) => {
    const works = async (many: number) => {
      const id = await manyAnswered(many), named = pressOf(await read(id), how)
      expect(Object.values(named)[0]).toHaveLength(many)
      const count = async (act: () => Promise<unknown>) => { const was = [cardsWorkedOut(), exchangesWorkedOut()]; await act(); return [cardsWorkedOut() - was[0]!, exchangesWorkedOut() - was[1]!] }
      const press = await count(() => store.patchThread(NODE, id, named, 'human'))
      expect(await unread(id)).toBe(0)
      const rec = (await read(id)).ackUndo!.at(-1)!
      const undo = await count(() => store.patchThread(NODE, id, { unack: { at: rec.at, boxes: [...rec.boxes] } }, 'human'))
      expect(await unread(id)).toBe(many)
      return { press, undo }
    }
    const ten = await works(10)
    expect(ten.press[0], 'the count counts').toBeGreaterThan(0)
    expect(await works(40)).toEqual(ten)
  })

  it.each(['by its answers', 'by its replies'])('one press reads all of them, named %s, and its one Undo brings them all back', async (how) => {
    const id = await manyAnswered(), t = await read(id)
    expect(await unread(id)).toBe(MANY)
    const named = pressOf(t, how)
    expect(Object.values(named)[0]).toHaveLength(MANY)
    const pressed = await store.patchThread(NODE, id, named, 'human')
    expect(await unread(id)).toBe(0)
    const rec = pressed.ackUndo!.at(-1)!
    expect(pressed.ackUndo).toHaveLength(1)
    await store.patchThread(NODE, id, { unack: { at: rec.at, boxes: [...rec.boxes] } }, 'human')
    expect(await unread(id)).toBe(MANY)
  })

  // 2026-12-27: the box's replies were read, and the answer kept on his message with no reply of its own was left unread, named by nobody.
  it('a press on his message as of a later time reads the answer kept there with no reply of its own too, once, and its Undo brings it back', async () => {
    const id = await manyAnswered(1), t = await read(id), m = t.messages[0]!
    const row = (n: number) => ({ id: `rp-0000000000a${n}`, n, name: `A${n}`, kind: 'answer', text: `Row ${n} is dug.`, at: ago(150), filedAt: ago(150), from: 'summary', placed: true })
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [{ ...t, messages: [{ ...m, replies: [row(1), row(2)] }] }] as never }, out: null }))
    const asksHim = async () => { const now = await read(id); return [...requestsOf(now).flatMap((r) => r.replies).filter((r) => !r.acted), ...unrecordedOf(now as never).filter((u) => !u.read)].map((x) => x.text).sort() }
    const all = [m.answer!.text, 'Row 1 is dug.', 'Row 2 is dug.']
    expect(await asksHim()).toEqual(all)
    const pressed = await store.patchThread(NODE, id, { ack_answers: [{ id: m.id, at: ago(1) }] }, 'human')
    expect(await asksHim()).toEqual([])
    const rec = pressed.ackUndo!.at(-1)!
    await store.patchThread(NODE, id, { unack: { at: rec.at, boxes: [...rec.boxes] } }, 'human')
    expect(await asksHim()).toEqual(all)
  })

  // 2026-12-26 review: the store cut a press at so many replies and said nothing of the rest.
  it('a box that holds more replies than one press reads: the rest is named back unread, the card stays, and the next press reads it', async () => {
    const over = 3, id = await manyAnswered(1), t = await read(id), m = t.messages[0]!
    // The answer kept on his message is the first of those replies: words no reply holds would be filed as one more, unread (thread-unrecorded-write.ts).
    const said = ago(150)
    const full = { ...t, messages: [{ ...m, answer: { ...m.answer!, text: 'Row 1 is dug.', at: said }, replies: Array.from({ length: ACK_REPLIES_MAX + over }, (_, i) => ({ id: `rp-${String(i).padStart(12, '0')}`, n: i + 1, name: `A${i + 1}`, kind: 'answer', text: `Row ${i + 1} is dug.`, at: said, filedAt: said, from: i ? 'summary' : 'answer', placed: true })) }] }
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [full] as never }, out: null }))
    const all = await unread(id)
    expect(all).toBeGreaterThan(ACK_REPLIES_MAX)
    const press = async () => {
      const told: Array<{ id: string; code: string }> = []
      await store.patchThread(NODE, id, { ack_answers: [{ id: m.id, at: ago(1) }] }, 'human', undefined, { told: (s) => told.push(...s) })
      return told
    }
    const told = await press()
    expect(told.map((x) => x.code)).toEqual(Array.from({ length: all - ACK_REPLIES_MAX }, () => 'too_many'))
    expect(new Set(told.map((x) => x.id)).size, 'each by its own name').toBe(told.length)
    expect(await unread(id), 'the named ones are still his to read').toBe(told.length)
    expect((await read(id)).closed, 'the card does not end on it').toBeFalsy()
    expect(await press()).toEqual([])
    expect(await unread(id)).toBe(0)
  })
})

it('still refuses a press that names more than any card holds', () => {
  expect(parseAckAnswers(Array.from({ length: ACK_ANSWERS_MAX + 1 }, () => ({ id: 'tm-a70001', at: ago(1) })))).toBeNull()
  expect(parseAckReplies(Array.from({ length: ACK_REPLIES_MAX + 1 }, () => ({ req: 1, name: 'A1' })))).toBeNull()
})

it('one name sent many times in a press counts once', () => {
  expect(parseAckAnswers(Array.from({ length: ACK_ANSWERS_MAX }, () => ({ id: 'tm-a70001', at: '2026-12-26T16:00:00.000Z' })))).toHaveLength(1)
})

/** What one press names of a thread is read exactly as if each name were pressed after the one before it. */
describe('a press of several names reads what those presses one by one read', () => {
  const T = (min: number) => new Date(Date.UTC(2026, 11, 10, 12, min)).toISOString()
  const q = (n: number, said: Partial<NonNullable<ViewMessage['answer']>> | null, more: Partial<ViewMessage> = {}): ViewMessage => ({ id: `tm-b0000${n}`, at: T(n), text: `Is bed ${n} dug?`, ...(said ? { answer: { at: T(10 + n), text: `Bed ${n} is dug.`, ...said } } : {}), ...more }) as ViewMessage
  // All asked before the first answer, so no message of his reads one; two of them share an answer.
  const seven = [q(1, {}), q(2, { at: T(13), text: 'Both are dug.' }), q(3, { at: T(13), text: 'Both are dug.' }), q(4, { interim: true, text: 'On it.' } as never), q(5, null), q(6, {}), q(7, {}, { readAt: T(20) })]
  const threads: Array<[string, Partial<ViewThread>]> = [
    ['with no known mark', { messages: seven }],
    ['read up to the third by an old known mark', { messages: seven.map(({ readAt: _r, ...m }) => m) as ViewMessage[], known: { through: 'tm-b00003', at: T(13), by: 'node' } as never }],
    ['an old known mark from before one of them was answered', { messages: seven.map(({ readAt: _r, ...m }) => m) as ViewMessage[], known: { through: 'tm-b00007', at: T(12), by: 'node' } as never }],
  ]
  it.each(threads)('%s', (_name, over) => {
    const t = { id: 'th-b0000001', state: 'answered', createdAt: T(0), updatedAt: T(15), ...over } as unknown as ViewThread & { id: string }
    const all = t.messages.map((m) => ({ id: m.id, at: m.answer?.at ?? T(1) }))
    const orders = [all, [...all].reverse(), [all[2]!, all[1]!, { ...all[5]!, at: T(1) }, all[5]!, all[5]!, { id: 'tm-ffffff', at: T(1) }, all[0]!, all[6]!]]
    for (const seen of orders) {
      let cur = t
      const answers: string[] = [], skipped: string[] = []
      for (const s of seen) {
        const one = ackAnswerOn(cur, s.id, T(30), undefined, s.at)
        if (one.ok) { cur = { ...cur, messages: one.messages }; answers.push(one.answer.text) } else skipped.push(`${s.id} ${one.code}`)
      }
      expect(answers.length, 'something is read').toBeGreaterThan(1)
      const press = ackAnswersOn(t, seen, T(30))
      if (!press.ok) throw new Error(press.message)
      expect({ messages: press.messages, answers: press.answers.map((a) => a.text), skipped: press.skipped.map((x) => `${x.id} ${x.code}`) }).toEqual({ messages: cur.messages, answers, skipped })
    }
  })
})
