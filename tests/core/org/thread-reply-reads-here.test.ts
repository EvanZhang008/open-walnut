import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-reads-here'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { forgetBoxInput } from '../../../src/core/org/box-input-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import * as store from '../../../src/core/org/threads-store.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { settledThread } from '../../../src/core/org/thread-settle.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'

const NODE = 'garden'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((x) => x.id === id)!

afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
beforeEach(async () => {
  await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never)
  forgetBoxInput()
  setThreadsRequests(true)
})

let turn = 0
async function hisWords(id: string, message: string, re: string, at?: string, more: { reply?: string; replies?: string[] } = {}) {
  const cap = (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message, inChat: true, threadId: id, key: `here-${++turn}`, box: { re, ...(at ? { at } : {}), ...more } } as never))!
  await cap.commit({ told: false })
  return (await read(id)).messages.at(-1)!
}

/** Item one asks about the plums (three unread answers), item two about the ladder; one later answer covers the last line of each. */
async function twoItems() {
  const first = await store.fileThreadMessage(NODE, { text: 'How are the pears?', via: 'chat', at: ago(90) })
  const id = first.thread.id
  await store.setThreadAnswers(NODE, new Map([[first.message.id, { text: 'The pears are pruned.', at: ago(80) }]]))
  const plums = (await store.fileThreadMessage(NODE, { text: 'And when do the plums come?', via: 'follow-up', at: ago(70), threadId: id })).message.id
  await store.setThreadAnswers(NODE, new Map([[plums, { text: 'The plums come in August.', at: ago(60) }]]))
  await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => {
    if (m.id !== plums) return m
    const { answer: _answer, answerFiled: _filed, ...rest } = m
    return { ...rest, replies: ['The plums come in August.', 'Two trees carry more than last year.', 'One branch is broken.'].map((text, i) => ({ ...m.replies![0]!, name: `A${i + 1}`, id: `rp-00000000000${i}`, text, at: ago(60 - i), filedAt: ago(60 - i) })) }
  }) })) as OrgThread[] } }))
  const later = await store.fileThreadMessage(NODE, { text: 'Or later, if it rains?', via: 'chat', at: ago(20), threadId: id, re: plums } as never)
  const ladder = await hisWords(id, 'Is the ladder still out there?', first.message.id)
  const answer = { text: 'The ladder is back in the shed.', at: new Date().toISOString() }
  await store.setThreadAnswers(NODE, new Map([plums, later.message.id, ladder.id].map((m) => [m, answer])))
  return { id, plums, ladder: ladder.id, answer }
}
const repliesOf = async (id: string, message: string) => (await read(id)).messages.find((m) => m.id === message)?.replies ?? []

it('his words under one item leave the unread answers of another item unread, though one answer covered both', async () => {
  const { id, plums, ladder, answer } = await twoItems()
  await hisWords(id, 'And please cut the hedge tomorrow.', ladder, answer.at)
  const older = (await repliesOf(id, plums)).filter((r) => r.text !== answer.text)
  expect(older.map((r) => [r.text, r.acted?.how])).toEqual([
    ['The plums come in August.', undefined], ['Two trees carry more than last year.', undefined], ['One branch is broken.', undefined],
  ])
})

it('they still read the answer he wrote under, in every item it stands in', async () => {
  const { id, answer, ladder } = await twoItems()
  await hisWords(id, 'And please cut the hedge tomorrow.', ladder, answer.at)
  const its = (await read(id)).messages.flatMap((m) => m.replies ?? []).filter((r) => r.text === answer.text)
  expect(its.length).toBeGreaterThan(0)
  expect(its.map((r) => r.acted?.how)).toEqual(its.map(() => 'reply'))
})

it('nor does the one answer as the card summary read the other item\'s updates written by thread_update', async () => {
  const { id, plums, ladder, answer } = await twoItems()
  await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id !== id ? t : { ...t, reply: answer.text, replyAt: answer.at, state: 'answered',
    messages: t.messages.map((m) => (m.id !== plums ? m : { ...m, replies: m.replies!.map((r) => (r.text === answer.text ? r : { ...r, from: 'summary' })) })) })) as OrgThread[] } }))
  await hisWords(id, 'And please cut the hedge tomorrow.', ladder, answer.at)
  expect((await repliesOf(id, plums)).filter((r) => r.text !== answer.text).map((r) => r.acted?.how)).toEqual([undefined, undefined, undefined])
})

/**
 * 2026-12-25: he pressed Reply on an update that stood beside an answer, both unread. The answer was marked in its place and
 * the update stayed unread. His words read the reply they reply to, and no other.
 */
describe.each([['the JSON files', false], ['the Threads database', true]] as const)('a reply to one of several, on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never)
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
  })
  afterAll(() => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined) })

  const ANSWER = 'The hedge is cut on both sides.', UPDATE = 'The gate is painted, and the hedge is done.'
  /** One message of his, the answer to it, then an update that is the card's summary. */
  async function answerThenUpdate() {
    const first = await store.fileThreadMessage(NODE, { text: 'Is the hedge cut?', via: 'chat', at: ago(90) })
    const id = first.thread.id, asked = first.message.id
    await store.setThreadAnswers(NODE, new Map([[asked, { text: ANSWER, at: ago(60) }]]))
    await store.patchThread(NODE, id, { state: 'answered', reply: UPDATE } as never, `task:${NODE}`)
    const [answer, update] = (await repliesOf(id, asked))
    expect([[answer!.text, answer!.from, answer!.acted], [update!.text, update!.from, update!.acted]]).toEqual([[ANSWER, 'answer', undefined], [UPDATE, 'summary', undefined]])
    return { id, asked, answer: answer!, update: update! }
  }
  const acts = async (id: string, asked: string) => (await repliesOf(id, asked)).map((r) => [r.text, r.acted?.how])
  const said = async (id: string, r: { id?: string }) => status5Of((await read(id)) as never, Date.now()).messages[r.id!]

  it.each([['his message with the time of the update', (x: { asked: string }) => x.asked], ['the summary', () => 'description']] as const)('the update, named by %s: read, and the answer beside it stays his to read', async (_box, re) => {
    const x = await answerThenUpdate()
    const his = await hisWords(x.id, 'Which colour did it get?', re(x), x.update.at)
    expect(his.replyTo).toEqual({ thread: x.id, id: x.update.id })
    expect(await acts(x.id, x.asked)).toEqual([[ANSWER, undefined], [UPDATE, 'reply']])
    expect([await said(x.id, x.answer), await said(x.id, x.update), (await read(x.id)).state]).toEqual(['read', 'acknowledged', 'answered'])
    // Nor does the next one read what neither named.
    await hisWords(x.id, 'And the hinges?', re(x), x.update.at)
    expect(await acts(x.id, x.asked)).toEqual([[ANSWER, undefined], [UPDATE, 'reply']])
  })

  it('named by the id of the reply he pressed Reply on: that one, whatever the box, its time or its names say', async () => {
    const x = await answerThenUpdate()
    const his = await hisWords(x.id, 'Which colour did it get?', x.asked, undefined, { reply: x.update.id! })
    expect([his.replyTo, await acts(x.id, x.asked)]).toEqual([{ thread: x.id, id: x.update.id }, [[ANSWER, undefined], [UPDATE, 'reply']]])
    const y = await answerThenUpdate()
    await hisWords(y.id, 'Which colour did it get?', 'description', y.update.at, { reply: y.answer.id!, replies: [y.update.name] })
    expect(await acts(y.id, y.asked), 'not what its box, its time and its names say').toEqual([[ANSWER, 'reply'], [UPDATE, undefined]])
  })

  it('an id the thread does not hold is left out, and his words are filed as before', async () => {
    const x = await answerThenUpdate()
    const his = await hisWords(x.id, 'Which colour did it get?', x.asked, x.update.at, { reply: 'rp-ffffffffffff' })
    expect([his.text, his.replyTo, await acts(x.id, x.asked)]).toEqual(['Which colour did it get?', { thread: x.id, id: x.update.id }, [[ANSWER, undefined], [UPDATE, 'reply']]])
  })

  it('an id whose reply says more since the time his card drew is not read', async () => {
    const x = await answerThenUpdate()
    await hisWords(x.id, 'Which colour did it get?', x.asked, ago(59), { reply: x.update.id! })
    expect(await acts(x.id, x.asked)).toEqual([[ANSWER, undefined], [UPDATE, undefined]])
  })

  it('the answer: read, and the newer update stays his to read', async () => {
    const x = await answerThenUpdate()
    const his = await hisWords(x.id, 'Both sides, really?', x.asked, x.answer.at)
    expect(his.replyTo).toEqual({ thread: x.id, id: x.answer.id })
    expect(await acts(x.id, x.asked)).toEqual([[ANSWER, 'reply'], [UPDATE, undefined]])
  })

  it('his thanks typed there reads the one he thanks for', async () => {
    const x = await answerThenUpdate()
    await hisWords(x.id, 'ok, thanks', x.asked, x.update.at)
    expect(await acts(x.id, x.asked)).toEqual([[ANSWER, undefined], [UPDATE, 'reaction']])
  })

  it('words that say only their box name no reply: they read nothing he has not read', async () => {
    const x = await answerThenUpdate()
    await hisWords(x.id, 'Which colour did it get?', x.asked)
    expect(await acts(x.id, x.asked)).toEqual([[ANSWER, undefined], [UPDATE, undefined]])
  })

  it('a reply that says more now than his card drew is not read by them', async () => {
    const x = await answerThenUpdate()
    await hisWords(x.id, 'Which colour did it get?', x.asked, ago(61))
    expect(await acts(x.id, x.asked)).toEqual([[ANSWER, undefined], [UPDATE, undefined]])
  })

  /** The same card with a decision asked beside the answer, over the update; nothing there is read. */
  async function andADecision() {
    const x = await answerThenUpdate()
    await store.patchThread(NODE, x.id, { state: 'needs', ask: 'Paint the fence too?', options: ['Yes', 'No'], user_kind: 'user_own', user_kind_why: 'It is his own garden' } as never, `task:${NODE}`)
    return { ...x, ask: await decision(x.id) }
  }
  const decision = async (id: string) => (await read(id)).messages.flatMap((m) => m.replies ?? []).find((r) => r.kind === 'ask')!
  const others = async (id: string) => (await read(id)).messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind !== 'ask').map((r) => r.acted?.how)

  it('a decision he answered, named by its id: his words are about it, his answer stands, and nothing beside it is read', async () => {
    for (const box of [{}, { at: 'answer' }] as const) {
      const x = await andADecision()
      await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: new Date().toISOString(), threadId: x.id } as never)
      const answered = (await decision(x.id)).acted
      expect(answered?.how).toBe('choice')
      const before = await others(x.id)
      const his = await hisWords(x.id, 'Which paint did you take?', x.asked, 'at' in box ? x.answer.at : undefined, { reply: x.ask.id! })
      expect([his.replyTo, his.reactsTo]).toEqual([{ thread: x.id, id: x.ask.id }, undefined])
      expect([(await decision(x.id)).acted, await others(x.id)]).toEqual([answered, before])
      expect(before).toContain(undefined)
    }
  })

  it('a decision that waits, named by its id: a question about it leaves it waiting, his choice answers it, and nothing beside it is read', async () => {
    const x = await andADecision()
    const his = await hisWords(x.id, 'What would it cost?', x.asked, x.answer.at, { reply: x.ask.id! })
    const now = await read(x.id)
    expect([his.replyTo, now.state, now.options?.map((o) => o.label), (await decision(x.id)).acted]).toEqual([{ thread: x.id, id: x.ask.id }, 'needs', ['Yes', 'No'], undefined])
    expect(await others(x.id)).toEqual([undefined])
    expect(await said(x.id, x.ask)).toBe('decide')
    // His answer in the decision's own field, with the id and without it.
    for (const more of [{ replies: [x.ask.name] }, { replies: [x.ask.name], reply: x.ask.id! }]) {
      const y = await andADecision()
      await hisWords(y.id, 'No', y.asked, undefined, { ...more, ...('reply' in more ? { reply: y.ask.id! } : {}) })
      expect([(await decision(y.id)).acted?.how, (await read(y.id)).state, await others(y.id)]).toEqual(['choice', 'working', [undefined]])
    }
  })

  it('a decision on a closed card, named by its id: the card opens, the decision is not answered by it, and nothing beside it is read', async () => {
    const x = await andADecision()
    await store.patchThread(NODE, x.id, { close: 'dropped' } as never, 'human')
    const his = await hisWords(x.id, 'What would it cost?', x.asked, undefined, { reply: x.ask.id!, replies: [x.ask.name] })
    const now = await read(x.id), its = now.messages.flatMap((m) => m.replies ?? []).find((r) => r.id === x.ask.id)!
    expect([his.replyTo, his.reactsTo, now.closed, now.state, its.acted?.how, its.acted?.ended]).toEqual([{ thread: x.id, id: x.ask.id }, undefined, undefined, 'working', 'reply', undefined])
    expect((await repliesOf(x.id, x.asked)).find((r) => r.text === ANSWER)!.acted).toBeUndefined()
  })

  /** Everyone who can close a card while he has unread messages there. */
  const CLOSERS: ReadonlyArray<[string, (id: string) => Promise<unknown>]> = [
    ['an agent, on his words', (id) => store.patchThread(NODE, id, { close: 'acked', user_words: 'Is the hedge cut?' } as never, `task:${NODE}`)],
    ['Walnut', (id) => store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? settledThread(t, ago(95), new Date().toISOString()) : t)) } }))],
    ['him', (id) => store.patchThread(NODE, id, { close: 'dropped' } as never, 'human')],
  ]
  describe.each(CLOSERS)('on a card closed by %s', (who, close) => {
    const closedCard = async () => {
      const x = await answerThenUpdate()
      await close(x.id)
      expect((await read(x.id)).closed).toBeTruthy()
      return x
    }
    const open = async (id: string) => { const t = await read(id); return [t.closed, t.state] }

    it.each([
      ['by its id', (r: { id?: string; at: string }) => ({ at: r.at, more: { reply: r.id! } })],
      ['by its name, as an older page sends it', (r: { name: string }) => ({ at: undefined, more: { replies: [r.name] } })],
    ] as const)('his reply to one message, named %s, opens the card and reads that one alone', async (_how, named) => {
      for (const which of ['answer', 'update'] as const) {
        const x = await closedCard()
        const { at, more } = named(x[which] as never)
        const his = await hisWords(x.id, 'Which colour did it get?', x.asked, at, more)
        expect([his.text, his.re, await open(x.id)]).toEqual(['Which colour did it get?', x.asked, [undefined, 'working']])
        expect(await acts(x.id, x.asked)).toEqual([[ANSWER, which === 'answer' ? 'reply' : undefined], [UPDATE, which === 'update' ? 'reply' : undefined]])
        // His own close and Walnut's put the older mark on every answer already.
        if (who === 'an agent') expect(!!(await read(x.id)).messages[0]!.readAt, 'the older mark of the answer').toBe(which === 'answer')
      }
    })

    it('a line that names no reply, or one the thread does not hold, opens it and reads nothing', async () => {
      for (const more of [{}, { reply: 'rp-ffffffffffff' }, { replies: ['A9'] }]) {
        const x = await closedCard()
        const his = await hisWords(x.id, 'Which colour did it get?', x.asked, x.update.at, more)
        expect([his.re, his.readsNothing, await open(x.id)]).toEqual([undefined, true, [undefined, 'working']])
        expect(await acts(x.id, x.asked)).toEqual([[ANSWER, undefined], [UPDATE, undefined]])
      }
    })
  })

  it('a message the node\'s word had handled is his own act once he replies to it', async () => {
    const x = await answerThenUpdate()
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id !== x.id ? t : { ...t, messages: t.messages.map((m) => ({ ...m, replies: m.replies?.map((r) => ({ ...r, acted: { at: ago(1), how: 'done' as const } })) })) })) as OrgThread[] } }))
    await hisWords(x.id, 'Which colour did it get?', x.asked, x.update.at, { reply: x.update.id! })
    expect(await acts(x.id, x.asked)).toEqual([[ANSWER, 'done'], [UPDATE, 'reply']])
  })
})
