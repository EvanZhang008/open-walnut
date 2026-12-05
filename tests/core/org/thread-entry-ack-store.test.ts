/**
 * The store's side of a node entry acknowledged on its own (threads_card_boxes, review round 1, M1):
 * his Acknowledge of the update box writes its read mark (`entriesRead`) and nothing else; a reload
 * keeps it; the node writing the same with no word of his is refused; a stored mark of another shape is
 * dropped on read. The store runs on a temp home. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-entry-ack-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'node-entry-ack-store'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000e10001'
const card = (extra: object = {}) => ({
  id: ID, title: 'Barn door', titled: true, createdAt: at(0), updatedAt: at(6), state: 'answered', reply: 'The hinges came early; they are by the door.', replyAt: at(6),
  messages: [{ id: 'tm-e10001', at: at(1), text: 'Which hinges did we order?', via: 'chat', answer: { text: 'Two heavy ones.', at: at(2), part: true } }],
  ...extra,
})
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const kinds = (t: Parameters<typeof cardView>[0]) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  inForce(true)
})
afterEach(() => inForce(false))
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the update box Acknowledge, stored', () => {
  it('his write reads the update only, and a reload keeps it', async () => {
    await seed([card()])
    expect(kinds((await store.readThreads(NODE)).threads[0]!)).toEqual(['tm-e10001', 'description'])
    const t = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'description', at: at(6) }] }, 'human')
    expect(t.entriesRead).toEqual({ description: at(6) })
    expect(t.messages[0]!.readAt).toBeUndefined()
    expect(t.closed).toBeUndefined()
    closeThreadsDb()
    const again = (await store.readThreads(NODE)).threads[0]!
    expect(kinds(again)).toEqual(['tm-e10001'])
  })

  it('the node writing it with no word of his is refused, nothing read', async () => {
    await seed([card()])
    await expect(store.patchThread(NODE, ID, { ack_answers: [{ id: 'description', at: at(6) }] }, 'node')).rejects.toThrow()
    expect((await store.readThreads(NODE)).threads[0]!.entriesRead).toBeUndefined()
  })

  it('a stored mark of another shape is dropped on read', async () => {
    await seed([card({ entriesRead: { description: 5, other: at(1) } })])
    expect((await store.readThreads(NODE)).threads[0]!.entriesRead).toBeUndefined()
  })
})
