/**
 * Branch out through the store, on both backends (src/core/org/thread-branch-out.ts,
 * threads-store.ts splitThread `request` and fileThreadMessage's second write, thread-capture.ts's
 * plan): a request with its follow-ups becomes a sub-thread keeping its numbers; his words from one
 * card's Branch out read that reply, open a sub-thread under the thread with where it started, and
 * the node is told that sub-thread; with threads_layers off his words stay a Reply there. A temp
 * home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-branch-out-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { answerMark, requestsOf } from '../../../src/core/org/thread-requests.js'
import { prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { BRANCH_NEEDS_LAYERS, NESTED_STAYS } from '../../../src/core/org/thread-branch-out.js'
import { requestWords, wordsMark } from '../../../src/core/org/thread-readable.js'
import { BRANCH_OUT, boxOfWire } from '../../../src/core/org/box-ref.js'
import { ThreadError } from '../../../src/core/org/threads-model.js'

let NODE = 'node-branch'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)
const SOURCE = 'th-a1b2c3d4e5f6'

/** #1 his question with its answer A1 unread, #2 a later question, #3 his follow-up typed under #2. */
async function seed(): Promise<void> {
  const a1 = { text: 'Morden Blush and William Baffin take clay.', at: ago(40) }
  await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, {
    id: SOURCE, title: 'Rose bed', titled: true, state: 'answered', tno: 1, createdAt: ago(60), updatedAt: ago(20), by: 'agent',
    messages: [
      { id: 'tm-a1b2c301', at: ago(60), text: 'Which roses survive clay soil?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: a1, answerFiled: answerMark(a1),
        replies: [{ name: 'A1', at: a1.at, filedAt: a1.at, kind: 'answer', text: a1.text, from: 'answer' }] },
      { id: 'tm-a1b2c302', at: ago(30), text: 'How much compost for the bed?', via: 'chat', readsNothing: true, req: 2, round: 'B', replies: [] },
      { id: 'tm-a1b2c303', at: ago(25), text: 'Bagged or loose?', via: 'chat', readsNothing: true, req: 3, round: 'C', re: 'tm-a1b2c302', replies: [] },
    ],
  } as never] }, out: null }))
}

afterAll(async () => {
  setThreadsRequests(false)
  setThreadsLayers(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-branch-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
    setThreadsLayers(true)
    await seed()
  })

  it('a request branched out takes its follow-up into one sub-thread under the source, numbers kept; the source stays open', async () => {
    const out = await store.splitThread(NODE, SOURCE, 'tm-a1b2c302', 'human', { request: true })
    const sub = (await read(out.thread.id))!
    expect(requestsOf(sub).map((r) => [r.no, r.round])).toEqual([[2, 'B'], [3, 'C']])
    expect(sub.branchOf).toMatchObject({ id: SOURCE, via: 'split', by: 'human' })
    const src = (await read(SOURCE))!
    expect(requestsOf(src).map((r) => r.no)).toEqual([1])
    expect(src.closed).toBeUndefined()
  })

  it('the thread\'s first request does not branch out (409 first_request), and nothing is written', async () => {
    const err = await store.splitThread(NODE, SOURCE, 'tm-a1b2c301', 'human', { request: true }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ThreadError)
    expect((err as ThreadError).code).toBe('first_request')
    expect((await read(SOURCE))!.messages).toHaveLength(3)
  })

  it('his words from A1\'s Branch out read A1, open a sub-thread under the thread starting at #1 A1, and the node is told that sub-thread', async () => {
    const box = boxOfWire({ threadRe: 'tm-a1b2c301', threadReplies: `${BRANCH_OUT},A1` })
    expect(box).toEqual({ re: 'tm-a1b2c301', replies: [BRANCH_OUT, 'A1'] })
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Do climbing roses need the same soil?', inChat: true, threadId: SOURCE, box: box! })
    expect(cap!.hint.threadId, 'the node is told the new sub-thread').not.toBe(SOURCE)
    expect(cap!.hint.created).toBe(true)
    await cap!.commit({ told: false })
    const sub = (await read(cap!.hint.threadId))!
    expect(sub, 'made under the id the node was told').toBeDefined()
    expect(sub.messages.map((m) => m.text)).toEqual(['Do climbing roses need the same soil?'])
    expect(sub.branchOf).toMatchObject({ id: SOURCE, via: 'split', from: { req: 1, name: 'A1' } })
    expect(requestsOf(sub)).toHaveLength(1)
    const src = (await read(SOURCE))!
    expect(src.messages.map((m) => m.id)).toEqual(['tm-a1b2c301', 'tm-a1b2c302', 'tm-a1b2c303'])
    expect(requestsOf(src).find((r) => r.no === 1)!.replies.map((x) => [x.name, x.acted?.how ?? null]), 'A1 read by his words, as a Reply reads it').toEqual([['A1', 'reply']])
  })

  it('with threads_layers off his words from a Branch out stay a Reply in the thread', async () => {
    setThreadsLayers(false)
    const box = boxOfWire({ threadRe: 'tm-a1b2c301', threadReplies: `${BRANCH_OUT},A1` })
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Do climbing roses need the same soil?', inChat: true, threadId: SOURCE, box: box! })
    expect(cap!.hint.threadId).toBe(SOURCE)
    await cap!.commit({ told: false })
    const src = (await read(SOURCE))!
    expect(src.messages.map((m) => m.text)).toContain('Do climbing roses need the same soil?')
    expect((await store.readThreads(NODE)).threads.filter((t) => t.branchOf)).toHaveLength(0)
    // His words from a card are a request of their own, never the tail of #3 (unanswered, the one before them).
    expect(requestsOf(src).map((r) => [r.no, r.messageIds.length])).toEqual([[1, 1], [2, 1], [3, 1], [4, 1]])
  })
  it('the node told of his Branch out from A1 hears it is a sub-thread to keep apart, which question his words follow, and no thread to merge it into', async () => {
    const box = boxOfWire({ threadRe: 'tm-a1b2c301', threadReplies: `${BRANCH_OUT},A1` })
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Do climbing roses need the same soil?', inChat: true, threadId: SOURCE, box: box! })
    expect(cap!.hint.branchedOut).toEqual({ id: SOURCE, title: 'Rose bed' })
    expect(cap!.hint.open, 'no open thread offered: a merge would undo his Branch out').toEqual([])
    expect(cap!.hint.related ?? []).toEqual([])
    expect(cap!.hint.box, 'the question of the card his words were typed under').toMatchObject({ kind: 'his', words: 'Which roses survive clay soil?' })
    const text = threadHintText(cap!.hint)
    expect(text).toContain(`a sub-thread he branched out of ${SOURCE}`)
    expect(text).not.toContain('merge_into')
    expect(text).not.toContain('merge=')
  })

  it('two Replies in a row on the same card, no answer between, stay one request; a Reply on another card is a request of its own', async () => {
    const reply = async (text: string, re: string, names: string) => {
      const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: text, inChat: true, threadId: SOURCE, box: boxOfWire({ threadRe: re, threadReplies: names })! })
      await cap!.commit({ told: false })
    }
    await reply('Check the drainage first.', 'tm-a1b2c301', 'A1')
    await reply('And the pH too.', 'tm-a1b2c301', 'A1')
    let reqs = requestsOf((await read(SOURCE))!)
    expect(reqs.map((r) => [r.no, r.messageIds.length]), 'his two lines on A1 are #4').toEqual([[1, 1], [2, 1], [3, 1], [4, 2]])
    await reply('Loose, then.', 'tm-a1b2c302', 'A0')
    reqs = requestsOf((await read(SOURCE))!)
    expect(reqs.map((r) => r.no), 'another box: a request of its own').toEqual([1, 2, 3, 4, 5])
  })

  it('a request moved by a Branch out keeps the readable version started before the move: it is found where it is now', async () => {
    const out = await store.splitThread(NODE, SOURCE, 'tm-a1b2c302', 'human', { request: true })
    const file = await store.readThreads(NODE)
    const words = requestWords(file, SOURCE, 2)
    expect(words?.threadId, 'followed to the sub-thread').toBe(out.thread.id)
    const version = { title: 'Compost for the rose bed', summary: 'How much compost the bed needs.', lang: 'his own', at: new Date().toISOString(), of: wordsMark(words!.text) }
    expect(await store.setRequestReadable(NODE, SOURCE, 2, undefined, version)).toBe(true)
    const head = (await read(out.thread.id))!.messages.find((m) => m.id === 'tm-a1b2c302') as { readable?: { title: string } }
    expect(head.readable?.title).toBe('Compost for the rose bed')
  })

  it('with threads_layers off a request\'s Branch out is refused whole (409): nothing moves, not even the one message', async () => {
    setThreadsLayers(false)
    const err = await store.splitThread(NODE, SOURCE, 'tm-a1b2c302', 'human', { request: true }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ThreadError)
    expect((err as ThreadError).status).toBe(409)
    expect((err as ThreadError).message).toBe(BRANCH_NEEDS_LAYERS)
    const file = await store.readThreads(NODE)
    expect(file.threads.map((t) => t.id), 'no thread made').toEqual([SOURCE])
    expect((await read(SOURCE))!.messages.map((m) => m.id)).toEqual(['tm-a1b2c301', 'tm-a1b2c302', 'tm-a1b2c303'])
  })

  it('his words from a Branch out keep the send\'s id in the sub-thread (the card finds THIS send\'s result by it), and stay under it when the second write is refused', async () => {
    const box = boxOfWire({ threadRe: 'tm-a1b2c301', threadReplies: `${BRANCH_OUT},A1` })!
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Do climbing roses need the same soil?', inChat: true, threadId: SOURCE, key: 'qm-branch-send-1', box })
    await cap!.commit({ told: false })
    const sub = (await read(cap!.hint.threadId))!
    expect(sub.branchOf?.id).toBe(SOURCE)
    expect(sub.messages.map((m) => m.key)).toEqual(['qm-branch-send-1'])
    expect((await read(SOURCE))!.messages.some((m) => m.key === 'qm-branch-send-1')).toBe(false)
    // Refused (sub-threads off): his words stay in the thread, under the same id.
    setThreadsLayers(false)
    const again = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'And for the shrub roses?', inChat: true, threadId: SOURCE, key: 'qm-branch-send-2', box })
    await again!.commit({ told: false })
    expect((await read(SOURCE))!.messages.find((m) => m.key === 'qm-branch-send-2')?.text).toBe('And for the shrub roses?')
  })

  it('a Branch out naming a thread id merged away tells the node the question of the card his words follow (looked up where it was resolved)', async () => {
    const OLD = 'th-0dd0dd0dd0dd'
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [
      ...cur.threads.map((t) => (t.id === SOURCE ? { ...t, was: [OLD] } : t)),
      { id: OLD, title: 'Old roses', state: 'answered', messages: [], createdAt: ago(90), updatedAt: ago(50), by: 'agent', closed: { how: 'dropped', at: ago(50), by: 'agent', told: true }, mergedInto: { id: SOURCE, title: 'Rose bed', at: ago(50), by: 'agent' } } as never,
    ] }, out: null }))
    const box = boxOfWire({ threadRe: 'tm-a1b2c301', threadReplies: `${BRANCH_OUT},A1` })!
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Do climbing roses need the same soil?', inChat: true, threadId: OLD, box })
    expect(cap!.hint.branchedOut?.id).toBe(SOURCE)
    expect(cap!.hint.box, 'the question of the card his words were typed under').toMatchObject({ kind: 'his', words: 'Which roses survive clay soil?' })
  })

  it('nothing branches out of a sub-thread (one level is stored): 409, and nothing is written', async () => {
    const out = await store.splitThread(NODE, SOURCE, 'tm-a1b2c302', 'human', { request: true })
    const before = (await read(out.thread.id))!.messages.length
    const err = await store.splitThread(NODE, out.thread.id, 'tm-a1b2c303', 'human', { request: true }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ThreadError)
    expect((err as ThreadError).message).toBe(NESTED_STAYS)
    expect((await read(out.thread.id))!.messages).toHaveLength(before)
  })
})
