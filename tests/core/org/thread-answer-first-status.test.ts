/**
 * What his reply on a card that waits on his decision makes of the thread's status
 * (threads_answer_before_ask with threads_requests; thread-return.ts, thread-status5.ts): the decision
 * is over, his words are the node's work, and a decision asked again with his answer is asked once.
 */
import { boxWords } from '../../helpers/box-words.js'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-answer-first-status'))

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

  const asks = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies).filter((r) => r.kind === 'ask')

  it('his words that decide it end it: the node\'s work, and nothing is asked again', async () => {
    const id = await decision()
    const mine = await says(id, 'Go with the big pot, the small ones dry out.')
    // The first answer is still his to read; what he just wrote is the node's work.
    expect((await reads(id)).head).toBe('read')
    expect((await reads(id)).requests).not.toContain('needs')
    expect(boxWords(status5Of(await read(id), Date.now()))[mine]).toBe('unanswered')
  })

  it('his question on it ends it with nothing chosen: WIP until the node answers and asks it again, then the same decision, with its choices', async () => {
    const id = await decision()
    const q = await says(id, 'Why not one long trough?')
    expect((await reads(id)).head).toBe('read')
    expect(boxWords(status5Of(await read(id), Date.now()))[q]).toBe('unanswered')
    // Over, as any reply of his ends it: his words are kept on its asking as his reply, and no choice was taken from them.
    expect(new Set((await asks(id)).map((r) => r.acted?.how))).toEqual(new Set(['reply']))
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

  it('a remark ends it too: no word of his is read for what it says about the decision', async () => {
    const id = await decision()
    await says(id, 'The sill gets sun until noon.')
    expect((await reads(id)).head).not.toBe('decide')
    expect((await reads(id)).requests).not.toContain('needs')
  })
})
