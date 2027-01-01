/**
 * A card line's seen="yes" on words the user typed in the chat (src/core/org/thread-goes-on.ts): an answer the user
 * has already replied to must not still wait for an acknowledgement. A chat message alone marks nothing as read;
 * the agent's word makes it a receipt for the last answer before it, on both records (the read mark and the
 * reply's own act), in both stores, and for nothing else. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-goes-on'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setChoiceReads } from '../../../src/core/org/choice-reads-switch.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { placeAsk } from '../../../src/core/org/thread-report-ask.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { chatWordOf, readByHisWords } from '../../../src/core/org/thread-goes-on.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

let NODE = 'node-goes-on'
let n = 0
const NOW = Date.parse('2026-12-24T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
/** The clock stands `min` minutes ago: an answer keeps when it was filed, and he can have read it only after that. */
const then = (min: number) => { vi.setSystemTime(NOW - min * 60_000) }
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const BIN = 'Behind the shed, out of the sun.', CAGE = 'Beside the bin.'
/** Every reply on `t`: its words, and how he acted on it. */
const acts = (t: OrgThread) => requestsOf(t).flatMap((r) => r.replies.map((x) => [x.text, x.acted?.how ?? null]))
const readAts = (t: OrgThread) => t.messages.map((m) => m.readAt ?? null)
const say = (text: string, min: number, threadId?: string, via: 'chat' | 'follow-up' = 'chat') => { then(min); return store.fileThreadMessage(NODE, { text, via, at: ago(min), ...(threadId ? { threadId } : {}) }) }
const answer = (id: string, text: string, min: number) => { then(min); return store.setThreadAnswers(NODE, new Map([[id, { text, at: ago(min) }]])) }

/** Two questions of his, each answered and neither read, then his words in the chat, `min` minutes ago. */
async function goesOn(min = 5) {
  const q1 = await say('Where does the compost bin go?', 30)
  const id = q1.thread.id
  await answer(q1.message.id, BIN, 29)
  const q2 = await say('And the leaf cage?', 20, id)
  await answer(q2.message.id, CAGE, 19)
  const his = await say('Beside the bin then. How wide should the cage be?', min, id)
  then(0)
  const t = await read(id)
  expect(acts(t), 'his words alone read nothing').toEqual([[BIN, null], [CAGE, null]])
  return { id, his: his.message, t }
}

afterAll(async () => {
  vi.useRealTimers()
  setExperimentConfigReader(async () => ({}) as never); setChoiceReads(false); setAskThreads(false); setRequestResponse(false); setReadsNothingRead(() => false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([
  ['JSON files', false, true], ['the Threads database', true, true],
  ['JSON files, threads_request_response off', false, false], ['the Threads database, threads_request_response off', true, false],
] as const)('on %s', (_, db, response) => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-goes-on-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setAskThreads(false); setReadsNothingRead(() => true); setRequestResponse(response)
    setExperimentConfigReader(async () => ({ experimental: { threads_choice_reads_box: true } }) as never)
  })

  it('the last answer before his words is replied to, on both records; the earlier one he never opened stays his to read', async () => {
    const { id, his } = await goesOn()
    expect(await readByHisWords(NODE, [{ thread: id, his: his.id }], NOW)).toEqual([])
    const t = await read(id)
    expect(acts(t)).toEqual([[BIN, null], [CAGE, 'reply']])
    expect(readAts(t)).toEqual([null, his.at, null])
    expect(t.closed).toBeUndefined()
    // The same line again changes nothing: the last answer is read, and the earlier one is not taken in its place.
    expect(await readByHisWords(NODE, [{ thread: id, his: his.id }], NOW)).toEqual([])
    expect(await read(id)).toEqual(t)
  })

  it('no message of his on it this turn: nothing is read, and it says so', async () => {
    const { id, t } = await goesOn()
    expect(await readByHisWords(NODE, [{ thread: id }], NOW)).toEqual([{ thread: id, why: 'not_his' }])
    expect(await read(id)).toEqual(t)
  })

  it.each([['short', CAGE], ['long', 'The cage stands beside the bin. '.repeat(200)]])('a %s answer: his words a second after it was filed read it, a second before it do not', async (_n, text) => {
    // Its turn ended 2 seconds before the server filed it: what counts is the filing.
    for (const [sec, how] of [[1, 'reply'], [-1, null]] as const) {
      NODE = `node-goes-on-${++n}`
      const q = await say('And the leaf cage?', 20)
      const file = () => { then(19); return store.setThreadAnswers(NODE, new Map([[q.message.id, { text, at: ago(19 + 2 / 60) }]])) }
      if (how) await file()
      const his = await say('Thanks. How wide should it be?', 19 - sec / 60, q.thread.id)
      if (!how) await file()
      then(0)
      const before = await read(q.thread.id)
      expect(await readByHisWords(NODE, [{ thread: q.thread.id, his: his.message.id }], NOW)).toEqual(how ? [] : [{ thread: q.thread.id, why: 'filed_after' }])
      const t = await read(q.thread.id)
      expect(acts(t).map(([, x]) => x)).toEqual([how])
      if (!how) expect(t).toEqual(before)
    }
  })

  it('three questions typed before any answer came leave three answers to read', async () => {
    const q = [await say('Where does the compost bin go?', 30)]
    const id = q[0]!.thread.id
    for (const [text, min] of [['And the leaf cage?', 29], ['And the hose?', 28]] as const) q.push(await say(text, min, id))
    then(18)
    await store.setThreadAnswers(NODE, new Map(q.map((x, i) => [x.message.id, { text: `Answer ${i + 1}.`, at: ago(20 - i) }])))
    const before = await read(id)
    expect(await readByHisWords(NODE, [{ thread: id, his: q[2]!.message.id }], NOW)).toEqual([])
    expect(await read(id)).toEqual(before)
    expect(acts(before).map(([, how]) => how)).toEqual([null, null, null])
  })

  const decide = (id: string) => store.patchThread(NODE, id, { state: 'needs', reply: 'Oak or larch for the cage?', options: [{ label: 'Oak' }, { label: 'Larch' }], user_kind: 'user_own', user_kind_why: 'A matter of taste.' } as never, `task:${NODE}`)

  /** The task's own report asks him something else, and Walnut put that question on this card, `min` minutes ago. */
  const taskAsks = (id: string, min: number) => { then(min); return store.writeThreadsFor(NODE, (cur) => ({ file: placeAsk(cur, { id: 'ask-gate01', ask: 'Paint the gate green or white?', options: [{ label: 'Green' }, { label: 'White' }] }, ago(min), id), out: null })) }
  const decides = (t: OrgThread) => statusItemsOf(t as never).filter((x) => x.item.author === 'node' && x.item.decision).map((x) => x.reply?.r.text)
  const seen = async (id: string, his: string) => { then(0); return readByHisWords(NODE, [{ thread: id, his }], NOW) }

  it.each([['before the answer', 40], ['after it', 10]] as const)('the task\'s own question on the card, asked %s: his words read the answer, and the question waits on', async (_when, at) => {
    const q = await say('Where does the compost bin go?', 50)
    const id = q.thread.id
    if (at === 40) await taskAsks(id, at)
    await answer(q.message.id, BIN, 29)
    if (at === 10) await taskAsks(id, at)
    const his = await say('Behind the shed is fine. How deep should it stand?', 5, id)
    const before = await read(id)
    expect([before.reportAsk?.id, before.state !== 'needs', acts(before)]).toEqual(['ask-gate01', true, [[BIN, null]]])
    expect(await seen(id, his.message.id)).toEqual([])
    const t = await read(id)
    expect([acts(t), readAts(t)[0], t.reportAsk, t.closed]).toEqual([[[BIN, 'reply']], his.message.at, before.reportAsk, undefined])
    expect(await seen(id, his.message.id), 'said again, it changes nothing').toEqual([])
    expect(await read(id)).toEqual(t)
  })

  it('a decision asked after the answer, waiting when he wrote: the answer is read, the older one is not, the decision waits on unread', async () => {
    const { id, his } = await goesOn()
    then(10)
    await decide(id)
    expect((await read(id)).state).toBe('needs')
    expect(await seen(id, his.id)).toEqual([])
    const t = await read(id)
    expect([t.state, t.options?.map((o) => o.label), decides(t)]).toEqual(['needs', ['Oak', 'Larch'], ['Oak or larch for the cage?']])
    expect(acts(t)).toEqual([[BIN, null], [CAGE, 'reply'], ['Oak or larch for the cage?', null]])
    expect(readAts(t)).toEqual([null, his.at, null])
    expect(t.entriesRead?.description).toBeUndefined()
    expect(await seen(id, his.id), 'said again, it changes nothing').toEqual([])
    expect(await read(id)).toEqual(t)
  })

  it.each([['a question about it', 'What does each cost?', null], ['his choice', 'Oak', 'choice']] as const)('he wrote on in the chat after the decision, %s: it reads no answer by itself, and seen="yes" reads the last one alone', async (_what, words, asked) => {
    let how: 'choice' | null = asked
    const q1 = await say('Where does the compost bin go?', 50)
    const id = q1.thread.id
    await answer(q1.message.id, BIN, 45)
    const q2 = await say('And the leaf cage?', 40, id)
    await answer(q2.message.id, CAGE, 29)
    then(10)
    await decide(id)
    // A choice said in the chat answers the card only when the agent says so (asked-answer.ts).
    if (response) how = null
    const his = await say(words, 5, id)
    const before = await read(id)
    expect([acts(before), readAts(before)]).toEqual([[[BIN, null], [CAGE, null], ['Oak or larch for the cage?', how]], [null, null, null]])
    expect(await seen(id, his.message.id)).toEqual([])
    const t = await read(id)
    expect([acts(t), readAts(t)]).toEqual([[[BIN, null], [CAGE, 'reply'], ['Oak or larch for the cage?', how]], [null, his.message.at, null]])
    expect([t.state, decides(t)]).toEqual([before.state, how ? [] : ['Oak or larch for the cage?']])
  })

  it('his Acknowledge of the last answer closes no card that still asks him the task\'s question', async () => {
    const q = await say('Where does the compost bin go?', 50)
    const id = q.thread.id
    await answer(q.message.id, BIN, 29)
    then(20)
    await store.patchThread(NODE, id, { state: 'answered' } as never, `task:${NODE}`)
    await taskAsks(id, 10)
    then(0)
    await store.patchThread(NODE, id, { ack_answer: q.message.id } as never, 'human')
    const t = await read(id)
    expect([t.closed, t.reportAsk?.id, acts(t)]).toEqual([undefined, 'ask-gate01', [[BIN, 'ack']]])
  })

  it('a decision in words, with no choices, is a decision too', async () => {
    const { id, his } = await goesOn()
    then(10)
    await store.patchThread(NODE, id, { state: 'needs', reply: 'How many buckets do you want by the bin?', user_kind: 'user_info', user_kind_why: 'Only he knows how many he fills.' } as never, `task:${NODE}`)
    expect(await seen(id, his.id)).toEqual([])
    expect(acts(await read(id))).toEqual([[BIN, null], [CAGE, 'reply'], ['How many buckets do you want by the bin?', null]])
  })

  it('nothing but the decision: it says so, and nothing is written', async () => {
    const { id, his } = await goesOn()
    for (const m of (await read(id)).messages.slice(0, 2)) await store.patchThread(NODE, id, { ack_answer: m.id } as never, 'human')
    then(10)
    await decide(id)
    then(0)
    const t = await read(id)
    expect(acts(t).map(([, how]) => how)).toEqual(['ack', 'ack', null])
    expect(await seen(id, his.id)).toEqual([{ thread: id, why: 'decides' }])
    expect(await read(id)).toEqual(t)
  })

  it('words the decision came with are the decision: they are never read, and the answer before them is', async () => {
    const { id, his } = await goesOn()
    then(12)
    await store.patchThread(NODE, id, { state: 'answered', reply: 'Both woods are at the yard.' } as never, `task:${NODE}`)
    then(10)
    await store.patchThread(NODE, id, { state: 'needs', ask: 'Oak or larch for the cage?', options: [{ label: 'Oak' }, { label: 'Larch' }], user_kind: 'user_own', user_kind_why: 'A matter of taste.' } as never, `task:${NODE}`)
    then(0)
    const waiting = decides(await read(id))
    expect(waiting).toHaveLength(1)
    expect(await seen(id, his.id)).toEqual([])
    const t = await read(id)
    expect([t.state, decides(t)]).toEqual(['needs', waiting])
    expect(Object.fromEntries(acts(t) as Array<[string, string | null]>)).toMatchObject({ [BIN]: null, [waiting[0]!]: null })
  })

  it('the card Walnut opened for the task\'s question: its first post is the question, never read by his words', async () => {
    setAskThreads(true)
    then(30)
    const post = await store.openNodeThread(NODE, { title: 'Gate paint', text: 'Paint the gate green or white?', from: 'node', state: 'pending' } as never, `task:${NODE}`)
    const id = post.id
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, askThread: { id: 'ask-gate01', at: t.opener!.at }, reportAsk: { id: 'ask-gate01', at: t.opener!.at, ask: 'Paint the gate green or white?', options: ['Green', 'White'] } } : t)) } }))
    const his = await say('What does the paint cost?', 5, id)
    const t = await read(id)
    expect(t.reportAsk?.id).toBe('ask-gate01')
    expect(await seen(id, his.message.id)).toEqual([{ thread: id, why: 'decides' }])
    expect(await read(id)).toEqual(t)
  })

  it.each([['unread', false], ['acknowledged before', true]] as const)('two decisions on one card, the task\'s and its own, the answers there %s: neither is read or answered', async (_what, acked) => {
    const q1 = await say('Where does the compost bin go?', 50)
    const id = q1.thread.id
    await answer(q1.message.id, BIN, 45)
    const q2 = await say('And the leaf cage?', 40, id)
    await answer(q2.message.id, CAGE, 29)
    if (acked) for (const m of [q1, q2]) { then(25); await store.patchThread(NODE, id, { ack_answer: m.message.id } as never, 'human') }
    await taskAsks(id, 20)
    then(10)
    await decide(id)
    const his = await say('What does each cost?', 5, id)
    const before = await read(id)
    // The task's own stands as a message of the card once another question is put there.
    const BOTH = response ? ['Paint the gate green or white?', 'Oak or larch for the cage?'] : ['Oak or larch for the cage?']
    expect([before.reportAsk?.id, before.state, decides(before)]).toEqual(['ask-gate01', response ? 'needs' : 'working', BOTH])
    expect(await seen(id, his.message.id)).toEqual(acked ? [{ thread: id, why: 'decides' }] : [])
    const t = await read(id)
    if (acked) expect(t).toEqual(before)
    expect([acts(t), t.entriesRead, t.reportAsk, decides(t)]).toEqual([[[BIN, acked ? 'ack' : null], [CAGE, acked ? 'ack' : 'reply'], ...BOTH.map((q) => [q, null])], before.entriesRead, before.reportAsk, decides(before)])
  })

  it('a letter that waits on the card: the answer beside it is read, the letter is neither read nor answered', async () => {
    const { id, his } = await goesOn()
    const letter = { id: 'lt-aaaaaa000001', task: NODE, subject: 'Order the oak for the cage?', options: [{ id: 'y', label: 'Order it' }, { id: 'n', label: 'Not yet' }], createdAt: ago(10) }
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, state: 'needs' as const, needsAt: ago(10), letter } as never as OrgThread : t)) } }))
    const before = await read(id)
    expect([before.letter?.id, before.state]).toEqual(['lt-aaaaaa000001', 'needs'])
    expect(await seen(id, his.id)).toEqual([])
    const t = await read(id)
    expect([acts(t), t.letter, t.state]).toEqual([[[BIN, null], [CAGE, 'reply']], before.letter, 'needs'])
  })

  it('an earlier unread answer behind one he read stays his, with a decision after both', async () => {
    const { id, his } = await goesOn()
    await store.patchThread(NODE, id, { ack_answer: (await read(id)).messages[1]!.id } as never, 'human')
    then(10)
    await decide(id)
    expect(await seen(id, his.id)).toEqual([{ thread: id, why: 'decides' }])
    expect(acts(await read(id))).toEqual([[BIN, null], [CAGE, 'ack'], ['Oak or larch for the cage?', null]])
  })

  describe('the same said with thread_update (known)', () => {
    /** An answer, what is asked beside it, then his "ok, thanks" elsewhere, which the agent names. */
    const KNOWN = { known: 'all', user_words: 'ok, thanks' }
    async function thenThanks(ask: (id: string) => Promise<unknown>) {
      const other = await say('Look at the hose, please.', 55)
      const q = await say('Where does the compost bin go?', 50)
      await answer(q.message.id, BIN, 29)
      await ask(q.thread.id)
      await say('ok, thanks', 5, other.thread.id)
      then(0)
      return q.thread.id
    }
    it.each([['the task\'s question', (id: string) => taskAsks(id, 10)], ['the decision', (id: string) => { then(10); return decide(id) }]] as const)('the answer is read, %s beside it waits on', async (_what, ask) => {
      const id = await thenThanks(ask)
      const before = await read(id)
      await store.patchThread(NODE, id, KNOWN as never, `task:${NODE}`)
      const t = await read(id)
      expect(acts(t)[0]).toEqual([BIN, 'reply'])
      expect([t.state, t.reportAsk, decides(t), acts(t).slice(1)]).toEqual([before.state, before.reportAsk, decides(before), acts(before).slice(1)])
    })

    it('an answer that is the decision itself is refused, and nothing is written', async () => {
      const id = await thenThanks((x) => { then(10); return store.patchThread(NODE, x, { state: 'needs', reply: BIN, ask: 'Shall it stand on bricks?', options: [{ label: 'Bricks' }, { label: 'Soil' }], user_kind: 'user_own', user_kind_why: 'A matter of taste.' } as never, `task:${NODE}`) })
      const t = await read(id)
      expect(decides(t)).toHaveLength(1)
      await expect(store.patchThread(NODE, id, KNOWN as never, `task:${NODE}`)).rejects.toThrow(/waits on him/)
      expect(await read(id)).toEqual(t)
    })
  })

  it('a decision asked after his words is another matter: the answer he went on from is replied to, the decision waits', async () => {
    const { id, his } = await goesOn()
    await decide(id)
    expect(await readByHisWords(NODE, [{ thread: id, his: his.id }], NOW)).toEqual([])
    const t = await read(id)
    expect(t.state).toBe('needs')
    expect(acts(t)).toEqual([[BIN, null], [CAGE, 'reply'], ['Oak or larch for the cage?', null]])
  })
})

describe('chatWordOf', () => {
  const m = (id: string, more: Record<string, unknown> = {}) => ({ id, at: ago(5), text: 'And the lid?', via: 'chat', ...more }) as OrgThread['messages'][number]
  it('takes his newest chat message, never one from the card, a box, or another agent', () => {
    expect(chatWordOf([m('tm-1'), m('tm-2')])?.id).toBe('tm-2')
    expect(chatWordOf([m('tm-1', { via: 'follow-up' })])).toBeUndefined()
    expect(chatWordOf([m('tm-1', { re: 'tm-0' }), m('tm-2', { inBox: true }), m('tm-3', { chose: true })])).toBeUndefined()
    expect(chatWordOf([])).toBeUndefined()
  })
})
