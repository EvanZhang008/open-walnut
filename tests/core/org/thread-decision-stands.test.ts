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

  it('"Yes" on a decision the node took back is no choice on it', async () => {
    const { t } = await twoRequests(['Yes', 'No'])
    await nodeWrites(t.id, { state: 'working' })
    await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: ago(1), threadId: t.id })
    const ask = requestsOf(await read(t.id)).flatMap((r) => r.replies).find((x) => x.kind === 'ask')!
    expect(ask.acted?.how).not.toBe('choice')
  })
})
