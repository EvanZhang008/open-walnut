/**
 * A decision he answered is asked of him again, word for word, inside one family of tasks (a parent and
 * its subtask, or one task twice). The rule is src/core/ask-repeat.ts (experiment asks_once_across_org).
 *
 *   Shed (parent, Threads on, a session)  ->  Brush (its subtask, Threads on, a session)
 *
 * | row | he answers | then asks | should |
 * |---|---|---|---|
 * | 1  | a card of Shed | the same card | not wait on him again |
 * | 2a | one of three cards of Shed that ask it | (nothing: the others asked already) | the one that holds its decision id stops waiting; the one with the same words alone waits on |
 * | 2b | a card of Shed | another card of Shed | be refused |
 * | 3  | a card of Shed | Brush, in its report | be refused |
 * | 4  | the card of Brush's report | a card of Shed | be refused |
 * | 5  | the card of Brush's report | a card of Shed that names Brush (ask_owner) | stay pending, after Brush's next report too |
 * | 6  | in Brush's chat, typed | a card of Shed | be refused |
 * | C  | a card of Brush, from Shed's view | a card of Shed | be refused |
 *
 * His pick is what the page sends for a click on an option (web thread-card-answer.tsx useThreadChoice,
 * thread-follow-up-send.ts threadFollowUp): the socket's `session:send` into the task's own session, the
 * label as its words, with the card's `threadId` and nothing of the decision. The control row C picks
 * from a leader's view instead (POST /api/v1/tasks/<leader>/threads with `ask_id`). What must stay askable is walked last.
 *
 * Each row is two tests: the walk, which must pass (the first ask waits on him, his pick is on the
 * record), and the rule. A rule that does not hold yet (6) is `it.fails`: only its own assertion may
 * fail, never the walk. The fix turns each into a plain `it`. What his answer ends beyond row 2a is in answered-decision-twins.test.ts.
 *
 * What's real: server, task store, threads store, routes, the socket, the switches. Mocked: constants
 * and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answered-asked-again-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { choiceReadsNow } from '../../src/core/org/choice-reads-switch.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { openNodeThread, readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { askAgainIfRepeat, asksOnceOn } from '../../src/core/ask-repeat.js'
import { shareDecision } from '../helpers/share-decision.js'
import type { StatusReport } from '../../src/core/user-status.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The door needs it before the rain on Friday. I take the first one unless you say otherwise.'
/** The switches these rows need of the ones he has on. */
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true, threads_ask_is_needs: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true, asks_standing_tell: true,
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'

interface Node { id: string; sid: string }
interface Answer { status: number; text: string }
interface Decision { ask: string; picks: [string, string] }

let port = 0
let n = 0

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Answer> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}

/** A task made as the page makes one, Threads on, with an idle session of its own. */
async function node(title: string, parent?: string): Promise<Node> {
  n += 1
  const made = await call('POST', '/api/tasks', { title: `${title} ${n}`, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })
  expect(made.status, made.text).toBeLessThan(300)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

/** The task's cards as the page is served them: a card holding its report's question reads `needs` there, whatever the store says. */
async function cardsOf(w: Node): Promise<OrgThread[]> {
  const r = await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)
  expect(r.status, r.text).toBe(200)
  return (JSON.parse(r.text) as { threads: OrgThread[] }).threads
}
const cardOf = async (w: Node, id: string): Promise<OrgThread> => {
  const t = (await cardsOf(w)).find((x) => x.id === id)
  expect(t, `the card ${id}`).toBeDefined()
  return t!
}
/** The card as the thread record holds it. */
const stored = async (w: Node, id: string): Promise<OrgThread> => (await readThreads(w.id)).threads.find((x) => x.id === id)!
/** The page draws the decision on this card with its choices: it waits on him (web kept-question.ts asAsked). */
const asksHim = (t: OrgThread): boolean => asAsked(t as never).state === 'needs'

/** A card of the task's own that asks nothing yet. */
async function plainCard(w: Node, title: string): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  expect(r.status, r.text).toBe(201)
  return (JSON.parse(r.text) as { thread: { id: string } }).thread.id
}
/** The card asks him the decision (thread_update). */
const cardAsks = (w: Node, id: string, d: Decision, more: object = {}): Promise<Answer> =>
  call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND, ...more }, w.sid)
/** The task asks him the decision in its report (task_report_set). */
const reportAsks = (w: Node, d: Decision): Promise<Answer> =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND }, w.sid)
/** The card Walnut puts the task's own question on. */
const reportCard = (w: Node, d: Decision): Promise<OrgThread> => vi.waitFor(async () => {
  const t = (await cardsOf(w)).find((x) => x.state === 'needs')
  expect(t, 'the card of the report\'s question').toBeDefined()
  expect(t!.options?.map((o) => o.label)).toEqual(d.picks)
  return t!
}, { timeout: 15_000, interval: 100 })

/** His words from the browser, into the task's session: with `threadId`, a click on that card's option. */
async function send(w: Node, message: string, extra: object = {}): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': BROWSER } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message, ...extra } })))
      ws.on('message', (raw) => {
        const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }
        if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) }
      })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
}
/** He clicks an option on the card, on the task's own Threads; the card as his pick left it. */
async function pick(w: Node, id: string, label: string): Promise<OrgThread> {
  const shown = asAsked(await cardOf(w, id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  expect(shown.options?.map((o) => o.label), 'the option he clicks').toContain(label)
  await send(w, label, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)).toMatchObject({ text: label, via: 'follow-up' }), { timeout: 15_000, interval: 100 })
  expect(asksHim(await cardOf(w, id)), 'his pick took the decision off this card').toBe(false)
  return stored(w, id)
}

/** The task read him and goes on, as its next turn does (task_report_set): its question is off his Needs you, so no door names it as still open. */
async function goesOn(w: Node): Promise<void> {
  const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'Do as he chose' }, w.sid)
  expect(r.status, r.text).toBe(200)
  await vi.waitFor(async () => expect((await getTask(w.id)).user_status?.state).toMatch(/^(?:working|waiting)$/), { timeout: 15_000, interval: 100 })
}

/** The write was refused as a decision he answered already, and the card does not wait on him. */
function refused(r: Answer | undefined, chose: string): void {
  expect(r, 'the walk before this one').toBeDefined()
  expect(r!.status, r!.text.slice(0, 200)).toBe(409)
  expect(r!.text).toContain('same_ask')
  expect(r!.text).toContain(chose)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  const on = await call('PUT', '/api/config', { experimental: SWITCHES })
  expect(on.status, on.text).toBe(200)
  await vi.waitFor(async () => expect(askThreadsNow() && choiceReadsNow() && eachMessageRead() && await asksOnceOn()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('row 1: the card he answered asks the same again', () => {
  const D: Decision = { ask: 'Which paint goes on the shed door?', picks: ['Green, from the cellar', 'Blue, bought tomorrow'] }
  let again: Answer | undefined
  let after: OrgThread | undefined
  it('the walk: it asks, he picks, it asks again', async () => {
    const shed = await node('Shed')
    const id = await plainCard(shed, 'The shed door')
    expect((await cardAsks(shed, id, D)).status).toBe(200)
    await pick(shed, id, D.picks[0])
    again = await cardAsks(shed, id, D)
    after = await cardOf(shed, id)
  })
  it('it does not wait on him again', () => {
    expect(after, 'the walk before this one').toBeDefined()
    expect(asksHim(after!)).toBe(false)
  })
})

describe('row 2a: three cards of one task ask it in the same words, two of them under one decision id, and he answers one of those', () => {
  const D: Decision = { ask: 'Which hook holds the ladder in the garage?', picks: ['The steel hook', 'Two old hooks'] }
  let shed: Node
  let other = '', named = ''
  it('the walk: one asks and goes on with a plain answer, so its question stays open; the others ask it too; he picks on the first', async () => {
    shed = await node('Shed')
    const first = await plainCard(shed, 'The ladder')
    other = await plainCard(shed, 'Room in the garage')
    named = await plainCard(shed, 'The rafters')
    expect((await cardAsks(shed, first, D)).status).toBe(200)
    const plain = await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${first}`, { state: 'answered', reply: 'The hinges are oiled now.' }, shed.sid)
    expect(plain.status, plain.text).toBe(200)
    expect(asksHim(await cardOf(shed, first))).toBe(true)
    const second = await cardAsks(shed, other, D)
    expect(second.status, second.text).toBe(200)
    expect(asksHim(await cardOf(shed, other))).toBe(true)
    const third = await cardAsks(shed, named, D)
    expect(third.status, third.text).toBe(200)
    await shareDecision([shed.id, first], [shed.id, named])
    await pick(shed, first, D.picks[0])
  })
  it('the card that holds the decision he answered waits on him no more', async () => {
    expect(asksHim(await cardOf(shed, named))).toBe(false)
  })
  it('the card with the same words and an id of its own waits on him still', async () => {
    expect(asksHim(await cardOf(shed, other))).toBe(true)
  })
})

describe('row 2b: another card of the same task asks it after he answered', () => {
  const D: Decision = { ask: 'How long must the rope for the swing be?', picks: ['Four metres', 'Six metres'] }
  let second: Answer | undefined
  it('the walk: a card asks, he picks, another card asks', async () => {
    const shed = await node('Shed')
    const first = await plainCard(shed, 'The swing')
    expect((await cardAsks(shed, first, D)).status).toBe(200)
    await pick(shed, first, D.picks[0])
    second = await cardAsks(shed, await plainCard(shed, 'Rope to buy'), D)
  })
  // Whichever rule of a task's own Threads refuses it (thread-supersede.ts answers `other_open_asks`), the code is its own.
  it('it is refused', () => {
    expect(second, 'the walk before this one').toBeDefined()
    expect(second!.status, second!.text.slice(0, 200)).toBe(409)
  })
})

describe('row 3: he answers the parent, then the subtask asks in its report', () => {
  const D: Decision = { ask: 'Which seeds go into the long raised bed?', picks: ['Carrots and dill', 'Only onions'] }
  let below: Answer | undefined
  it('the walk: the parent\'s card asks, he picks, the subtask reports it', async () => {
    const shed = await node('Shed')
    const brush = await node('Brush', shed.id)
    const id = await plainCard(shed, 'The raised bed')
    expect((await cardAsks(shed, id, D)).status).toBe(200)
    await pick(shed, id, D.picks[0])
    below = await reportAsks(brush, D)
  })
  it('it is refused, naming his choice', () => refused(below, D.picks[0]))
})

describe('row 4: the subtask asks, he answers its card, then a card of the parent asks', () => {
  const D: Decision = { ask: 'When does the new gate get its lock?', picks: ['On Monday', 'After the paint'] }
  let above: Answer | undefined
  it('the walk: the subtask reports it, he picks on its card, the subtask goes on, the parent\'s card asks', async () => {
    const shed = await node('Shed')
    const lock = await node('Lock', shed.id)
    const r = await reportAsks(lock, D)
    expect(r.status, r.text).toBe(200)
    await pick(lock, (await reportCard(lock, D)).id, D.picks[0])
    await goesOn(lock)
    above = await cardAsks(shed, await plainCard(shed, 'The garden gate'), D)
  })
  it('it is refused, naming his choice', () => refused(above, D.picks[0]))
})

describe('a card already waiting on him for another thing is changed to a decision he answered', () => {
  const OTHER: Decision = { ask: 'Which hinge goes on the cold frame lid?', picks: ['Brass', 'Steel'] }
  it('on a card of the parent, after he answered the subtask\'s card: refused, naming his choice', async () => {
    const D: Decision = { ask: 'When is the hedge by the gate cut?', picks: ['This week', 'After the frost'] }
    const shed = await node('Shed')
    const hedge = await node('Hedge', shed.id)
    const waiting = await plainCard(shed, 'The cold frame')
    went(await cardAsks(shed, waiting, OTHER))
    went(await reportAsks(hedge, D))
    await pick(hedge, (await reportCard(hedge, D)).id, D.picks[0])
    await goesOn(hedge)
    refused(await cardAsks(shed, waiting, D), D.picks[0])
    // The card still asks him what it asked.
    expect((await stored(shed, waiting)).ask).toBe(OTHER.ask)
  })
  it('on another card of the same task: refused; new words under the question it has, or a question he did not answer, go through', async () => {
    const D: Decision = { ask: 'How deep is the trench for the pipe dug?', picks: ['Two spades', 'Three spades'] }
    const shed = await node('Shed')
    const first = await plainCard(shed, 'The pipe')
    went(await cardAsks(shed, first, D))
    await pick(shed, first, D.picks[0])
    await acts(shed, first)
    const waiting = await plainCard(shed, 'The lid')
    went(await cardAsks(shed, waiting, OTHER))
    expect((await cardAsks(shed, waiting, D)).status).toBe(409)
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${waiting}`, { state: 'needs', reply: 'The lid is 80 cm wide, so either hinge fits.' }, shed.sid))
    went(await cardAsks(shed, waiting, { ask: 'Which hinge goes on the cold frame lid, now that it is wider?', picks: ['Brass', 'Steel', 'Two of each'] }))
    expect(asksHim(await stored(shed, waiting))).toBe(true)
  })
})

describe('row 5, the control: as row 4, with the subtask named on the parent\'s card', () => {
  const D: Decision = { ask: 'Which wood is the new garden bench made of?', picks: ['Larch from the mill', 'The old oak boards'] }
  it('the card stays pending and says where it is decided', async () => {
    const shed = await node('Shed')
    const bench = await node('Bench', shed.id)
    expect((await reportAsks(bench, D)).status).toBe(200)
    await pick(bench, (await reportCard(bench, D)).id, D.picks[0])
    const id = await plainCard(shed, 'The garden bench')
    const r = await cardAsks(shed, id, D, { ask_owner: bench.id })
    expect(r.status, r.text).toBe(200)
    const card = await cardOf(shed, id)
    expect(asksHim(card)).toBe(false)
    expect(card).toMatchObject({ state: 'pending', askedIn: { task: bench.id, ask: D.ask } })
    // The subtask reports again and asks nothing: he is not asked on the card, and one that asks it now is refused, naming the subtask or not.
    await goesOn(bench)
    expect(asksHim(await cardOf(shed, id))).toBe(false)
    const later = await plainCard(shed, 'Wood for the bench')
    expect((await cardAsks(shed, later, D, { ask_owner: bench.id })).status).toBe(409)
    refused(await cardAsks(shed, later, D), D.picks[0])
  })
})

describe('row 6: he answers by typing in the subtask\'s chat', () => {
  const D: Decision = { ask: 'Where does the new rain barrel stand?', picks: ['By the greenhouse', 'Behind the shed'] }
  let above: Answer | undefined
  it('the walk: the subtask reports it, he types his choice in its chat, the subtask goes on, the parent\'s card asks', async () => {
    const shed = await node('Shed')
    const barrel = await node('Barrel', shed.id)
    expect((await reportAsks(barrel, D)).status).toBe(200)
    const card = await reportCard(barrel, D)
    await send(barrel, D.picks[0])
    // His words open a card of their own: no mark ties them to the question.
    const typed = await vi.waitFor(async () => {
      const t = (await readThreads(barrel.id)).threads.find((x) => x.messages.some((m) => m.text === D.picks[0]))
      expect(t).toBeDefined()
      return t!
    }, { timeout: 15_000, interval: 100 })
    expect(typed.id).not.toBe(card.id)
    await goesOn(barrel)
    // What the record holds then: the subtask's report says its question is over, and why; not what he chose.
    expect((await getTask(barrel.id)).status_report).toMatchObject({ last_ask: { ask: D.ask, options: D.picks, over: { why: 'You wrote in the chat after it was asked.' } } })
    above = await cardAsks(shed, await plainCard(shed, 'Rain water'), D)
  })
  it.fails('it is refused', () => refused(above, ''))
})

describe('row C, the control: he answers the subtask\'s card from the parent\'s view', () => {
  const D: Decision = { ask: 'Who brings the ladder back to the neighbours?', picks: ['Tom does', 'The delivery van'] }
  it('another task that asks it is refused, naming his choice', async () => {
    const shed = await node('Shed')
    const ladder = await node('Ladder', shed.id)
    const id = await plainCard(ladder, 'The borrowed ladder')
    expect((await cardAsks(ladder, id, D)).status).toBe(200)
    const askId = (await cardOf(ladder, id)).askId
    const pressed = await call('POST', `/api/v1/tasks/${shed.id}/threads`, { text: D.picks[0], thread: id, ask_id: askId })
    expect(pressed.status, pressed.text).toBeLessThan(300)
    refused(await cardAsks(shed, await plainCard(shed, 'What we borrowed'), D), D.picks[0])
  })
})

/** The task answers him on the card he wrote on: until it has, no card of its own asks him anything again (thread-return.ts). */
const acts = async (w: Node, id: string): Promise<void> => went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'answered', reply: `I do as you said (${n += 1}).` }, w.sid))

/** A card of a new task that asked `d` and has his answer: a click on the first choice, or his own `words` on the card. `unread`: the task has not answered him there. */
async function answered(title: string, d: Decision, words?: string, unread = false): Promise<{ w: Node; id: string }> {
  const w = await node(title), id = await plainCard(w, title)
  expect((await cardAsks(w, id, d)).status).toBe(200)
  if (words === undefined) await pick(w, id, d.picks[0])
  else {
    await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(asAsked(await cardOf(w, id) as never))?.box) })
    await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), { timeout: 15_000, interval: 100 })
  }
  if (!unread) await acts(w, id)
  return { w, id }
}
const went = (r: Answer) => expect(r.status, r.text.slice(0, 300)).toBe(200)

/** What must stay askable. Each walk picks on the task's own card first, as in row 1. */
describe('a decision he answered can still be asked', () => {
  it('sent again as it is, it goes through; his next answer to it is told once more', async () => {
    const D: Decision = { ask: 'Who waters the seedlings this week?', picks: ['Ann waters them', 'The timer does'] }
    const { w, id } = await answered('Seedlings', D)
    refused(await cardAsks(w, id, D), D.picks[0])
    went(await cardAsks(w, id, D))
    expect(asksHim(await cardOf(w, id))).toBe(true)
    await pick(w, id, D.picks[1])
    await acts(w, id)
    refused(await cardAsks(w, id, D), D.picks[1])
    went(await cardAsks(w, id, D))
  })

  it('same_ask_reason lets a new card through at once', async () => {
    const D: Decision = { ask: 'Which hose goes to the lower beds?', picks: ['The long green one', 'The short one'] }
    const E: Decision = { ask: 'Which tap feeds the lower beds?', picks: ['The yard tap', 'The barn tap'] }
    const { w } = await answered('Hoses', D)
    await answered('Taps', E)
    // A card's update takes no reason since 2026-12-26: there the same write again is the way. A new card's door reads one.
    const card = (d: Decision, more: object = {}) => ({ title: d.ask, text: REPLY, from: 'task', state: 'needs', options: d.picks.map((label) => ({ label })), ...KIND, ...more }) as never
    await expect(openNodeThread(w.id, card(D), `task:${w.id}`)).rejects.toMatchObject({ code: 'same_ask' })
    const now = await openNodeThread(w.id, card(E, { same_ask_reason: 'The barn tap he chose froze this morning, so the choice is open again.' }), `task:${w.id}`)
    expect(now.state).toBe('needs')
  })

  it('new choices that leave his out go through, on its own card and another task\'s', async () => {
    const mow: Decision = { ask: 'Which day do we mow the long meadow behind the barn?', picks: ['On Tuesday', 'On Sunday'] }
    const { w } = await answered('Mowing', mow)
    went(await cardAsks(w, await plainCard(w, 'Rain on Tuesday'), { ask: mow.ask, picks: ['On Thursday', 'Next week'] }))
    const bale: Decision = { ask: 'Where do the straw bales go before the winter?', picks: ['Under the lean-to', 'Into the loft'] }
    await answered('Straw', bale)
    const barn = await node('Barn')
    went(await cardAsks(barn, await plainCard(barn, 'Bales'), { ask: bale.ask, picks: ['Sell them', 'Under a sheet'] }))
  })

  it('a question of the same task that only resembles it, and another question on that card, go through; what he answered stays answered', async () => {
    const D: Decision = { ask: 'Which day do we empty the old rain tank by the gate?', picks: ['This Monday', 'Next Monday'] }
    const { w, id } = await answered('Rain tank', D)
    went(await cardAsks(w, await plainCard(w, 'Tank again'), { ask: 'Should we empty the old rain tank by the gate: which day?', picks: D.picks }))
    went(await cardAsks(w, id, { ask: 'Who sharpens the scythe?', picks: ['The smith', 'Ann does'] }))
    const gate = await node('Gate')
    refused(await cardAsks(gate, await plainCard(gate, 'By the gate'), D), D.picks[0])
  })

  // 2026-12-27: words he writes under a decision put it behind him on that card; the agent answers him first, and asks
  // again when it still needs his pick. That second ask is a new one, never one he answered.
  it.each([
    ['its own card', false],
    ['another card of the task', true],
  ])('he wrote words that pick nothing and the agent answered him: %s asks the decision again at once', async (_where, beside) => {
    const WORDS = 'wait, let me look at both of them first'
    const D: Decision = { ask: `Which barrow carries the gravel${beside ? ' to the pond' : ''}?`, picks: ['The steel barrow', 'The wooden barrow'] }
    const { w, id } = await answered(beside ? 'Pond gravel' : 'Gravel', D, WORDS)
    expect(asksHim(await cardOf(w, id)), 'the decision is behind him on that card').toBe(false)
    const on = beside ? await plainCard(w, 'The barrows') : id
    went(await cardAsks(w, on, D))
    expect(asksHim(await cardOf(w, on))).toBe(true)
  })

  it('not before the task answered him: its report that asks again is refused, and goes through once it has', async () => {
    const WORDS = 'wait, let me look at both of them first'
    const D: Decision = { ask: 'Which barrow carries the bark?', picks: ['The steel barrow', 'The wooden barrow'] }
    const { w, id } = await answered('Bark', D, WORDS, true)
    refused(await reportAsks(w, D), WORDS)
    await acts(w, id)
    went(await reportAsks(w, D))
  })

  it('words under a question that offered no choices are his answer: the task that asks it again is refused', async () => {
    const D: Decision = { ask: 'What name goes on the garden plaque?', picks: [] }
    const { w } = await answered('Plaque', D, 'Rose Garden')
    refused(await cardAsks(w, await plainCard(w, 'The engraver'), D), 'Rose Garden')
  })

  it('another task that asks it is told once what he wrote, and decides itself whether to ask', async () => {
    const WORDS = 'wait, let me look at both of them first'
    const D: Decision = { ask: 'Which barrow carries the sand?', picks: ['The steel barrow', 'The wooden barrow'] }
    await answered('Sand', D, WORDS)
    const other = await node('Barrows')
    const card = await plainCard(other, 'The barrow shed')
    const first = await cardAsks(other, card, D)
    refused(first, WORDS)
    expect(JSON.parse(first.text).error.message).toContain(`he wrote "${WORDS}"`)
    went(await cardAsks(other, card, D))
  })

  it('his words that end as a question answer nothing', async () => {
    const D: Decision = { ask: 'Which shed gets the new roof felt?', picks: ['The tool shed', 'The wood shed'] }
    await answered('Roof felt', D, 'Which one leaks more?', true)
    // Its own cards wait for the answer to his question first (thread-return.ts), so another task asks.
    const other = await node('Roof')
    went(await cardAsks(other, await plainCard(other, 'Wood shed'), D))
  })

  it('a pick he took back is no answer', async () => {
    const D: Decision = { ask: 'What goes on the south wall trellis?', picks: ['The climbing rose', 'Runner beans'] }
    const { w, id } = await answered('Trellis', D, undefined, true)
    const key = (await stored(w, id)).messages.at(-1)!.key!
    const gone = await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${key}`)
    expect(gone.status, gone.text).toBe(200)
    await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.delivery?.withdrawn).toBe(true), { timeout: 15_000, interval: 100 })
    const other = await node('Wall')
    const r = await cardAsks(other, await plainCard(other, 'South wall'), D)
    expect(r.text).not.toMatch(/he (?:chose|wrote) /)
    went(await cardAsks(w, id, D))
  })

  it('a pick with words of his beside it is his answer', async () => {
    const D: Decision = { ask: 'Which gravel goes on the path?', picks: ['The grey gravel', 'The white gravel'] }
    await answered('Gravel', D, `${D.picks[0]}\nonly on the front half`)
    const mixed: Decision = { ask: D.ask, picks: [D.picks[0], 'Bark chips'] }
    refused(await reportAsks(await node('Path'), mixed), D.picks[0])
    // A card is held against the same choices alone (2026-12-26): his choice beside a new one is another decision there.
    const edge = await node('Path edge')
    refused(await cardAsks(edge, await plainCard(edge, 'Edge'), D), D.picks[0])
    went(await cardAsks(edge, await plainCard(edge, 'Edge again'), mixed))
  })
})

/** The conditions changed after he answered: the task asks the same decision again all the same, so his old answer is void. */
describe('a decision he answered, asked again all the same, waits on him', () => {
  const REASON = { same_ask_reason: 'What he chose broke this morning, so the choice is open again.' }
  /** The task puts it on another card of its own: told once what he chose, then written (a card takes no reason, a report does). */
  async function cardAsksAnew(w: Node, id: string, d: Decision): Promise<void> {
    refused(await cardAsks(w, id, d), d.picks[0])
    went(await cardAsks(w, id, d))
  }
  /** What the turn-end door asks the session when its report asks `d` (nothing: it is stored as said). */
  async function askedAtTurnEnd(w: Node, d: Decision, prev: StatusReport | null = null): Promise<string[]> {
    const asked: string[] = []
    const report = { state: 'needs', ask: d.ask, ask_kind: 'single', ask_options: d.picks.map((label) => ({ label })), at: new Date().toISOString() } as StatusReport
    const out = await askAgainIfRepeat({ sessionId: w.sid, taskId: w.id, report, answer: '', prompt: 'Where does this task stand?', prev, ask: async (q) => { asked.push(q); return '' }, read: () => null })
    expect(out?.report.ask).toBe(d.ask)
    return asked
  }

  it('another task that asks it is told where it is asked now, never his old choice', async () => {
    const D: Decision = { ask: 'Which hose goes to the lower garden beds this month?', picks: ['The long green one', 'The short one'] }
    const { w } = await answered('Hoses', D)
    const again = await plainCard(w, 'Hose burst')
    await cardAsksAnew(w, again, D)
    const r = await reportAsks(await node('Lower beds'), D)
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain('The user is already asked this on the card')
    expect(r.text).toContain(again)
    expect(r.text).not.toMatch(/he (?:chose|wrote) /)
    // A card is written beside one that still waits on him (2026-12-26).
    const upper = await node('Upper beds')
    went(await cardAsks(upper, await plainCard(upper, 'Water for the beds'), D))
    // His next answer is the one told.
    await pick(w, again, D.picks[1])
    const side = await node('Side beds')
    refused(await cardAsks(side, await plainCard(side, 'Water beside the beds'), D), `he chose \\"${D.picks[1]}`)
  })

  it('the turn that put it up is not asked about it at its end', async () => {
    const D: Decision = { ask: 'Which net covers the cherry tree this summer?', picks: ['The fine net', 'The old fruit net'] }
    const { w } = await answered('Cherries', D)
    const again = await plainCard(w, 'The net tore')
    await cardAsksAnew(w, again, D)
    expect(asksHim(await cardOf(w, again))).toBe(true)
    expect(await askedAtTurnEnd(w, D)).toEqual([])
  })

  it('nor one put up in its report', async () => {
    const D: Decision = { ask: 'Which lamp lights the potting bench this winter?', picks: ['The desk lamp', 'A new strip light'] }
    const { w } = await answered('Potting bench', D)
    const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: D.ask, ask_more: REPLY, ask_kind: 'single', ask_options: D.picks, ...KIND, ...REASON }, w.sid)
    went(r)
    expect(await askedAtTurnEnd(w, D, (await getTask(w.id)).status_report)).toEqual([])
  })

  it('the control: with nothing asked since, the turn\'s end asks the session once more', async () => {
    const D: Decision = { ask: 'Which twine ties up the climbing beans?', picks: ['The green twine', 'The jute'] }
    const { w } = await answered('Beans', D)
    const asked = await askedAtTurnEnd(w, D)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain(`he chose "${D.picks[0]}"`)
  })
})

/** A choice on `on`'s Board that asks `d`, about `about` when that is another task. */
const boardAsks = (on: Node, d: Decision, about?: Node): Promise<Answer> => call('PUT', `/api/v1/tasks/${on.id}/board`,
  { html: `<html><body><walnut-choice id="c1" title="${d.ask}" options="${d.picks.map((label, i) => `o${i}:${label}`).join(',')}"${about ? ` task="${about.id}"` : ''}></walnut-choice></body></html>` }, on.sid)

describe('a choice on a Board that asks a decision he answered', () => {
  it('is refused on the task\'s own Board, word for word; other choices, or sent again, go through', async () => {
    const D: Decision = { ask: 'Which seeds go in the cold frame this week?', picks: ['The lettuce', 'The spinach'] }
    const { w } = await answered('Cold frame', D)
    went(await boardAsks(w, { ask: D.ask, picks: ['The radishes', 'Nothing yet'] }))
    went(await call('PUT', `/api/v1/tasks/${w.id}/board`, { html: '<html><body><p>No choice</p></body></html>' }, w.sid))
    refused(await boardAsks(w, D), D.picks[0])
    went(await boardAsks(w, D))
  })
})

/** One task writes for another: who reads the refusal is not whose answer it is. */
describe('what he answered a private task, told to another task that writes about it', () => {
  const WORDS = 'Rosebud, and tell nobody'
  /** A task under the private mark that asked `d` on a card of title `title` and has his own words. */
  async function secret(title: string, d: Decision): Promise<{ w: Node; id: string }> {
    const made = await answered(title, d, WORDS)
    await updateTaskRaw(made.w.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } } as never, { source: 'test' })
    await goesOn(made.w)
    return made
  }
  /** Refused, with the ids and the call that reads the card, and none of the words. */
  function byIds(r: Answer, t: { w: Node; id: string }, title: string, d: Decision): void {
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain('same_ask')
    expect(JSON.parse(r.text).error.message).toContain(`on the card ${t.id} of the task ${t.w.id}`)
    expect(JSON.parse(r.text).error.message).toContain(`(thread_get {"id":"${t.id}","task":"${t.w.id}"} reads it)`)
    for (const word of [WORDS, title, d.ask]) expect(r.text).not.toContain(word)
  }

  it('a choice on another task\'s Board names it by its ids; the task itself, which read his words, asks again at once', async () => {
    const D: Decision = { ask: 'What name goes on the hidden plaque?', picks: ['The old name', 'No name'] }
    const t = await secret('Plaque bed', D)
    byIds(await boardAsks(await node('Path plan'), D, t.w), t, 'Plaque bed', D)
    // His words pick neither choice: the task he wrote them to is not turned away (2026-12-27).
    went(await cardAsks(t.w, await plainCard(t.w, 'Engraver'), D))
  })

  it('so does a report another task writes for it', async () => {
    const D: Decision = { ask: 'Which rose stands behind the hidden gate?', picks: ['The white rose', 'The red rose'] }
    const t = await secret('Rose gate', D)
    const other = await node('Rose list')
    byIds(await call('PUT', `/api/v1/tasks/${t.w.id}/report`, { state: 'needs', ask: D.ask, ask_more: REPLY, ask_kind: 'single', ask_options: D.picks, ...KIND }, other.sid), t, 'Rose gate', D)
  })

  it('so does a card another task puts on its Threads', async () => {
    const D: Decision = { ask: 'Which stone marks the hidden path?', picks: ['The flat stone', 'The round stone'] }
    const t = await secret('Stone path', D)
    const other = await node('Stone order')
    byIds(await cardAsks({ id: t.w.id, sid: other.sid }, await plainCard(t.w, 'Stones'), D), t, 'Stone path', D)
  })

  it('without the mark the other task is told his words, as on a card of its own', async () => {
    const D: Decision = { ask: 'What name goes on the front gate plaque?', picks: ['The old name', 'No name'] }
    const t = await answered('Front plaque', D, WORDS)
    refused(await boardAsks(await node('Front plan'), D, t.w), WORDS)
  })
})
