/**
 * Every item his press names is read by it whenever the write does not close the card (2026-12-08,
 * D1). A boxed card's "Acknowledge n replies" names its reply boxes and the node's own entry (its
 * update, "description", or its first post, "opener") in one ack_answers. The server read the replies
 * and dropped the node entry's read mark, counting on the card to close; only an answered card closes,
 * so on a card at work or waiting the entry came back with its Acknowledge once the stay ended.
 *
 * One row per thread state (THREAD_STATES) and per node entry (NODE_ENTRY_IDS), each with and without
 * a question of his still owed: after the press the card draws no entry he named, an answered card
 * that owes him nothing is closed, and a second identical press changes nothing. A new state or entry
 * kind fails until it has its row. The store runs on a temp home. Invented orchard data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ack-names-read'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { NODE_ENTRY_IDS, ackAnswersOn, cardSeenOf } from '../../../src/core/org/thread-answer-ack.js'
import { THREAD_STATES, type ThreadState } from '../../../src/core/org/threads-model.js'
import { cardView, listedForHim, type ViewThread } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'node-ack-names-read'
const ID = 'th-000000d10001'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type Kind = typeof NODE_ENTRY_IDS[number]

/** What his press does to the card, by state, when it owes him nothing: closes it (the close reads all), or the card stays with all he named read. */
const ROWS: Record<ThreadState, 'closes' | 'stays'> = {
  new: 'stays',
  working: 'stays',
  needs: 'stays',
  answered: 'closes',
  pending: 'stays',
}
/** How each node entry is put on the card beside two unread replies. */
const ENTRIES: Record<Kind, object> = {
  opener: { opener: { text: 'The orchard ladder has a cracked rung.', at: at(0), from: 'node' } },
  description: { reply: 'The plum and pear rows are pruned; the ties come next week.', replyAt: at(15) },
}

const reply = (n: number, plant: string) => ({
  id: `tm-00d1a${n}`, at: at(2 + n * 3), text: `How do the ${plant} rows look?`, via: 'chat', readsNothing: true,
  answer: { text: `The ${plant} rows are pruned and tied.`, at: at(3 + n * 3), part: true },
})
/** A question of his with no answer yet: the card owes him one. */
const OWED = { id: 'tm-00d1f0', at: at(20), text: 'And when should the netting go on?', via: 'chat', readsNothing: true }

function card(state: ThreadState, kind: Kind, owes: boolean) {
  return {
    id: ID, title: 'Orchard rows', titled: true, createdAt: at(0), updatedAt: at(21), state,
    ...(state === 'needs' ? { ask: 'Shall the netting go on this week?' } : {}),
    ...ENTRIES[kind],
    messages: [reply(1, 'plum'), reply(2, 'pear'), ...(owes ? [OWED] : [])],
  }
}
const view = (t: object) => cardView(t as ViewThread, new Set(), { reply: true })
const drawn = (t: object): string[] => (view(t).entries ?? []).map((e) => e.ackId ?? e.kind)
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
async function seed(t: object): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [t] }))
}
const stored = async () => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!

beforeEach(async () => {
  inForce(true)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => inForce(false))
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a press naming replies and a node entry reads every one of them', () => {
  it('every thread state and every node entry kind has its row', () => {
    expect(Object.keys(ROWS).sort()).toEqual([...THREAD_STATES].sort())
    expect(Object.keys(ENTRIES).sort()).toEqual([...NODE_ENTRY_IDS].sort())
  })

  for (const state of THREAD_STATES) {
    for (const kind of NODE_ENTRY_IDS) {
      for (const owes of [false, true]) {
        it(`${state}, its ${kind}${owes ? ', a question of his owed' : ''}: nothing he named is drawn again`, async () => {
          const t = card(state, kind, owes)
          const seen = cardSeenOf(view(t))
          const named = seen.map((s) => s.id)
          // The press names what the card draws: both replies and the node entry.
          expect(named.sort()).toEqual(['tm-00d1a1', 'tm-00d1a2', kind].sort())
          await seed(t)
          await store.patchThread(NODE, ID, { ack_answers: seen.map((s) => ({ id: s.id, at: s.at! })) }, 'human')
          const after = await stored()
          const closes = ROWS[state] === 'closes' && !owes
          expect(!!after.closed, closes ? 'the press read all that was left: the card closes' : 'the card stays').toBe(closes)
          // A closed card is drawn nowhere; one that stays draws nothing he named.
          if (closes) expect(listedForHim([after]), 'the closed card is listed').toEqual([])
          else expect(drawn(after).filter((id) => named.includes(id)), 'an item he acknowledged is drawn again').toEqual([])
          // The same press again (a retry): on a card that stays nothing changes, not even its time
          // (refused as read, or taken with nothing to read). On the closed card it may write the
          // update's own read mark the close did not (as before this change): still closed, listed nowhere.
          const was = JSON.stringify(after)
          await store.patchThread(NODE, ID, { ack_answers: seen.map((s) => ({ id: s.id, at: s.at! })) }, 'human').catch(() => null)
          const again = await stored()
          if (!closes) expect(JSON.stringify(again)).toBe(was)
          else {
            expect(again.closed).toEqual(after.closed)
            expect(again.messages).toEqual(after.messages)
            expect(listedForHim([again])).toEqual([])
          }
        })
      }
    }
  }

  it('the pure reading the web draws with keeps the node entry read on a card that stays', () => {
    const t = card('pending', 'description', false)
    const acked = ackAnswersOn(t as ViewThread, cardSeenOf(view(t)), at(30))
    expect(acked).toMatchObject({ ok: true, last: true, entriesRead: { description: at(15) } })
    // The same press on an answered card closes it: the close reads the entry, no mark of its own.
    const done = card('answered', 'description', false)
    const closing = ackAnswersOn(done as ViewThread, cardSeenOf(view(done)), at(30))
    expect(closing.ok && closing.entriesRead).toBeUndefined()
  })
})
