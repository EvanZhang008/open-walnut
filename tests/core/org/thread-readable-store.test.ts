/**
 * A request's readable version through the store (experiment threads_request_readable;
 * src/core/org/thread-readable-write.ts, threads-store.ts mutateThreads and setRequestReadable), on
 * both backends: his long request filed gets a title and summary on its head once he stops typing,
 * his words stay as typed; his next line in a row joins the same version; a lost number or a check
 * that is not FAITHFUL stores nothing; words that changed meanwhile are never covered by an old
 * version; an agent's words, short words and the switch off start nothing. Only the small model is
 * scripted. A temp home; invented garden data.
 *
 * The wait for his next line keeps its real length here (thread-readable-write.ts READABLE_SETTLE_MS), so no line lands
 * outside it however slow a run is: each test ends the wait itself once its last line is filed
 * (`settled`, which first waits for every filed line to reach the wait). 2026-12-18: a 30 ms wait
 * left the first of two lines settled alone when the second write took longer (red 2 of 8).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-readable-store'))

/** The small model's answers, in order; each call's prompt kept. */
const answers: string[] = []
const calls: Array<{ system: string; input: string; source: string }> = []
vi.mock('../../../src/core/fast-model-call.js', () => ({
  callFastModel: async (c: { system: string; input: string; source: string }) => {
    calls.push(c)
    const text = answers.shift() ?? 'SKIP'
    if (text === 'THROW') throw new Error('the fast model timed out')
    return { text, ms: 1 }
  },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setThreadsReadable } from '../../../src/core/org/thread-readable-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _readableSettledForTesting, _resetReadableForTesting, makeReadable } from '../../../src/core/org/thread-readable-write.js'
import { wordsMark, type ReadableVersion } from '../../../src/core/org/thread-readable.js'

let NODE = 'node-readable'
let n = 0
const LONG = 'so i was thinking maybe we move the tomatos to the south bed but only if the soil there drains ok, ideally before the 15th, and no more than 12 plants because the rest go to the neighbours'
const DRAFT = 'TITLE: Move the tomatoes to the south bed?\nSUMMARY: Only if its soil drains; ideally before the 15th; at most 12 plants, the rest go to the neighbours.'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const head = async (threadId: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === threadId)!.messages[0]! as { text: string; readable?: ReadableVersion }
const settled = _readableSettledForTesting

afterAll(async () => {
  setThreadsRequests(false)
  setThreadsReadable(false)
  _resetReadableForTesting()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-readable-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
    setThreadsReadable(true)
    _resetReadableForTesting()
    answers.length = 0
    calls.length = 0
  })

  it('his long request gets a title and summary on its head once he stops; his words stay as typed', async () => {
    answers.push(DRAFT, 'FAITHFUL')
    const q = await store.fileThreadMessage(NODE, { text: LONG, via: 'chat', at: ago(1) })
    await settled()
    const h = await head(q.thread.id)
    expect(h.readable).toBeDefined()
    expect(h.text).toBe(LONG)
    expect(h.readable).toMatchObject({ title: 'Move the tomatoes to the south bed?', of: wordsMark(LONG) })
    expect(calls.map((c) => c.source)).toEqual(['thread-readable', 'thread-readable'])
    expect(calls[0]!.input).toContain(LONG)
    // Made once: the same words never ask the model again.
    expect(await makeReadable(NODE, q.thread.id, 1)).toBe('already made')
    expect(calls).toHaveLength(2)
  })

  it('his next line in a row joins the same request: one version of both lines', async () => {
    answers.push(DRAFT, 'FAITHFUL')
    const q = await store.fileThreadMessage(NODE, { text: LONG, via: 'chat', at: ago(2) })
    await store.fileThreadMessage(NODE, { text: 'and the peppers too', via: 'chat', at: ago(1), threadId: q.thread.id })
    await settled()
    expect((await head(q.thread.id)).readable).toBeDefined()
    expect(calls).toHaveLength(2)
    expect(calls[0]!.input).toContain('and the peppers too')
    expect((await head(q.thread.id)).readable!.of).toBe(wordsMark(`${LONG}\n\nand the peppers too`))
  })

  it('a code in his words never reaches the model nor the version', async () => {
    const CODE = '482913'
    answers.push(`TITLE: Log in and check the seed order\nSUMMARY: Log in with code ${CODE} and check the seed order; ideally before the 15th, no more than 12 packets.`, 'FAITHFUL')
    const q = await store.fileThreadMessage(NODE, { text: `${LONG}. my one time code is ${CODE}, log in for me and check the seed order`, via: 'chat', at: ago(1) })
    await settled()
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((c) => !c.input.includes(CODE))).toBe(true)
    expect(JSON.stringify((await head(q.thread.id)).readable ?? {})).not.toContain(CODE)
  })

  it('a request holding an agent\'s post is never rewritten in his voice', async () => {
    const q = await store.fileThreadMessage(NODE, { text: LONG, via: 'chat', at: ago(3) })
    // An agent posts on the node's own Threads before any reply: its words join his request.
    await store.fileThreadMessage(NODE, { text: 'Found it, the shed joint, replacing it next week', via: 'import', at: ago(2), threadId: q.thread.id, writer: 'task:aaaaaaaa-1111-4222-8333-555555555555' })
    answers.push(DRAFT, 'FAITHFUL')
    await store.fileThreadMessage(NODE, { text: 'ok thanks, also the timer', via: 'chat', at: ago(1), threadId: q.thread.id })
    const t = (await store.readThreads(NODE)).threads.find((x) => x.id === q.thread.id)!
    const reqs = t.messages.map((m) => (m as { req?: number }).req)
    // Lines in a row with no reply between are one request, the agent's post too.
    expect(new Set(reqs).size).toBe(1)
    expect(await makeReadable(NODE, q.thread.id, reqs[0]!)).toBe('holds words not his')
    expect(calls).toHaveLength(0)
    expect((await head(q.thread.id)).readable).toBeUndefined()
  })

  it('a version of his earlier words goes once his new line gets none', async () => {
    answers.push(DRAFT, 'FAITHFUL')
    const q = await store.fileThreadMessage(NODE, { text: LONG, via: 'chat', at: ago(2) })
    await settled()
    expect((await head(q.thread.id)).readable).toBeDefined()
    answers.push(DRAFT, 'CHANGED')
    await store.fileThreadMessage(NODE, { text: 'and only the cherry ones', via: 'chat', at: ago(1), threadId: q.thread.id })
    await settled()
    expect(calls).toHaveLength(4)
    expect((await head(q.thread.id)).readable).toBeUndefined()
  })

  it('a remake whose call fails takes the version of his earlier words off too', async () => {
    answers.push(DRAFT, 'FAITHFUL')
    const q = await store.fileThreadMessage(NODE, { text: LONG, via: 'chat', at: ago(2) })
    await settled()
    expect((await head(q.thread.id)).readable).toBeDefined()
    answers.push('THROW')
    await store.fileThreadMessage(NODE, { text: 'and only the cherry ones', via: 'chat', at: ago(1), threadId: q.thread.id })
    await settled()
    expect((await head(q.thread.id)).readable).toBeUndefined()
    expect(calls).toHaveLength(3)
  })

  it('a lost number or a check that is not FAITHFUL stores nothing', async () => {
    answers.push('TITLE: Move the tomatoes?\nSUMMARY: Move them south if it drains, ideally soon.')
    const q = await store.fileThreadMessage(NODE, { text: LONG, via: 'chat', at: ago(1) })
    await settled()
    expect(calls).toHaveLength(1)
    expect((await head(q.thread.id)).readable).toBeUndefined()
    answers.push(DRAFT, 'CHANGED')
    expect(await makeReadable(NODE, q.thread.id, 1)).toBe('not faithful')
    expect((await head(q.thread.id)).readable).toBeUndefined()
  })

  it('a version of words that changed meanwhile is never stored', async () => {
    setThreadsReadable(false)
    const q = await store.fileThreadMessage(NODE, { text: LONG, via: 'chat', at: ago(1) })
    const stale: ReadableVersion = { title: 'Move the tomatoes?', summary: 'Only if it drains.', lang: 'his own', at: ago(0), of: wordsMark('an older version of his words') }
    expect(await store.setRequestReadable(NODE, q.thread.id, 1, undefined, stale)).toBe(false)
    expect(await store.setRequestReadable(NODE, q.thread.id, 1, undefined, { ...stale, of: wordsMark(LONG) })).toBe(true)
    expect((await head(q.thread.id)).readable?.of).toBe(wordsMark(LONG))
  })

  it('short words, an agent\'s words and the switch off start nothing', async () => {
    await store.fileThreadMessage(NODE, { text: 'Water the ferns?', via: 'chat', at: ago(3) })
    await store.fileThreadMessage(NODE, { text: LONG, via: 'chat', at: ago(2), writer: 'task:aaaaaaaa-1111-4222-8333-555555555555' })
    setThreadsReadable(false)
    await store.fileThreadMessage(NODE, { text: `${LONG} please`, via: 'chat', at: ago(1) })
    await settled()
    expect(calls).toHaveLength(0)
  })
})
