/**
 * His long message is kept on a card as whole as an answer is: one bound for both sides
 * (THREAD_ANSWER_MAX). 2026-12-26: a card kept 8,000 characters of it and said nothing, while an
 * answer kept 16,000; and his reply typed on another task's card is sent from the stored message, so
 * that task's session never got the rest at all.
 *
 * Every way his words get on a card keeps a message of exactly that bound whole, so a second, smaller
 * bound on any of them fails here. Past it the stored message says it is cut (`clipped`), and a reply
 * not sent yet holds them whole until its session read them. Invented garden words.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-his-words-bound'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { holdReplyWakesForTest, repliesSeenByOwner, replyOnThread } from '../../../src/core/org/thread-reply.js'
import { backToPending } from '../../../src/core/org/thread-reply-rows.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { getOp } from '../../../src/ops/registry.js'
import '../../../src/ops/index.js'
import { settleHeldInWords } from '../../../src/core/org/held-his-words.js'
import { THREAD_ANSWER_MAX, emptyThreads, fileMessage, normalizeThreads, withHisWordsFrom, type OrgThread, type ThreadMessage } from '../../../src/core/org/threads-model.js'

let NODE = 'node-bound'
let n = 0
const ID = 'th-00000b0d0001'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const long = (chars: number) => `${'The hedge, the shed and the pond. '.repeat(1 + chars / 34).slice(0, chars - 4)} end`
const WHOLE = long(THREAD_ANSWER_MAX), LONGER = long(THREAD_ANSWER_MAX + 5_000)
const card = (): OrgThread => ({ id: ID, title: 'The hedge', titled: true, state: 'working', createdAt: ago(60), updatedAt: ago(30), messages: [{ id: 'tm-00000b0d01', at: ago(60), text: 'trim the hedge', via: 'chat' }] }) as unknown as OrgThread
const file = () => ({ ...emptyThreads(NODE), threads: [card()] })
const newest = (t: OrgThread): ThreadMessage => t.messages.at(-1)!
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
const task = () => ({ id: NODE, threads_on: true })

afterAll(async () => {
  setAnswerBeforeAsk(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** Each way his words get on a card, as the message it stored. */
const WAYS: Array<[string, (said: string) => ThreadMessage | Promise<ThreadMessage>]> = [
  ...(['chat', 'follow-up', 'letter', 'import', 'split'] as const).map((via): [string, (said: string) => ThreadMessage] => [`filed as ${via}`, (text) => fileMessage(file(), { text, via, at: ago(1), threadId: ID }).message]),
  ['on a thread of its own', (text) => fileMessage(emptyThreads(NODE), { text, via: 'chat', at: ago(1) }).message],
  ['carried from another task\'s chat', (text) => newest(withHisWordsFrom(file(), ID, text.slice(-200), { at: ago(1), text, via: 'chat' }).threads[0]!)],
  ['his answer to a held letter', (text) => newest(settleHeldInWords({ ...file(), threads: [{ ...card(), letter: { id: 'lt-1' } } as unknown as OrgThread] }, ID, 'letter', { kind: 'his' } as never, { text, at: ago(1), letter: 'lt-1' }, ago(1), true)!.thread)],
  ['a Follow up on the card', async (message) => { await (await prepareThreadCapture({ task: task() as never, message, inChat: true, threadId: ID, key: `qm-${n}` }))!.commit({ told: false }); return newest(await read()) }],
  ['typed on another task\'s card', async (text) => (await replyOnThread({ viewer: 'node-above', node: NODE, threadId: ID, text, by: 'human', at: ago(1) } as never)).message],
]

describe.each([['JSON files', false], ['the Threads database', true]] as const)('his long words on a card, on %s', (_, db) => {
  let release = () => {}
  beforeEach(async () => {
    release()
    NODE = `node-bound-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    release = holdReplyWakesForTest()
    setAnswerBeforeAsk(true)
    await store.writeThreadsFor(NODE, () => ({ out: null, file: file() }))
  })

  it.each(WAYS)('%s: whole up to the bound of an answer', async (_way, put) => {
    const whole = await put(WHOLE)
    expect(whole.text).toBe(WHOLE)
    expect(whole.clipped).toBeUndefined()
  })
  it.each(WAYS)('%s: past the bound the stored message says it is cut', async (_way, put) => {
    const cut = await put(LONGER)
    expect(cut.text).toHaveLength(THREAD_ANSWER_MAX)
    expect(cut.clipped).toBe(true)
  })

  it('an agent files as many of his words as a card keeps (thread_file)', () => {
    const { text } = getOp('thread_file')!.input as { text: { safeParse: (v: string) => { success: boolean } } }
    expect(text.safeParse(WHOLE).success).toBe(true)
  })

  it('the mark is kept as the file is read again', async () => {
    const { file: f } = fileMessage(file(), { text: LONGER, via: 'chat', at: ago(1), threadId: ID })
    expect(newest(normalizeThreads(JSON.parse(JSON.stringify(f)), NODE).threads[0]!).clipped).toBe(true)
  })

  it('a reply not read yet holds the words whole, taken back and sent again too, and lets go of them once its session read them', async () => {
    const { message } = await replyOnThread({ viewer: 'node-above', node: NODE, threadId: ID, text: LONGER, by: 'human', at: ago(1) } as never)
    const whole = async () => (await read()).messages.find((m) => m.id === message.id)!.delivery!.whole
    const step = (to: (d: NonNullable<ThreadMessage['delivery']>) => NonNullable<ThreadMessage['delivery']>) => store.updateReplyDeliveries(NODE, (_t, m) => (m.id === message.id ? to(m.delivery!) : undefined))
    expect(await whole()).toBe(LONGER)
    await step((d) => ({ ...d, state: 'claimed', queued: 'qm-row-1' }))
    expect(await whole()).toBe(LONGER)
    await step((d) => backToPending(d, ago(0)))
    expect(await whole()).toBe(LONGER)
    await step((d) => ({ ...d, state: 'delivered' }))
    expect(await whole()).toBeUndefined()
    expect((await read()).messages.find((m) => m.id === message.id)).toMatchObject({ clipped: true, delivery: { state: 'delivered' } })
  })

  it('a reply whose rest is still on its way is not read by a read that showed it cut; one shown whole is', async () => {
    const reply = async (text: string) => (await replyOnThread({ viewer: 'node-above', node: NODE, threadId: ID, text, by: 'human', at: ago(1) } as never)).message.id
    const cut = await reply(LONGER), whole = await reply(WHOLE)
    expect(await repliesSeenByOwner(NODE, ID, [cut, whole])).toBe(1)
    const now = (await read()).messages
    expect(now.find((m) => m.id === cut)!.delivery!.seen).toBeUndefined()
    expect(now.find((m) => m.id === whole)!.delivery!.seen).toBeTruthy()
  })
})
