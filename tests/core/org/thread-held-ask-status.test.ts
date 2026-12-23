/**
 * Guard: a decision set aside for his question reads as undecided and nothing else (experiments
 * threads_answer_before_ask with threads_requests; thread-held-ask.ts, thread-status5.ts). The rule that
 * keeps a request's decision open across his words on ANOTHER request (thread-requests-write.ts
 * keepDecisions, `keptOpen`) must not keep one he asked about: its card head read "Need you to decide"
 * with no choices on it. Through the store, on both backends, at every step of the way: his question,
 * the decision asked again, the answer, the choices back at his word, and his own words deciding it.
 * A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-held-ask-status'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'

let NODE = 'node-held-ask-status'
let n = 0
const BY = 'task:garden-7' as const
let last = 0
/** The time now, later than every time given before it: each step happens after the one before. */
const next = () => { while (Date.now() <= last) { /* the next millisecond */ } last = Date.now(); return new Date(last).toISOString() }
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const ASK = { state: 'needs' as const, ask: 'One big pot or three small ones?', reply: 'Both were priced. I recommend the big pot. Once you pick, I order it from the farm shop.', user_kind: 'spending' as const, user_kind_why: 'the dearer choice costs twice the budget he set', options: [{ label: 'One big pot', recommended: true }, { label: 'Three small pots' }] }
/** The card head's status, and every request's. */
const reads = async (id: string) => { const t = await read(id); return { head: status5Of(t, Date.now()).thread, requests: requestsOf(t).map((r) => r.status) } }

afterAll(async () => {
  setThreadsRequests(false)
  setAnswerBeforeAsk(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-held-ask-status-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
    setAnswerBeforeAsk(true)
  })

  const says = async (id: string, text: string) => (await store.fileThreadMessage(NODE, { text, via: 'follow-up', at: next(), threadId: id })).message.id
  const answers = (msg: string, text: string) => store.setThreadAnswers(NODE, new Map([[msg, { text, at: next() }]]))
  const write = (id: string, patch: Parameters<typeof store.patchThread>[2]) => { next(); return store.patchThread(NODE, id, patch, BY) }
  /** A decision put up under his first request, which has its answer. */
  async function decision(): Promise<string> {
    const q = await store.fileThreadMessage(NODE, { text: 'Price the pots for the basil.', via: 'chat', at: next() })
    await answers(q.message.id, 'Pricing both now.')
    await write(q.thread.id, ASK)
    expect((await reads(q.thread.id)).head).toBe('decide')
    return q.thread.id
  }

  it('undecided is "Need you to decide" only once his question has its answer, never over it', async () => {
    const id = await decision()
    const q = await says(id, 'Why does the big one dry out more slowly?')
    expect((await read(id)).askAfterAnswer?.own).toBe(true)
    expect(await reads(id), 'his question').not.toMatchObject({ head: 'decide' })
    expect((await reads(id)).requests).not.toContain('needs')
    await write(id, { ...ASK, decision: 'same' })
    expect((await reads(id)).head, 'asked again before the answer').not.toBe('decide')
    await answers(q, 'It holds nine litres, so a hot day takes a third of its water.')
    await write(id, { state: 'answered', reply: 'Answered: it holds more water.' })
    await write(id, { ...ASK, decision: 'same' })
    // 2026-12-23: with his answer in, the decision asked again is his to make, with its buttons.
    expect((await reads(id)).head, 'asked again after the answer').toBe('decide')

    const more = await says(id, 'show me the options again')
    await answers(more, 'Here are the two choices again.')
    expect((await read(id)).state, 'the choices are back').toBe('needs')
    expect((await reads(id)).head).toBe('decide')

    await answers(await says(id, 'What happens if I am away for a week?'), 'It holds water for ten days.')
    await write(id, { state: 'answered' })
    expect((await reads(id)).head, 'asked about again').toBe('read')
    // Escaped: "approved, I will click it in the review page".
    await answers(await says(id, '\u6279\u51c6\uff0c\u6211\u53bb\u8bc4\u5ba1\u9875\u9762\u70b9'), 'The big pot it is.')
    await write(id, { state: 'answered' })
    expect((await read(id)).askAfterAnswer).toBeUndefined()
    expect((await reads(id)).head, 'decided in his words').toBe('read')
    expect((await reads(id)).requests).not.toContain('needs')
  })

  const asks = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies).filter((r) => r.kind === 'ask')

  it('his words that decide it settle it: the node\'s work, and nothing is asked again', async () => {
    const id = await decision()
    const mine = await says(id, 'Go with the big pot, the small ones dry out.')
    // The first answer is still his to read; what he just wrote is the node's work.
    expect((await reads(id)).head).toBe('read')
    expect((await asks(id)).map((r) => r.acted?.how)).toEqual(['choice'])
    expect(status5Of(await read(id), Date.now()).boxes[mine]).toBe('wip')
  })

  it('his question on it settles nothing: WIP until the node answers and asks it again, then the same decision, with its choices', async () => {
    const id = await decision()
    const q = await says(id, 'Why not one long trough?')
    expect((await reads(id)).head).toBe('read')
    expect(status5Of(await read(id), Date.now()).boxes[q]).toBe('wip')
    expect((await asks(id)).every((r) => !r.acted)).toBe(true)
    await answers(q, 'A trough does not fit the sill.')
    await write(id, { ...ASK, decision: 'same' })
    const t = await read(id)
    expect((await reads(id)).head).toBe('decide')
    expect(t.options?.map((o) => o.label)).toEqual(ASK.options.map((o) => o.label))
    // Once: the first asking, under his earlier request, is history.
    const open = (await asks(id)).filter((r) => !r.acted)
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({ ask: ASK.ask, options: ASK.options.map((o) => o.label) })
    expect((await reads(id)).requests.filter((x) => x === 'needs')).toHaveLength(1)
  })

  it('a remark settles nothing and sets nothing aside: the decision still waits on him', async () => {
    const id = await decision()
    await says(id, 'The sill gets sun until noon.')
    expect((await reads(id)).head).toBe('decide')
    expect((await asks(id)).every((r) => !r.acted)).toBe(true)
  })
})
