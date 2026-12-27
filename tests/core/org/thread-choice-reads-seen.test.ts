/**
 * His choice (an option clicked) or his reply (words typed in the decision's own field) on a card
 * waiting on his decision reads that decision with the words it carries, and nothing else on the card
 * (src/core/org/choice-reads-seen.ts, threads-model.ts fileMessage): every message has a status of its
 * own, and one act of his touches one message. A client that still names every entry its card drew at
 * his press (2026-12-11 to 2026-12-26) changes nothing. Through the store and the send's capture
 * (thread-capture.ts) on a temp home, on both stores. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-choice-reads-seen'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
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
/** What the card's boxes draw now, as an older page named them at his press. */
const drawn = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => ({ id: e.ackId ?? e.kind, at: e.at ?? '' }))
/** His option click or his words in the decision's field, live from the card; `seen`, the list an older client still sends. */
const choose = (text: string, seen?: object[], extra: object = {}) => store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: at(20), ...(seen ? { cardSeen: seen } : {}), ...extra })

describe.each([['files', false], ['the database', true]] as const)('his answer to a decision, on %s', (_name, onDb) => {
  beforeEach(async () => {
    // The last case's write of its cards to the file may be under way (threads-sync.ts scheduleExport): it would land over what this one puts there.
    await flushThreadsExports()
    closeThreadsDb()
    _resetThreadsBackendForTesting(onDb)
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

  it.each([
    ['an option click', 'Hazel poles'],
    ['a typed reply', 'Hazel, and tie them at the top'],
  ])('%s leaves every other message on the card unread, whatever list the client sends', async (_what, words) => {
    await seed([decisionCard(6)])
    const t = await read()
    expect(boxes(t)).toEqual(['opener', M1, 'description'])
    const r = await choose(words, drawn(t))
    expect(r.message.chose).toBe(true)
    expect(r.thread.state).toBe('working')
    expect(boxes(r.thread)).toEqual(['opener', M1, 'description'])
    // Read again from what was stored.
    closeThreadsDb()
    const back = await read()
    expect(boxes(back)).toEqual(['opener', M1, 'description'])
    expect(back.messages.find((m) => m.id === M1)?.readAt).toBeUndefined()
  })

  it('a decision drawn from the update reads the update, its own words, and no other message', async () => {
    await seed([decisionCard(4)])
    const r = await choose('String trellis', drawn(await read()))
    expect(boxes(r.thread)).toEqual(['opener', M1])
  })

  it('a client that sends no list reads the same', async () => {
    await seed([decisionCard(4)])
    expect(boxes((await choose('String trellis')).thread)).toEqual(['opener', M1])
  })

  it('the words that only say the decision again are read with it, the answer beside it is not', async () => {
    const t = decisionCard(6)
    await seed([{ ...t, opener: { ...t.opener, text: t.ask } }])
    const r = await choose('Hazel poles', drawn(await read()))
    expect(r.thread.entriesRead?.opener, 'the first post said the question again').toBeTruthy()
    expect(boxes(r.thread)).toEqual([M1, 'description'])
  })

  it.each([
    ['an option click', 'Hazel poles'],
    ['a typed reply', 'Hazel, and tie them at the top'],
  ])('the question of the task\'s report, put on a card stored as answered: %s leaves the answers beside it unread', async (_what, words) => {
    const { ask, needsAt: _asked, options, ...t } = decisionCard(6)
    await seed([{ ...t, state: 'answered', reportAsk: { id: 'ak-00000000c5', at: at(6), ask, options: options.map((o) => o.label) } }])
    const before = await read()
    expect(boxes(before)).toEqual(['opener', M1, 'description'])
    const r = await choose(words, drawn(before))
    expect(r.message.chose).toBe(true)
    expect(boxes(r.thread)).toEqual(['opener', M1, 'description'])
    closeThreadsDb()
    expect(boxes(await read())).toEqual(['opener', M1, 'description'])
    // Answered: his next words on the card are no answer to it.
    const next = await store.fileThreadMessage(NODE, { text: 'And how wide apart?', via: 'follow-up', threadId: ID, at: at(25) })
    expect(next.message.chose).toBeUndefined()
  })

  it('an answer that came after his press stays unread', async () => {
    const t = decisionCard(4)
    const later = { id: M2, at: at(12), text: 'Do they need netting?', via: 'chat', readsNothing: true, answer: { text: 'Only against pigeons.', at: at(16), part: true } }
    await seed([{ ...t, messages: [...t.messages, later] }])
    expect(boxes((await choose('Hazel poles')).thread)).toEqual(expect.arrayContaining([M1, M2]))
  })

  it('a filing not sent live reads the decision alone too', async () => {
    await seed([decisionCard(6)])
    const r = await choose('Hazel poles', drawn(await read()), { notLive: true })
    expect(r.message.chose).toBe(true)
    expect(boxes(r.thread)).toEqual(['opener', M1, 'description'])
  })

  it.each([['sent live', {}], ['a filing only', { fileOnly: true }]])('through the send\'s capture, %s', async (_what, extra) => {
    await seed([decisionCard(4)])
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Hazel poles', inChat: true, threadId: ID, ...{ seen: drawn(await read()) }, ...extra })
    await cap!.commit({ told: false })
    const t = await read()
    expect(t.messages.at(-1)?.chose).toBe(true)
    expect(boxes(t)).toEqual(expect.arrayContaining(['opener', M1]))
  })

  it('with threads_choice_reads_box off, his choice reads everything before it, as it always did', async () => {
    await switches(false)
    await seed([decisionCard(6)])
    const r = await choose('Hazel poles')
    expect(r.message.chose).toBeUndefined()
    expect(boxes(r.thread)).toEqual([])
  })
})
