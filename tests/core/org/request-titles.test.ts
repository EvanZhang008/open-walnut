/**
 * A Request's title (experiment threads_request_response): written by a card line (src/core/org/request-words-write.ts) or by
 * thread_update `request` (src/core/org/request-call.ts), through one write (src/core/org/request-titles.ts), on both
 * backends of the threads store. It opens the Request, says it better later, and is no message: nothing but the title
 * moves. A temp home; made-up garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-titles'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { requestResponseNow, setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { checkRequestCalls, requestCallOf, withRequestCalls, writeRequestCalls } from '../../../src/core/org/request-call.js'
import { threadTitleOf } from '../../../src/core/org/request-titles.js'
import { writeQuestionLines } from '../../../src/core/org/request-asks-fill.js'
import { withRequestWords, writeRequestWords, type RequestWords } from '../../../src/core/org/request-words-write.js'
import { requestHomes } from '../../../src/core/org/thread-requests-said.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

type M = { id: string; req?: number; asks?: string; asksAbout?: string }
const thread = (messages: M[], more: object = {}) => ({ id: 'th-00000000ab01', title: 'Tulips', state: 'answered', messages, ...more }) as unknown as OrgThread
const titles = (t: OrgThread) => (t.messages as M[]).map((m) => (m.asks ? [m.asks, ...(m.asksAbout ? [m.asksAbout] : [])].join(' | ') : null))
const line = (t: OrgThread, said: RequestWords, saw: (id: string) => boolean = () => true) => withRequestWords(t, said, (_t, m) => saw(m.id), () => requestHomes([t])).t
const refusal = (f: () => unknown): string => { try { f(); return 'went through' } catch (err) { return (err as Error).message } }

describe('a card line titles the Request of his newest message', () => {
  const two = thread([{ id: 'm1', req: 1 }, { id: 'm2', req: 2 }])
  it('opens it, says it better as often as it no longer fits, and leaves what it does not say', () => {
    const open = line(two, { requestTitle: 'Tulip depth in sand', requestAbout: 'How deep they go, for the bed by the wall' })
    expect(titles(open)).toEqual([null, 'Tulip depth in sand | How deep they go, for the bed by the wall'])
    const again = line(open, { requestTitle: 'Tulip and crocus depth in sand' })
    expect(titles(again)).toEqual([null, 'Tulip and crocus depth in sand | How deep they go, for the bed by the wall'])
    expect(line(again, { requestTitle: 'Tulip and crocus depth in sand' }), 'the same again').toBe(again)
    expect(line(two, { requestAbout: 'A description of no title' }), 'a description alone opens nothing').toBe(two)
  })
  it('put with an earlier one it is that Request: one title, on its first message', () => {
    const apart = thread([{ id: 'm1', req: 1, asks: 'Tulip depth' }, { id: 'm2', req: 2, asks: 'Depth again', asksAbout: 'The wall bed' }, { id: 'm3', req: 3 }])
    const one = line(line(apart, { same: [1, 2] }), { requestTitle: 'Depth of the bulbs' })
    expect(titles(one)).toEqual(['Depth of the bulbs', null, null])
    expect(titles(line(thread([{ id: 'm1', req: 1 }, { id: 'm2', req: 2 }]), { same: [1], requestTitle: 'Depth of the bulbs', requestAbout: 'For the wall bed' }))).toEqual(['Depth of the bulbs | For the wall bed', null])
  })
  it('asks= of an older prompt is the title while there is none, written once', () => {
    const t = line(two, { asks: 'How deep?' })
    expect(titles(t)).toEqual([null, 'How deep?'])
    expect(line(t, { asks: 'How deep, then?' })).toBe(t)
    expect(titles(line(t, { requestTitle: 'Tulip depth' }))).toEqual([null, 'Tulip depth'])
    const titled = thread([{ id: 'm1', req: 1, asks: 'Tulip depth' }, { id: 'm2', req: 2, sameAs: 'm1' } as M])
    expect(line(titled, { asks: 'How deep?' }), 'its Request has one').toBe(titled)
  })
  it('his thanks, a message the reply did not read and a closed thread take none', () => {
    const thanked = thread([{ id: 'm1', req: 1 }, { id: 'm2', reactsTo: { req: 1 } } as M])
    expect(line(thanked, { requestTitle: 'Thanks' })).toBe(thanked)
    expect(titles(line(two, { requestTitle: 'Tulip depth' }, (id) => id !== 'm2'))).toEqual(['Tulip depth', null])
    const closed = thread([{ id: 'm1', req: 1 }], { closed: { by: 'human', how: 'acked', at: '2026-01-05T08:00:00.000Z' } })
    expect(line(closed, { requestTitle: 'Tulip depth' })).toBe(closed)
  })
  it('names an untitled thread too, and never one that has a name', () => {
    expect(threadTitleOf({ requestTitle: 'Tulip depth' }, {})).toBe('Tulip depth')
    expect(threadTitleOf({ requestTitle: 'Tulip depth' }, { titled: true })).toBeUndefined()
    expect(threadTitleOf({ title: 'Bulbs', requestTitle: 'Tulip depth' }, { titled: true })).toBe('Bulbs')
  })
})

describe('a call titles by the number of a message of his', () => {
  const t = thread([{ id: 'm1', req: 1 }, { id: 'm2', req: 2, sameAs: 'm1' } as M, { id: 'm3', req: 3 }, { id: 'm4', reactsTo: { req: 3 } } as M])
  it('one or a list, on the Request that message is in', () => {
    expect(requestCallOf(undefined)).toBeNull()
    expect(requestCallOf({ in: '#18', title: ' Tulip\n depth ', about: 'The wall bed' })).toEqual([{ in: 18, title: 'Tulip depth', about: 'The wall bed' }])
    const calls = requestCallOf([{ in: '#2', title: 'Tulip depth', about: 'The wall bed' }, { in: 3, title: 'The hose' }])!
    const out = withRequestCalls(t, calls)
    expect(titles(out)).toEqual(['Tulip depth | The wall bed', null, 'The hose', null])
    expect(withRequestCalls(out, calls), 'the same again').toBe(out)
  })
  it('with no title, or a number that is on nothing there, nothing is written and the refusal holds the call that works', () => {
    for (const bad of [{ in: '#3' }, { in: '#3', title: ' ' }, { in: '#3', about: 'The hose' }]) expect(refusal(() => requestCallOf(bad))).toMatch(/^request: #3 is given no title, so nothing was written: send \{"in":"#3","title":/)
    for (const bad of [{ title: 'The hose' }, { in: 'new', title: 'The hose' }, 'x', { in: 0, title: 'x' }]) expect(refusal(() => requestCallOf(bad))).toMatch(/^request: in is the number of a message of his \("#18"\), not .*so nothing was written: send \{"in":"#18"/)
    expect(refusal(() => requestCallOf([]))).toContain('not 1 to')
    const calls = requestCallOf([{ in: '#3', title: 'The hose' }, { in: '#9', title: 'Leaks' }])!
    expect(refusal(() => withRequestCalls(t, calls))).toBe('request: #9 is no message of his on th-00000000ab01 (his there: #1, #2, #3), so nothing was written: send thread_update {"id":"th-00000000ab01","request":{"in":"#3","title":"..."}}.')
    const other = { ...thread([{ id: 'm9', req: 9 }]), id: 'th-00000000ab02' } as OrgThread
    expect(refusal(() => withRequestCalls(t, calls, [t, other]))).toBe('request: #9 is on th-00000000ab02, not on th-00000000ab01, so nothing was written: send thread_update {"id":"th-00000000ab02","request":{"in":"#9","title":"..."}}.')
    expect(refusal(() => withRequestCalls(t, requestCallOf([{ in: '#1', title: 'Depth' }, { in: '#2', title: 'Depth again' }])!))).toMatch(/#1 and #2 are one Request, which has one title, so nothing was written/)
    expect(titles(t)).toEqual([null, null, null, null])
  })
})

afterAll(async () => {
  setThreadsRequests(false); setRequestResponse(false); setReplyIsCard(false); setReplyTag(false); setOneMatter(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

let n = 0
describe.each([['JSON files', false], ['the Threads database', true]] as const)('a title is no message, stored in %s', (_, db) => {
  let NODE = ''
  let id = ''
  beforeEach(async () => {
    NODE = `node-titles-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setReplyTag(true); setOneMatter(true); setReplyIsCard(true); setThreadsRequests(true); setRequestResponse(true)
    expect(requestResponseNow()).toBe(true)
    const q = await store.fileThreadMessage(NODE, { text: 'so when do the tulips go in then', via: 'chat', at: ago(9) })
    id = q.thread.id
    await store.fileThreadMessage(NODE, { text: 'and how deep', via: 'chat', at: ago(6), threadId: id })
    await store.fileThreadMessage(NODE, { text: 'is the hose long enough', via: 'chat', at: ago(5) })
    // An old "on it" he never read, a chat-only card and an unread result: what another write of the node may move.
    const file = await store.readThreads(NODE)
    const old = (t: OrgThread) => (t.id !== id ? { ...t, chatOnly: true } : { ...t, state: 'pending', reply: 'On it.', replyAt: ago(8), by: 'agent', messages: t.messages.map((x, i) => (i ? { ...x, req: 57 } : { ...x, answer: { text: 'On it.', at: ago(8) }, replies: [{ name: 'A1', id: 'rp-0000000000a1', at: ago(8), filedAt: ago(8), kind: 'working', said: true, text: 'On it.', from: 'answer', placed: true }] })) }) as unknown as OrgThread
    await store.writeThreadsFor(NODE, (cur) => ({ file: cur, out: null }), { keepsChatOnly: true, last: () => ({ ...file, threads: file.threads.map(old) }) })
  })
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  /** The node's file, every field of it, less the titles. */
  const bare = async () => { const f = await store.readThreads(NODE); return JSON.stringify({ ...f, threads: f.threads.map((t) => ({ ...t, messages: (t.messages as M[]).map(({ asks: _a, asksAbout: _b, ...m }) => m) })) }) }
  const now = async () => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
  const heard = async (f: () => Promise<unknown>) => {
    const told: unknown[] = []
    bus.subscribe('test-request-titles', (e) => { if (e.name === EventNames.ORG_THREADS_CHANGED) told.push(e.data) }, { global: true })
    try { await f() } finally { bus.unsubscribe('test-request-titles') }
    return told
  }

  it('a card line and a call open and change it, and every other field of every thread and of the file stays', async () => {
    const before = await bare()
    const told = await heard(() => writeRequestWords(NODE, [{ thread: id, state: 'working', requestTitle: 'Tulip depth', requestAbout: 'For the wall bed' }], () => true))
    expect(titles(await now())).toEqual([null, 'Tulip depth | For the wall bed'])
    expect(await bare()).toBe(before)
    expect(told, 'the page draws the line at once').toEqual([expect.objectContaining({ taskId: NODE, threadId: id, kind: 'updated' })])
    const nos = ((await now()).messages as M[]).map((m) => m.req!)
    const out = await writeRequestCalls(NODE, id, requestCallOf([{ in: `#${nos[0]}`, title: 'Planting day' }, { in: `#${nos[1]}`, title: 'Tulip and crocus depth' }])!)
    expect(titles(out)).toEqual(['Planting day', 'Tulip and crocus depth | For the wall bed'])
    expect(await bare()).toBe(before)
    expect(await heard(() => writeRequestCalls(NODE, id, requestCallOf({ in: `#${nos[0]}`, title: 'Planting day' })!)), 'nothing new: nobody is told').toEqual([])
    // The same thread changed by a write of the node's: the rules move its marks, so this fixture is one a title could have moved.
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, latest: 'Measuring' })) }, out: null }))
    expect(await bare()).toMatch(/readAt|entriesRead/)
  })

  it('a refused call writes nothing, and the lines added to older questions take a description by the same write', async () => {
    const before = JSON.stringify(await store.readThreads(NODE))
    const his = (await now()).messages as M[]
    for (const door of [checkRequestCalls, writeRequestCalls]) await expect(door(NODE, id, requestCallOf([{ in: `#${his[0]!.req}`, title: 'Planting day' }, { in: '#77', title: 'Leaks' }])!)).rejects.toThrow('#77 is no message of his')
    await expect(writeRequestCalls(NODE, 'th-0000000000ff', requestCallOf({ in: '#1', title: 'Leaks' })!)).rejects.toMatchObject({ code: 'no_thread' })
    expect(JSON.stringify(await store.readThreads(NODE))).toBe(before)
    const lines = [{ message: his[0]!.id, asks: 'Planting day', about: 'When the tulips go in' }]
    expect((await writeQuestionLines(NODE, id, lines)).written).toEqual([his[0]!.id])
    expect(titles(await now())).toEqual(['Planting day | When the tulips go in', null])
    expect((await writeQuestionLines(NODE, id, [{ ...lines[0]!, about: 'Another' }])).left, 'never reworded there').toEqual([{ message: his[0]!.id, why: 'has_line' }])
    await writeQuestionLines(NODE, id, lines, true)
    expect(JSON.stringify(await store.readThreads(NODE))).toBe(before)
  })

  it('switched off, a line writes none', async () => {
    setRequestResponse(false)
    const before = JSON.stringify(await store.readThreads(NODE))
    await writeRequestWords(NODE, [{ thread: id, state: 'working', requestTitle: 'Tulip depth' }], () => true)
    expect(JSON.stringify(await store.readThreads(NODE))).toBe(before)
  })
})
