/**
 * Guard: a request's decision stands by the REQUEST's own state, never the thread's (experiment
 * threads_requests; src/core/org/thread-requests.ts askStands, the one rule the status and the write
 * layer's choice reading share; thread-requests-write.ts keepDecisions, openAsks). Through the store,
 * on both backends:
 * - his words on another request (typed in that request's box, or a message of their own) never take
 *   a decision on another request out of Needs you; the node's own word on where the thread stands
 *   (a state other than needs) takes it back;
 * - a decision that no longer stands (taken back by the node, or replaced by another decision) keeps
 *   no labels alive: its label typed later is a request of its own, never a choice on it, and a
 *   label that reads as a plain reaction ("Yes") is no choice on it either.
 * A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-decision-stands'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'

let NODE = 'node-decision-stands'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const statuses = async (id: string) => requestsOf(await read(id)).map((r) => [r.no, r.status])

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** A write of the node on thread `id` (by an agent), as its own thread_update leaves it. */
async function nodeWrites(id: string, fields: Partial<OrgThread>): Promise<void> {
  await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...fields, by: 'agent' } as OrgThread : t)) }, out: null }))
}

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-decision-stands-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
  })

  /** #1 answered (For your information), then #2 asking a decision (Needs you). */
  async function twoRequests(labels = ['Rain chain', 'Barrel']): Promise<{ t: OrgThread; first: string }> {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Is the gutter clear?', via: 'chat', at: ago(40) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Yes, cleared this morning.', at: ago(39) }]]))
    const q2 = await store.fileThreadMessage(NODE, { text: 'What goes under the downpipe?', via: 'chat', at: ago(30), threadId: q1.thread.id })
    await nodeWrites(q1.thread.id, { state: 'needs', ask: 'Rain chain or barrel under the downpipe?', askId: 'ak-0000000071', needsAt: ago(25), reply: 'Both fit under the downpipe.', options: labels.map((label, i) => ({ id: `o${i + 1}`, label })) })
    expect(await statuses(q2.thread.id)).toEqual([[1, 'fyi'], [2, 'needs']])
    return { t: await read(q1.thread.id), first: q1.message.id }
  }

  it.each([
    ['typed in that request\'s box', (first: string) => ({ re: first })],
    ['a message of their own', () => ({})],
  ])('his words on another request (%s) never take its decision out of Needs you', async (_way, extra) => {
    const { t, first } = await twoRequests()
    await store.fileThreadMessage(NODE, { text: 'Which brush did you use for it?', via: 'chat', at: ago(5), threadId: t.id, ...extra(first) })
    const reqs = requestsOf(await read(t.id))
    expect(reqs.find((r) => r.no === 2)!.status).toBe('needs')
    expect(reqs.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted).toBeUndefined()
    // His later choice still answers it.
    await store.fileThreadMessage(NODE, { text: 'Barrel', via: 'follow-up', at: ago(1), threadId: t.id })
    const after = requestsOf(await read(t.id))
    expect(after.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted?.how).toBe('choice')
    expect(after.map((r) => r.no)).not.toContain(4)
  })

  it('the node\'s own word on where the thread stands takes the decision back: its label is a request of its own then', async () => {
    const { t } = await twoRequests()
    // His words elsewhere first (the thread leaves needs), then the node says it is answered.
    await store.fileThreadMessage(NODE, { text: 'Is the water butt stand level?', via: 'chat', at: ago(10), threadId: t.id })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).toBe('needs')
    await nodeWrites(t.id, { state: 'answered', reply: 'The stand is level.' })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).not.toBe('needs')
    await store.fileThreadMessage(NODE, { text: 'Barrel', via: 'chat', at: ago(1), threadId: t.id })
    const reqs = requestsOf(await read(t.id))
    expect(reqs.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted).toBeUndefined()
    expect(reqs[reqs.length - 1]!.messageIds.length, 'his "Barrel" is a request of its own').toBe(1)
  })

  it('a decision kept open is taken back by the node\'s next answer alone, with no state write after it (round 3, N8)', async () => {
    const { t } = await twoRequests()
    const q3 = await store.fileThreadMessage(NODE, { text: 'Is the water butt stand level?', via: 'chat', at: ago(10), threadId: t.id })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).toBe('needs')
    // The node answers his newer request through its answer pipeline only (a cron node that never sets a state).
    await store.setThreadAnswers(NODE, new Map([[q3.message.id, { text: 'The stand is level.', at: ago(8) }]]))
    const after = await read(t.id)
    const ask = requestsOf(after).flatMap((r) => r.replies).find((x) => x.kind === 'ask')!
    expect(ask.keptOpen, 'the node spoke after his words and asked nothing again').toBeUndefined()
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).not.toBe('needs')
  })

  it('a decision replaced by another keeps no labels alive: the old label is a request of its own', async () => {
    const { t } = await twoRequests()
    await nodeWrites(t.id, { state: 'needs', ask: 'Which barrel size?', askId: 'ak-0000000072', needsAt: ago(8), options: [{ id: 'o1', label: '180 litres' }, { id: 'o2', label: '250 litres' }] })
    await store.fileThreadMessage(NODE, { text: 'Rain chain', via: 'chat', at: ago(1), threadId: t.id })
    const after = await read(t.id)
    const asks = requestsOf(after).flatMap((r) => r.replies.filter((x) => x.kind === 'ask'))
    expect(asks.map((x) => [x.askId, x.acted?.how ?? null])).toEqual([['ak-0000000071', null], ['ak-0000000072', null]])
    expect(after.messages[after.messages.length - 1]!.reactsTo).toBeUndefined()
  })

  it('his Acknowledge naming only a decision: a 200 that reads nothing and tells it (no_answer)', async () => {
    const { t } = await twoRequests()
    let told: store.AckSkipped = []
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 2, name: 'B1' }] }, 'human', undefined, { told: (s) => { told = s } })
    expect(told).toEqual([{ id: '#2 B1', code: 'no_answer' }])
    expect(await statuses(t.id)).toEqual([[1, 'fyi'], [2, 'needs']])
  })

  it.each([
    ['its box', (first: string) => ({ re: first })],
    ['one card of it (a Reply on A1)', (first: string) => ({ re: first, reReplies: ['A1'] })],
  ])('"Yes" typed in #1\'s box (%s) never answers #2\'s decision [Yes, No] (round 3, N1)', async (_way, box) => {
    const { t, first } = await twoRequests(['Yes', 'No'])
    await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: ago(5), threadId: t.id, ...box(first) })
    const after = await read(t.id)
    const reqs = requestsOf(after)
    expect(reqs.find((r) => r.no === 2)!.status).toBe('needs')
    expect(reqs.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted).toBeUndefined()
    expect(reqs.find((r) => r.no === 1)!.replies.find((x) => x.name === 'A1')!.acted).toBeTruthy()
    const yes = after.messages[after.messages.length - 1]!
    expect(yes.reactsTo?.req ?? yes.req, 'his "Yes" acts on #1 or is #1\'s next round').not.toBe(2)
  })

  it('his own words in the decision\'s own field answer it: out of Needs you, its labels no longer alive (round 3, N2)', async () => {
    const { t } = await twoRequests()
    const q2 = (await read(t.id)).messages.find((m) => m.req === 2)!.id
    await store.fileThreadMessage(NODE, { text: 'A barrel, but the small one', via: 'follow-up', at: ago(5), threadId: t.id, re: q2, reReplies: ['B1'] })
    let after = await read(t.id)
    const ask = requestsOf(after).find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!
    expect(ask.acted?.how).toBe('choice')
    expect(requestsOf(after).find((r) => r.no === 2)!.status).not.toBe('needs')
    expect(after.messages[after.messages.length - 1]!.reactsTo).toEqual({ req: 2 })
    // The old layer reads it as his answer too: the thread waits on him no more, so a later write of the node keeping its old fields asks nothing again.
    expect(after.state).toBe('working')
    expect(after.options).toBeUndefined()
    await nodeWrites(t.id, { reply: 'Ordering the small barrel.' })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).not.toBe('needs')
    // A label typed later picks nothing: the decision was answered.
    await store.fileThreadMessage(NODE, { text: 'Rain chain', via: 'chat', at: ago(2), threadId: t.id })
    after = await read(t.id)
    expect(requestsOf(after).find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted).toEqual(ask.acted)
    expect(after.messages[after.messages.length - 1]!.reactsTo, 'his later "Rain chain" is no choice on it').toBeUndefined()
  })

  it.each([
    ['an option', 'Barrel'],
    ['his own words', 'The barrel after all, with a lid'],
  ])('Change answer (%s) records his new answer on the decision and keeps the earlier one (round 3, N3)', async (_way, words) => {
    const { t } = await twoRequests()
    const q2 = (await read(t.id)).messages.find((m) => m.req === 2)!.id
    const first = ago(6)
    const second = ago(3)
    await store.fileThreadMessage(NODE, { text: 'Rain chain', via: 'follow-up', at: first, threadId: t.id, re: q2, reReplies: ['B1'] })
    await store.fileThreadMessage(NODE, { text: words, via: 'follow-up', at: second, threadId: t.id, re: q2, reReplies: ['B1'] })
    const after = await read(t.id)
    const ask = requestsOf(after).find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!
    expect(ask.acted).toEqual({ at: second, how: 'choice' })
    const his = after.messages.filter((m) => m.reactsTo?.req === 2).map((m) => m.text)
    expect(his, 'the earlier answer stays, the new one after it').toEqual(['Rain chain', words])
    expect(requestsOf(after).map((r) => r.no)).toEqual([1, 2])
  })

  it('"Yes" on a decision the node took back is no choice on it', async () => {
    const { t } = await twoRequests(['Yes', 'No'])
    await nodeWrites(t.id, { state: 'working' })
    await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: ago(1), threadId: t.id })
    const ask = requestsOf(await read(t.id)).flatMap((r) => r.replies).find((x) => x.kind === 'ask')!
    expect(ask.acted?.how).not.toBe('choice')
  })
})
