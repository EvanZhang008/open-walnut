/**
 * A decision id Walnut gives by equal words reaches one card only (src/core/org/card-decision.ts cardDecision, hadByAnother).
 *
 * A task's report asks "Go ahead?", Yes or No, and Walnut remembers that question for a week. The task then asks the same words by
 * card lines on two cards, one about the shed and one about the hedge. Both lines were given the report's decision id, for
 * certain, so his Yes on the shed ended the hedge as answered. The first card may still be the report's question (the session
 * wrote one question in its reply and in its status, and he is asked once); the second is a decision of its own.
 *
 * Here everything goes through the real doors: his messages, the report (its own route, and the status answer at a turn's end),
 * the card lines of a reply at a real turn end (tests/helpers/reply-card-flow.ts), and his press on a card. Mocked: constants and
 * the Claude CLI. Invented garden data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-decision-id-one-card', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getTask } from '../../src/core/task-manager.js'
import { patchThread, readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { repickOn, type RepickThread } from '../../src/core/org/thread-repick.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'
import { cardOf, cliTakes, flow, noticeTurnEnds, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SWITCHES = {
  ask_threads: true, task_threads: true, threads_one_card: true, threads_card_boxes: true, threads_ask_is_needs: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_pop_up: true, threads_ack_every_card: true, asks_once_across_org: true,
}
const SOON = { timeout: 15_000, interval: 100 }
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Working in the garden.'
const PICKS = ['Yes', 'No']
/** The status answer of a session that asks him `ask` at its turn's end. */
const asksAtTheEnd = (ask: string): string => [
  'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, 'FOR_USER_ASK_OWN: spending: it costs twice the budget he set', 'FOR_USER_ASK_KIND: single',
  'FOR_USER_ASK_OPTIONS: Yes (recommended) | No', 'FOR_USER_NOW: All is laid out.', 'FOR_USER_NEXT: He picks, then I start.'].join('\n')
const THERE = /You answered this on/

const stored = async (id: string): Promise<OrgThread> => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
/** The cards that wait on him, as his page reads them. */
async function waiting(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads?rows=whole&limit=100`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.filter((t) => !t.closed && asAsked(t as never).state === 'needs')
}
const asksOn = async (id: string): Promise<boolean> => (await waiting()).some((t) => t.id === id)
const report = async () => (await getTask(flow.taskId))!.status_report

/** The task's session asks `ask` in its report, by the route its task_report_set calls. */
async function reportAsks(ask: string, more: object = {}): Promise<string> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/report`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': flow.sid },
    body: JSON.stringify({ state: 'needs', ask, ask_more: 'The boards came this morning.', ask_kind: 'single', ask_options: PICKS, user_kind: 'user_own', user_kind_why: 'He works in the garden himself', ...more }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
  const id = (await report())!.ask_id!
  expect(id).toMatch(/^ask-/)
  return id
}
/** A subject he opened, answered at once. */
async function subject(title: string): Promise<string> {
  await say(`${title}: have a look at it, please.`)
  const rows = await cliTakes(), id = await cardOf(rows[0]!)
  flow.statusAnswer = WORKING
  await questionAfter(await turnEnds(rows, `I looked at it.\n\n<walnut-card thread="${id}" state="answered" title="${title}"/>`))
  return id
}
const line = (id: string, ask: string, why: string): string =>
  `<walnut-card thread="${id}" state="needs" ask="${ask}" summary="${why} After your pick I start on it the same day." options="Yes (recommended); No" kind="user_own" why="he works in the garden himself"/>`
/** One turn, started by a message of his on `on`, whose reply ends in these card lines. */
async function turnWith(on: string, lines: readonly string[], statusAnswer = WORKING): Promise<void> {
  await say('How far are you?', on)
  const rows = await cliTakes()
  flow.statusAnswer = statusAnswer
  await questionAfter(await turnEnds(rows, `Both are measured.\n\n${lines.join('\n')}`))
}
/** A turn another task's note started while his press still waits to be read: its reply asks on `id`. Asked again once: Walnut may send a question he answered back the first time. */
async function asksMeanwhile(id: string, ask: string, why: string): Promise<void> {
  flow.statusAnswer = WORKING
  for (let i = 0; i < 2 && !(await waiting()).some((t) => t.id === id && t.state === 'needs' && t.ask === ask && !t.reportAsk); i++) await questionAfter(await noticeTurnEnds('The tool task wrote: the ladder is free.', `The ladder is free.\n\n${line(id, ask, why)}`))
}

async function send(message: string, extra: object): Promise<void> {
  const ws = new WebSocket(`${flow.base.replace('http', 'ws')}/ws`, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: flow.sid, message, ...extra } })))
      ws.on('message', (raw) => {
        const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }
        if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) }
      })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
}
/** He presses a choice of what the card asks him. */
async function picks(id: string, choice: string): Promise<void> {
  const shown = asAsked((await waiting()).find((t) => t.id === id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(choice, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(id)).messages.at(-1)?.text).toBe(choice), SOON)
}
/** He presses another choice of the decision he answered on that card: he can until the task writes there again. */
async function picksAgain(id: string, choice: string): Promise<void> {
  const change = repickOn(await stored(id) as unknown as RepickThread)
  expect(change, 'the card offers another pick').toBeTruthy()
  await send(choice, { threadId: id, ...boxWire(change!) })
  await vi.waitFor(async () => expect((await stored(id)).messages.at(-1)).toMatchObject({ text: choice, repick: { was: expect.any(String) } }), SOON)
}
/** The session reads what he sent, and says it goes on with it. */
async function goesOn(id: string): Promise<void> {
  const rows = await cliTakes()
  flow.statusAnswer = WORKING
  await questionAfter(await turnEnds(rows, `I go on with it.\n\n<walnut-card thread="${id}" state="answered"/>`))
}
/** The card asks him still, and says nowhere that he answered it on another one. */
async function stillAsks(id: string): Promise<void> {
  expect(await asksOn(id), 'the other card still asks him').toBe(true)
  expect(JSON.stringify(await stored(id))).not.toMatch(THERE)
}

beforeAll(async () => {
  await startFlow({ sid: '5e55104a-0000-4000-8000-0000001dca2d', title: 'Garden jobs', project: 'Garden' })
  await setTag(true, SWITCHES)
}, 60_000)
afterAll(stopFlow)
/** Each case starts with nothing asked: he closed every card of the one before. */
beforeEach(async () => {
  for (const t of (await readThreads(flow.taskId)).threads.filter((x) => !x.closed)) await patchThread(flow.taskId, t.id, { close: 'dropped' }, 'human')
})

describe('the report asked it first, then two cards of the task ask the same words', () => {
  it('his pick on the first leaves the second asking', async () => {
    const ask = 'Go ahead?', shed = await subject('Mend the shed'), hedge = await subject('Cut the hedge')
    const id = await reportAsks(ask)
    await turnWith(shed, [line(shed, ask, 'The shed roof needs two boards.'), line(hedge, ask, 'The hedge is over two metres.')])
    expect(await asksOn(shed) && await asksOn(hedge), 'both cards ask him').toBe(true)
    const [a, b] = [(await stored(shed)).askId, (await stored(hedge)).askId]
    await picks(shed, 'Yes')
    await stillAsks(hedge)
    expect(a, 'the first is the question of the report').toBe(id)
    expect(b).toMatch(/^ask-/)
    expect(b, 'the second is a decision of its own').not.toBe(id)
    await goesOn(shed)
    await stillAsks(hedge)
    await picks(hedge, 'No')
    await goesOn(hedge)
  }, 120_000)

  it('the first is answered, the second asks after that, and he changes his pick on the first: the second still asks', async () => {
    const ask = 'Start now?', shed = await subject('Paint the shed'), hedge = await subject('Feed the hedge')
    await reportAsks(ask)
    await turnWith(shed, [line(shed, ask, 'The paint is dry in a day.')])
    await picks(shed, 'Yes')
    await asksMeanwhile(hedge, ask, 'The feed is one bag.')
    await stillAsks(hedge)
    await picksAgain(shed, 'No')
    await stillAsks(hedge)
    await picks(hedge, 'Yes')
    await goesOn(hedge)
  }, 120_000)

  it('the report asks those words again once the first card is answered, and the second card takes that question: under an id of its own', async () => {
    const ask = 'Order it today?', shed = await subject('Boards for the shed'), hedge = await subject('Twine for the hedge')
    await reportAsks(ask)
    await turnWith(shed, [line(shed, ask, 'Six boards.')])
    await picks(shed, 'Yes')
    await reportAsks(ask, { same_ask_reason: 'This one is about the twine, another order' })
    await asksMeanwhile(hedge, ask, 'Two rolls.')
    expect((await report())?.ask, 'the report left its question to the card').toBeUndefined()
    expect((await waiting()).map((t) => t.id)).toEqual([hedge])
    await picksAgain(shed, 'No')
    await stillAsks(hedge)
    await picks(hedge, 'Yes')
    await goesOn(hedge)
  }, 120_000)

  it('the status answer asks those words again and its question stands on the reply of its turn, on the second card: under an id of its own', async () => {
    const ask = 'Burn the cuttings today?', shed = await subject('Cuttings by the shed'), hedge = await subject('Cuttings by the hedge')
    const id = await reportAsks(ask)
    await turnWith(shed, [line(shed, ask, 'It is a dry day.')])
    expect((await stored(shed)).askId).toBe(id)
    await picks(shed, 'Yes')
    await goesOn(shed)
    await turnWith(hedge, [`<walnut-card thread="${hedge}" state="answered"/>`], asksAtTheEnd(ask))
    expect((await waiting()).map((t) => t.id)).toEqual([hedge])
    expect(await stored(hedge), 'the card asks it itself, on that reply').toMatchObject({ state: 'needs', ask })
    expect((await report())?.ask).toBeUndefined()
    await stillAsks(hedge)
    expect((await stored(hedge)).askId).toMatch(/^ask-/)
    expect((await stored(hedge)).askId).not.toBe(id)
    await picks(hedge, 'Yes')
    await goesOn(hedge)
  }, 120_000)
})

describe('one question of the task, in its report and on one card', () => {
  it('asked in the same words in one turn, he is asked once, and his pick ends both', async () => {
    const ask = 'Sow the beans this week?', beans = await subject('The bean bed')
    await turnWith(beans, [line(beans, ask, 'The soil is warm.')], asksAtTheEnd(ask))
    expect((await waiting()).map((t) => t.id)).toEqual([beans])
    expect((await report())?.ask).toBeUndefined()
    await picks(beans, 'Yes')
    await goesOn(beans)
    expect(await waiting()).toEqual([])
    expect((await report())?.ask).toBeUndefined()
  }, 90_000)

  it('the report first and the card line a turn later: the card takes the question with its id, and his pick ends both', async () => {
    const ask = 'Net the peas this week?', peas = await subject('The pea bed')
    const id = await reportAsks(ask)
    await turnWith(peas, [line(peas, ask, 'The pigeons are back.')])
    expect((await stored(peas)).askId).toBe(id)
    expect((await waiting()).map((t) => t.id)).toEqual([peas])
    expect((await report())?.ask).toBeUndefined()
    await picks(peas, 'Yes')
    await goesOn(peas)
    expect(await waiting()).toEqual([])
    expect((await report())?.ask).toBeUndefined()
  }, 90_000)
})

describe('a question of the report that reads like one his reply ended on a card', () => {
  it('is another decision, and he sees it', async () => {
    const ask = 'Order the boards for the shed today?', alike = 'Order the boards for the shed, today?!', shed = await subject('The shed boards')
    await turnWith(shed, [line(shed, ask, 'The yard closes at six.')])
    // Words of his that pick nothing: they end the question on the card, and wait for their answer.
    await send('The old boards are in the way.', { threadId: shed, ...boxWire(keptQuestionOf(asAsked((await waiting()).find((t) => t.id === shed) as never))?.box) })
    await vi.waitFor(async () => expect((await stored(shed)).messages.map((m) => m.text)).toContain('The old boards are in the way.'), SOON)
    expect((await stored(shed)).state).not.toBe('needs')
    flow.statusAnswer = asksAtTheEnd(alike)
    await questionAfter(await noticeTurnEnds('The tool task wrote: the ladder is free.', 'The ladder is free.'))
    expect((await report())?.ask).toBe(alike)
    await vi.waitFor(async () => expect((await waiting()).filter((t) => t.id !== shed && t.ask === alike), 'a card shows him the report\'s question').toHaveLength(1), SOON)
  }, 90_000)
})
