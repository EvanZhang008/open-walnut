/**
 * Words typed in the box of a question are that question's (src/core/org/thread-requests-write.ts joinsAfter, askedIn),
 * whatever stands before them in time: a Reply in an answered Request 1 must not go under Request 2, asked later and
 * not answered yet, after a reload. They get a number of their own, so the state of both questions stays right, and
 * are read under the question of the box. Only a line typed in no box goes by time. Both backends, a temp home, invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-box-request'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { forgetBoxInput } from '../../../src/core/org/box-input-switch.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { withRequestWords } from '../../../src/core/org/request-words-write.js'
import { requestHomes } from '../../../src/core/org/thread-requests-said.js'
import { withinThread } from '../../../src/core/org/request-apart.js'
import { requestHeads } from '../../../web/src/components/org/request-runs'
import { answeredAsk, askingUnder } from '../../../src/core/org/same-question.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { boxReplyRef } from '../../../web/src/components/org/box-reply-ref'
import { heardOn } from '../../../web/src/components/org/thread-drawn-now'

let NODE = 'garden', n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function cards(on: boolean): Promise<void> {
  await updateConfig({ experimental: { threads_reply_is_card: on } })
  setExperimentConfigReader(async () => ({ experimental: { threads_box_input: on } }))
  forgetBoxInput()
}
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `garden-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await cards(true)
  })
  const [ONE, TWO] = ['How are the pears?', 'And when do the plums come?']
  const read = async (id: string) => (await store.readThreads(NODE)).threads.find((x) => x.id === id)!
  /** Request 1, answered, and Request 2 (`plums`: its answer, none yet). */
  async function garden(plums?: string) {
    const one = await store.fileThreadMessage(NODE, { text: ONE, via: 'chat', at: ago(60) }), id = one.thread.id
    await store.setThreadAnswers(NODE, new Map([[one.message.id, { text: 'The pears are pruned.', at: ago(50) }]]))
    const two = await store.fileThreadMessage(NODE, { text: TWO, via: 'follow-up', at: ago(40), threadId: id })
    if (plums) await store.setThreadAnswers(NODE, new Map([[two.message.id, { text: plums, at: ago(30) }]]))
    expect(new Set([one, two].map((x) => x.message.id)).size).toBe(2)
    return { id, one: one.message.id, two: two.message.id }
  }
  let sent = 0
  /** His words sent from the page, from the box `re` when given; what the session is told of them. */
  async function write(id: string, message: string, re?: string, replies?: string[]): Promise<string> {
    const cap = (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message, inChat: true, threadId: id, key: `qm-${NODE}-${++sent}`, ...(re ? { box: { re, ...(replies ? { replies } : {}) } } : {}) }))!
    await cap.commit({ told: false })
    return threadHintText(cap.hint)
  }
  it.each([['answered', 'By July.'], ['not answered yet', undefined]] as const)('the page draws his words, before they are filed, in the request the server files them in: Request 2 %s, typed in either box, two in a row', async (_what, plums) => {
    const { id, one, two } = await garden(plums)
    for (const [re, words] of [[two, 'Check the ladder'], [two, 'And the rope'], [one, 'Which gate?'], [one, 'The low one?']] as const) {
      const before = await read(id), drawn = heardOn(before, undefined, words, new Date().toISOString(), { re, seen: null }).messages
      await write(id, words, re)
      const filed = (await read(id)).messages, last = filed.at(-1)!
      expect(last.text).toBe(words)
      /** The messages his words share a request with, and the question they are read under. */
      const mates = (all: typeof filed) => { const mine = all.at(-1)!; return [all.slice(0, -1).filter((x) => x.req === mine.req).map((x) => x.id), mine.sameAs] }
      expect(mates(drawn), `${words}, in ${re === one ? 'Request 1' : 'Request 2'}`).toEqual(mates(filed))
    }
  })
  /** Each message of his with its number, and the question the page reads it under after a reload. */
  async function drawn(id: string) {
    const t = await read(id), heads = requestHeads(t as never)
    return t.messages.map((m) => ({ text: m.text, req: (m as { req?: number }).req, under: t.messages.find((x) => x.id === heads.get(m.id)?.id)?.text }))
  }
  const states = async (id: string) => Object.fromEntries(requestsOf(await read(id)).map((r) => [r.no, r.status]))

  it.each([['with no replies named', undefined, undefined], ['naming the reply it was typed under', ['A1'], undefined], ['with Request 2 answered in between', undefined, 'In August.']] as const)('typed in the box of Request 1, %s: Request 1\'s, and Request 2 is as it was', async (_how, replies, plums) => {
    const { id, one } = await garden(plums)
    const [first, second] = await drawn(id), before = await states(id)
    const told = await write(id, 'Is the ladder still out there?', one, replies as string[] | undefined)
    const now = await drawn(id), mine = now[2]!
    expect(now.slice(0, 2)).toEqual([first, second])
    expect(first!.req).not.toBe(second!.req)
    expect(mine.req).not.toBe(second!.req)
    expect(mine.under).toBe(ONE)
    expect(second!.under).toBe(TWO)
    // The session hears them as said on the first question, never as more of the second.
    expect(told).toContain(ONE)
    expect(told).not.toContain(TWO)
    // Request 2 waits as before, and his new words wait for a reply of their own.
    const after = await states(id)
    expect(after[second!.req!]).toBe(before[second!.req!])
    expect(after[mine.req!]).toBe('working')
    // Taken out of it by his menu, they are a question of their own; back, they are where they were.
    const t = await read(id), apart = withinThread(t, t.messages[2]!.id, 'apart')
    expect(requestHeads(apart as never).get(t.messages[2]!.id)!.id).toBe(t.messages[2]!.id)
    expect(requestHeads(withinThread(apart, t.messages[2]!.id, 'back') as never).get(t.messages[2]!.id)!.id).toBe(one)
  })

  it.each(['opener', 'description'])('typed in the box of the node\'s own words (%s), a question before them still waiting is not theirs', async (re) => {
    const { id, two } = await garden(), words = 'How did they get in?'
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, reply: 'Two snails in the lettuce.', opener: { text: 'Two snails sit in the lettuce.', at: ago(70) } } : t)) } }))
    await write(id, words, re)
    const [, second, mine] = await drawn(id)
    // On the first post they are in its Request (2026-12-28); the card's own words here are kept under none, so there they are a message of their own.
    const at = requestHeads(await read(id) as never).get((await read(id)).messages[2]!.id)!
    expect([mine!.text, at.id, at.first]).toEqual([words, re === 'opener' ? 'opener' : (await read(id)).messages[2]!.id, re === 'opener' ? true : undefined])
    expect(second).toMatchObject({ under: TWO })
    expect(mine!.req).not.toBe(second!.req)
    expect((await read(id)).messages[1]!.id).toBe(two)
  })

  it('the agent saying they go on from the question of their box is no fault, and changes nothing', async () => {
    const { id, one } = await garden(), first = (await drawn(id))[0]!.req!
    await write(id, 'Is the ladder still out there?', one)
    const t = await read(id)
    const say = (x: typeof t) => withRequestWords(x, { follows: [first] } as never, () => true, () => requestHomes([x]))
    expect(say(t)).toEqual({ t, refused: [] })
    // Two lines in a row there are one request, and the box stands on the first of them.
    await write(id, 'It rains tonight.', one)
    const two = await read(id)
    expect(two.messages.at(-1)).toMatchObject({ text: 'It rains tonight.', req: (two.messages.at(-2) as { req?: number }).req })
    expect(say(two)).toEqual({ t: two, refused: [] })
    // Words typed in no box, more of that question by the agent's own word: still told.
    const typedInNone = { ...t, messages: t.messages.map(({ re: _re, ...m }) => m) } as typeof t
    expect(say(typedInNone).refused).toMatchObject([{ what: 'follows', code: 'own' }])
  })

  it('two lines in a row in the box of Request 1 are one', async () => {
    const { id, one } = await garden()
    await write(id, 'Is the ladder still out there?', one)
    await write(id, 'It rains tonight.', one)
    const now = await drawn(id)
    expect(now[3]).toEqual({ text: 'It rains tonight.', req: now[2]!.req, under: ONE })
    // The page drawn anew names the newest line of the box.
    await write(id, 'And the gloves?', (await read(id)).messages[3]!.id)
    expect((await drawn(id))[4]).toMatchObject({ req: now[2]!.req, under: ONE })
  })

  it('typed in the box of the question right before them they are more of it, and typed in no box they go by time, as before', async () => {
    const { id, two } = await garden()
    await write(id, 'The yellow ones.', two)
    await write(id, 'We have guests in July.')
    const now = await drawn(id)
    expect(now.slice(2).map((m) => [m.req, m.under])).toEqual([[now[1]!.req, TWO], [now[1]!.req, TWO]])
  })

  it('words filed under the wrong question before stand so until their number is taken off: the next write gives them their own', async () => {
    const { id, one } = await garden()
    await write(id, 'Is the ladder still out there?', one)
    const [, second, mine] = await drawn(id)
    const edit = (f: (m: Record<string, unknown>) => Record<string, unknown>) => store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, messages: t.messages.map((m, i) => (i === 2 ? f(m as never) : m)) } as unknown as typeof t : t)) } }))
    await edit(({ round: _r, sameAs: _s, ...m }) => ({ ...m, req: second!.req }))
    expect((await drawn(id))[2]).toMatchObject({ req: second!.req, under: TWO })
    const before = await states(id)
    await edit(({ req: _q, ...m }) => m)
    const now = await drawn(id)
    expect(now[2]).toMatchObject({ under: ONE })
    expect([second!.req, mine!.req]).not.toContain(now[2]!.req)
    expect((await states(id))[second!.req!]).toBe(before[second!.req!])
  })

  // A free-text answer to a decision, and the lines typed under it, belong to the decision's Request after a reload, never each a "Message" of no Request.
  describe('what he sends from the Reply of a decision', () => {
    afterEach(() => setAnswerBeforeAsk(false))
    const ask = (id: string, askId: string) => store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, state: 'needs', ask: 'Net the pears this week?', askId, needsAt: ago(20), reply: 'The net is in the shed.', replyAt: ago(20), options: [{ id: 'o1', label: 'Net them' }, { id: 'o2', label: 'Leave them' }] } as unknown as typeof t : t)) } }))
    it.each([['the last thing asked', false], ['asked before Request 2, which waits', true]] as const)('is in the Request the decision stands in, %s: the answer, and the lines after it', async (_what, later) => {
      // A free-text answer ends the decision: kept open, the next line in its box would answer it.
      setAnswerBeforeAsk(true)
      const first = await store.fileThreadMessage(NODE, { text: ONE, via: 'chat', at: ago(60) }), id = first.thread.id, one = first.message.id
      await store.setThreadAnswers(NODE, new Map([[one, { text: 'The pears are pruned.', at: ago(50) }]]))
      await ask(id, 'ask-pears-1')
      if (later) await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, messages: [...t.messages, { id: 'tm-00000000b1', at: ago(10), text: TWO, via: 'chat' }] } as unknown as typeof t : t)) } }))
      const asked = later ? 2 : 1
      expect((await read(id)).state).toBe('needs')
      expect(askingUnder(await read(id) as never)).toBe(one)
      await write(id, 'Start at the low branches, and mind the nest')
      expect((await read(id)).state, 'his words answered it').not.toBe('needs')
      await write(id, 'Use the green net', one)
      const now = await drawn(id), [answer, more] = now.slice(asked)
      expect([answer, more]).toMatchObject([{ text: 'Start at the low branches, and mind the nest', under: ONE }, { text: 'Use the green net', under: ONE }])
      expect(more!.req, 'lines in a row from one place are one').toBe(answer!.req)
      if (later) { expect(now[1]).toMatchObject({ under: TWO }); expect(answer!.req).not.toBe(now[1]!.req) }
      // Taken out by his menu it is one of its own, and put back it is there again.
      const t = await read(id), mine = t.messages[asked]!.id, apart = withinThread(t, mine, 'apart')
      expect(requestHeads(apart as never).get(mine)!.id).toBe(mine)
      expect(requestHeads(withinThread(apart, mine, 'back') as never).get(mine)!.id).toBe(one)
    })

    type Reply = { id: string; name: string; at: string; filedAt: string; kind: string; from: string; text: string; ask?: string; askId?: string; acted?: { how: string } }
    const reply = (k: number, more: Partial<Reply>): Reply => ({ id: `rp-0c000000000${k}`, name: `A${k}`, at: ago(45 - k), filedAt: ago(45 - k), kind: 'answer', from: 'answer', text: `Note ${k} on the pears.`, ...more })
    const edit = (id: string, f: (t: Record<string, unknown> & { messages: Array<Record<string, unknown>> }) => object) => store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? f(t as never) as typeof t : t)) } }))
    const acts = async (id: string, i = 0) => Object.fromEntries((((await read(id)).messages[i] as unknown as { replies?: Reply[] }).replies ?? []).map((r) => [r.name, r.acted?.how]))
    const last = async (id: string) => (await read(id)).messages.at(-1) as unknown as { id: string; req?: number; sameAs?: string; reactsTo?: { req: number }; took?: object; onQuestion?: object }
    /** Request 1 with two answers he has not read, titled, and the decision asked in it. */
    async function pears(): Promise<{ id: string; one: string }> {
      const first = await store.fileThreadMessage(NODE, { text: ONE, via: 'chat', at: ago(60) }), id = first.thread.id, one = first.message.id
      await store.setThreadAnswers(NODE, new Map([[one, { text: 'Note 2 on the pears.', at: ago(43) }]]))
      await edit(id, (t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, asks: 'The pears', replies: [reply(1, {}), reply(2, {})] })) }))
      await ask(id, 'ask-pears-1')
      return { id, one }
    }
    /** What the page's Reply on that decision names, once he answered it. */
    const fromReply = async (id: string, one: string) => boxReplyRef(await read(id) as never, { key: 'd', ackId: 'description', ack: null, kind: 'answer', at: '', text: '', messages: [], under: one } as never)!

    it('his answer reads the Request it is in, and a line he sends from its Reply after it joins the answer', async () => {
      setAnswerBeforeAsk(true)
      const { id, one } = await pears()
      await write(id, 'Start at the low branches, and mind the nest')
      const answer = await last(id), box = await fromReply(id, one)
      await write(id, 'Use the green net', box.re, box.replies)
      expect(await acts(id)).toEqual({ A1: 'reply', A2: 'reply', A3: 'reply' })
      await write(id, 'And the long ladder', box.re, box.replies)
      expect((await drawn(id)).slice(1).map((m) => [m.req, m.under])).toEqual(Array(3).fill([answer.req, ONE]))
    })

    it.each([['no message of his holds that question', false], ['it was put under his second question', true]] as const)('his answer to a later question of the task is never placed by the decision he answered before: %s', async (_what, held) => {
      const { id } = await pears()
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 15 * 60_000 })
      await write(id, 'Start at the low branches, and mind the nest')
      vi.useRealTimers()
      await store.setThreadAnswers(NODE, new Map([[(await last(id)).id, { text: 'Netted.', at: ago(14) }]]))
      const two = await store.fileThreadMessage(NODE, { text: TWO, via: 'follow-up', at: ago(12), threadId: id })
      await store.setThreadAnswers(NODE, new Map([[two.message.id, { text: 'In August.', at: ago(11) }]]))
      const plums = { id: 'ask-plums-1', ask: 'Buy baskets for the plums?', at: ago(10) }
      await edit(id, (t) => ({ ...t, state: 'answered', reportAsk: plums, messages: t.messages.map((m) => (held && m.id === two.message.id ? { ...m, replies: [...(m.replies as Reply[]), reply(9, { kind: 'ask', from: 'ask', at: plums.at, filedAt: plums.at, text: plums.ask, ask: plums.ask, askId: plums.id })] } : m)) }))
      expect((await read(id)).askId, 'the older decision left its id there').toBe('ask-pears-1')
      const words = 'Get six of them, the wide ones with a lid'
      await write(id, words)
      expect(answeredAsk(await last(id))).toBe('ask-plums-1')
      expect((await drawn(id)).at(-1)).toMatchObject({ text: words, under: held ? TWO : words })
    })

    it('a line in no box right after his answer is a question of its own, and no title for it goes over the title of that Request', async () => {
      const { id, one } = await pears()
      await write(id, 'Start at the low branches, and mind the nest')
      const box = await fromReply(id, one)
      const title = (t: Awaited<ReturnType<typeof read>>, said: object) => withRequestWords(t, said as never, () => true, () => requestHomes([t]))
      const titles = (t: object) => [...new Set([...requestHeads(t as never).values()].flatMap((h) => h.title ?? []))]
      const NEW = { request: 'new', requestTitle: 'When the plums come' }
      // His newest words are part of the first Request: "new" names none there, its own number does.
      const answered = await read(id), kept = title(answered, NEW)
      expect(kept.t).toBe(answered)
      expect(kept.refused).toMatchObject([{ what: 'request', why: expect.stringContaining('request="#1"') }])
      expect(titles(title(answered, { request: 1, requestTitle: 'The pears, netted' }).t)).toEqual(['The pears, netted'])
      for (const more of [false, true]) {
        if (more) await write(id, 'Use the green net', box.re, box.replies)
        await write(id, TWO)
        const now = await drawn(id), t = await read(id)
        expect(now.at(-1)).toMatchObject({ text: TWO, under: TWO })
        expect(now.at(-1)!.req).not.toBe(now.at(-2)!.req)
        expect(titles(title(t, NEW).t)).toEqual(['The pears', 'When the plums come'])
      }
    })

    it.each([['off', false], ['on, where any reply ends the question', true]] as const)('his "ok, thanks" on it is words as any: it stands and reads there as other words do, whatever it says: threads_answer_before_ask %s', async (_on, first) => {
      setAnswerBeforeAsk(first)
      try {
        const run = async (text: string) => {
          const { id } = await pears()
          // A newer question of his, answered.
          await edit(id, (t) => ({ ...t, messages: [...t.messages, { id: 'tm-00000000b1', at: ago(10), text: TWO, via: 'chat', answer: { text: 'In August.', at: ago(9) } }] }))
          await write(id, text)
          const mine = await last(id)
          return { reactsTo: mine.reactsTo, onQuestion: mine.onQuestion, answered: answeredAsk(mine as never), under: (await drawn(id)).at(-1)?.under, acts: await acts(id), newer: await acts(id, 1) }
        }
        const thanks = await run('ok, thanks')
        expect((thanks.onQuestion as { thanks?: true } | undefined)?.thanks).toBeUndefined()
        expect(thanks).toEqual(await run('Mind the nest'))
      } finally { setAnswerBeforeAsk(false) }
    })

    it('one question asked again under its id, in his second Request: what he said to each asking stays in the Request he said it in', async () => {
      const now = Date.now()
      /** `run` at `min` minutes ago: an asking keeps the time it was put to him. */
      const at = async <T>(min: number, run: (iso: string) => Promise<T>): Promise<T> => { vi.useFakeTimers({ toFake: ['Date'], now: now - min * 60_000 }); try { return await run(new Date().toISOString()) } finally { vi.useRealTimers() } }
      let id = ''
      const file = (text: string, min: number, answers?: { ask_id: string }) => at(min, (iso) => store.fileThreadMessage(NODE, { text, via: 'follow-up', ...(id ? { threadId: id } : {}), at: iso, key: `k-${NODE}-${text}`, delivery: { state: 'pending', at: iso, via: 'test' }, ...(answers ? { answers } : {}) } as never))
      const gate = (ask: string, labels: string[], min: number) => at(min, (iso) => store.placeTaskAsk(NODE, { id: 'ask-gate-1', ask, options: labels.map((label, i) => ({ id: `o${i + 1}`, label })), since: iso, reported: iso } as never))
      const answer = (m: string, text: string, min: number) => at(min, (iso) => store.setThreadAnswers(NODE, new Map([[m, { text, at: iso }]])))
      const under = async () => Object.fromEntries((await drawn(id)).map((m) => [m.text, m.under]))
      const one = await file(ONE, 60)
      id = one.thread.id
      await answer(one.message.id, 'The pears are pruned.', 50)
      expect(await gate('Oak or ash for the gate?', ['Oak', 'Ash'], 45)).toBe(true)
      await file('Oak', 40, { ask_id: 'ask-gate-1' })
      expect(await under()).toMatchObject({ Oak: ONE })
      await answer((await file(TWO, 35)).message.id, 'In August.', 30)
      expect(await gate('Oak is sold out. Oak later, or elm now?', ['Oak', 'Elm'], 25)).toBe(true)
      expect(await under(), 'asked again').toMatchObject({ Oak: ONE, [TWO]: TWO })
      await file('Elm', 20, { ask_id: 'ask-gate-1' })
      expect(await under(), 'answered again').toMatchObject({ Oak: ONE, [TWO]: TWO, Elm: TWO })
      const reqOf = (text: string) => read(id).then((t) => { const m = t.messages.find((x) => x.text === text) as unknown as { req?: number; reactsTo?: { req: number } }; return m.req ?? m.reactsTo?.req })
      expect(await reqOf('Oak')).toBe(await reqOf(ONE))
      expect(await reqOf('Elm'), 'the server counts it there too').toBe(await reqOf(TWO))
    })

    it('a line in no box after his answer to a question of the task no message of his holds is no part of that answer', async () => {
      const { id } = await garden('In August.')
      await edit(id, (t) => ({ ...t, state: 'answered', reportAsk: { id: 'ask-plums-1', ask: 'Buy baskets for the plums?', at: ago(10) } }))
      const [answer, next] = ['Get six of them, the wide ones', 'And who mows the lawn in May?']
      await write(id, answer)
      expect(answeredAsk(await last(id))).toBe('ask-plums-1')
      await write(id, next)
      const now = (await drawn(id)).slice(2)
      expect(now).toMatchObject([{ text: answer, under: answer }, { text: next, under: next }])
      expect(now[1]!.req).not.toBe(now[0]!.req)
    })

    it('his "ok, thanks" from the Reply of a decision he answered is in that Request, and reads there as other words do', async () => {
      const run = async (text: string) => {
        const { id, one } = await pears()
        await write(id, 'Start at the low branches, and mind the nest')
        const box = await fromReply(id, one)
        await write(id, text, box.re, box.replies)
        const mine = await last(id)
        return { reacts: !!mine.reactsTo, under: (await drawn(id)).at(-1)?.under, acts: await acts(id) }
      }
      const thanks = await run('ok, thanks')
      expect(thanks.under).toBe(ONE)
      expect(thanks).toEqual(await run('Mind the nest too'))
    })
  })
})
