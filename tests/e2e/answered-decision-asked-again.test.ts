/**
 * A decision he answered is asked of him again, word for word, inside one family of tasks (a parent and
 * its subtask, or one task twice). The rule is src/core/ask-repeat.ts (experiment asks_once_across_org).
 *
 *   Shed (parent, Threads on, a session)  ->  Brush (its subtask, Threads on, a session)
 *
 * | row | he answers | then asks | should |
 * |---|---|---|---|
 * | 1  | a card of Shed | the same card | not wait on him again |
 * | 2a | one of two cards of Shed that ask it | (nothing: the other card asked already) | the other stops waiting |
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
 * record), and the rule. A rule that does not hold yet (2a, 6) is `it.fails`: only its own assertion may
 * fail, never the walk. The fix turns each into a plain `it`.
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
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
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

describe('row 2a: two cards of one task ask it and he answers one', () => {
  const D: Decision = { ask: 'Which hook holds the ladder in the garage?', picks: ['The steel hook', 'Two old hooks'] }
  let shed: Node
  let other = ''
  it('the walk: one asks and goes on with a plain answer, so its question stays open; the other asks it too; he picks on the first', async () => {
    shed = await node('Shed')
    const first = await plainCard(shed, 'The ladder')
    other = await plainCard(shed, 'Room in the garage')
    expect((await cardAsks(shed, first, D)).status).toBe(200)
    const plain = await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${first}`, { state: 'answered', reply: 'The hinges are oiled now.' }, shed.sid)
    expect(plain.status, plain.text).toBe(200)
    expect(asksHim(await cardOf(shed, first))).toBe(true)
    const second = await cardAsks(shed, other, D)
    expect(second.status, second.text).toBe(200)
    expect(asksHim(await cardOf(shed, other))).toBe(true)
    await pick(shed, first, D.picks[0])
  })
  it.fails('the other card waits on him no more', async () => {
    expect(asksHim(await cardOf(shed, other))).toBe(false)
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

/** What must stay askable. Each walk picks on the task's own card first, as in row 1. */
describe('a decision he answered can still be asked', () => {
  /** A card of a new task that asked `d` and has his answer: a click on `label`, or his own `words` on the card. */
  async function answered(title: string, d: Decision, words?: string): Promise<{ w: Node; id: string }> {
    const w = await node(title), id = await plainCard(w, title)
    expect((await cardAsks(w, id, d)).status).toBe(200)
    if (words === undefined) await pick(w, id, d.picks[0])
    else {
      await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(asAsked(await cardOf(w, id) as never))?.box) })
      await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), { timeout: 15_000, interval: 100 })
    }
    return { w, id }
  }
  const went = (r: Answer) => expect(r.status, r.text.slice(0, 300)).toBe(200)

  it('sent again as it is, it goes through; his next answer to it is told once more', async () => {
    const D: Decision = { ask: 'Who waters the seedlings this week?', picks: ['Ann waters them', 'The timer does'] }
    const { w, id } = await answered('Seedlings', D)
    refused(await cardAsks(w, id, D), D.picks[0])
    went(await cardAsks(w, id, D))
    expect(asksHim(await cardOf(w, id))).toBe(true)
    await pick(w, id, D.picks[1])
    refused(await cardAsks(w, id, D), D.picks[1])
    went(await cardAsks(w, id, D))
  })

  it('same_ask_reason lets it through at once', async () => {
    const D: Decision = { ask: 'Which hose goes to the lower beds?', picks: ['The long green one', 'The short one'] }
    const { w } = await answered('Hoses', D)
    went(await cardAsks(w, await plainCard(w, 'Hose burst'), D, { same_ask_reason: 'The long hose he chose burst this morning, so the choice is open again.' }))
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

  it('his words that end as a question answer nothing', async () => {
    const D: Decision = { ask: 'Which shed gets the new roof felt?', picks: ['The tool shed', 'The wood shed'] }
    await answered('Roof felt', D, 'Which one leaks more?')
    // Its own cards wait for the answer to his question first (thread-return.ts), so another task asks.
    const other = await node('Roof')
    went(await cardAsks(other, await plainCard(other, 'Wood shed'), D))
  })

  it('a pick he took back is no answer', async () => {
    const D: Decision = { ask: 'What goes on the south wall trellis?', picks: ['The climbing rose', 'Runner beans'] }
    const { w, id } = await answered('Trellis', D)
    const key = (await stored(w, id)).messages.at(-1)!.key!
    const gone = await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${key}`)
    expect(gone.status, gone.text).toBe(200)
    await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.delivery?.withdrawn).toBe(true), { timeout: 15_000, interval: 100 })
    const other = await node('Wall')
    const r = await cardAsks(other, await plainCard(other, 'South wall'), D)
    expect(r.text).not.toContain('he chose')
    went(await cardAsks(w, id, D))
  })

  it('a pick with words of his beside it is his answer', async () => {
    const D: Decision = { ask: 'Which gravel goes on the path?', picks: ['The grey gravel', 'The white gravel'] }
    await answered('Gravel', D, `${D.picks[0]}\nonly on the front half`)
    const other = await node('Path')
    refused(await cardAsks(other, await plainCard(other, 'Path edge'), { ask: D.ask, picks: [D.picks[0], 'Bark chips'] }), D.picks[0])
  })
})
