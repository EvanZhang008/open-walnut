/**
 * One block of a write is one message, whatever it answers and whichever door files it first: a decision over two messages must not
 * stand under the newer one with its words repeated as an answer under the older. The decision keeps its id and its
 * choices, stands under one of the messages it answers and names the others, and its words are kept in one reply. Two blocks stay two.
 * Pure over every order of the two writes, then through the real store, on files and on the database. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-write-message'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads, setThreadAnswers } from '../../../src/core/org/threads-store.js'
import { writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const WORDS = 'The red ones are in the basket. They need a bed of forty centimetres, and the near bed is full of roots.', OTHER = 'The frost is over, so the bulbs can go in today.', HOLD = 'I measure how deep the roots of the hedge go.'
const SID = 'sess-garden', ROW = 'msg-9', ASK = 'Clear the near bed?', ASK_ID = 'ask-000000000001'
const saying = (t: Any, words: string): Any[] => [t.opener, ...t.messages].filter(Boolean).flatMap((m: Any) => validReplies(m.replies).filter((r) => r.text === words).map((r) => ({ ...r, under: m.req })))

describe('the two writes of one block, in every order', () => {
  const NODE = 'node-garden-once', T = 'th-00000000ce01', A = 'tm-0000000000a1', B = 'tm-0000000000b1'
  const slot = (text: string, when: string, more = {}) => ({ text, at: when, part: true as const, sid: SID, ...more })
  /** Two user messages on one card, the second marked as asking the first again; `first`: what the first has by then. */
  const start = (first: 'nothing' | 'holding words' | 'an answer'): Any => {
    const held = slot(HOLD, at(10), { interim: true })
    return { id: T, title: 'Bulbs', titled: true, state: 'working', createdAt: at(0), updatedAt: at(10), reply: HOLD, replyAt: at(10), reply_sid: SID, messages: [
      { id: A, at: at(1), text: 'Can I plant?', asks: 'Plant', via: 'chat', readsNothing: true, req: 1,
        ...(first === 'holding words' ? { answer: held } : first === 'an answer' ? { answer: slot('You can.', at(2)), replies: [{ name: 'A1', at: at(2), filedAt: at(2), kind: 'answer', from: 'answer', text: 'You can.', sid: SID, write: 'msg-1' }] } : {}) },
      { id: B, at: at(8), text: 'Both', via: 'chat', readsNothing: true, req: 2, sameAs: A, answer: held, replies: [{ name: 'A1', at: at(10), filedAt: at(10), kind: 'update', from: 'answer', placed: true, text: HOLD, write: 'msg-4', sid: SID }] },
    ] }
  }
  const write = (t: Any, ch: (x: Any) => Any, sec: number, more: Any): Any => (withRequests({ version: 1, taskId: NODE, threads: [t] } as never, { version: 1, taskId: NODE, threads: [ch(t)] } as never, { node: NODE, marks: { req: 100, thread: 2 }, at: at(60 + sec / 60), turn: { sid: SID, at: at(60), row: ROW }, ...more } as never) as Any).file.threads[0]
  const ask = (x: Any): Any => ({ ...x, state: 'needs', ask: ASK, askId: ASK_ID, options: [{ label: 'Yes' }, { label: 'No' }], needsAt: at(60 + 1 / 60), reply: WORDS, replyAt: at(60 + 1 / 60), reply_sid: SID })
  const answer = (ids: string[], words = WORDS) => (x: Any): Any => ({ ...x, messages: x.messages.map((m: Any) => (ids.includes(m.id) && (!m.answer || m.answer.interim) ? { ...m, answer: slot(words, at(60), { msgId: ROW }) } : m)) })
  /** What the turn's end knows of the reply its line filed: nothing (a page read the chat), that one, or not that one. */
  const KNOWS = { 'no turn': () => ({}), 'its reply': (ids: string[]) => ({ asked: { sid: SID, began: at(60), since: at(60), replies: new Map([[T, { ask: true, text: WORDS, under: ids }]]) } }), 'none of the card': () => ({ asked: { sid: SID, began: at(60), since: at(60), replies: new Map() } }) }
  const ORDERS = ['the decision first', 'the answers first', 'in one write', 'the decision with the newest answered, then the rest'] as const

  it.each(['nothing', 'holding words', 'an answer'] as const)('the first message has %s', (first) => {
    const wrong: string[] = []
    let made = 0
    for (const named of [[], [1], [2], [1, 2]]) for (const ids of [[A], [B], [A, B]]) for (const [knows, asked] of Object.entries(KNOWS)) for (const order of ORDERS) {
      const said = { said: [{ thread: T, kind: 'ask', ...(named.length ? { reqs: named } : {}) }] }, end = { ...said, ...asked(ids) }, s = start(first), fill = answer(ids)
      const t = order === 'in one write' ? write(s, (x) => fill(ask(x)), 2, end) : order.startsWith('the decision with') ? write(write(s, (x) => answer([B])(ask(x)), 1, said), fill, 2, end) : order === 'the decision first' ? write(write(s, ask, 1, said), fill, 2, end) : write(write(s, fill, 1, end), ask, 2, said)
      const all = saying(t, WORDS), it = all[0]
      made++
      const owed = named.length ? [] : ids.map((x) => (x === A ? 1 : 2)).filter((no) => (no !== 1 || first !== 'an answer') && ![it?.under, ...(it?.for ?? [])].includes(no))
      if (owed.length) wrong.push(`${order}, answers ${ids}, knows ${knows}: under ${it?.under} for ${it?.for}, and does not name ${owed}`)
      if (all.length !== 1 || it.kind !== 'ask' || it.askId !== ASK_ID || it.options?.length !== 2) wrong.push(`${order}, named ${named}, answers ${ids}, knows ${knows}: ${all.map((r) => `${r.kind} under ${r.under}`).join(' and ')}`)
    }
    expect(wrong).toEqual([])
    expect(made).toBe(144)
  })

  const ends = (ids: string[], text = WORDS): Any => ({ asked: { sid: SID, began: at(60), since: at(60), replies: new Map([[T, { ask: true, text, under: ids }]]) } })
  const line = { said: [{ thread: T, kind: 'ask' }] }

  it('a decision over the answer to the first message keeps its words when the end of the turn files another block for the second', () => {
    const answered = write(start('nothing'), answer([A], OTHER), 1, {}), asked = write(answered, (x) => ({ ...ask(x), reply: OTHER }), 2, line)
    expect(saying(asked, OTHER)).toHaveLength(1)
    const t = write(asked, answer([B]), 3, ends([B]))
    expect([saying(t, OTHER).map((r) => r.under), saying(t, WORDS).map((r) => r.under)]).toEqual([[1], [2]])
  })

  it('a message numbered by another task keeps its answer when the same block answers one of this card too', () => {
    const s = start('nothing'), other = { ...s, messages: s.messages.map((m: Any) => (m.id === A ? { ...m, reqNode: 'node-hedge' } : m)) }
    const asked = write(write(other, answer([A]), 1, {}), ask, 2, line)
    for (const end of [ends([B]), {}]) {
      const t = write(asked, answer([B]), 3, end), first = t.messages.find((m: Any) => m.id === A)
      // A reply names messages of one numbering alone (`for`), so this one is answered by a reply of its own.
      expect(validReplies(first.replies).map((r) => r.text)).toEqual([WORDS])
      expect(saying(t, WORDS).some((r) => r.under === 2), 'the second is answered too').toBe(true)
    }
  })

  it('two blocks of one write, the answer to the first and the decision for the second, stay two messages', () => {
    for (const order of ['decision', 'answer']) {
      const said = { said: [{ thread: T, kind: 'ask', reqs: [2] }] }, end = { asked: { sid: SID, began: at(60), since: at(60), replies: new Map([[T, { ask: true, text: WORDS, under: [B] }]]) } }, s = start('nothing')
      const both = (x: Any): Any => answer([B])(answer([A], OTHER)(x)), t = order === 'decision' ? write(write(s, ask, 1, said), both, 2, end) : write(write(s, both, 1, end), ask, 2, said)
      expect([saying(t, OTHER).map((r) => [r.kind, r.under]), saying(t, WORDS).map((r) => [r.kind, r.under])], order).toEqual([[['answer', 1]], [['ask', 2]]])
    }
  })
})

describe.each([['files', false], ['the database', true]] as const)('through the store, on %s', (_name, onDb) => {
  let n = 0, id = '', T = '', his: string[] = []
  const thread = async (): Promise<Any> => (await readThreads(id)).threads.find((t) => t.id === T)
  beforeAll(async () => {
    _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0); id = `garden2${++n}-aaaa`; his = []
    const first = await fileThreadMessage(id, { text: 'Can I plant the bulbs now?', via: 'chat', at: at(0), sid: SID } as Any); T = first.thread.id; his.push(first.message.id)
    await patchThread(id, T, { reply: 'You can.', state: 'answered' } as Any, `task:${id}` as Any, { sid: SID, host: '__local__' } as Any)
    vi.setSystemTime(T0 + 5 * 60_000)
    for (const text of ['And the near bed?', 'Both, please, in one go']) his.push((await fileThreadMessage(id, { text, via: 'follow-up', threadId: T, at: new Date().toISOString(), sid: SID } as Any)).message.id)
  })
  afterEach(() => { vi.useRealTimers() })

  // A card's line writes by the message it stands in (`row`), a thread_update by its call, a moment before the message that ends the turn.
  it.each([['a card line', { row: ROW }], ['a thread_update', { call: 'toolu_garden_9' }]] as const)('%s asks, and the turn\'s end answers the user messages with the same block: one message', async (door, mark) => {
    vi.setSystemTime(T0 + 60 * 60_000)
    await writtenByTurn({ sid: SID, at: at(60), op: door === 'a card line' ? undefined : 'thread_update', ...mark } as Any, () => patchThread(id, T, { state: 'needs', ask: ASK, reply: WORDS, user_kind: 'spending', user_kind_why: 'It buys a spade', options: [{ label: 'Yes' }, { label: 'No' }] } as Any, `task:${id}` as Any, { sid: SID, host: '__local__' } as Any))
    const askId = (await thread()).askId
    vi.setSystemTime(T0 + 60 * 60_000 + 2_000)
    const under = his.slice(1), slot = { text: WORDS, at: new Date().toISOString(), sid: SID, part: true, msgId: ROW }
    await setThreadAnswers(id, new Map(under.map((m) => [m, slot])) as Any, { asked: { sid: SID, began: at(60), since: at(60), replies: new Map([[T, { ask: true, text: WORDS, under }]]) } } as Any)
    if (onDb) closeThreadsDb()
    const all = saying(await thread(), WORDS)
    expect(all.map((r) => [r.kind, r.askId, r.options?.length ?? r.choices?.length])).toEqual([['ask', askId, 2]])
  })

  // An end that knows no turn has the two writes of a thread_update under two names, so nothing says they are one: left out here.
  // A decision can be answered while the turn that asked still runs: the end of that turn must not file the same words again as an answer.
  it.each(['Yes', 'Only the half beside the watering can'].flatMap((says) => [[1], [2], [1, 2]].flatMap((of) => (['a card line', 'a thread_update'] as const).flatMap((door) => (door === 'a card line' ? [true, false] : [true]).map((knows) => [says, of, door, knows] as const)))))('the user answers "%s" before the end of the turn, which answers messages %j, asked by %s, its turn known %s: one message, the user answer on it, and no message left waiting', async (his2, of, door, knows) => {
    vi.setSystemTime(T0 + 60 * 60_000)
    await writtenByTurn({ sid: SID, at: at(60), ...(door === 'a card line' ? { row: ROW } : { op: 'thread_update', call: 'toolu_garden_9' }) } as Any, () => patchThread(id, T, { state: 'needs', ask: ASK, reply: WORDS, user_kind: 'spending', user_kind_why: 'It buys a spade', options: [{ label: 'Yes' }, { label: 'No' }] } as Any, `task:${id}` as Any, { sid: SID, host: '__local__' } as Any))
    const askId = (await thread()).askId
    vi.setSystemTime(T0 + 60 * 60_000 + 10_000)
    await fileThreadMessage(id, { text: his2, via: 'follow-up', threadId: T, at: new Date().toISOString(), sid: SID, ...(his2 === 'Yes' ? { chose: { ask_id: askId, label: 'Yes' }, answers: { ask_id: askId } } : { answers: { ask_id: askId } }) } as Any)
    const before = saying(await thread(), WORDS)
    expect(before.map((r) => [r.kind, r.askId, !!r.acted])).toEqual([['ask', askId, true]])
    vi.setSystemTime(T0 + 60 * 60_000 + 20_000)
    const under = of.map((i) => his[i]!), slot = { text: WORDS, at: new Date().toISOString(), sid: SID, part: true, msgId: ROW }
    await setThreadAnswers(id, new Map(under.map((m) => [m, slot])) as Any, (knows ? { asked: { sid: SID, began: at(60), since: at(60), replies: new Map([[T, { ask: true, text: WORDS, under }]]) } } : {}) as Any)
    if (onDb) closeThreadsDb()
    const t = await thread(), all = saying(t, WORDS)
    expect(all.map((r) => [r.id, r.kind, r.acted?.how, r.under])).toEqual([[before[0].id, 'ask', before[0].acted.how, before[0].under]])
    const named = [all[0].under, ...(all[0].for ?? [])]
    expect(t.messages.filter((m: Any) => under.includes(m.id)).map((m: Any) => m.req).filter((no: number) => !named.includes(no))).toEqual([])
  })
})
