/**
 * Class guard: every message of one agent turn keeps its words on the card, each exactly once, whatever line the
 * thread ends on and however its first message reached it (src/core/org/reply-card.ts applyReplyCards through the
 * real store; turn-words.ts, the one join of a turn's words).
 *
 * 2026-12-24: a turn's first message held interim words that a merge line gave the thread, its second the answer above
 * the thread's decision or close line. The line was written with the answer alone and his question was answered with
 * both, so the answer stood in two replies, and the session was told its interim words were filed nowhere. With no
 * merge the same came of a decision stored while its reply was held (thread-requests-replies.ts askToItsQuestion).
 * The review of that fix found the two joins (the card's, his question's) still apart in the shapes under "one join".
 * Also a decision he answered while its turn still ran: its words are on its message (turn-words.ts pastAnswered). Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-words-once'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js' // loaded first: it hands the experiments its own reader when it loads
import { CARD_STATES, readCardTags, SAID_STATE } from '../../../src/lib/card-tag.js'
import type { Task } from '../../../src/core/types.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setCardStream } from '../../../src/core/org/card-stream-switch.js'
import { applyReplyCards } from '../../../src/core/org/reply-card.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'
import { applyCloseCard, closeKey, needsKey, needsPatch } from '../../../src/core/org/reply-card-decision.js'
import { clearHeld, holdCards, noteAskedEarly } from '../../../src/core/org/reply-card-held.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { withoutMergeSaid } from '../../../src/core/org/merge-message.js'

const INTERIM = 'Looking into it now.'
// It says what his pick starts, as a decision must (ask-choice.ts).
const ANSWER = 'Sow the leeks after the last frost, about two weeks in. Once you pick the bed, I sow them there.'
const QUESTION = 'When should the leeks be sown? Please join it with the bed question.'
const tag = (attrs: string) => `<walnut-card ${attrs}/>`
const endLine = (id: string, state: string) => tag(state === 'needs'
  ? `thread="${id}" state="needs" ask="Open bed or cold frame for the leeks?" options="Cold frame (recommended); Open bed" user_kind="user_own" user_kind_why="He picks the bed himself"`
  : `thread="${id}" state="${state}"`)

/** How the first message's words reach the thread `h` (`x`: his question's own thread, joined into it). */
// `last`: a line the second message adds: the merge made by the line itself, on his words, at the turn's end.
// `early`: the second message was held and its decision stored before the turn ended (reply-held-decision.ts).
const FIRST: Record<string, { joins?: true; last?: (h: string, x: string) => string; early?: true; msg: (h: string, x: string) => string }> = {
  'a merge line in the open words': { joins: true, msg: (h, x) => `${tag(`open="${h}"`)}\n${INTERIM}\n${tag(`thread="${x}" merge="${h}"`)}` },
  'a merge line under plain words': { joins: true, msg: (h, x) => `${INTERIM}\n\n${tag(`thread="${x}" merge="${h}"`)}` },
  'the thread opened, no line': { msg: (h) => `${tag(`open="${h}"`)}\n${INTERIM}` },
  'the thread\'s own working line': { msg: (h) => `${tag(`open="${h}"`)}\n${INTERIM}\n${tag(`thread="${h}" state="working"`)}` },
  'his thread\'s own answered line, joined by a later line': { joins: true, msg: (_h, x) => `${INTERIM}\n\n${tag(`thread="${x}" state="answered"`)}`, last: (h, x) => `\n${tag(`thread="${x}" merge="${h}" words="join it with the bed question"`)}` },
  'the thread opened, no line, the second message held': { early: true, msg: (h) => `${tag(`open="${h}"`)}\n${INTERIM}` },
}

/** A held reply's decision stored before its turn ends (reply-held-decision.ts askHeldDecisions), its words that reply's alone. */
async function askEarly(node: string, h: string, reply: string) {
  const c = readCardTags(reply, cardReadNow(true)).cards.find((x) => x.state === 'needs')!
  holdCards(`sid-${node}`, [])
  noteAskedEarly(`sid-${node}`, h, needsKey(c), new Date().toISOString())
  await store.patchThread(node, h, needsPatch((await store.readThreads(node)).threads.find((y) => y.id === h)!, c), `task:${node}`, { sid: `sid-${node}` })
}

let n = 0
const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

async function turn(first: (typeof FIRST)[string], state: string) {
  setExperimentConfigReader(async () => ({ experimental: { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_card_stream: true } }))
  const node = `garden-${++n}`
  const by = `task:${node}` as const
  const task = { id: node, title: 'Kitchen garden', status: 'todo', phase: 'IN_PROGRESS', threads_on: true } as unknown as Task
  let h: string
  let x = ''
  if (first.joins) {
    const old = await store.fileThreadMessage(node, { text: 'How deep should the bed be dug?', via: 'chat', at: iso(60) })
    await store.setThreadAnswers(node, new Map([[old.message.id, { text: 'Dig it a spade deep.', at: iso(59) }]]))
    h = old.thread.id
    x = (await store.fileThreadMessage(node, { text: QUESTION, via: 'chat', at: iso(5) })).thread.id
    expect(x).not.toBe(h)
    if (!first.last) await store.mergeThread(node, x, h, by)
  } else h = (await store.fileThreadMessage(node, { text: QUESTION, via: 'chat', at: iso(5) })).thread.id
  const second = `${tag(`open="${h}"`)}\n${ANSWER}\n${endLine(h, state)}${first.last?.(h, x) ?? ''}`
  if (first.early && state === 'needs') await askEarly(node, h, second)
  const out = await applyReplyCards({ task, sessionId: `sid-${node}`, reply: second, replies: [first.msg(h, x), second], endedAt: iso(0), turn: { after: iso(30), upTo: iso(0) } })
  const file = await store.readThreads(node)
  const t = file.threads.find((y) => y.id === h)!
  const req = requestsOf(withoutMergeSaid(t, x)).find((r) => r.no === (t.messages.find((m) => m.text === QUESTION) as { req?: number }).req)!
  return { t, req, out, all: file.threads.flatMap((y) => requestsOf(y).flatMap((r) => r.replies)) }
}

beforeEach(async () => {
  _resetThreadsBackendForTesting(false)
  setAnswerBeforeAsk(false)
  for (const set of [setCardStream]) set(true)
})
afterAll(async () => {
  setAnswerBeforeAsk(false)
  for (const set of [setCardStream]) set(false)
  _resetThreadsBackendForTesting(undefined)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a turn of two messages', () => {
  const states = [...CARD_STATES, SAID_STATE]
  it.each(Object.keys(FIRST).flatMap((how) => states.map((state) => [how, state] as const)))('interim words by %s, then the answer above a %s line: each message\'s words once', async (how, state) => {
    const { t, req, out, all } = await turn(FIRST[how]!, state)
    const shape = JSON.stringify(all.map((r) => [r.name, r.kind, r.from, r.text]))
    for (const words of [INTERIM, ANSWER]) {
      expect(req.replies.map((r) => r.text.split(words).length - 1).reduce((a, b) => a + b, 0), `"${words}" once on his request, got ${shape}`).toBe(1)
      expect(all.filter((r) => r.text.includes(words)), `"${words}" once on the node, got ${shape}`).toHaveLength(1)
    }
    // Nothing the turn's words are on is told as filed nowhere.
    expect(JSON.stringify(out.refused)).not.toMatch(/only one of them can stand|was not written/)
    if (state !== 'needs') return
    expect(t).toMatchObject({ state: 'needs', ask: 'Open bed or cold frame for the leeks?' })
    expect(t.options?.map((o) => o.label)).toEqual(['Cold frame', 'Open bed'])
    expect(req.replies.filter((r) => r.kind === 'ask').map((r) => [r.ask, r.options])).toEqual([['Open bed or cold frame for the leeks?', ['Cold frame', 'Open bed']]])
  })
})

const JOIN = ' words="join it with the bed question"'
const merge = (h: string, x: string, words = '') => tag(`thread="${x}" merge="${h}"${words}`)
const own = (id: string, state: string) => tag(`thread="${id}" state="${state}"`)
const REASKED = 'ask="Open bed or cold frame for the leeks?" options="Cold frame under glass (recommended); Open bed" user_kind="user_own" user_kind_why="He picks the bed himself"'
const STOOD = 'The cold frame is warm and dry, and the open bed has more room. Once you pick one, I sow the leeks there.'
const MORE = 'The soil is still cold today.'
const NOTE = `Note the frost. ${ANSWER}`
const rows = (bed: string, count: number) => Array.from({ length: count }, (_, i) => `${bed} row ${i} is measured and dry.`).join(' ')

interface Shape {
  /** The turn's messages, oldest first. */
  msgs: (h: string, x: string, state: string, y: string) => string[]
  /** Another question of his, on a thread of its own (`y`). */
  also?: string
  /** Each of these stands in exactly one reply on the node, once. */
  once: string[]
  /** Run on the threads before the turn ends (`x` is a thread of its own then). */
  before?: (node: string, h: string, x: string, last: string) => Promise<unknown>
  states?: string[]
}
const joinNow = (node: string, h: string, x: string) => store.mergeThread(node, x, h, `task:${node}`)
const waits = (sid: string) => (node: string, h: string) => store.patchThread(node, h, { state: 'needs', ask: 'Open bed or cold frame for the leeks?', reply: STOOD, options: [{ label: 'Cold frame', recommended: true }, { label: 'Open bed' }], user_kind: 'user_own', user_kind_why: 'He picks the bed himself' } as never, `task:${node}`, { sid: `${sid}-${node}` })

const SHAPES: Record<string, Shape> = {
  'a short word is not said by the letters of another': { before: joinNow, once: ['No\n', 'Note the frost.', ANSWER], msgs: (h, x, st) => [`No\n\n${merge(h, x)}`, `${NOTE}\n${endLine(h, st)}`] },
  'his thread\'s line, then its worded merge line, then the target\'s line': { once: [INTERIM, MORE, ANSWER], msgs: (h, x, st) => [`${INTERIM}\n\n${own(x, 'answered')}`, `${MORE}\n\n${merge(h, x, JOIN)}`, `${ANSWER}\n${endLine(h, st)}`] },
  'two worded merge lines of a thread joined before the end': { before: joinNow, once: [INTERIM, MORE, ANSWER], msgs: (h, x, st) => [`${INTERIM}\n\n${merge(h, x)}`, `${MORE}\n\n${merge(h, x)}`, `${ANSWER}\n${endLine(h, st)}`] },
  'interim words on the target\'s own line, the merge in the last message': { once: [INTERIM, ANSWER], msgs: (h, x, st) => [`${INTERIM}\n\n${own(h, 'working')}`, `${ANSWER}\n${endLine(h, st)}\n${merge(h, x, JOIN)}`] },
  'interim words on the target\'s own line, joined before the end': { before: joinNow, once: [INTERIM, ANSWER], msgs: (h, x, st) => [`${INTERIM}\n\n${own(h, 'working')}`, `${ANSWER}\n${endLine(h, st)}\n${merge(h, x)}`] },
  'words with no line, then the merge line alone': { states: ['answered'], once: [ANSWER], msgs: (h, x) => [ANSWER, merge(h, x, JOIN)] },
  'a decision held on his older request, then his question joined': { states: ['needs'], once: [INTERIM, ANSWER], msgs: (h, x, st) => [`${INTERIM}\n\n${merge(h, x)}`, `${ANSWER}\n${endLine(h, st)}`], before: async (node, h, x, last) => { await askEarly(node, h, last); await store.mergeThread(node, x, h, `task:${node}`, { sameDecision: true }) } },
}

/** H answered an hour ago, his question on X; the shape's turn. */
async function run(shape: Shape, state: string) {
  setExperimentConfigReader(async () => ({ experimental: { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_card_stream: true } }))
  const node = `garden-${++n}`
  const old = await store.fileThreadMessage(node, { text: 'How deep should the bed be dug?', via: 'chat', at: iso(60) })
  await store.setThreadAnswers(node, new Map([[old.message.id, { text: 'Dig it a spade deep.', at: iso(59) }]]))
  const h = old.thread.id
  const x = (await store.fileThreadMessage(node, { text: QUESTION, via: 'chat', at: iso(5) })).thread.id
  const y = shape.also ? (await store.fileThreadMessage(node, { text: shape.also, via: 'chat', at: iso(4) })).thread.id : ''
  const msgs = shape.msgs(h, x, state, y)
  await shape.before?.(node, h, x, msgs.at(-1)!)
  // What `before` wrote itself is an earlier turn's (a held decision is told by its own note).
  await new Promise((r) => setTimeout(r, 5))
  const prevEndedAt = new Date().toISOString()
  const task = { id: node, title: 'Kitchen garden', status: 'todo', phase: 'IN_PROGRESS', threads_on: true } as unknown as Task
  const end = (replies: string[], after = iso(30)) => applyReplyCards({ task, sessionId: `sid-${node}`, reply: replies.at(-1)!, replies, endedAt: iso(0), prevEndedAt, turn: { after, upTo: iso(0) } })
  const out = await end(msgs)
  const read = async () => {
    const file = await store.readThreads(node)
    const t = file.threads.find((y) => y.id === h)!
    // Undefined while his question stays on its own thread.
    const req = requestsOf(withoutMergeSaid(t, x)).find((r) => r.no === (t.messages.find((m) => m.text === QUESTION) as { req?: number } | undefined)?.req)!
    return { t, req, all: file.threads.flatMap((y) => requestsOf(y).flatMap((r) => r.replies)) }
  }
  return { ...(await read()), out, end, read, node, h }
}
const times = (all: Array<{ text: string }>, words: string) => all.reduce((sum, r) => sum + `${r.text}\n`.split(words).length - 1, 0)

describe('one join: the card and his question hold the same words', () => {
  it.each(Object.keys(SHAPES).flatMap((how) => (SHAPES[how]!.states ?? ['answered', 'needs', 'done']).map((state) => [how, state] as const)))('%s, ending on a %s line', async (how, state) => {
    const { t, req, all, out } = await run(SHAPES[how]!, state)
    const shape = JSON.stringify(all.map((r) => [r.name, r.kind, r.from, r.text]))
    for (const words of SHAPES[how]!.once) expect(times(all, words), `"${words}" once on the node, got ${shape}`).toBe(1)
    expect(req.replies, `one reply on his question, got ${shape}`).toHaveLength(1)
    // In the order the turn wrote them.
    const at = SHAPES[how]!.once.map((w) => `${req.replies[0]!.text}\n`.indexOf(w))
    expect(at, shape).toEqual([...at].sort((a, b) => a - b))
    expect(JSON.stringify(out.refused)).not.toMatch(/only one of them can stand|was not written/)
    if (state !== 'needs') return
    expect(t.state).toBe('needs')
    expect(req.replies[0]).toMatchObject({ kind: 'ask', ask: 'Open bed or cold frame for the leeks?', options: ['Cold frame', 'Open bed'] })
  })

  it.each(['answered', 'needs', 'done'])('two questions of his answered in one turn, the second joined in: each has its own words, once (%s)', async (state) => {
    const wide = 'And how wide?'
    const { t, req, all } = await run({ once: [], before: async (node, h) => { await store.fileThreadMessage(node, { text: wide, via: 'chat', at: iso(6), threadId: h }) }, msgs: (h, x) => [`${MORE}\n\n${own(h, 'answered')}`, `${ANSWER}\n${endLine(h, state)}\n${merge(h, x, JOIN)}`] }, state)
    const shape = JSON.stringify(all.map((r) => [r.name, r.kind, r.from, r.text]))
    const first = requestsOf(t).find((r) => r.no === (t.messages.find((m) => m.text === wide) as { req?: number }).req)!
    expect(first.replies.map((r) => r.text), shape).toEqual([MORE])
    expect(req.replies.map((r) => [r.kind === 'ask', r.text]), shape).toEqual([[state === 'needs', ANSWER]])
    // The card he reads holds the whole turn.
    expect(t.reply).toBe(`${MORE}\n\n${ANSWER}`)
  })

  it('two questions of his answered in one turn, the last line with a summary: each has its own words, once', async () => {
    const wide = 'And how wide?'
    const { t, req, all } = await run({ once: [], before: async (node, h) => { await store.fileThreadMessage(node, { text: wide, via: 'chat', at: iso(6), threadId: h }) }, msgs: (h, x) => [`${MORE}\n\n${own(h, 'answered')}`, `${ANSWER}\n${tag(`thread="${h}" state="answered" summary="Both sides of the bed are measured."`)}\n${merge(h, x, JOIN)}`] }, 'answered')
    const shape = JSON.stringify(all.map((r) => [r.name, r.kind, r.from, r.text]))
    const first = requestsOf(t).find((r) => r.no === (t.messages.find((m) => m.text === wide) as { req?: number }).req)!
    expect([first.replies.map((r) => r.text), req.replies.map((r) => r.text)], shape).toEqual([[MORE], [ANSWER]])
  })

  it('words with no line, then a merge line that merges nothing: his question has them on its own thread, once', async () => {
    const { all, node, out } = await run({ once: [], msgs: (h, x) => [ANSWER, merge(h, x)] }, 'answered')
    expect(times(all, ANSWER)).toBe(1)
    const asked = (await store.readThreads(node)).threads.flatMap((y) => y.messages.map((m) => ({ on: y, m }))).find((y) => y.m.text === QUESTION)!
    expect(asked.on.mergedInto).toBeUndefined()
    expect(asked.m.answer).toMatchObject({ text: ANSWER, part: true })
    expect(JSON.stringify(out.refused)).toContain(`its words were filed as ${asked.on.id}'s answer`)
  })

  it.each([['the same session', 'sid'], ['another session', 'other']])('a wordless decision asked again with other choices beside a merge line\'s words: asked with its new choices, the words once (asked before by %s)', async (_who, sid) => {
    const words = 'Joined this with the bed question.'
    const { t, all, out } = await run({ once: [], before: async (node, h, x) => { await joinNow(node, h, x); await waits(sid)(node, h) }, msgs: (h, x) => [`${words}\n\n${merge(h, x)}`, tag(`thread="${h}" state="needs" ${REASKED}`)] }, 'needs')
    const shape = JSON.stringify(all.map((r) => [r.name, r.kind, r.from, r.text, r.options, !!r.acted]))
    expect(JSON.stringify(out.refused)).not.toContain('Not handed to the user')
    expect(t.state).toBe('needs')
    expect(t.options?.map((o) => o.label)).toEqual(['Cold frame under glass', 'Open bed'])
    expect(t.reply, 'the decision keeps its description').toBe(STOOD)
    expect(all.filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.options), shape).toEqual([['Cold frame under glass', 'Open bed']])
    expect(times(all, words), shape).toBe(1)
  })

  it.each(['answered', 'needs', 'done'])('words over what a card holds: one reply, the newest whole, and the session is told (%s)', async (state) => {
    const { req, all, out } = await run({ once: [], before: joinNow, msgs: (h, x) => [`${rows('North', 260)}\n\n${merge(h, x)}`, `${rows('South', 400)} ${ANSWER}\n${endLine(h, state)}`] }, state)
    expect(times(all, ANSWER)).toBe(1)
    expect(req.replies).toHaveLength(1)
    expect(out.refused.filter((r) => /characters together/.test(r.reason ?? '')), JSON.stringify(out.refused)).toHaveLength(1)
  })

  const textsOf = (rs: Array<{ name: string; kind: string; from: string; text: string }>) => JSON.stringify(rs.map((r) => [r.name, r.kind, r.from, r.text.slice(0, 200)]))
  const ONIONS = 'And the onions? Please join it with the bed question.'

  it.each([['at the turn\'s end', false], ['by the Stop check, before it', true]])('a close he asked for ends an answer of the same turn: closed, the words of both filed, nothing refused (made %s)', async (_when, stop) => {
    const CLOSED = 'Closed, as you asked.'
    const asks = 'close the leek card'
    const line = (id: string) => tag(`thread="${id}" state="done" words="${asks}"`)
    const { t, all, out } = await run({ once: [], before: async (node, h, x, last) => {
      await joinNow(node, h, x)
      await store.fileThreadMessage(node, { text: asks, via: 'chat', at: iso(4), threadId: h })
      if (!stop) return
      const c = readCardTags(last, cardReadNow(true)).cards[0]!
      await applyCloseCard(node, `sid-${node}`, c)
      holdCards(`sid-${node}`, [], [closeKey(c)])
    }, msgs: (h) => [`${ANSWER}\n\n${own(h, 'answered')}`, `${CLOSED}\n${line(h)}`] }, 'done')
    expect(t.closed?.how, JSON.stringify(out)).toBe('acked')
    expect(out.refused.filter((r) => /clos/.test(r.reason ?? '')), JSON.stringify(out.refused)).toEqual([])
    for (const words of [ANSWER, CLOSED]) expect(times(all, words), textsOf(all)).toBe(1)
  })

  it.each(['answered', 'needs', 'done'])('two questions, words over what a card holds: each has its own message, whole, and no part of the other\'s (%s)', async (state) => {
    const wide = 'And how wide?'
    const { t, req, all } = await run({ once: [], before: async (node, h) => { await store.fileThreadMessage(node, { text: wide, via: 'chat', at: iso(6), threadId: h }) }, msgs: (h, x) => [`${rows('North', 300)}\n\n${own(h, 'answered')}`, `${rows('South', 260)} ${ANSWER}\n${endLine(h, state)}\n${merge(h, x, JOIN)}`] }, state)
    const first = requestsOf(t).find((r) => r.no === (t.messages.find((m) => m.text === wide) as { req?: number }).req)!
    expect(first.replies.map((r) => r.text.includes('South')), textsOf(all)).toEqual([false])
    expect(req.replies.map((r) => r.text.includes('North')), textsOf(all)).toEqual([false])
    for (const words of ['North row 5 ', 'North row 290 ', 'South row 5 ', ANSWER]) expect(times(all, words), `${words}: ${textsOf(all)}`).toBe(1)
  })

  it('three messages, the last a merge line alone: the question it brings shares the answer, and no words stand twice', async () => {
    const { t, all } = await run({ once: [], also: ONIONS, msgs: (h, x, _st, y) => [`${MORE}\n\n${own(h, 'answered')}`, `${ANSWER}\n\n${merge(h, x, JOIN)}`, merge(h, y, JOIN)] }, 'answered')
    for (const words of [MORE, ANSWER]) expect(times(all, words), textsOf(all)).toBe(1)
    for (const text of [QUESTION, ONIONS]) expect(t.messages.find((m) => m.text === text)?.answer?.text, text).toBe(`${MORE}\n\n${ANSWER}`)
  })

  it('interim words on a working line, then a wordless decision with new choices: asked with them, the decision keeps its description', async () => {
    const { t, all, out } = await run({ once: [], before: async (node, h, x) => { await joinNow(node, h, x); await waits('other')(node, h) }, msgs: (h) => [`${INTERIM}\n\n${own(h, 'working')}`, tag(`thread="${h}" state="needs" ${REASKED}`)] }, 'needs')
    expect(JSON.stringify(out.refused)).not.toContain('Not handed to the user')
    expect([t.state, t.reply, t.options?.map((o) => o.label)]).toEqual(['needs', STOOD, ['Cold frame under glass', 'Open bed']])
    expect(times(all, INTERIM), textsOf(all)).toBe(1)
  })

  const READY = 'The bed is ready to dig, it takes ten minutes. Once you pick, I plant the leeks there the same day.'
  it.each([['an answered line', 'answered', false], ['a working line', 'working', false], ['an answered line, the decision asked before', 'answered', true]] as const)('a background result on %s, then a wordless decision: the words are what he reads under it, once', async (_how, state, asked) => {
    const { t, all, out } = await run({ once: [], before: async (node, h) => { if (asked) await waits('other')(node, h) }, msgs: (h) => [`${READY}\n\n${own(h, state)}`, tag(`thread="${h}" state="needs" ${REASKED}`)] }, 'needs')
    expect(JSON.stringify(out.refused)).not.toContain('Not handed to the user')
    expect([t.state, t.reply, t.options?.map((o) => o.label)]).toEqual(['needs', READY, ['Cold frame under glass', 'Open bed']])
    expect(times(all, READY), textsOf(all)).toBe(1)
    // The decision it had been asked stands once, a reply of its own.
    if (asked) expect(times(all, STOOD), textsOf(all)).toBe(1)
  })

  it('a wordless decision, then the words of two merge lines, one done already, in one message: both are filed, once', async () => {
    const second = 'The onions go in beside them.'
    const { t, all, out } = await run({ once: [], before: async (node, h, x) => { await joinNow(node, h, x); await waits('other')(node, h) }, also: ONIONS, msgs: (h, x, _st, y) => [`${tag(`thread="${h}" state="needs" ${REASKED}`)}\n\n${MORE}\n\n${merge(h, x)}\n\n${second}\n\n${merge(h, y, JOIN)}`] }, 'needs')
    for (const words of [MORE, second]) expect(times(all, words), `${textsOf(all)} ${JSON.stringify(out.refused)}`).toBe(1)
    expect([t.state, t.reply]).toEqual(['needs', STOOD])
  })

  // 2026-12-27: his pick while the turn still ran, and the turn's end stored the decision's words once more, before what the turn said after it.
  const DECISION = (h: string) => `${ANSWER}\n${endLine(h, 'needs')}`
  const TURNS: Record<string, (h: string) => string[]> = {
    'words after it, in a later message': (h) => [DECISION(h), `${MORE}\n\n${own(h, 'update')}`],
    'words after it, in the same message': (h) => [`${tag(`open="${h}"`)}\n${DECISION(h)}\n\n${tag(`open="${h}"`)}\n${MORE}\n${own(h, 'update')}`],
    'words before it': (h) => [`${MORE}\n\n${own(h, 'working')}`, DECISION(h)],
    'no other words': (h) => [DECISION(h), 'Nothing else is open.'],
  }
  const DOORS: Record<string, { read?: true; again?: true }> = {
    'his answer still in the queue': {},
    'his answer read by the turn': { read: true },
    'his answer in the queue, the server started again since': { again: true },
  }
  it.each(Object.keys(TURNS).flatMap((how) => Object.keys(DOORS).flatMap((door) => ['Open bed', 'Neither, ask the porter first'].map((his) => [how, door, his] as const))))('he answers a held reply\'s decision while its turn still runs, %s, %s (%s): its words stand once, with his answer, and the others are a message of their own', async (how, door, his) => {
    setAnswerBeforeAsk(true)
    setExperimentConfigReader(async () => ({ experimental: { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_card_stream: true, threads_answer_before_ask: true } }))
    const node = `garden-${++n}`, sid = `sid-${node}`, prevEndedAt = iso(6), h = (await store.fileThreadMessage(node, { text: QUESTION, via: 'chat', at: iso(5) })).thread.id
    await askEarly(node, h, DECISION(h))
    if (DOORS[door]!.again) clearHeld()
    const asked = Date.now()
    await store.fileThreadMessage(node, { text: his, via: 'chat', at: new Date(asked + 20).toISOString(), threadId: h, by: 'human' } as never)
    const msgs = TURNS[how]!(h), task = { id: node, title: 'Kitchen garden', status: 'todo', phase: 'IN_PROGRESS', threads_on: true } as unknown as Task
    const endedAt = new Date(asked + (DOORS[door]!.read ? 40 : 10)).toISOString()
    await applyReplyCards({ task, sessionId: sid, reply: msgs.at(-1)!, replies: msgs, endedAt, prevEndedAt, turn: { after: iso(30), upTo: endedAt } })
    const t = (await store.readThreads(node)).threads.find((y) => y.id === h)!, all = requestsOf(t).flatMap((r) => r.replies), shape = JSON.stringify(all.map((r) => [r.name, r.kind, r.from, r.text, r.acted?.how]))
    expect(all.filter((r) => r.text.includes(ANSWER)).map((r) => [r.kind, r.text, r.acted?.how]), shape).toEqual([['ask', ANSWER, his === 'Open bed' ? 'choice' : 'reply']])
    expect(all.filter((r) => r.text.includes(MORE)).map((r) => [r.text, !!r.acted]), shape).toEqual(how === 'no other words' ? [] : [[MORE, false]])
    expect(t.messages[0]!.answer?.text, 'what stands under his question').toBe(how === 'no other words' ? ANSWER : MORE)
    expect(t.state).not.toBe('needs')
  })

  it('a later turn that says an open decision\'s words again in more leaves that decision\'s text as it was asked', async () => {
    const { h, end, read, node } = await run({ once: [], before: joinNow, msgs: (h) => [`${ANSWER}\n${endLine(h, 'needs')}`] }, 'needs')
    const asked = (await read()).all.find((r) => r.kind === 'ask')!
    expect(asked.text).toBe(ANSWER)
    await store.fileThreadMessage(node, { text: 'Is the frame clean?', via: 'chat', at: iso(0), threadId: h })
    const filed = Date.now()
    await vi.waitFor(() => expect(Date.now(), 'the turn ends at a later time than his message was filed').toBeGreaterThan(filed), { interval: 1 })
    await end([`${ANSWER} The frame is clean too.\n${own(h, 'working')}`], iso(1))
    const now = (await read()).all.filter((r) => r.kind === 'ask' && r.askId === asked.askId)
    expect(now.map((r) => [r.text, r.at])).toEqual([[ANSWER, asked.at]])
  })
})
