/**
 * A decision in a reply the Stop hook held is his to make while the turn goes on (src/core/org/reply-held-decision.ts;
 * 2026-12-23: a card said a decision was his for nine minutes with nothing to press). On a real server and the
 * real card-line path (tests/helpers/reply-card-flow.ts): the reply asks him a decision and holds a second line that
 * cannot be read, so the check sends the turn on.
 *   - the decision is on its thread before the turn ends, with the reply's words, and the end writes no second one;
 *   - what he answered meanwhile stands: the turn's end does not ask him again, in the same words or in others, also when
 *     the decision was up before the turn;
 *   - asked again in other words by the same turn, it is the same decision in its newest words;
 *   - a turn nothing held is written at its end, as before.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-held-decision', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { holdsCards } from '../../src/core/org/reply-card-held.js'
import { cardsWritten } from '../../src/core/sessions/status-thread-carded.js'
import { resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { turnDecisions } from '../../src/core/org/reply-held-decision.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../src/core/org/thread-requests.js'
import type { CardTag } from '../../src/lib/card-tag.js'
import { threadsOnNow } from '../../src/core/org/keeps-threads.js'
import { cliTakesAndAnswers, filedUnderNow, flow, noticeTurnEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const WORDS = 'The soil is ready on both days, and the bulbs are in the shed. Once you pick, I plant them that morning.'
const ASK = 'Which day do we plant the bulbs?'
const line = (id: string, ask = ASK, more = '') => `<walnut-card thread="${id}" state="needs"${more} ask="${ask}" options="1 November; 15 November" kind="user_own" why="only you know your free days" latest="Pick a planting day"/>`
/** A line no reader takes: the check sends the turn on for it. */
const BROKEN = (id: string) => `<walnut-card thread="${id}" state="nearly"/>`
const open = async () => (await readThreads(flow.taskId)).threads.filter((t) => !t.closed && !t.mergedInto)
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const asking = async () => (await open()).filter((t) => t.state === 'needs').map((t) => [t.id, t.ask])

/** One matter of his, answered in an earlier turn, so the next turn's line names a thread that is there. */
async function matter(question: string, title: string): Promise<string> {
  await say(question)
  const rows = await cliTakesAndAnswers()
  const id = await filedUnderNow(rows[0]!)
  const reply = `They came this morning.\n\n<walnut-card thread="${id}" state="answered" title="${title}"/>`
  await streamMessage(reply)
  await stopHook(reply)
  await turnEnds(rows, reply)
  await vi.waitFor(async () => expect((await thread(id)).state).toBe('answered'), { timeout: 20_000, interval: 100 })
  return id
}
/** He asks on `id`; the reply asks him the decision, and `more` rides under it. */
async function decides(id: string, more = '', own = '') {
  await say('When do we plant them?', id)
  const rows = await cliTakesAndAnswers()
  const reply = `${WORDS}\n\n${line(id, ASK, own)}${more}`
  await streamMessage(reply)
  return { rows, reply, stop: await stopHook(reply) }
}
/** The turn ends, and its card lines are written. */
async function ends(rows: Parameters<typeof turnEnds>[0], reply: string): Promise<void> {
  await turnEnds(rows, reply)
  await vi.waitFor(() => expect(holdsCards(flow.sid)).toBe(false), { timeout: 10_000, interval: 50 })
  expect(await cardsWritten(flow.sid)).toBe(true)
}
/** His words are the thread's last message, and the decision they answered asks him no more. */
const answeredWith = (id: string, words: string) => vi.waitFor(async () => {
  const t = await thread(id)
  expect(t.messages.at(-1)?.text).toBe(words)
  expect(t.state).not.toBe('needs')
}, { timeout: 10_000, interval: 50 })
const stored = (id: string) => vi.waitFor(async () => expect((await thread(id)).state).toBe('needs'), { timeout: 10_000, interval: 50 })

beforeAll(async () => {
  await startFlow({ sid: '5e55104a-0000-4000-8000-00000000a5c1', title: 'Bulb helper', project: 'Bulbs' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, reply_turn_threads: true })
  await vi.waitFor(() => expect(threadsOnNow()).toBe(true), { timeout: 5000 })
}, 60_000)
beforeEach(() => resetCardNudges())
afterAll(async () => { await stopFlow() })

describe('a held reply\'s decision', () => {
  it('is on its thread while the turn goes on, and the turn\'s end asks it no second time', async () => {
    const id = await matter('Are the tulip bulbs here?', 'Tulip bulbs')
    const { rows, stop } = await decides(id, `\n${BROKEN(id)}`)
    expect(stop.decision, stop.reason).toBe('block')
    await stored(id)
    const early = await thread(id)
    expect([early.ask, early.options?.map((o) => o.label)]).toEqual([ASK, ['1 November', '15 November']])
    expect(early.reply).toContain(WORDS)
    const closing = 'Nothing else is open.'
    await streamMessage(closing)
    await ends(rows, closing)
    expect(await asking()).toEqual([[id, ASK]])
    expect((await thread(id)).ask).toBe(ASK)
  }, 90_000)

  it('with a summary of its own on the line, it is on its thread while the turn goes on too', async () => {
    const id = await matter('Are the muscari bulbs here?', 'The muscari order')
    const { rows, stop } = await decides(id, `\n${BROKEN(id)}`, ` summary="${WORDS}"`)
    expect(stop.decision, stop.reason).toBe('block')
    await stored(id)
    expect((await thread(id)).options?.map((o) => o.label)).toEqual(['1 November', '15 November'])
    await streamMessage('Nothing else is open.')
    await ends(rows, 'Nothing else is open.')
    expect((await asking()).filter(([t]) => t === id)).toEqual([[id, ASK]])
  }, 90_000)

  const DRY = 'Which dry day do we plant the bulbs?'
  it.each([
    ['its last reply asks nothing', 'crocus', () => 'Nothing else is open.'],
    ['its last reply asks it again in other words', 'lily', (id: string) => `Both days are dry. Once you pick, I plant them that morning.\n\n${line(id, DRY)}`],
    ['its last reply asks the same decision by name', 'allium', (id: string) => `Both days are dry. Once you pick, I plant them that morning.\n\n${line(id, DRY, ' decision="same"')}`],
  ])('he answers while the turn goes on and %s: the turn\'s end does not ask him again', async (_how, bulb, last) => {
    const id = await matter(`Are the ${bulb} bulbs here?`, `The ${bulb} order`)
    const { rows } = await decides(id, `\n${BROKEN(id)}`)
    await stored(id)
    await say('1 November', id)
    await answeredWith(id, '1 November')
    await streamMessage(last(id))
    await ends(rows, last(id))
    expect((await thread(id)).state).not.toBe('needs')
    expect((await thread(id)).messages.at(-1)?.text).toBe('1 November')
    // His choice is the next turn's to answer, so nothing of his is left for the next case.
    const next = await cliTakesAndAnswers()
    const done = `Planted on 1 November.\n\n<walnut-card thread="${id}" state="answered" latest="In the ground"/>`
    await streamMessage(done)
    await stopHook(done)
    await ends(next, done)
  }, 90_000)

  // Its words are on its message, with his answer (src/core/org/answered-in-turn.ts); what the turn says there after it is a message of its own.
  it.each([['picks', 'scilla', '1 November', 'choice'], ['answers in his own words', 'squill', 'Neither, ask the porter first', 'reply']])('he %s while the turn goes on and it says more on that card: the decision\'s words are stored once, the new ones on their own', async (_how, bulb, his, how) => {
    await setTag(true, { threads_requests: true, threads_answer_before_ask: true })
    const more = 'Both mornings look dry, so the soil will hold.'
    const id = await matter(`Are the ${bulb} bulbs here?`, `The ${bulb} order`)
    const { rows } = await decides(id, `\n${BROKEN(id)}`)
    await stored(id)
    await say(his, id)
    await answeredWith(id, his)
    const last = `${more}\n\n<walnut-card thread="${id}" state="update" latest="Both look dry"/>`
    await streamMessage(last)
    await ends(rows, last)
    const t = await thread(id), said = t.messages.flatMap((m) => (m as { replies?: ThreadReply[] }).replies ?? []).slice(1)
    expect(said.map((r) => [r.kind, r.text, r.acted?.how])).toEqual([['ask', WORDS, how], ['update', more, undefined]])
    expect(t.messages.find((m) => m.text === 'When do we plant them?')?.answer?.text).toBe(more)
    const next = await cliTakesAndAnswers(), done = `Planted.\n\n<walnut-card thread="${id}" state="answered" latest="In the ground"/>`
    await streamMessage(done)
    await stopHook(done)
    await ends(next, done)
    await setTag(true, { threads_requests: false, threads_answer_before_ask: false })
  }, 90_000)

  it('up already from an earlier turn and asked again: he answers, and the turn\'s end does not ask him again', async () => {
    const id = await matter('Are the snowdrop bulbs here?', 'The snowdrop order')
    const first = await decides(id)
    await ends(first.rows, first.reply)
    await stored(id)
    // A teammate's note wakes the node; its reply asks the same decision, and is held.
    const reply = `${WORDS}\n\n${line(id, ASK, ' decision="same"')}\n${BROKEN(id)}`
    await streamMessage(reply)
    expect((await stopHook(reply)).decision).toBe('block')
    expect(await cardsWritten(flow.sid)).toBe(true)
    await say('15 November', id)
    await answeredWith(id, '15 November')
    await noticeTurnEnds('A note from another task: the shed is open.', reply)
    await vi.waitFor(() => expect(holdsCards(flow.sid)).toBe(false), { timeout: 10_000, interval: 50 })
    expect(await cardsWritten(flow.sid)).toBe(true)
    expect((await thread(id)).state).not.toBe('needs')
    await cliTakesAndAnswers()
  }, 90_000)

  it.each([['the turn is held', true], ['nothing holds the turn', false]])('up already and asked again, he answers before the check, %s: he is not asked again', async (_how, held) => {
    const bulb = held ? 'hyacinth' : 'anemone'
    const id = await matter(`Are the ${bulb} bulbs here?`, `The ${bulb} order`)
    const first = await decides(id)
    await ends(first.rows, first.reply)
    await stored(id)
    const reply = `${WORDS}\n\n${line(id)}${held ? `\n${BROKEN(id)}` : ''}`
    await streamMessage(reply)
    await say('15 November', id)
    await answeredWith(id, '15 November')
    expect((await stopHook(reply)).decision).toBe(held ? 'block' : undefined)
    expect(await cardsWritten(flow.sid)).toBe(true)
    expect((await thread(id)).state, 'the early write asks nothing').not.toBe('needs')
    await noticeTurnEnds('A note from another task: the shed is open.', reply)
    await vi.waitFor(() => expect(holdsCards(flow.sid)).toBe(false), { timeout: 10_000, interval: 50 })
    expect(await cardsWritten(flow.sid)).toBe(true)
    expect((await thread(id)).state).not.toBe('needs')
    await cliTakesAndAnswers()
  }, 90_000)

  it('asked again by the same turn in other words, it is the same decision in its newest words', async () => {
    const id = await matter('Are the daffodil bulbs here?', 'Daffodil bulbs')
    const { rows } = await decides(id, `\n${BROKEN(id)}`)
    await stored(id)
    const again = `Both days are dry. Once you pick, I plant them that morning.\n\n${line(id, DRY)}`
    await streamMessage(again)
    await ends(rows, again)
    await vi.waitFor(async () => expect((await thread(id)).ask).toBe(DRY), { timeout: 10_000, interval: 50 })
  }, 90_000)

  it('in a turn nothing held, it is written at the turn\'s end', async () => {
    const id = await matter('Are the iris bulbs here?', 'Iris bulbs')
    const { rows, reply, stop } = await decides(id)
    expect(stop.decision, stop.reason).toBeUndefined()
    expect(await cardsWritten(flow.sid)).toBe(true)
    expect((await thread(id)).state).not.toBe('needs')
    await turnEnds(rows, reply)
    await stored(id)
  }, 90_000)

  // asks_once_across_org (src/core/ask-repeat.ts refuseAnsweredOnCard): the early try of a held line tells nobody, so it is not the one refusal.
  it('a decision he answered on another card is refused at the turn\'s end, not used up by the early try; in the next turn it goes through', async () => {
    await setTag(true, { asks_once_across_org: true })
    const BULBS = 'Which morning do we lay the bulb path?'
    const lays = async (id: string, more = '') => {
      await say('When do we lay it?', id)
      const rows = await cliTakesAndAnswers()
      const reply = `${WORDS}\n\n${line(id, BULBS)}${more}`
      await streamMessage(reply)
      return { rows, reply, stop: await stopHook(reply) }
    }
    const first = await matter('Is the bulb path gravel here?', 'The bulb path')
    const asked = await lays(first)
    await ends(asked.rows, asked.reply)
    await stored(first)
    await say('1 November', first)
    await answeredWith(first, '1 November')
    const done = `Laid on 1 November.\n\n<walnut-card thread="${first}" state="answered" latest="Laid"/>`
    const next = await cliTakesAndAnswers()
    await streamMessage(done)
    await stopHook(done)
    await ends(next, done)

    const id = await matter('Is the edging for the beds here?', 'Edging for the beds')
    const held = await lays(id, `\n${BROKEN(id)}`)
    expect(held.stop.decision, held.stop.reason).toBe('block')
    expect(await cardsWritten(flow.sid)).toBe(true)
    expect((await thread(id)).state, 'the early try').not.toBe('needs')
    await streamMessage('Nothing else is open.')
    await ends(held.rows, 'Nothing else is open.')
    expect((await thread(id)).state, 'the turn\'s end').not.toBe('needs')

    const again = await lays(id)
    await ends(again.rows, again.reply)
    await stored(id)
    await setTag(true, { asks_once_across_org: false })
  }, 90_000)

  it('he answers it and the same turn asks another decision: a new one is asked on its own card', async () => {
    const id = await matter('Are the fritillary bulbs here?', 'The fritillary order')
    const { rows } = await decides(id, `\n${BROKEN(id)}`)
    await stored(id)
    await say('1 November', id)
    await answeredWith(id, '1 November')
    const other = 'Who waters the pots in the holidays?'
    const last = `The pots need water twice a week. Once you pick, I write to them.\n\n<walnut-card thread="${id}" state="needs" decision="new" since="Set the planting day aside, as it is his to pick." title="Holiday watering" ask="${other}" options="The neighbour; A timer" kind="user_own" why="only you know the neighbour" latest="Pick who waters"/>`
    await streamMessage(last)
    await ends(rows, last)
    await vi.waitFor(async () => expect((await asking()).map(([, ask]) => ask)).toContain(other), { timeout: 10_000, interval: 50 })
    expect((await thread(id)).ask).not.toBe(other)
    await cliTakesAndAnswers()
  }, 90_000)
})

describe('turnDecisions', () => {
  const t = (more: Partial<OrgThread>): OrgThread => ({ id: 'th-00000000ab01', title: 'Bulbs', state: 'working', ask: ASK, needsAt: '2026-12-23T10:00:00.000Z', createdAt: '2026-12-23T09:00:00.000Z', updatedAt: '2026-12-23T10:05:00.000Z', by: 'agent', messages: [{ id: 'tm-00000000ab01', at: '2026-12-23T10:05:00.000Z', text: '1 November' }], ...more }) as OrgThread
  const card = (ask: string, more: Partial<CardTag> = {}) => ({ thread: 'th-00000000ab01', state: 'needs', ask, ...more }) as CardTag
  const early = new Map([['th-00000000ab01', '2026-12-23T10:01:00.000Z']])
  const run = (thread: OrgThread, c: CardTag, saw = false, mine = { asked: new Set<string>(), early }) => {
    const told: string[] = [], answered: string[] = []
    const out = turnDecisions(mine, [c], [thread], () => saw, answered, (r) => { told.push(r.reason) })
    return { out: out.map((x) => x.decision ?? 'as it is'), answered: answered.length, told: told.length }
  }
  it('his answer the reply never saw: the same question is dropped in silence, another one is told', () => {
    expect(run(t({}), card(ASK))).toEqual({ out: [], answered: 1, told: 0 })
    expect(run(t({}), card('Who waters them?'))).toEqual({ out: [], answered: 1, told: 1 })
    expect(run(t({}), card('Who waters them?'), false, { asked: new Set(), early: new Map() }), 'nothing stored early: the line is the store\'s').toEqual({ out: ['as it is'], answered: 0, told: 0 })
  })
  it('what the reply saw, a question of his, or a new decision goes to the store', () => {
    expect(run(t({}), card(ASK), true).out).toEqual(['as it is'])
    expect(run(t({ messages: [{ id: 'tm-00000000ab02', at: '2026-12-23T10:05:00.000Z', text: 'Why not in October?' }] as OrgThread['messages'] }), card(ASK)).out).toEqual(['as it is'])
    expect(run(t({}), card('Who waters them?', { decision: 'new' })).out).toEqual(['new'])
  })
  it('still waiting, asked in other words: the same decision', () => {
    expect(run(t({ state: 'needs', messages: [] }), card('Which dry day?')).out).toEqual(['same'])
  })
})
