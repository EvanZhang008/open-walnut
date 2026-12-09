/**
 * His choice on a decision reads the decision's own box, never the card's other boxes (experiment
 * threads_choice_reads_box; src/core/org/choice-reads.ts, threads-model.ts fileMessage `chose`).
 * Through the store on a temp home: a card waiting on his decision with an opening post, an answered
 * question and an update, all unread; his option click, or his typed answer; the other boxes stay
 * unread on the server, a reload keeps them, his Acknowledge of one is a recorded press with the
 * server's Undo, and "Acknowledge n replies" reads the rest. With the switch off, and for a choice
 * filed before it went on, today's reading stands. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-choice-reads'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { decisionBoxSeen } from '../../../src/core/org/choice-reads.js'
import { lastReactionAt, lastUserAt } from '../../../src/core/org/thread-reacted.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { forgetChoiceReads } from '../../../src/core/org/choice-reads-switch.js'

const NODE = 'node-choice-reads'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000c40001'
const M1 = 'tm-c40001'
const OTHER = 'th-000000c40002'
const NODE_BY = `task:${NODE}` as const

/**
 * A card waiting on his decision: the node's opening post, his question with its answer, and the
 * node's update after it, none read. `asked`: when the decision was asked (after the update: the
 * decision is a box of its own; before it: the decision is drawn from the update).
 */
const decisionCard = (asked: number) => ({
  id: ID, title: 'Tomato stakes', titled: true, createdAt: at(0), updatedAt: at(6), state: 'needs', by: NODE_BY,
  ask: 'Bamboo canes or steel spirals for the tomatoes?', needsAt: at(asked),
  options: [{ id: 'o-cane', label: 'Bamboo canes', recommended: true }, { id: 'o-spiral', label: 'Steel spirals' }],
  opener: { text: 'The tomatoes are a foot tall and leaning.', at: at(0), from: 'node', by: NODE_BY },
  reply: 'Canes are cheaper; spirals last longer.', replyAt: at(5),
  messages: [{ id: M1, at: at(1), text: 'How tall do they get?', via: 'chat', readsNothing: true, answer: { text: 'About six feet by August.', at: at(3), part: true } }],
})
/** Another thread of the node: a reminder of the node's that waits on his reaction anywhere on it. */
const other = { id: OTHER, title: 'Hose reel', titled: true, createdAt: at(0), updatedAt: at(2), state: 'answered', messages: [{ id: 'tm-c40009', at: at(1), text: 'Is the reel fixed?', via: 'chat', readsNothing: true, answer: { text: 'Fixed.', at: at(2), part: true } }] }

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
/** In the config too: the store reads threads_reply_is_card and this switch from it before it files his message. */
const switches = (choice: boolean) => updateConfig({ experimental: { threads_ack_stays: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_choice_reads_box: choice } })
async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
/** The unread boxes the card draws, by the id their Acknowledge sends. */
const boxes = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)
const entryAt = (t: OrgThread, id: string) => (cardView(t, new Set(), { reply: true }).entries ?? []).find((e) => (e.ackId ?? e.kind) === id)!.at
/** His option click (or words typed in the decision's field): a Follow up named on the card waiting on him. */
const choose = (text: string, minute = 20) => store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: at(minute) })
const pressAt = (t: OrgThread) => t.ackUndo!.at(-1)!.at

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

describe('his choice on a decision of its own (asked after the update)', () => {
  for (const [how, words] of [['an option click', 'Bamboo canes'], ['a typed answer', 'Canes, and tie them loosely']] as const) {
    it(`${how}: the decision is answered, the three boxes stay unread, and a reload keeps them`, async () => {
      await seed([decisionCard(6), other])
      expect(boxes(await read())).toEqual(['opener', M1, 'description'])
      const r = await choose(words)
      expect(r.message.chose).toBe(true)
      // Stored for the release before as no receipt too.
      expect(r.message).toMatchObject({ notLive: true, readsNothing: true })
      expect(r.thread.state).toBe('working')
      expect(r.thread.options).toBeUndefined()
      expect(boxes(r.thread)).toEqual(['opener', M1, 'description'])
      closeThreadsDb()
      const back = await read()
      expect(boxes(back)).toEqual(['opener', M1, 'description'])
      expect(back.messages.find((m) => m.id === M1)?.readAt).toBeUndefined()
      expect(back.entriesRead).toBeUndefined()
    })
  }

  it('an Acknowledge of one box after it is a recorded press with the server\'s Undo, and "Acknowledge n replies" reads the rest', async () => {
    await seed([decisionCard(6)])
    await choose('Bamboo canes')
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(3) }], ack_skip_stale: true }, 'human')
    expect(boxes(pressed)).toEqual(['opener', 'description'])
    expect(pressed.ackUndo?.length).toBe(1)
    const undone = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M1] } }, 'human')
    expect(boxes(undone)).toEqual(['opener', M1, 'description'])
    closeThreadsDb()
    const t = await read()
    expect(boxes(t)).toEqual(['opener', M1, 'description'])
    const all = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'opener', at: at(0) }, { id: M1, at: at(3) }, { id: 'description', at: entryAt(t, 'description') }] }, 'human')
    expect(boxes(all)).toEqual([])
  })

  it('his choice stays his word on the node, and is no receipt on its other threads', async () => {
    await seed([decisionCard(6), other])
    await choose('Bamboo canes')
    const file = await store.readThreads(NODE)
    expect(lastUserAt(file)).toBe(at(20))
    expect(lastReactionAt(file)).not.toBe(at(20))
  })
})

describe('his choice on a decision drawn from the update (asked before it was written)', () => {
  it('reads the update, the decision\'s own box, and nothing else', async () => {
    await seed([decisionCard(4)])
    const before = await read()
    expect(decisionBoxSeen(before, new Set())).toEqual({ id: 'description', at: entryAt(before, 'description') })
    const r = await choose('Steel spirals')
    expect(boxes(r.thread)).toEqual(['opener', M1])
    closeThreadsDb()
    expect(boxes(await read())).toEqual(['opener', M1])
  })

  it('a choice not sent live reads nothing at all (unsure is unseen)', async () => {
    await seed([decisionCard(4)])
    const r = await store.fileThreadMessage(NODE, { text: 'Steel spirals', via: 'follow-up', threadId: ID, at: at(20), notLive: true })
    expect(r.message.chose).toBe(true)
    expect(boxes(r.thread)).toEqual(['opener', M1, 'description'])
  })
})

describe('with the switch off, and for a choice filed before it went on', () => {
  it('off: his choice reads everything before it, as today', async () => {
    await switches(false)
    await seed([decisionCard(6)])
    const r = await choose('Bamboo canes')
    expect(r.message.chose).toBeUndefined()
    expect(r.thread.state).toBe('working')
    expect(boxes(r.thread)).toEqual([])
  })

  it('a choice filed while it was off keeps reading what it read once it is on', async () => {
    await switches(false)
    await seed([decisionCard(6)])
    await choose('Bamboo canes')
    await switches(true)
    closeThreadsDb()
    expect(boxes(await read())).toEqual([])
  })
})
