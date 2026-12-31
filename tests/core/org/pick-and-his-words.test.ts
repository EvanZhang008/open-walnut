/**
 * He picks an option and adds a sentence about it, then or right after: one thing, which one reply answers though it names no
 * Request (src/core/org/unnamed-answer.ts addedTo). A question of his that is no word on that pick goes on waiting beside it.
 * Sent through the capture a real send takes, on both backends. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-pick-and-his-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { NO_REPLY } from '../../../src/core/org/box-ref.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { withAlso } from '../../../src/core/org/thread-requests-also.js'
import { requestHomes } from '../../../src/core/org/thread-requests-said.js'
import { validReplies, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { pickedOf, unansweredOf } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Raw = Record<string, any>
const SRC = { sid: '5e55104a-0000-4000-8000-0000000b0a01', host: '__local__' }
const ASKS = { state: 'needs', ask: 'Sow the beans now, or wait?', reply: 'The beds are ready.', options: [{ label: 'Sow now' }, { label: 'Wait' }], user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money' }
const DONE = 'The first row waits until the frost is over.', ROW = 'Only the first row please.'
let NODE = '', n = 0, id = ''
/** The next stamp is a later one. */
const later = async () => { const t = Date.now(); await vi.waitFor(() => { if (Date.now() <= t) throw new Error('the same time still') }, { interval: 1 }) }

describe.each([['the files', false], ['the database', true]] as const)('kept in %s', (_name, database) => {
  beforeEach(async () => {
    NODE = `node-added-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: database } })
    _resetThreadsBackendForTesting(database)
    _forgetNumberMarks(); resetHeldCards()
    await refreshPromptInputs()
  })
  afterAll(async () => {
    closeThreadsDb()
    _resetThreadsBackendForTesting(undefined)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  const thread = async (): Promise<Raw> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)! as Raw
  const waits = async () => { const t = await thread(); return unansweredOf(t as never).map((x) => t.messages.find((m: Raw) => m.id === x).text) }
  const picked = async () => pickedOf(await thread() as never).length
  /** The question the card asked, and the message it is kept under. */
  const question = async (): Promise<{ r: ThreadReply; re: string }> => {
    const t = await thread()
    for (const h of [...t.messages, t.opener]) for (const r of validReplies(h?.replies)) if (r.ask) return { r, re: h === t.opener ? 'opener' : h.id }
    throw new Error('it asks nothing')
  }
  const patch = async (p: Raw, opts: Raw = {}) => { await later(); const told: string[] = []; await store.patchThread(NODE, id, p as never, `task:${NODE}`, SRC, { author: true, placesOut: told, ...opts } as never); await later(); return told }
  const send = async (message: string, o: Raw = {}) => { await (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message, inChat: true, key: `qm-${n}-${message}`, threadId: id, ...o } as never))!.commit({ told: true }); await later() }
  const asked = async () => { id = (await store.fileThreadMessage(NODE, { text: 'What do we do with the beans?', via: 'chat', at: new Date().toISOString() })).thread.id; await patch(ASKS) }
  /** The same on a card the agent opened, whose question no message of his holds. */
  const askedOnPost = async () => { id = ((await store.openNodeThread(NODE, { title: 'The beans', text: 'The beans came.', reply: 'The beans came.', from: 'node', state: 'answered' } as never, `task:${NODE}`, SRC)) as Raw).id; await patch(ASKS) }
  const presses = async (words = 'Wait') => send(words, { press: { ask: (await question()).r.askId, pick: 'Wait' } })
  const field = async () => { const { r, re } = await question(); return { box: { re, replies: [r.name] }, press: { ask: r.askId } } }
  const foot = async () => ({ box: { re: (await question()).re, replies: [NO_REPLY] } })
  /** The line of a turn that names no Request; `readTo`: when the turn read him last. */
  const line = async (readTo: string) => { const saidOut: Raw[] = []; await patch({ state: 'answered', reply: DONE, reply_is: 'reply' }, { line: true, placesOut: undefined, said: [{ thread: id, kind: 'answer', readTo, answeredNone: true }], saidOut }); return saidOut.map((x) => x.text) }

  it.each([
    ['in the field of the question', asked, field], ['at the foot of its Request', asked, foot], ['on a card the agent opened', askedOnPost, field],
    ['in a box that holds the question and other words', asked, async () => { const { box } = await field(); return { box: { ...box, replies: ['A9', ...box.replies] } } }],
  ] as const)('a sentence %s after his pick: one reply that names none answers both', async (_where, opens, where) => {
    await opens(); await presses(); await send(ROW, await where())
    expect([await waits(), await picked()]).toEqual([[ROW], 1])
    expect(await patch({ state: 'answered', done: true, reply: DONE })).toEqual([])
    expect([await waits(), await picked()]).toEqual([[], 0])
  })

  it('two sentences after it, and a line at the turn\'s end: the same', async () => {
    await asked(); await presses(); await send(ROW, await field()); await send('And water it well.', await foot())
    expect(await line(new Date().toISOString())).toEqual([])
    expect([await waits(), await picked()]).toEqual([[], 0])
  })

  // A card another task holds takes a line's words by its own door (thread-requests-also.ts), which knows what the turn read of him.
  it.each([['the pick and the sentence', 'asks', []], ['the pick alone', 'press', [ROW]]] as const)('the same by the door of a card another task holds, for a turn that read %s', async (_read, his, left) => {
    await asked(); await presses(); await send(ROW, await field())
    const now = new Date().toISOString(), all = (await store.readThreads(NODE)).threads
    const made = withAlso(all.find((t) => t.id === id)!, [], { thread: id, state: 'done', part: DONE } as never, { at: now, filedAt: now, homes: () => requestHomes(all), turn: null, his })
    expect(unansweredOf(made.t as never).map((x) => made.t.messages.find((m) => m.id === x)!.text)).toEqual(left)
    expect(!!made.ownNone).toBe(left.length > 0)
  })

  it.each([['before the sentence came: the pick alone', true, [ROW]], ['after it: both', false, []]] as const)('a whole turn\'s end, its words written %s', async (_when, early, left) => {
    await asked()
    const after = new Date().toISOString(); await later()
    await presses()
    const then = Date.now(); await later()
    await send(ROW, await field())
    const reply = `<walnut-card open="${id}"/>\n${DONE}\n<walnut-card thread="${id}" state="done" latest="The beans: first row"/>`, upTo = new Date().toISOString()
    await applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SRC.sid, reply, replies: [reply], window: { messages: [{ text: reply, seq: 10, at: early ? then : Date.now() }], takes: [], opening: [] }, endedAt: upTo, turn: { sid: SRC.sid, after, upTo } as never })
    expect(await waits()).toEqual(left)
    expect(JSON.stringify(await thread())).toContain(DONE)
  })

  it('words sent with the pick are answered with it', async () => {
    await asked(); await presses(`Wait\n\n${ROW}`)
    expect(await patch({ state: 'answered', done: true, reply: DONE })).toEqual([])
    expect([await waits(), await picked()]).toEqual([[], 0])
  })

  const BELL = 'Who hears the bell?'
  it.each([
    ['asked in that Request before the pick', async () => { await asked(); await send(BELL, await foot()); await presses() }],
    ['asked in a Request of its own after it', async () => { await asked(); await presses(); await send(BELL) }],
    ['asked before the pick, a sentence on the pick beside it', async () => { await asked(); await send(BELL, await foot()); await presses(); await send(ROW, await field()) }],
    ['typed on other words of that Request', async () => { id = (await store.fileThreadMessage(NODE, { text: 'What do we do with the beans?', via: 'chat', at: new Date().toISOString() })).thread.id; await patch({ state: 'answered', reply: 'The beans are in the shed.' }); await patch(ASKS); await presses(); const t = await thread(), at = t.messages.find((m: Raw) => validReplies(m.replies).some((r) => r.text === 'The beans are in the shed.')); await send(BELL, { box: { re: at.id, replies: [validReplies(at.replies).find((r) => r.text === 'The beans are in the shed.')!.name] } }) }],
  ] as const)('a question of his that is no word on the pick, %s, goes on waiting', async (_how, writes) => {
    await writes()
    const before = await waits()
    expect(before).toContain(BELL)
    expect(await patch({ state: 'answered', done: true, reply: DONE })).toEqual([expect.stringContaining('waits for an answer; these words name none')])
    expect(await waits()).toEqual(before)
  })
})
