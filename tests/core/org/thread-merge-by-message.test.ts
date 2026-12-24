/**
 * Two threads made one keep what he did with each message (2026-12-24): the word, the key and the group go by his act on
 * each reply (thread-status5.ts), and a merge moves the replies with their acts. Through the store, then the page's own
 * functions. Invented garden data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merge-by-message'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { groupLabel, setDoneKindRead, setStatusReads, setWorkingByTaskRead, threadGroupWhy } from '../../../src/core/org/thread-groups.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { cardView, listedForHim, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { setAckEveryCard } from '../../../web/src/components/org/ack-every-card'
import { cardBoxStatus, cardHeadStatus, conversationsOf, STATUS_LOOK } from '../../../web/src/components/org/conversation-status'
import { requestBoxes } from '../../../web/src/components/org/request-one-answer'
import { everyBoxAck } from '../../../web/src/components/org/thread-card-ack'
import { boxesOfCard } from '../../../web/src/components/org/thread-card-boxes-model'
import { messageRowsOf } from '../../../web/src/components/org/thread-message-rows'

const NONE = new Set<string>()
const PEAS = 'The peas are sown in the north bed.'
const BEANS = 'The beans climb by the garden wall.'
let NODE = 'node-garden'
let n = 0

const switches = (on: boolean) => {
  setThreadsRequests(on); setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setReadsNothingRead(() => on); setChoiceReadsRead(() => on)
  setHoldingAckRead(() => (on ? '2025-12-01T00:00:00.000Z' : undefined)); setAckEveryCard(() => on)
  setDoneKindRead(() => ({ counts: on, group: on })); setWorkingByTaskRead(() => on); setStatusReads(() => on)
}
beforeAll(() => switches(true))
afterAll(async () => {
  switches(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
beforeEach(() => { NODE = `node-garden-${++n}`; _resetThreadsBackendForTesting(false) })

const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
/** A card the task opened itself, its words the first post. */
const opened = (text: string, state: 'answered' | 'working' = 'answered') => store.openNodeThread(NODE, { title: text.slice(4, 14), text, from: 'node', state }, 'task:garden').then((t) => t.id)
/** What the page draws of `raw`: its group and head, and each box that says something with its word and key. */
function page(raw: OrgThread) {
  const t = { ...raw, status5: status5Of(raw as never, Date.now()) } as never as Parameters<typeof conversationsOf>[0]
  const card = cardView(t as never, NONE, { reply: true })
  const made = everyBoxAck(boxesOfCard(t as never, card as never, NONE, false, Date.now()))
  const conv = conversationsOf(t)!
  const boxes = requestBoxes(messageRowsOf(made, { title: t.title }, false), t, conv)
  const listed = listedForHim([t as never], Date.now()).length > 0
  const boxOf = (words: string) => {
    const open = boxes.open.find((b) => b.text?.includes(words)), b = open ?? boxes.earlier.find((x) => x.text?.includes(words))
    const s = b && cardBoxStatus(conv, boxes, b, { earlier: !open, below: true })
    return { open: !!open, key: b?.ack ?? null, word: s ? STATUS_LOOK[s.status].word : null }
  }
  return { listed, group: groupLabel(threadGroupWhy(t as never, listed, Date.now()).group), head: STATUS_LOOK[cardHeadStatus(conv, boxes, { closed: !!raw.closed, cardKey: false })].word, boxOf }
}
const press = async (id: string, ack: { id: string; at: string }) => { await store.patchThread(NODE, id, { ack_answers: [ack] }, 'human') }

describe('two threads made one', () => {
  it('two cards the task opened itself: his Acknowledge on one reads that one alone', async () => {
    for (const [first, then] of [[PEAS, BEANS], [BEANS, PEAS]] as const) {
      NODE = `node-garden-${++n}`
      const from = await opened(PEAS), into = await opened(BEANS)
      await store.mergeThread(NODE, from, into, 'human')
      const before = page(await read(into))
      expect(before).toMatchObject({ listed: true, group: 'Needs you', head: 'Needs you' })
      for (const words of [PEAS, BEANS]) expect(before.boxOf(words), words).toMatchObject({ open: true, word: 'Needs you', key: expect.anything() })
      await press(into, before.boxOf(first).key!)
      const after = page(await read(into))
      expect(after, first).toMatchObject({ listed: true, group: 'Needs you', head: 'Needs you' })
      expect(after.boxOf(first)).toMatchObject({ word: 'Acknowledged', key: null })
      expect(after.boxOf(then)).toMatchObject({ open: true, word: 'Needs you', key: expect.anything() })
    }
  })

  it('a card he read at its summary alone, made part of another, stays read', async () => {
    const q = await store.fileThreadMessage(NODE, { text: 'Are the peas in?', via: 'chat', at: new Date(Date.now() - 60_000).toISOString() })
    await store.patchThread(NODE, q.thread.id, { reply: PEAS, state: 'working' }, 'task:garden')
    const was = await read(q.thread.id)
    await press(q.thread.id, { id: 'description', at: was.replyAt! })
    expect(page(await read(q.thread.id)).listed).toBe(false)
    const into = await opened(BEANS)
    await store.mergeThread(NODE, q.thread.id, into, 'human')
    const p = page(await read(into))
    expect(p.boxOf(PEAS)).toMatchObject({ key: null })
    expect(p.boxOf(BEANS)).toMatchObject({ open: true, word: 'Needs you', key: expect.anything() })
    await press(into, p.boxOf(BEANS).key!)
    expect(page(await read(into))).toMatchObject({ listed: false })
  })

  it('a card whose first post he has not read, made part of a card at work: Needs you, and that post in view with its key', async () => {
    const into = await opened(BEANS, 'working')
    await press(into, page(await read(into)).boxOf(BEANS).key!)
    await store.fileThreadMessage(NODE, { text: 'Can you tie them up?', via: 'chat', at: new Date().toISOString(), threadId: into })
    expect(page(await read(into)).head).toBe('WIP')
    const from = await opened(PEAS)
    await store.mergeThread(NODE, from, into, 'human')
    const p = page(await read(into))
    expect(p).toMatchObject({ listed: true, group: 'Needs you', head: 'Needs you' })
    expect(p.boxOf(PEAS)).toMatchObject({ open: true, word: 'Needs you', key: expect.anything() })
  })
})
