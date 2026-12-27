/**
 * The plain line of a question asked before threads_request_response, added later
 * (src/core/org/request-asks-fill.ts), on both backends of the threads store: it adds that line and
 * changes nothing else of any thread of the node, and its undo puts back exactly what was stored. A temp
 * home; made-up garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-asks-fill'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { withQuestionLines, writeQuestionLines } from '../../../src/core/org/request-asks-fill.js'
import { withRequestWords } from '../../../src/core/org/request-words-write.js'
import { requestHomes } from '../../../src/core/org/thread-requests-said.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const thread = (messages: unknown[]) => ({ id: 'th-00000000ab01', title: 'Tulips', state: 'answered', messages }) as unknown as OrgThread
const asks = (t: OrgThread) => t.messages.map((m) => (m as { asks?: string }).asks ?? null)

describe('which questions take a line', () => {
  const base = thread([{ id: 'm1', req: 1 }, { id: 'm2', req: 2, sameAs: 'm1' }, { id: 'm3', req: 3, asks: 'Is the hose long enough?' }, { id: 'm4', req: 4, reactsTo: { req: 3 } }, { id: 'm5', req: 3 }, { id: 'm6', req: 6 }])

  it('one line for a Request that has none; a head he has read, his thanks, an empty line and an unknown id are left', () => {
    const out = withQuestionLines(base, [
      { message: 'm1', asks: '  When do the\n tulips go in? ' }, { message: 'm2', asks: 'When do they go in?' }, { message: 'm3', asks: 'Hose?' },
      { message: 'm4', asks: 'Thanks' }, { message: 'm5', asks: 'Hose?' }, { message: 'm6', asks: ' ' }, { message: 'm9', asks: 'x' }, { message: 'm6', asks: 'water '.repeat(30) },
    ])
    expect(asks(out.t)).toEqual(['When do the tulips go in?', null, 'Is the hose long enough?', null, null, null])
    expect(out.written).toEqual(['m1'])
    expect(out.left.map((l) => `${l.message} ${l.why}`)).toEqual(['m2 has_line', 'm3 has_line', 'm4 no_question', 'm5 has_line', 'm6 empty', 'm9 no_question', 'm6 too_long'])
  })

  it('nothing to write answers the same thread; undo takes off only the line as written, never the agent\'s own', () => {
    expect(withQuestionLines(base, [{ message: 'm3', asks: 'Hose?' }]).t).toBe(base)
    const lines = [{ message: 'm1', asks: 'When do the tulips go in?' }, { message: 'm3', asks: 'Hose?' }]
    const back = withQuestionLines(withQuestionLines(base, lines).t, lines, true)
    expect(back.written).toEqual(['m1'])
    expect(back.left).toEqual([{ message: 'm3', why: 'not_this_line' }])
    expect(JSON.stringify(back.t)).toBe(JSON.stringify(base))
  })

  it('a line added later never stops the agent\'s own on his next question, and is not reworded by one', () => {
    const t = withQuestionLines(thread([{ id: 'm1', req: 1, answer: { text: 'In October.', at: '2026-01-05T09:00:00.000Z' } }, { id: 'm2', req: 2 }]), [{ message: 'm1', asks: 'When do the tulips go in?' }]).t
    const say = (x: OrgThread, line: string) => withRequestWords(x, { asks: line }, () => true, () => requestHomes([x])).t
    expect(asks(say(t, 'How deep?'))).toEqual(['When do the tulips go in?', 'How deep?'])
    expect(asks(say(say(t, 'How deep?'), 'How deep are they?'))).toEqual(['When do the tulips go in?', 'How deep?'])
  })
})

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

let n = 0
describe.each([['JSON files', false], ['the Threads database', true]] as const)('stored in %s', (_, db) => {
  let NODE = ''
  beforeEach(async () => {
    NODE = `node-asks-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
  })
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const file = async () => JSON.stringify((await store.readThreads(NODE)).threads)
  const bare = (s: string) => JSON.stringify((JSON.parse(s) as OrgThread[]).map((t) => ({ ...t, messages: t.messages.map(({ asks: _a, ...m }: never) => m) })))

  it('adds the line and nothing else, on that thread or any other, and undo puts back exactly what was stored', async () => {
    const q = await store.fileThreadMessage(NODE, { text: 'so when do the tulips go in then', via: 'chat', at: ago(9) })
    const id = q.thread.id
    await store.setThreadAnswers(NODE, [{ threadId: id, messageId: q.thread.messages[0]!.id, text: 'In November, once the soil is cold.', at: ago(8) }] as never).catch(() => {})
    await store.fileThreadMessage(NODE, { text: 'and how deep', via: 'chat', at: ago(6), threadId: id })
    await store.fileThreadMessage(NODE, { text: 'is the hose long enough', via: 'chat', at: ago(5) })
    // A thread older releases kept: whatever another write moves on it is moved before the count.
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur }, out: null }))
    const before = await file()
    const his = (JSON.parse(before) as OrgThread[]).find((t) => t.id === id)!.messages
    const lines = [{ message: his[0]!.id, asks: 'When do the tulips go in?' }]
    const told: unknown[] = []
    bus.subscribe('test-question-lines', (e) => { if (e.name === EventNames.ORG_THREADS_CHANGED) told.push(e.data) }, { global: true })
    expect(await writeQuestionLines(NODE, id, lines)).toEqual({ thread: id, written: [his[0]!.id], left: [] })
    bus.unsubscribe('test-question-lines')
    // The page that shows the card draws the line at once.
    expect(told).toEqual([expect.objectContaining({ taskId: NODE, threadId: id })])
    const after = await file()
    expect(after).not.toBe(before)
    expect(asks((JSON.parse(after) as OrgThread[]).find((t) => t.id === id)!)[0]).toBe('When do the tulips go in?')
    expect(bare(after)).toBe(bare(before))
    expect((await writeQuestionLines(NODE, id, lines)).left).toEqual([{ message: his[0]!.id, why: 'has_line' }])
    expect(await file()).toBe(after)
    expect((await writeQuestionLines(NODE, id, lines, true)).written).toEqual([his[0]!.id])
    expect(await file()).toBe(before)
  })

  it('an old "on it" he never read stays unread: only another write of the thread may mark it', async () => {
    const q = await store.fileThreadMessage(NODE, { text: 'is the hose long enough', via: 'chat', at: ago(9) })
    const m = q.thread.messages[0]!.id
    // As a release before the quiet-read rule left it: the node's holding words, its summary too, unread on a pending thread.
    const old = (t: OrgThread) => ({ ...t, state: 'pending', reply: 'On it.', replyAt: ago(8), by: 'agent', messages: t.messages.map((x) => ({ ...x, answer: { text: 'On it.', at: ago(8) }, replies: [{ name: 'A1', id: 'rp-0000000000a1', at: ago(8), filedAt: ago(8), kind: 'working', said: true, text: 'On it.', from: 'answer', placed: true }] })) }) as unknown as OrgThread
    const file0 = await store.readThreads(NODE)
    await store.writeThreadsFor(NODE, (cur) => ({ file: cur, out: null }), { keepsChatOnly: true, last: () => ({ ...file0, threads: file0.threads.map(old) }) })
    const before = await file()
    await writeQuestionLines(NODE, q.thread.id, [{ message: m, asks: 'Is the hose long enough?' }])
    const after = await file()
    expect(asks((JSON.parse(after) as OrgThread[])[0]!)).toEqual(['Is the hose long enough?'])
    expect(bare(after)).toBe(bare(before))
    // The same thread, changed by a write of the node's: the rule marks it, so this fixture is one the line could have marked.
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, latest: 'Measuring the hose' })) }, out: null }))
    expect(bare(await file())).toMatch(/readAt|entriesRead/)
  })

  it('undo works on a closed thread, and on a question split out since', async () => {
    const q = await store.fileThreadMessage(NODE, { text: 'is the hose long enough', via: 'chat', at: ago(9) })
    const two = await store.fileThreadMessage(NODE, { text: 'and does it leak', via: 'chat', at: ago(2), threadId: q.thread.id })
    const [a, b] = two.thread.messages.map((m) => m.id)
    const said = { [a!]: 'Is the hose long enough?', [b!]: 'Does the hose leak?' }
    const wrote = await writeQuestionLines(NODE, q.thread.id, [a!, b!].map((message) => ({ message, asks: said[message]! })))
    const lines = wrote.written.map((message) => ({ message, asks: said[message]! }))
    await store.splitThread(NODE, q.thread.id, b!, 'human', { keepOpen: true })
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, closed: { how: 'acked', at: ago(1), by: 'human' } }) as OrgThread) }, out: null }))
    const back = await writeQuestionLines(NODE, q.thread.id, lines, true)
    expect(back.written.sort()).toEqual(lines.map((l) => l.message).sort())
    expect(await file()).not.toContain('"asks"')
  })

  it('a closed thread takes them and stays closed; one that is not there is refused', async () => {
    const q = await store.fileThreadMessage(NODE, { text: 'is the hose long enough', via: 'chat', at: ago(5) })
    const lines = [{ message: q.thread.messages[0]!.id, asks: 'Is the hose long enough?' }]
    await expect(writeQuestionLines(NODE, 'th-0000000000ff', lines)).rejects.toMatchObject({ code: 'no_thread' })
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, closed: { how: 'acked', at: ago(1), by: 'human' } }) as OrgThread) }, out: null }))
    const was = (await store.readThreads(NODE)).threads.map(({ messages: _m, ...t }) => t)
    expect((await writeQuestionLines(NODE, q.thread.id, lines)).written).toEqual([lines[0]!.message])
    expect((await store.readThreads(NODE)).threads.map(({ messages: _m, ...t }) => t)).toEqual(was)
  })
})
