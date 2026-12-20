/**
 * The class "a box the card draws with its own Acknowledge, greyed by his press, comes back by Undo as
 * it was": every kind of box the card draws (web/src/components/org/thread-card-boxes-model.ts
 * BOX_KINDS) and every way the server answers his press on one box (it read it, or it took it reading
 * nothing: thread-answer-ack.ts OWN_PRESS_TAKEN) is walked here through Acknowledge then Undo, on the
 * real store and the page's stay model (ack-stay.ts, useAckStay.tsx pressRecordOf): the box greys with
 * an Undo, and the Undo leaves the card drawn with every box as before the press, the server's read
 * state as before it too. A new kind of box or a new answer with no walk here fails the first two
 * tests. Invented garden data on a temp home.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ack-undo-kinds'))

import { WALNUT_HOME } from '../../src/constants.js'
import { closeThreadsDb } from '../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import * as store from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { cardView, setHoldingAckRead, setReadsNothingRead } from '../../src/core/org/thread-view.js'
import { OWN_PRESS_TAKEN } from '../../src/core/org/thread-answer-ack.js'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../src/core/org/one-matter-switch.js'
import { BOX_KINDS, boxesOfCard, type BoxKind } from '../../web/src/components/org/thread-card-boxes-model'
import { NO_STAYS, boxGreyed, pressFiled, stayBoxes, undoOf, undoStay } from '../../web/src/components/org/ack-stay'
import { filedPress, pressRecordOf } from '../../web/src/components/org/useAckStay'

const NODE = 'node-undo-kinds'
const ID = 'th-000000b80001'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE_BY = `task:${NODE}`
/** A second box on every card, so no press here is the card's last (that walk is thread-ack-undo.test.ts). */
const OTHER = { id: 'tm-b80009', at: at(30), text: 'Is the hose coiled?', via: 'chat', readsNothing: true, answer: { text: 'Coiled by the shed.', at: at(31), part: true } }

/**
 * Each kind of box the card draws: a card that draws one with its own Acknowledge, or why the kind
 * draws none (no press of his greys it, so there is nothing to undo).
 */
const KINDS: Record<BoxKind, (() => Record<string, unknown>) | string> = {
  answer: () => card({ messages: [{ id: 'tm-b80001', at: at(1), text: 'Are the beans staked?', via: 'chat', readsNothing: true, answer: { text: 'Staked this morning.', at: at(2), part: true } }, OTHER] }),
  holding: () => card({ state: 'working', messages: [{ id: 'tm-b80002', at: at(1), text: 'Which compost do we buy?', via: 'chat', readsNothing: true, answer: { text: 'Still comparing the peat-free bags at the farm shop; two look right so far.', at: at(2), part: true, interim: true } }, OTHER] }),
  update: () => card({ reply: 'The greenhouse vents now open at 22 degrees.', replyAt: at(20), replyIs: 'reply', messages: [OTHER] }),
  opener: () => card({ opener: { text: 'The compost bay needs turning before the frost.', at: at(0), from: 'node', by: NODE_BY }, messages: [OTHER] }),
  waiting: 'his question has no answer yet: no Acknowledge, nothing he greys',
  decision: 'his choice answers it, never an Acknowledge, and his choice gets no Undo (ack-stay.ts undoOf)',
}

/** Every way the server answers his own press on one box: it read it, or it took it reading nothing (each refusal it takes). */
type Answer = 'read' | 'thread_changed' | 'already_read'
const ANSWERS: readonly Answer[] = ['read', 'thread_changed', 'already_read']

function card(extra: Record<string, unknown>) {
  return { id: ID, title: 'Garden jobs', titled: true, createdAt: at(0), updatedAt: at(31), state: 'answered', by: NODE_BY, ...extra }
}
async function seed(t: Record<string, unknown>): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [t] }))
}
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
/** The boxes the card draws, each its kind, its key and its Acknowledge. */
const drawn = (t: OrgThread) => boxesOfCard(t as never, cardView(t, new Set(), { reply: true }) as never, new Set(), false, Date.now()).open.map((b) => ({ kind: b.kind, key: b.key, ack: b.ack }))
/** The thread as a person reads it: everything but the records of his presses and the write's own time. */
const face = (t: OrgThread) => { const { ackUndo: _r, updatedAt: _u, ...rest } = t; return rest }
/** Threads off for one write (a press then keeps no Undo record: greyed cards stay only with Threads), and back as the run has them. */
const threadsFor = (on: boolean) => updateConfig({ experimental: { threads: on ? undefined : false } as Record<string, boolean> })

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
  // Holding words with words for him carry their own Acknowledge (threads_holding_ack in force since before every word here).
  setHoldingAckRead(() => at(-60)); setReadsNothingRead(() => true)
})
afterEach(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setHoldingAckRead(() => undefined); setReadsNothingRead(() => false) })
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the class is named whole', () => {
  it('every kind of box the card draws has a walk here, or says why it has no Acknowledge', () => {
    expect(Object.keys(KINDS).sort()).toEqual([...BOX_KINDS].sort())
  })
  it('every way the server answers his press on one box has a walk here', () => {
    expect([...ANSWERS].sort()).toEqual(['read', ...OWN_PRESS_TAKEN].sort())
  })
})

for (const [kind, make] of Object.entries(KINDS)) {
  if (typeof make === 'string') continue
  describe(`a ${kind} box`, () => {
    for (const answer of ANSWERS) {
      it(`his Acknowledge (${answer}), then Undo: the box is back as it was, and so is the server`, async () => {
        await seed(make())
        const row = await read()
        const before = drawn(row)
        const box = before.find((b) => b.kind === kind && b.ack)
        expect(box, `the card draws a ${kind} box with its own Acknowledge`).toBeTruthy()
        const id = box!.ack!.id
        // Read already by a write the server keeps no Undo record of (his choice reads the answers above it).
        if (answer === 'already_read') {
          await threadsFor(false)
          await store.patchThread(NODE, ID, { ack_answers: [{ id, at: box!.ack!.at }], ack_skip_stale: true }, 'human')
          await threadsFor(true)
        }
        const server = await read()
        const skipped: string[] = []
        // The time he saw on it: as drawn, or (thread_changed) one the node has since filed anew.
        const seenAt = answer === 'thread_changed' ? at(-30) : box!.ack!.at
        const saved = await store.patchThread(NODE, ID, { ack_answers: [{ id, at: seenAt }], ack_skip_stale: true }, 'human', undefined, { told: (s) => skipped.push(...s.map((x) => x.code)) })
        const none = answer !== 'read'
        // Named back as not read (a replaced description filed anew is not on the card as he saw it: read already, to the server).
        expect(skipped.length, 'what the server says it did not read').toBe(none ? 1 : 0)
        if (none) expect(OWN_PRESS_TAKEN.has(skipped[0] as never), `taken reading nothing (${skipped[0]})`).toBe(true)
        // The page: the box greys in the card as drawn at his press, its Undo named from the server's answer.
        let m = stayBoxes(NO_STAYS, row as never, [id], Date.now(), false, { [id]: box!.ack!.at })
        const record = pressRecordOf(filedPress(saved as never, [id]), [id], none, Date.now())
        expect(record, 'the press is recorded for its Undo').toBeTruthy()
        m = pressFiled(m, ID, record!)
        expect(boxGreyed(m, ID, id)).toBe(true)
        const press = undoOf(m, ID, id)
        expect(press, 'its greyed box offers an Undo').toBeTruthy()
        expect(!!press!.local, 'only a press that read nothing is the page\'s own').toBe(none)
        if (!none) {
          const back = await store.patchThread(NODE, ID, { unack: { at: press!.at, boxes: [...press!.boxes] } }, 'human')
          expect(drawn(back), 'every box as before his press').toEqual(before)
          expect(face(back)).toEqual(face(row))
        } else {
          expect(face(await read()), 'nothing written for a press that read nothing').toEqual(face(server))
        }
        const after = undoStay(m, ID, press!)
        expect(boxGreyed(after, ID, id), 'the box waits again with its Acknowledge').toBe(false)
        expect(after.stays.has(ID), 'nothing left greyed on the card').toBe(false)
      })
    }
  })
}
