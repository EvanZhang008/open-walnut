/**
 * The card line's word on its reply through the store's three doors (
 * src/core/org/threads-store.ts WriteOpts.said: setThreadAnswers, writeOwnThreads, patchThread), on
 * both backends (the database may run a write's step again, C18): with the switch on each door's
 * words are filed with the line's kind and marked said; with it off the layer never hears the word
 * and files by the rule as before, whatever the door hands it (the brake is the store's). Long holding
 * words are the case that differs: the rule reads them as news, the line as holding words (C1). The
 * switch is in force only with the reply as the card (reply-is-card-switch.ts), so
 * the reply as the card is on here, and a test turns it off. A place the store refused goes to the
 * door's own list (WriteOpts.saidOut). A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-said-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { replyIsCardNow, setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import type { SaidRefusal } from '../../../src/core/org/thread-requests-said.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { actSettlesDecision, requestsOf, TOLD } from '../../../src/core/org/thread-requests.js'
import { cardView, hasThreadNews } from '../../../src/core/org/thread-view.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { saidOfLines, type SaidLine } from '../../../src/core/org/reply-said.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { cardsWithWords, linesByMessage } from '../../../src/core/org/turn-words.js'
import type { ThreadsFile } from '../../../src/core/org/threads-model.js'

let NODE = 'node-said'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const kinds = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies.map((x) => [x.name, x.told ? 'told' : x.kind, x.said ?? false]))
const LONG_HOLDING = 'Still on it: beds 1 to 3 are heavy clay, so I am checking whether 15 cm still holds for tulip bulbs in clay before I give you the depth to plant at.'
const by = () => `task:${NODE}` as const
const working = (thread: string): SaidLine[] => [{ thread, ...TOLD }]
/**
 * The reply as the card in force: it needs card lines and one matter on too (reply-is-card-switch.ts),
 * and in the config, which the store reads again as it files his message (fileThreadMessage).
 */
async function replyIsCard(on: boolean): Promise<void> {
  await updateConfig({ experimental: { threads_reply_is_card: on } })
  setReplyIsCard(on); setReplyTag(on); setOneMatter(on)
}

afterAll(async () => {
  setThreadsRequests(false)
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-said-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
    await replyIsCard(true)
  })
  const asked = () => store.fileThreadMessage(NODE, { text: 'How deep do the tulip bulbs go?', via: 'chat', at: ago(30) })

  describe('a working line\'s long words are holding words, through each door', () => {
    it('setThreadAnswers: the line\'s part', async () => {
      const q = await asked()
      await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: LONG_HOLDING, at: ago(29), part: true, interim: true }]]), { said: working(q.thread.id) })
      // The answer slot itself says it was held (`interim`), with the switch off too.
      expect(await kinds(q.thread.id)).toEqual([['A1', 'told', true]])
    })

    it('writeOwnThreads: the line\'s state and summary', async () => {
      const q = await asked()
      await store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { state: 'working', reply: LONG_HOLDING } }], opens: [] }), by(), undefined, undefined, undefined, working(q.thread.id))
      expect(await kinds(q.thread.id)).toEqual([['A1', 'told', true]])
    })

    it('patchThread: a line\'s write through thread_update\'s door', async () => {
      const q = await asked()
      await store.patchThread(NODE, q.thread.id, { state: 'working', reply: LONG_HOLDING }, by(), undefined, { said: working(q.thread.id) })
      expect(await kinds(q.thread.id)).toEqual([['A1', 'told', true]])
    })
  })

  it('C2: short news on an update line is an update reply, the thread still working', async () => {
    const q = await asked()
    // The line as the turn's end reads it, and the word it hands every door (reply-card.ts saidLinesNow).
    const said = saidOfLines(readCardTags(`<walnut-card thread="${q.thread.id}" state="update"/>`, { said: true }).cards)
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Bed 3 planted.', at: ago(29), part: true, interim: true }]]), { said })
    expect(await kinds(q.thread.id)).toEqual([['A1', 'update', true]])
  })

  it('C4: a place each of three doors refused goes to the list each door was handed, once per write; the reply is filed by the rule', async () => {
    const q = await asked()
    const said = saidOfLines(readCardTags(`<walnut-card thread="${q.thread.id}" state="answered" continues="#9"/>`, { said: true }).cards)
    const saidOut: SaidRefusal[] = []
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Fifteen centimetres, pointed end up.', at: ago(29), part: true }]]), { said, saidOut })
    expect(saidOut.map((r) => [r.thread, r.what, r.code])).toEqual([[q.thread.id, 'continues', 'unknown']])
    expect(saidOut[0]!.text).toContain(`#9 is no request of ${q.thread.id}; its requests: #1`)
    await store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { state: 'answered', reply: 'Fifteen centimetres, pointed end up.' } }], opens: [] }), by(), undefined, undefined, { refused: [], said: saidOut }, said)
    expect(await kinds(q.thread.id)).toEqual([['A1', 'answer', true]])
    await store.patchThread(NODE, q.thread.id, { reply: 'Fifteen centimetres, pointed end up, in every bed.' }, by(), undefined, { said, saidOut })
    expect(saidOut.map((r) => r.code)).toEqual(['unknown', 'unknown', 'unknown'])
    // A door handed no list hears nothing of it, and the write is the same.
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Fifteen centimetres, pointed end up, in clay too.', at: ago(28), part: true }]]), { said })
    expect(saidOut).toHaveLength(3)
  })

  describe('done: finished with nothing new for him (2026-12-23, he acknowledged what he had picked himself)', () => {
    const SENT = 'Sent for review as you picked, Rowan approves it next: https://example.com/reviews/12'
    const status = async (id: string) => { const t = await read(id); return { thread: status5Of(t, Date.now()).thread, acted: requestsOf(t).flatMap((r) => r.replies.map((x) => [x.text, x.acted?.how ?? null])) } }

    it('thread_update done: its reply is acknowledged with no press, the thread is Done; answered stays his to read', async () => {
      const q = await asked()
      await store.patchThread(NODE, q.thread.id, { state: 'answered', reply: SENT }, by())
      expect((await status(q.thread.id)).thread).toBe('read')
      const p = await store.fileThreadMessage(NODE, { text: 'Send the hedge plan for review', via: 'chat', at: ago(20) })
      await store.patchThread(NODE, p.thread.id, { state: 'answered', done: true, reply: SENT }, by())
      expect(await status(p.thread.id)).toEqual({ thread: 'done', acted: [[SENT, 'done']] })
      expect((await read(p.thread.id)).doneAt).toBeTruthy()
      // The card's own marks say it too: its Acknowledge key and an installed phone app read those.
      expect(hasThreadNews(await read(p.thread.id))).toBe(false)
    })

    it.each([['the state first', true], ['the reply first', false]] as const)('a done line, %s: its two doors are one reply, acknowledged', async (_n, stateFirst) => {
      const q = await asked()
      const said = saidOfLines(readCardTags(`<walnut-card thread="${q.thread.id}" state="done" needs="nothing"/>`, { said: true }).cards)
      const doors = [
        () => store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { state: 'answered', reply: SENT, line_done: true } }], opens: [] }), by(), undefined, undefined, undefined, said),
        () => store.setThreadAnswers(NODE, new Map([[q.message.id, { text: SENT, at: ago(1), part: true }]]), { said }),
      ]
      for (const door of stateFirst ? doors : doors.reverse()) await door()
      expect(await status(q.thread.id)).toEqual({ thread: 'done', acted: [[SENT, 'done']] })
      expect(hasThreadNews(await read(q.thread.id))).toBe(false)
    })

    it('reads its own reply alone: an answer he has not read stays unread, also when the done says its words again', async () => {
      const q = await asked()
      const ANSWER = 'Fifteen centimetres in sand. In clay twelve, or the bulbs rot: that is new.'
      await store.patchThread(NODE, q.thread.id, { state: 'answered', reply: ANSWER }, by())
      await store.patchThread(NODE, q.thread.id, { state: 'answered', done: true, reply: SENT }, by())
      expect(await status(q.thread.id)).toEqual({ thread: 'read', acted: [[ANSWER, null], [SENT, 'done']] })
      await store.patchThread(NODE, q.thread.id, { state: 'answered', done: true, reply: `${ANSWER} All planted.` }, by())
      expect((await status(q.thread.id)).acted[0]![1]).toBeNull()
      expect((await status(q.thread.id)).thread).toBe('read')
    })

    it('an answer in the chat he has not read keeps its Acknowledge beside a done', async () => {
      const q = await asked()
      const ANSWER = 'Fifteen centimetres in sand. In clay twelve, or the bulbs rot: that is new.'
      await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: ANSWER, at: ago(2), part: true }]]), { said: [{ thread: q.thread.id, kind: 'answer' }] })
      await store.patchThread(NODE, q.thread.id, { state: 'answered', done: true, reply: SENT }, by())
      const t = await read(q.thread.id)
      expect((cardView(t, new Set(), { reply: true }).entries ?? []).map((x) => x.text)).toEqual([ANSWER])
      expect([(await status(q.thread.id)).thread, t.doneAt]).toEqual(['read', undefined])
    })

    it('over an unread answer it leaves no done mark, so no clock closes the thread with it', async () => {
      const q = await asked()
      await store.patchThread(NODE, q.thread.id, { state: 'answered', reply: 'In clay twelve centimetres, or the bulbs rot.' }, by())
      await store.patchThread(NODE, q.thread.id, { state: 'answered', done: true, reply: SENT }, by())
      expect((await read(q.thread.id)).doneAt).toBeUndefined()
    })

    it('over a decision he has not made it is his to read, never folded away', async () => {
      const q = await asked()
      const ask = { state: 'needs' as const, ask: 'Plant all six beds?', reply: 'Plant all six beds, or two first? I would plant all six. Once you pick, I plant them.', user_kind: 'user_own', user_kind_why: 'It is his garden and his plan', options: [{ label: 'All six', recommended: true }, { label: 'Two first' }] }
      await store.patchThread(NODE, q.thread.id, ask, by(), undefined, { author: true })
      expect((await status(q.thread.id)).thread).toBe('decide')
      await store.patchThread(NODE, q.thread.id, { state: 'answered', done: true, reply: SENT }, by())
      const t = await read(q.thread.id)
      expect([(await status(q.thread.id)).thread, t.doneAt]).toEqual(['read', undefined])
    })

    it('the same words said again as a result are his to read after all', async () => {
      const q = await asked()
      await store.patchThread(NODE, q.thread.id, { state: 'answered', done: true, reply: SENT }, by())
      expect((await status(q.thread.id)).thread).toBe('done')
      // A minute later by the clock: the store orders replies by their times.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
      try {
        await store.patchThread(NODE, q.thread.id, { state: 'answered', reply: `${SENT} It costs 40 more.` }, by())
      } finally { vi.useRealTimers() }
      expect((await status(q.thread.id)).thread).toBe('read')
    })

    it('a done line, then its words again under an answered line: unread again', async () => {
      const q = await asked()
      const said = (state: string) => saidOfLines(readCardTags(`<walnut-card thread="${q.thread.id}" state="${state}"/>`, { said: true }).cards)
      await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: SENT, at: ago(2), part: true }]]), { said: said('done') })
      await store.patchThread(NODE, q.thread.id, { state: 'answered', reply: SENT }, by(), undefined, { said: said('answered') })
      expect((await status(q.thread.id)).acted).toEqual([[SENT, null]])
    })

    it('two messages of one turn, a result then done: the card is his to read', () => {
      const line = (state: string) => readCardTags(`${state === 'done' ? 'The drain is cleared.' : 'Bed 3 has rust: the cause is the drain.'}\n<walnut-card thread="th-aaaaaaaaaaaa" state="${state}"${state === 'done' ? ' needs="nothing"' : ''}/>`, { said: true, reply: true })
      const [first, last] = [line('answered'), line('done')]
      const states = (...msgs: Array<typeof last>) => cardsWithWords({ threads: [] } as unknown as ThreadsFile, msgs.at(-1)!.cards, linesByMessage(msgs.map((m) => m.cards))).cards.map((c) => c.state)
      expect(states(first, last)).toEqual(['answered'])
      expect(states(line('working'), last)).toEqual(['done'])
    })

    it('a result on his question\'s thread, joined into one that ends done: the card is his to read', () => {
      const [bed, drain] = ['th-aaaaaaaaaaaa', 'th-bbbbbbbbbbbb']
      const after = { threads: [{ id: bed, was: [drain], messages: [] }] } as unknown as ThreadsFile
      const last = { thread: bed, state: 'done', part: 'The drain is cleared.' } as const
      const states = (state: 'answered' | 'working') => cardsWithWords(after, [last], linesByMessage([[{ thread: drain, state, part: 'Bed 3 has rust: the cause is the drain.' }], [last]])).cards.map((c) => [c.thread, c.state])
      expect(states('answered')).toEqual([[bed, 'answered']])
      expect(states('working')).toEqual([[bed, 'done']])
    })

    it('pending never hides an update he has not read, also when it says its words again', async () => {
      const q = await asked()
      await store.patchThread(NODE, q.thread.id, { reply: LONG_HOLDING }, by())
      expect((await status(q.thread.id)).thread).toBe('read')
      await store.patchThread(NODE, q.thread.id, { state: 'pending', reply: `${LONG_HOLDING} Rowan has it now.` }, by())
      expect((await status(q.thread.id)).thread).toBe('read')
    })

    it('settles no decision, and his own write never says it', async () => {
      expect(actSettlesDecision('done')).toBe(false)
      const q = await asked()
      await store.patchThread(NODE, q.thread.id, { done: true, title: 'Bulbs' }, 'human')
      expect((await read(q.thread.id)).doneAt).toBeUndefined()
    })

    it('pending: long words about who has it now are hidden, as a waiting line is', async () => {
      const q = await asked()
      await store.patchThread(NODE, q.thread.id, { state: 'pending', reply: LONG_HOLDING }, by())
      expect(await kinds(q.thread.id)).toEqual([['A1', 'told', true]])
      expect((await status(q.thread.id)).thread).toBe('wait')
      expect(hasThreadNews(await read(q.thread.id))).toBe(false)
    })
  })

  it('the reply not the card: the reader refuses the attributes and the store files by the rule', async () => {
    await replyIsCard(false)
    expect(replyIsCardNow()).toBe(false)
    // The line reader of every server door: continues is not an attribute it knows.
    expect(readCardTags('<walnut-card thread="th-00000000c1" state="answered" continues="#1"/>', cardReadNow(false)).cards).toEqual([])
    const q = await asked()
    const saidOut: SaidRefusal[] = []
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: LONG_HOLDING, at: ago(29), part: true, interim: true }]]), { said: [{ thread: q.thread.id, ...TOLD, reqs: [9] }], saidOut })
    expect(await kinds(q.thread.id)).toEqual([['A1', 'told', false]])
    expect(saidOut).toEqual([])
    await replyIsCard(true)
    expect(replyIsCardNow()).toBe(true)
  })

  // His rule (2026-12-25): not pressed means not read, and no length decides what he sees.
  it.each([['short', 'On it.'], ['long', LONG_HOLDING]])('%s words by each door: plain wip or snoozed only tells, a write that says nothing is his to read', async (_, reply) => {
    const slot = (more: object) => async (q: Awaited<ReturnType<typeof asked>>) => { await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: reply, at: ago(29), part: true, interim: true, ...more }]])) }
    const op = (patch: object) => async (q: Awaited<ReturnType<typeof asked>>) => { await store.patchThread(NODE, q.thread.id, { ...patch, reply }, by()) }
    const line = (patch: object) => async (q: Awaited<ReturnType<typeof asked>>) => { await store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { ...patch, reply } }], opens: [] }), by()) }
    const got: Record<string, unknown> = {}
    for (const [name, write] of Object.entries({
      'the turn end, a wip line': slot({}), 'the turn end, a hand-off': slot({ handedTo: [] }),
      'thread_update wip': op({ state: 'working' }), 'thread_update snoozed': op({ state: 'pending' }), 'thread_update, no state': op({}),
      'a status line wip': line({ state: 'working' }), 'a status line snoozed': line({ state: 'pending' }), 'a status line, no state': line({}),
    })) { const q = await asked(); await write(q); got[name] = (await kinds(q.thread.id))[0]!.slice(0, 2)[1] }
    // An `answer` and an `update` are both unread, his to read; `told` never is.
    expect(got).toEqual({
      'the turn end, a wip line': 'told', 'the turn end, a hand-off': 'update',
      'thread_update wip': 'told', 'thread_update snoozed': 'told', 'thread_update, no state': 'answer',
      'a status line wip': 'told', 'a status line snoozed': 'told', 'a status line, no state': 'answer',
    })
  })

  // 2026-12-25: a hand-off's words were news or only told by which of its turn's two writes came first, the row or the line.
  it.each([['short', 'On it.'], ['long', LONG_HOLDING]])('%s words of a hand-off, its row and its line in either order: a wip or snoozed line only tells, a result or a question stays his to read', async (_, reply) => {
    const slot = { text: reply, at: ago(29), part: true as const, interim: true as const, handedTo: ['task-shed'] }
    // The same turn's end, read by the two writes moments apart.
    const later = { ...slot, at: ago(28.9) }
    const put = (q: Awaited<ReturnType<typeof asked>>, answer: object, said?: SaidLine[]) => store.setThreadAnswers(NODE, new Map([[q.message.id, answer as never]]), said ? { said } : {})
    const got: Record<string, unknown> = {}
    for (const [name, word] of Object.entries({
      'a wip line': TOLD, 'a line that says a result': { kind: 'answer' as const }, 'a line that asks him': { kind: 'ask' as const },
    })) for (const order of ['the row first', 'the line first']) {
      const q = await asked()
      const said: SaidLine[] = [{ thread: q.thread.id, ...word }]
      if (order === 'the row first') { await put(q, slot); await put(q, later, said) } else { await put(q, slot, said); await put(q, later) }
      got[`${name}, ${order}`] = (await kinds(q.thread.id)).map((k) => k[1])
    }
    expect(got).toEqual({
      'a wip line, the row first': ['told'], 'a wip line, the line first': ['told'],
      'a line that says a result, the row first': ['update'], 'a line that says a result, the line first': ['update'],
      'a line that asks him, the row first': ['update'], 'a line that asks him, the line first': ['update'],
    })
  })

  it('the same words of an older turn stay his to read: a later turn\'s wip line never quiets news he has not read', async () => {
    const q = await asked()
    const slot = { text: LONG_HOLDING, at: ago(600), part: true as const, interim: true as const, handedTo: ['task-shed'] }
    await store.setThreadAnswers(NODE, new Map([[q.message.id, slot]]))
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { ...slot, at: ago(5) }]]), { said: working(q.thread.id) })
    expect((await kinds(q.thread.id))[0]!.slice(0, 2)).toEqual(['A1', 'update'])
  })

  it('words that hand nothing on keep what the write that filed them said: a waiting line on the same words later quiets no news', async () => {
    const q = await asked()
    const news = { text: LONG_HOLDING, at: ago(29), part: true as const, interim: true as const }
    // Filed as news by a write that says nothing of them, as a hand-off's row is; then the same words with no hand-off, and a line.
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { ...news, handedTo: ['task-shed'] }]]))
    expect((await kinds(q.thread.id))[0]!.slice(0, 2)).toEqual(['A1', 'update'])
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { ...news, at: ago(28.9) }]]), { said: working(q.thread.id) })
    expect((await kinds(q.thread.id))[0]!.slice(0, 2)).toEqual(['A1', 'update'])
  })

  it('a word that comes after he read the hand-off changes nothing of his act', async () => {
    const q = await asked()
    const slot = { text: LONG_HOLDING, at: ago(29), part: true as const, interim: true as const, handedTo: ['task-shed'] }
    await store.setThreadAnswers(NODE, new Map([[q.message.id, slot]]))
    await store.patchThread(NODE, q.thread.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { ...slot, at: ago(28.9) }]]), { said: working(q.thread.id) })
    const [r] = requestsOf(await read(q.thread.id)).flatMap((x) => x.replies)
    expect(r!.acted).toMatchObject({ how: 'ack', by: 'human' })
  })

  it('with requests off nothing is numbered, the word or not', async () => {
    setThreadsRequests(false)
    const q = await asked()
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: LONG_HOLDING, at: ago(29), part: true, interim: true }]]), { said: working(q.thread.id) })
    const t = await read(q.thread.id)
    expect(t.messages[0]!.req).toBeUndefined()
    expect(t.messages[0]!.answer?.text).toBe(LONG_HOLDING)
  })
})
