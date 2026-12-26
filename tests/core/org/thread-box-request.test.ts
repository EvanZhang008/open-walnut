/**
 * His words typed in the box of a question are that question's (src/core/org/thread-requests-write.ts joinsAfter, askedIn),
 * whatever stands before them in time (2026-12-26: his Reply in Request 1, answered, went under Request 2, asked later
 * and not answered yet, after a reload). They get a number of their own, so the state of both questions stays right, and
 * are read under the question of the box. Only a line typed in no box goes by time. Both backends, a temp home, invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-box-request'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { forgetBoxInput } from '../../../src/core/org/box-input-switch.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { withRequestWords } from '../../../src/core/org/request-words-write.js'
import { requestHomes } from '../../../src/core/org/thread-requests-said.js'
import { withinThread } from '../../../src/core/org/request-apart.js'
import { requestHeads } from '../../../web/src/components/org/request-runs'
import { askedUnder } from '../../../src/core/org/same-question.js'
import { heardOn } from '../../../web/src/components/org/thread-drawn-now'

let NODE = 'garden', n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function cards(on: boolean): Promise<void> {
  await updateConfig({ experimental: { threads_reply_is_card: on } })
  setExperimentConfigReader(async () => ({ experimental: { threads_box_input: on } }))
  forgetBoxInput()
  setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setThreadsRequests(on)
}
afterAll(async () => {
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setThreadsRequests(false)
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
    expect(mine).toMatchObject({ text: words, under: words })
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

  // 2026-12-26: his answer to a decision in his own words, and what he typed on under it, were each a "Message" of no Request after a reload.
  describe('what he sends from the Reply of a decision', () => {
    const ask = (id: string, askId: string) => store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, state: 'needs', ask: 'Net the pears this week?', askId, needsAt: ago(20), reply: 'The net is in the shed.', replyAt: ago(20), options: [{ id: 'o1', label: 'Net them' }, { id: 'o2', label: 'Leave them' }] } as unknown as typeof t : t)) } }))
    it.each([['the last thing asked', false], ['asked before Request 2, which waits', true]] as const)('is in the Request the decision stands in, %s: the answer, and the lines after it', async (_what, later) => {
      const first = await store.fileThreadMessage(NODE, { text: ONE, via: 'chat', at: ago(60) }), id = first.thread.id, one = first.message.id
      await store.setThreadAnswers(NODE, new Map([[one, { text: 'The pears are pruned.', at: ago(50) }]]))
      await ask(id, 'ask-pears-1')
      if (later) await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, messages: [...t.messages, { id: 'tm-00000000b1', at: ago(10), text: TWO, via: 'chat' }] } as unknown as typeof t : t)) } }))
      const asked = later ? 2 : 1
      expect((await read(id)).state).toBe('needs')
      expect(askedUnder((await read(id)).messages as never, 'ask-pears-1')).toBe(one)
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
  })
})
