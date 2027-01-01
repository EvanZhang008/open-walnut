/**
 * Two questions wait on one card. The user picks an option of one and writes a sentence right after: his words end the
 * question they name and no other, in one Request and in two, through the store, on both backends: named by the question's id, by
 * its own field, or by its Reply. Words at the foot of a Request name none: they end each question that waits there, and the
 * page draws them as the answer of none of two (tests/web/reply-names-its-question.test.ts). Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-words-after-pick'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb, threadsDbPath } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, readThreads, rewriteThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'pots-a', T = 'th-0000000b0001', T0 = Date.now() - 3 * 3600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const tm = (n: number) => `tm-00000000000${n}`, rp = (n: number) => `rp-00000000000${n}`
/** The older question, which the card keeps open, and the newer one, the card's own. */
const SHELF = { n: 1, id: 'ask-shelf1', ask: 'The top shelf or the low one?', options: ['Top', 'Low'], pick: 'Top' }, POTS = { n: 2, id: 'ask-pots22', ask: 'Throw away the cracked pots?', options: ['Yes', 'No'], pick: 'Yes' }
type Q = typeof SHELF
const asks = (q: Q, over: Raw = {}): Raw => ({ id: rp(q.n), name: `A${q.n}`, kind: 'ask', from: 'ask', at: at(20 + q.n), filedAt: at(20 + q.n), text: q.ask, ask: q.ask, askId: q.id, options: q.options, ...over })
const news = (n: number, min: number): Raw => ({ id: rp(n), name: `A${n}`, kind: 'answer', from: 'answer', at: at(min), filedAt: at(min), text: `Pot ${n} is whole.` })
const mine = (n: number, req: number, replies: Raw[]): Raw => ({ id: tm(n), at: at(n), text: `What about ${n}?`, via: 'chat', req, round: String.fromCharCode(64 + req), ownAnswer: true, replies })
const KEPT = { undecided: true, keptOpen: at(23) }, WORDS = 'but only the red one'

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('a sentence right after a pick, on %s', (_store, onDb) => {
  const put = async (messages: Raw[], over: Raw = {}) => {
    const t = { id: T, title: 'Pots', titled: true, tno: 1, createdAt: at(0), updatedAt: at(24), state: 'needs', ask: POTS.ask, askId: POTS.id, needsAt: at(22), options: POTS.options.map((label) => ({ label })), messages, ...over }
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await Promise.all(['', '-wal', '-shm'].map((x) => fsp.rm(`${threadsDbPath()}${x}`, { force: true })))
    await rewriteThreads(N, () => ({ file: { version: 1, taskId: N, threads: [t] }, ids: new Set([T]) }) as never)
    _resetThreadsBackendForTesting(onDb)
  }
  /** Both under one message of his, with an answer over them; or each under its own. */
  const both = (one: boolean) => put(one ? [mine(1, 1, [news(3, 20), asks(SHELF, KEPT), asks(POTS)])] : [mine(1, 1, [asks(SHELF, KEPT)]), mine(2, 2, [asks(POTS)])])
  const card = async (): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === T) as Raw
  const type = (min: number, over: Raw) => fileThreadMessage(N, { text: WORDS, via: 'follow-up', threadId: T, at: at(min), ...over } as never)
  const pick = (q: Q, min = 60) => type(min, { text: q.pick, press: { ask: q.id, pick: q.pick } })
  /** Each question: the option it holds, that his words ended it, or that it waits. */
  const held = async () => Object.fromEntries((await card()).messages.flatMap((m: Raw) => m.replies ?? []).filter((r: Raw) => r.kind === 'ask').map((r: Raw) => [r.askId, r.acted ? r.acted.pick?.label ?? 'his words' : 'waits']))
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
  })

  const CASES = ([true, false] as const).flatMap((one) => ([[SHELF, POTS], [POTS, SHELF]] as const).map(([q, other]) => ({ one, q, other, where: `${one ? 'one Request' : 'two Requests'}, the ${q === SHELF ? 'older' : 'newer'} picked` })))
  const under = (one: boolean, q: Q) => tm(one ? 1 : q.n)
  it.each(CASES.flatMap((c) => ([
    ['the question by its id', { press: { ask: c.q.id } }],
    ['its own field', { re: under(c.one, c.q), reReplies: [`A${c.q.n}`] }],
    ['its own Reply', { re: under(c.one, c.q), reReply: { id: rp(c.q.n) } }],
    ['its own Reply, in the box of the newest words', { re: 'description', reReply: { id: rp(c.q.n) } }],
    ['its own Reply, which reads nothing by name', { re: under(c.one, c.q), reReplies: ['A0'], reReply: { id: rp(c.q.n) } }],
  ] as const).map(([how, over]) => ({ ...c, how, over }))))('leaves the other one waiting: $where, by $how', async ({ one, q, other, over }) => {
    await both(one)
    await pick(q)
    await type(61, over)
    expect(await held()).toEqual({ [q.id]: q.pick, [other.id]: 'waits' })
    const t = await card()
    expect(t.messages.at(-1).text).toBe(WORDS)
    // What stood over them in the Request is read by the pick and by the words.
    if (one) expect(t.messages[0].replies[0].acted?.how).toBe('reply')
    // And the other takes his answer after it, in its own field.
    await type(62, { text: 'Neither of them', press: { ask: other.id } })
    expect(await held()).toEqual({ [q.id]: q.pick, [other.id]: 'his words' })
  })

  it.each(CASES.flatMap((c) => [{ ...c, how: 'named alone', over: {} }, { ...c, how: 'reading nothing by name', over: { reReplies: ['A0'] } }]))('words at the foot of the Request end what waits there, and nothing of another: $where, $how', async ({ one, q, other, over }) => {
    await both(one)
    await pick(q)
    await type(61, { re: under(one, q), ...over })
    expect(await held()).toEqual({ [q.id]: q.pick, [other.id]: one ? 'his words' : 'waits' })
    // They name no question, so the page draws them as the answer of none of two (web ended-for-none.ts).
    expect((await card()).messages.at(-1).onQuestion?.named).toBeUndefined()
  })

  it('two that wait both end, each told to the agent by its id, and one of another Request waits on', async () => {
    const GATE = { n: 4, id: 'ask-gate44', ask: 'Lock the gate?', options: ['Lock it', 'Leave it'], pick: 'Lock it' }
    await put([mine(1, 1, [news(3, 20), asks(SHELF, KEPT), asks(POTS)]), mine(4, 2, [asks(GATE, KEPT)])])
    const told = (await prepareThreadCapture({ task: { id: N, threads_on: true }, message: WORDS, inChat: true, threadId: T, box: { re: tm(1) } } as never))!.hint as Raw
    expect([SHELF, POTS, GATE].map((x) => String(told.endedQuestion).includes(x.id))).toEqual([true, true, false])
    await type(61, { re: tm(1) })
    expect(await held()).toEqual({ [SHELF.id]: 'his words', [POTS.id]: 'his words', [GATE.id]: 'waits' })
    expect((await card()).messages[0].replies[0].acted?.how).toBe('reply')
  })

  it('two the card only keeps open, its state another one, both end by words under them that name none', async () => {
    await put([mine(1, 1, [news(3, 20), asks(SHELF, KEPT), asks(POTS, KEPT)])], { state: 'answered', ask: undefined, askId: undefined, needsAt: undefined, options: undefined })
    expect(await held()).toEqual({ [SHELF.id]: 'waits', [POTS.id]: 'waits' })
    await type(61, { re: tm(1) })
    expect(await held()).toEqual({ [SHELF.id]: 'his words', [POTS.id]: 'his words' })
    expect((await card()).messages.at(-1).onQuestion?.named).toBeUndefined()
  })

  it('a question his card had not drawn waits on', async () => {
    await put([mine(1, 1, [asks(SHELF, KEPT), asks(POTS, { at: at(50), filedAt: at(50) })])], { needsAt: at(50) })
    await type(61, { re: tm(1), drewTo: at(30) })
    expect(await held()).toEqual({ [SHELF.id]: 'his words', [POTS.id]: 'waits' })
  })

  it.each(CASES)('and the agent is told of no other question: $where', async ({ one, q, other }) => {
    await both(one)
    await pick(q)
    for (const over of [{ press: { ask: q.id } }, { box: { re: under(one, q), replies: [`A${q.n}`] } }, { box: { re: under(one, q), reply: rp(q.n) } }]) {
      const told = (await prepareThreadCapture({ task: { id: N, threads_on: true }, message: WORDS, inChat: true, threadId: T, ...over } as never))!.hint as Raw
      expect(String(told.endedQuestion ?? '')).not.toContain(other.ask)
    }
  })

  it('an answer of the agent between the pick and the words of its Reply changes nothing', async () => {
    await put([mine(1, 1, [asks(SHELF, { ...KEPT, acted: { at: at(40), how: 'choice', pick: { label: 'Top' } } }), asks(POTS), news(3, 50)])])
    await type(61, { re: tm(1), reReply: { id: rp(1) } })
    expect(await held()).toEqual({ [SHELF.id]: 'Top', [POTS.id]: 'waits' })
    expect((await card()).messages[0].replies[2].acted?.how).toBe('reply')
  })
})
