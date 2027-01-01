/**
 * Acknowledging one answer (experiment threads_reply_is_card, phase 2; src/core/org/thread-answer-ack.ts,
 * the thread's `ack_answer`): that exchange reads as of now and leaves the card, the others stay;
 * on the last unread entry of an answered thread the store does what his Acknowledge of the card
 * does; a decision keeps its ask and options; an id the thread does not answer is refused; a node
 * writes it only on his word. The store runs on a temp home, the threads seeded as the write side
 * files a reply's part under his messages.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-answer-ack'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { ackAnswerOn } from '../../../src/core/org/thread-answer-ack.js'
import { cardView, type ViewThread } from '../../../src/core/org/thread-view.js'
import { named } from '../../../src/core/org/which-message-name.js'

const NODE = 'node-answer-ack'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type M = { id: string; at: string; text: string; via: 'chat'; answer?: { text: string; at: string }; readAt?: string }
const msg = (id: string, min: number, text: string, answer?: string, answerMin = min + 1): M => ({ id, at: at(min), text, via: 'chat', ...(answer ? { answer: { text: answer, at: at(answerMin) } } : {}) })
// Three questions typed apart before any answer came, each answered by its own reply's part (a
// message he sends after he could read an answer is his reaction to it, thread-view.ts exchangesOf).
const THREE: M[] = [msg('tm-a00001', 0, 'Which gates need hinges?', 'The north gate needs two.', 10), msg('tm-a00002', 1, 'Where do we get them?', 'The farm shop, on Thursday.', 15), msg('tm-a00003', 2, 'Order them then.', 'Ordered for Thursday.', 21)]
const base = { id: 'th-000000a00001', title: 'Gate hinges', titled: true, createdAt: at(0), updatedAt: at(21), reply: 'Ordered for Thursday.', replyAt: at(21), replyIs: 'reply' as const }

async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const now = async (id = base.id) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const entryKeys = (t: object) => cardView(t as ViewThread, new Set(), { reply: true }).entries!.map((e) => e.key)

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the one rule (pure)', () => {
  // As the store hands it out: its words say which message they are.
  const t = named({ ...base, messages: THREE })
  it('reads only that exchange, and says whether it was the last entry', () => {
    const r = ackAnswerOn(t, 'tm-a00002', at(30))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.messages.map((m) => m.readAt ?? null)).toEqual([null, at(30), null])
    expect(r.last).toBe(false)
    expect(entryKeys({ ...t, messages: r.messages })).toEqual(['tm-a00001', 'tm-a00003'])
    const one = { ...t, messages: t.messages.map((m) => (m.id === 'tm-a00003' ? m : { ...m, readAt: at(25) })) }
    const last = ackAnswerOn(one, 'tm-a00003', at(30))
    expect(last.ok && last.last).toBe(true)
  })
  it('refuses a message not on the thread, one with no answer, and an answer read already', () => {
    expect(ackAnswerOn(t, 'tm-ffffff', at(30))).toMatchObject({ ok: false, code: 'no_message', status: 404 })
    expect(ackAnswerOn({ ...t, messages: [...THREE, msg('tm-a00004', 3, 'And the latch?')] }, 'tm-a00004', at(50))).toMatchObject({ ok: false, code: 'no_answer', status: 409 })
    const read = { ...t, messages: THREE.map((m, i) => (i === 0 ? { ...m, readAt: at(12) } : m)) }
    expect(ackAnswerOn(read, 'tm-a00001', at(30))).toMatchObject({ ok: false, code: 'already_read' })
  })
  it('a known mark from before read times keeps every answer it covered read', () => {
    const legacy = { ...t, known: { through: 'tm-a00001', at: at(12), by: 'human' } }
    expect(entryKeys(legacy)).toEqual(['tm-a00002', 'tm-a00003'])
    const r = ackAnswerOn(legacy, 'tm-a00002', at(30))
    expect(r.ok && entryKeys({ ...legacy, messages: r.messages })).toEqual(['tm-a00003'])
  })
})

describe('the thread write', () => {
  it('the middle answer: it leaves the card, the others stay, the thread stays answered', async () => {
    await seed([{ ...base, state: 'answered', messages: THREE }])
    const t = await store.patchThread(NODE, base.id, { ack_answer: 'tm-a00002' }, 'human')
    expect(t.state).toBe('answered')
    expect(t.closed).toBeUndefined()
    expect(entryKeys(t)).toEqual(['tm-a00001', 'tm-a00003'])
  })

  it('the last unread entry of an answered thread: what his Acknowledge of the card does', async () => {
    const twoRead = THREE.map((m) => (m.id === 'tm-a00003' ? m : { ...m, readAt: at(25) }))
    await seed([{ ...base, state: 'answered', messages: twoRead }, { ...base, id: 'th-000000a00002', state: 'answered', messages: twoRead }])
    const viaAnswer = await store.patchThread(NODE, base.id, { ack_answer: 'tm-a00003' }, 'human')
    const viaCard = await store.patchThread(NODE, 'th-000000a00002', { close: 'acked' }, 'human')
    const shape = (x: typeof viaAnswer) => ({ closed: x.closed && { how: x.closed.how, by: x.closed.by }, state: x.state, ackedAt: !!x.ackedAt })
    expect(shape(viaAnswer)).toEqual(shape(viaCard))
    expect(viaAnswer.closed?.how ?? (viaAnswer.ackedAt ? 'acked-at-work' : undefined)).toBeTruthy()
  })

  it('a thread waiting on his decision: its earlier answer is read, its ask and options stay, nothing closes', async () => {
    const options = [{ id: 'op-1', label: 'Order now' }, { id: 'op-2', label: 'Wait a week' }]
    await seed([{ ...base, state: 'needs', ask: 'Order the hinges now?', options, reply: 'Order now or wait a week? I recommend now.', replyIs: undefined, messages: THREE.slice(0, 2) }])
    const t = await store.patchThread(NODE, base.id, { ack_answer: 'tm-a00001' }, 'human')
    expect(t.state).toBe('needs')
    expect(t.closed).toBeUndefined()
    expect(t.ask).toBe('Order the hinges now?')
    expect(t.options?.map((o) => o.label)).toEqual(['Order now', 'Wait a week'])
    expect(t.messages[0]!.readAt).toBeTruthy()
    // The last answer too: still no close, the decision is his.
    const after = await store.patchThread(NODE, base.id, { ack_answer: 'tm-a00002' }, 'human')
    expect(after.closed).toBeUndefined()
    expect(after.state).toBe('needs')
  })

  it('a stale id is refused with what to do', async () => {
    await seed([{ ...base, state: 'answered', messages: THREE.map((m, i) => (i === 0 ? { ...m, readAt: at(12) } : m)) }])
    await expect(store.patchThread(NODE, base.id, { ack_answer: 'tm-a00001' }, 'human')).rejects.toMatchObject({ code: 'already_read', status: 409 })
    await expect(store.patchThread(NODE, base.id, { ack_answer: 'tm-0000ff' }, 'human')).rejects.toMatchObject({ code: 'no_message', status: 404 })
  })

  it('a node writes it only on his word, as its close', async () => {
    await seed([{ ...base, state: 'answered', messages: THREE }])
    await expect(store.patchThread(NODE, base.id, { ack_answer: 'tm-a00001' }, `task:${NODE}`)).rejects.toMatchObject({ code: 'not_reacted' })
    expect((await now()).messages[0]!.readAt).toBeUndefined()
  })
})
