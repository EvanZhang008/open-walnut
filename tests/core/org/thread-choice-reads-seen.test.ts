/**
 * His choice (an option clicked) or his reply (words typed in the decision's own field) on a card
 * waiting on his decision reads every entry the card's boxes drew at his press, in the same write that
 * files it (src/core/org/choice-reads-seen.ts, threads-model.ts fileMessage `chose`, FileMessageInput
 * cardSeen), never one that arrived after his press; an older client that sends no list reads what it
 * read before (the decision's own box alone, threads_choice_reads_box on). The wire's `threadSeen`
 * (box-ref.ts seenWire / seenOfWire) is bounded and a malformed one is ignored. Through the store and
 * the send's capture (thread-capture.ts) on a temp home. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-choice-reads-seen'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { forgetChoiceReads } from '../../../src/core/org/choice-reads-switch.js'
import { setHoldingAck } from '../../../src/core/org/holding-ack-switch.js'
import { SEEN_MAX, seenOfWire, seenWire, type SeenRef } from '../../../src/core/org/box-ref.js'
import { choiceSeenList } from '../../../src/core/org/choice-reads-seen.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'

const NODE = 'node-choice-reads-seen'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000c50001'
const M1 = 'tm-c50001'
const M2 = 'tm-c50002'
const NODE_BY = `task:${NODE}` as const

/**
 * A card waiting on his decision: the node's opening post, his question with its answer, and the
 * node's update after it, none read. `asked`: when the decision was asked (after the update, minute
 * 6: a box of its own; before it, minute 4: drawn from the update).
 */
const decisionCard = (asked: number) => ({
  id: ID, title: 'Bean poles', titled: true, createdAt: at(0), updatedAt: at(6), state: 'needs', by: NODE_BY,
  ask: 'Hazel poles or a string trellis for the beans?', needsAt: at(asked),
  options: [{ id: 'o-hazel', label: 'Hazel poles', recommended: true }, { id: 'o-string', label: 'String trellis' }],
  opener: { text: 'The runner beans have their first true leaves.', at: at(0), from: 'node', by: NODE_BY },
  reply: 'Hazel stands the wind; string is cheaper.', replyAt: at(5),
  messages: [{ id: M1, at: at(1), text: 'How high do they climb?', via: 'chat', readsNothing: true, answer: { text: 'About eight feet.', at: at(3), part: true } }],
})

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setHoldingAck(false, on) }
const switches = (choice: boolean) => updateConfig({ experimental: { threads_ack_stays: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_choice_reads_box: choice } })
async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
/** The unread boxes the card draws, by the id their Acknowledge sends. */
const boxes = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)
/** What the card's boxes draw now, as the page names them at his press (the AckSeen list "Acknowledge all" sends). */
const drawn = (t: OrgThread): SeenRef[] => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => ({ id: e.ackId ?? e.kind, at: e.at ?? '' }))
/** His option click or his words in the decision's field, live from the card, with what it drew at his press. */
const choose = (text: string, seen?: SeenRef[], extra: object = {}) => store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: at(20), ...(seen ? { cardSeen: seen } : {}), ...extra })

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await switches(true)
  inForce(true)
})
afterEach(() => { inForce(false); forgetChoiceReads() })
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his choice with the list his card drew at his press', () => {
  it('(a) an option click with two unread boxes named reads both, and a reload keeps it; the box not named stays', async () => {
    await seed([decisionCard(6)])
    const t = await read()
    expect(boxes(t)).toEqual(['opener', M1, 'description'])
    const seen = drawn(t).filter((s) => s.id !== 'opener')
    const r = await choose('Hazel poles', seen)
    expect(r.message.chose).toBe(true)
    expect(r.thread.state).toBe('working')
    expect(boxes(r.thread)).toEqual(['opener'])
    closeThreadsDb()
    const back = await read()
    expect(boxes(back)).toEqual(['opener'])
    expect(back.messages.find((m) => m.id === M1)?.readAt).toBe(at(20))
  })

  it('every box named: the card has nothing left to read once filed', async () => {
    await seed([decisionCard(6)])
    const r = await choose('Hazel poles', drawn(await read()))
    expect(boxes(r.thread)).toEqual([])
  })

  it('(b) an answer filed anew after his press (its time differs) stays unread, the rest he saw are read', async () => {
    // What his card drew at his press; the node rewrote the answer to his question after it, before the filing.
    const t = decisionCard(6)
    const seen = drawn(t as unknown as OrgThread)
    await seed([{ ...t, messages: [{ ...t.messages[0], answer: { text: 'Nine feet in a good summer.', at: at(15), part: true } }] }])
    const r = await choose('Hazel poles', seen)
    expect(boxes(r.thread)).toEqual([M1])
  })

  it('(b) an answer that arrived after his press, so not on his list, stays unread', async () => {
    const t = decisionCard(6)
    const seen = drawn(t as unknown as OrgThread)
    const later = { id: M2, at: at(12), text: 'Do they need netting?', via: 'chat', readsNothing: true, answer: { text: 'Only against pigeons.', at: at(16), part: true } }
    await seed([{ ...t, messages: [...t.messages, later] }])
    const r = await choose('Hazel poles', seen)
    expect(boxes(r.thread)).toEqual([M2])
  })

  it('(c) an older client with no list reads only the decision\'s own box, as before: a box of its own reads nothing else', async () => {
    await seed([decisionCard(6)])
    expect(boxes((await choose('Hazel poles')).thread)).toEqual(['opener', M1, 'description'])
  })

  it('(c) no list, a decision drawn from the update: that box alone', async () => {
    await seed([decisionCard(4)])
    expect(boxes((await choose('String trellis')).thread)).toEqual(['opener', M1])
  })

  it('a decision drawn from the update reads its box and the list together', async () => {
    await seed([decisionCard(4)])
    const r = await choose('String trellis', drawn(await read()).filter((s) => s.id === M1))
    expect(boxes(r.thread)).toEqual(['opener'])
  })

  it('a filing not sent live reads no list (the card he saw is not known): the decision\'s box alone', async () => {
    await seed([decisionCard(6)])
    const r = await choose('Hazel poles', drawn(await read()), { notLive: true })
    expect(r.message.chose).toBe(true)
    expect(boxes(r.thread)).toEqual(['opener', M1, 'description'])
  })

  it('with threads_choice_reads_box off, his choice reads what it reads today (everything before it)', async () => {
    await switches(false)
    await seed([decisionCard(6)])
    const r = await choose('Hazel poles', [{ id: M1, at: at(3) }])
    expect(r.message.chose).toBeUndefined()
    expect(boxes(r.thread)).toEqual([])
  })

  it('(e) a typed reply in the decision\'s field with the list reads the listed boxes too', async () => {
    await seed([decisionCard(6)])
    const seen = drawn(await read()).filter((s) => s.id !== M1)
    const r = await choose('Hazel, and tie them at the top', seen)
    expect(r.message.chose).toBe(true)
    expect(r.thread.state).toBe('working')
    expect(boxes(r.thread)).toEqual([M1])
  })

  it('through the send\'s capture (the path the console\'s send takes): the list rides to the filing', async () => {
    await seed([decisionCard(6)])
    const seen = drawn(await read()).filter((s) => s.id !== 'description')
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Hazel poles', inChat: true, threadId: ID, seen })
    await cap!.commit({ told: false })
    expect(boxes(await read())).toEqual(['description'])
  })

  it('a filing only (fileOnly, a drained send) through the capture reads no list', async () => {
    await seed([decisionCard(6)])
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Hazel poles', inChat: true, threadId: ID, seen: drawn(await read()), fileOnly: true })
    await cap!.commit({ told: false })
    expect(boxes(await read())).toEqual(['opener', M1, 'description'])
  })
})

describe('(d) the wire field threadSeen', () => {
  it('round-trips, node boxes drawn with no time included', () => {
    const seen: SeenRef[] = [{ id: M1, at: at(3) }, { id: 'opener', at: '' }, { id: 'description', at: at(5) }]
    const wire = seenWire(seen)
    expect(wire.threadSeen).toBe(`${M1}@${at(3)},opener@,description@${at(5)}`)
    expect(seenOfWire(wire.threadSeen)).toEqual(seen)
    expect(seenWire([])).toEqual({})
    expect(seenWire(undefined)).toEqual({})
  })

  it('is bounded: at most SEEN_MAX entries', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `tm-${(0xc50100 + i).toString(16)}@${at(3)}`).join(',')
    expect(seenOfWire(ids(SEEN_MAX))).toHaveLength(SEEN_MAX)
    expect(seenOfWire(ids(SEEN_MAX + 1))).toBeUndefined()
    expect(seenOfWire('x'.repeat(SEEN_MAX * 80 + 1))).toBeUndefined()
  })

  it('a malformed field is ignored whole', () => {
    for (const bad of [
      undefined, null, 42, '', ['tm-c50001'], M1, `${M1}@yesterday`, `${M1}@`, `th-000000c50001@${at(3)}`,
      `${M1}@${at(3)},`, `${M1}@${at(3)},${M1}@${at(4)}`, `stem@${at(3)}`, `${M1}@${at(3)},opener`,
    ]) expect(seenOfWire(bad), String(bad)).toBeUndefined()
  })

  it('the decision\'s own box is read with the list, never twice', () => {
    expect(choiceSeenList({ id: 'description', at: at(5) }, [{ id: M1, at: at(3) }, { id: 'description', at: at(5) }])).toEqual([{ id: 'description', at: at(5) }, { id: M1, at: at(3) }])
    expect(choiceSeenList(null, [{ id: M1, at: at(3) }])).toEqual([{ id: M1, at: at(3) }])
  })
})
