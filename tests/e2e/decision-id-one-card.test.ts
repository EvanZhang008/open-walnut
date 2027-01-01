/**
 * A decision id Walnut gives by equal words reaches one card only (src/core/org/card-decision.ts cardDecision, hadByAnother).
 *
 * A task's report asks "Go ahead?", Yes or No, and Walnut remembers that question for a week. The task then asks the same words by
 * card lines on two cards, one about the shed and one about the hedge. If both lines get the report's decision id, for
 * certain, a Yes on the shed ends the hedge as answered. The first card may still be the report's question (a session can
 * write one question in its reply and in its status, and the user is asked once); the second is a decision of its own.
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
import { askTakenOf } from '../../src/core/org/ask-taken-report.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { repickOn, type RepickThread } from '../../src/core/org/thread-repick.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'
import { SHORT_SETTLE_MS, cardOf, cliTakes, flow, noticeTurnEnds, questionAfter, say, setTag, settleAfter, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SWITCHES = {
  ask_threads: true, task_threads: true, threads_one_card: true, threads_card_boxes: true, threads_ask_is_needs: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_pop_up: true, threads_ack_every_card: true, asks_once_across_org: true,
}
const SOON = { timeout: 15_000, interval: 100 }
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Working in the garden.'
const PICKS = ['Yes', 'No']
/** The status answer of a session that asks him `ask` at its turn's end. */
const asksAtTheEnd = (ask: string): string => [
  'FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, 'FOR_USER_ASK_OWN: spending: it uses twice the seed packets set aside for the beds', 'FOR_USER_ASK_KIND: single',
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
/** Words of his that pick nothing, sent to the question the card asks him: they end it there, and wait for their answer. */
async function writesOn(id: string, words: string): Promise<void> {
  await send(words, { threadId: id, ...boxWire(keptQuestionOf(asAsked((await waiting()).find((t) => t.id === id) as never))?.box) })
  await vi.waitFor(async () => expect((await stored(id)).messages.map((m) => m.text)).toContain(words), SOON)
  expect((await stored(id)).state).not.toBe('needs')
}
/** A turn that has not read his words yet ends (another task's note started it), and its status answer asks `ask`; `more`: lines it adds. */
async function statusAsksMeanwhile(ask: string, more = ''): Promise<void> {
  flow.statusAnswer = asksAtTheEnd(ask) + more
  await questionAfter(await noticeTurnEnds('The tool task wrote: the ladder is free.', 'The ladder is free.'))
}
/** The report left its question to that card, under the id the card holds: his answer to it is one to both. */
async function leftTo(id: string): Promise<void> {
  const askId = (await stored(id)).askId
  expect(askId).toMatch(/^ask-/)
  await vi.waitFor(async () => {
    const r = await report()
    expect(r?.ask, 'the report asks him nothing itself').toBeUndefined()
    expect(askTakenOf(r)).toMatchObject({ thread: id, ask: { ask_id: askId } })
  }, SOON)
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

  it('the status answer asks those words again as another decision and its question stands on the reply of its turn, on the second card: under an id of its own', async () => {
    const ask = 'Burn the cuttings today?', shed = await subject('Cuttings by the shed'), hedge = await subject('Cuttings by the hedge')
    const id = await reportAsks(ask)
    await turnWith(shed, [line(shed, ask, 'It is a dry day.')])
    expect((await stored(shed)).askId).toBe(id)
    await picks(shed, 'Yes')
    await goesOn(shed)
    await turnWith(hedge, [`<walnut-card thread="${hedge}" state="answered"/>`], `${asksAtTheEnd(ask)}\nFOR_USER_ASK_SAME: different`)
    expect((await waiting()).map((t) => t.id)).toEqual([hedge])
    expect(await stored(hedge), 'the card asks it itself, on that reply').toMatchObject({ state: 'needs', ask })
    expect((await report())?.ask).toBeUndefined()
    await stillAsks(hedge)
    expect((await stored(hedge)).askId).toMatch(/^ask-/)
    expect((await stored(hedge)).askId).not.toBe(id)
    await leftTo(hedge)
    await picks(hedge, 'Yes')
    await goesOn(hedge)
  }, 120_000)
})

describe('one question of the task, in its report and on one card', () => {
  it('asked in the same words in one turn, he is asked once, and his pick ends both', async () => {
    const ask = 'Sow the beans this week?', beans = await subject('The bean bed')
    await turnWith(beans, [line(beans, ask, 'The soil is warm.')], asksAtTheEnd(ask))
    expect((await waiting()).map((t) => t.id)).toEqual([beans])
    await leftTo(beans)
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

describe('a question he answered on a card, asked again in exactly the same words before his words are read', () => {
  // No report of its own route here, which the settle time tells apart from a later turn's (own-ask-write.ts ownWriteOfTurn).
  beforeAll(() => settleAfter(SHORT_SETTLE_MS))
  afterAll(() => settleAfter())
  /** `true`: the turn that put it on the card asked it in its status answer too. */
  const BOTH = [true, false]

  it.each(BOTH)('answered by a press, its report asked it before: %s: no card waits on him, then nor once his words are read', async (both) => {
    const ask = `Order the ${both ? 'gravel' : 'slabs'} today?`, card = await subject(`Stones ${both} a press`)
    await turnWith(card, [line(card, ask, 'The yard closes at six.')], both ? asksAtTheEnd(ask) : WORKING)
    expect((await waiting()).map((t) => t.id)).toEqual([card])
    await picks(card, 'Yes')
    await statusAsksMeanwhile(ask)
    // Where the report asked it before, it left it to the card. Asked there for the first time after his answer, it is on no report.
    if (both) await leftTo(card)
    expect((await report())?.ask).toBeUndefined()
    expect(await waiting()).toEqual([])
    await goesOn(card)
    await vi.waitFor(async () => expect(askTakenOf(await report()), 'his answer settled it').toBeNull(), SOON)
    expect((await report())?.ask).toBeUndefined()
    expect(await waiting()).toEqual([])
  }, 90_000)

  // Words that pick no choice may leave it open, which the task alone can judge: told them, it asks the same again, so it asks him knowing them.
  it.each(BOTH)('answered in words of his, its report asked it before: %s: the turn\'s end is told them, and asked all the same it waits on one card, also once his words are read, until he answers there', async (both) => {
    const ask = `Order the ${both ? 'gravel' : 'slabs'} this week?`, words = 'Not from that yard please.', card = await subject(`Stones ${both} words`)
    await turnWith(card, [line(card, ask, 'The yard closes at six.')], both ? asksAtTheEnd(ask) : WORKING)
    await writesOn(card, words)
    const before = flow.asked.length
    await statusAsksMeanwhile(ask)
    await vi.waitFor(async () => expect((await waiting()).map((t) => asAsked(t as never).ask)).toEqual([ask]), SOON)
    expect(flow.asked.slice(before).some((q) => q.prompt.includes(words)), 'the task was told his words before it asked again').toBe(true)
    expect(await report()).toMatchObject({ ask, ask_heard: true })
    await goesOn(card)
    const [on, ...more] = await waiting()
    expect([asAsked(on as never).ask, more.length]).toEqual([ask, 0])
    await picks(on!.id, 'Yes')
    await vi.waitFor(async () => { expect((await report())?.ask).toBeUndefined(); expect(await waiting()).toEqual([]) }, SOON)
  }, 90_000)

  it.each([0, 1])('two cards ask it and the report too: his pick on card %s leaves the other asking', async (n) => {
    const ask = `Carry on with it ${n ? 'today' : 'tomorrow'}?`, cards = [await subject(`The pond ${n}`), await subject(`The path ${n}`)]
    await turnWith(cards[0]!, [line(cards[0]!, ask, 'The pond is empty.'), line(cards[1]!, ask, 'The path is flat.')], asksAtTheEnd(ask))
    await picks(cards[n]!, 'Yes')
    await statusAsksMeanwhile(ask)
    await stillAsks(cards[1 - n]!)
    await goesOn(cards[n]!)
    await stillAsks(cards[1 - n]!)
    expect((await waiting()).map((t) => t.id)).toEqual([cards[1 - n]])
  }, 90_000)
})

describe('a question he answered on a card, asked in the same words by a report that says it is another decision', () => {
  /** One card waits on him, with the second question: the report's own, under another id than the one the card's question had. */
  const secondAsks = async (first: string, ask: string): Promise<void> => {
    const answered = (await stored(first)).askId
    await vi.waitFor(async () => expect((await waiting()).map((t) => asAsked(t as never).ask), 'one card asks him the second question').toEqual([ask]), SOON)
    expect((await report())?.ask).toBe(ask)
    expect((await report())?.ask_id).toMatch(/^ask-/)
    expect((await report())?.ask_id, 'the second is a decision of its own').not.toBe(answered)
  }
  const nothingAsked = async (): Promise<void> => {
    await vi.waitFor(async () => expect((await report())?.ask).toBeUndefined(), SOON)
    await vi.waitFor(async () => expect(await waiting()).toEqual([]), SOON)
  }

  it('said by its own report: he is asked, still is once his answer to the first is read, and his answer to the second ends it', async () => {
    const ask = 'Buy the pump now?', first = await subject('The pump')
    await turnWith(first, [line(first, ask, 'One pump.')])
    await picks(first, 'Yes')
    await reportAsks(ask, { same_ask_reason: 'This one is about the second pump, another order' })
    await secondAsks(first, ask)
    await goesOn(first)
    await secondAsks(first, ask)
    const second = (await waiting())[0]!.id
    await picks(second, 'No')
    await goesOn(second)
    await nothingAsked()
  }, 90_000)

  it('said by the status answer at a turn\'s end: he is asked, a report that only says it works on loses nothing, and the session ends it with a reason', async () => {
    const ask = 'Buy the hose now?', first = await subject('The hose')
    await turnWith(first, [line(first, ask, 'One hose.')])
    await picks(first, 'Yes')
    await statusAsksMeanwhile(ask, '\nFOR_USER_ASK_SAME: different')
    await secondAsks(first, ask)
    await goesOn(first)
    // He has not answered the second one: it outlives a report that asks nothing (src/core/open-ask-kept.ts).
    await secondAsks(first, ask)
    flow.statusAnswer = `${WORKING}\nFOR_USER_ASK_CLOSE_WHY: The old hose was mended, so no second one is needed.`
    await questionAfter(await noticeTurnEnds('The tool task wrote: the old hose is mended.', 'The old hose is mended.'))
    await nothingAsked()
  }, 90_000)
})

describe('a question of the report that reads like one his reply ended on a card', () => {
  it('is another decision, and he sees it', async () => {
    const ask = 'Order the boards for the shed today?', alike = 'Order the boards for the shed, today?!', shed = await subject('The shed boards')
    await turnWith(shed, [line(shed, ask, 'The yard closes at six.')])
    await writesOn(shed, 'The old boards are in the way.')
    await statusAsksMeanwhile(alike)
    expect((await report())?.ask).toBe(alike)
    await vi.waitFor(async () => expect((await waiting()).filter((t) => t.id !== shed && t.ask === alike), 'a card shows him the report\'s question').toHaveLength(1), SOON)
  }, 90_000)
})
