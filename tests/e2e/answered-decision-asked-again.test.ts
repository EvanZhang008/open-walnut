/**
 * An answered decision is asked again, word for word, inside one family of tasks (a parent and
 * its subtask, or one task twice). Words alone never turn a question away, because equal words can
 * belong to different decisions: it is written at once and waits on the user. Only a report that names
 * the decision by its id is told once what was chosen (src/core/ask-repeat.ts, experiment asks_once_across_org).
 *
 *   Shed (parent, Threads on, a session)  ->  Brush (its subtask, Threads on, a session)
 *
 * What still holds with no word read is walked here too: an answered card that asks the same again before
 * its task replied, a second card already asking it at answer time, and a card that names the subtask asking it (ask_owner).
 *
 * A pick is what the page sends for a click on an option (web thread-card-answer.tsx useThreadChoice,
 * thread-follow-up-send.ts threadFollowUp): the socket's `session:send` into the task's own session, the
 * label as its words, with the card's `threadId` and nothing of the decision. What an answer ends
 * beside that second card is in answered-decision-twins.test.ts.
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
import { getQueue, markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { choiceReadsNow } from '../../src/core/org/choice-reads-switch.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { validReplies } from '../../src/core/org/thread-requests.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { askAgainIfRepeat, asksOnceOn } from '../../src/core/ask-repeat.js'
import { shareDecision } from '../helpers/share-decision.js'
import type { StatusReport } from '../../src/core/user-status.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The door needs it before the rain on Friday. I take the first one unless you say otherwise.'
/** The switches these rows need of the ones he has on. */
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true,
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
const reportAsks = (w: Node, d: Decision, more: object = {}, by = w): Promise<Answer> =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND, ...more }, by.sid)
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

/** The write was refused as a decision he answered already, naming his choice. */
function refused(r: Answer, chose: string): void {
  expect(r.status, r.text.slice(0, 200)).toBe(409)
  expect(r.text).toContain('same_ask')
  expect(r.text).toContain(chose)
}
/** The write went through, and nothing in its answer says he answered or is asked it already. */
function went(r: Answer): void {
  expect(r.status, r.text.slice(0, 300)).toBe(200)
  expect(r.text).not.toMatch(/already (?:answered|asked)/)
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
  let second: Answer | undefined, shed: Node, other = ''
  it('the walk: a card asks, he picks, another card asks', async () => {
    shed = await node('Shed')
    const first = await plainCard(shed, 'The swing')
    expect((await cardAsks(shed, first, D)).status).toBe(200)
    await pick(shed, first, D.picks[0])
    second = await cardAsks(shed, other = await plainCard(shed, 'Rope to buy'), D)
  })
  // Whether two cards ask one thing is for the agent to say: no words are compared across cards (2026-12-28).
  it('it goes up: he is asked there', async () => {
    expect(second, 'the walk before this one').toBeDefined()
    went(second!)
    expect(asksHim(await cardOf(shed, other))).toBe(true)
  })
})

describe('the same question word for word goes through at once', () => {
  /** A card of `w` that asks it, written and waiting on him. */
  async function waits(w: Node, title: string, d: Decision): Promise<string> {
    const id = await plainCard(w, title)
    went(await cardAsks(w, id, d))
    expect(asksHim(await cardOf(w, id))).toBe(true)
    return id
  }
  it('he answered the parent: the subtask asks in its report', async () => {
    const D: Decision = { ask: 'Which seeds go into the long raised bed?', picks: ['Carrots and dill', 'Only onions'] }
    const shed = await node('Shed')
    const brush = await node('Brush', shed.id)
    await pick(shed, await waits(shed, 'The raised bed', D), D.picks[0])
    went(await reportAsks(brush, D))
    await reportCard(brush, D)
  })
  it('he answered the card of the subtask\'s report: a card of the parent asks, a new one and one that waited on him for another thing', async () => {
    const D: Decision = { ask: 'When does the new gate get its lock?', picks: ['On Monday', 'After the paint'] }
    const OTHER: Decision = { ask: 'Which hinge goes on the cold frame lid?', picks: ['Brass', 'Steel'] }
    const shed = await node('Shed')
    const lock = await node('Lock', shed.id)
    went(await reportAsks(lock, D))
    await pick(lock, (await reportCard(lock, D)).id, D.picks[0])
    await goesOn(lock)
    await waits(shed, 'The garden gate', D)
    const waiting = await waits(shed, 'The cold frame', OTHER)
    went(await cardAsks(shed, waiting, D))
    expect((await stored(shed, waiting)).ask).toBe(D.ask)
  })
  it('he answered the subtask\'s card from the parent\'s view: the parent asks', async () => {
    const D: Decision = { ask: 'Who brings the ladder back to the neighbours?', picks: ['Tom does', 'The delivery van'] }
    const shed = await node('Shed')
    const ladder = await node('Ladder', shed.id)
    const id = await waits(ladder, 'The borrowed ladder', D)
    const pressed = await call('POST', `/api/v1/tasks/${shed.id}/threads`, { text: D.picks[0], thread: id, ask_id: (await cardOf(ladder, id)).askId })
    expect(pressed.status, pressed.text).toBeLessThan(300)
    await waits(shed, 'What we borrowed', D)
  })
  it('the task answered him on that card: that card, and a choice on its Board ask again', async () => {
    const D: Decision = { ask: 'Who waters the seedlings this week?', picks: ['Ann waters them', 'The timer does'] }
    const { w, id } = await answered('Seedlings', D)
    went(await cardAsks(w, id, D))
    expect(asksHim(await cardOf(w, id))).toBe(true)
    await pick(w, id, D.picks[1])
    await acts(w, id)
    went(await boardAsks(w, D))
  })
})

describe('he answered the subtask, and the parent\'s card names it', () => {
  const D: Decision = { ask: 'Which wood is the new garden bench made of?', picks: ['Larch from the mill', 'The old oak boards'] }
  const PAINT: Decision = { ask: 'Which paint for the shed door?', picks: ['The green one', 'The grey one'] }
  /** The subtask's question, which he ended on its card, off its report. */
  async function ended(closes: boolean): Promise<{ shed: Node; bench: Node; decision: string }> {
    const shed = await node('Shed'), bench = await node('Bench', shed.id)
    expect((await reportAsks(bench, D)).status).toBe(200)
    const asking = (await reportCard(bench, D)).id, decision = (await getTask(bench.id)).status_report!.ask_id!
    if (closes) went(await call('PATCH', `/api/v1/tasks/${bench.id}/threads/${asking}`, { close: 'dropped' })); else await pick(bench, asking, D.picks[0])
    await vi.waitFor(async () => { await settleUserStatusSync(); await syncUserStatuses(new Set([bench.id])); expect((await getTask(bench.id)).status_report?.ask).toBeUndefined() }, { timeout: 15_000, interval: 100 })
    return { shed, bench, decision }
  }
  it('the subtask is private and kept from it: the refusal names the ended question by its id, and says none of its words', async () => {
    const { shed, bench } = await ended(false), id = await plainCard(shed, 'The shed door'), askId = (await getTask(bench.id)).status_report!.last_ask!.id!
    await updateTaskRaw(bench.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: new Date().toISOString() } } as never, { source: 'test' })
    const r = await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${id}`, { ask_owner: bench.id }, shed.sid)
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain(askId)
    for (const words of ['garden bench made of', ...D.picks]) expect(r.text).not.toContain(words)
  })
  it('the subtask is private and kept from it: the line of the write that links it names the question by its id, and says none of its words', async () => {
    const shed = await node('Shed'), bench = await node('Bench', shed.id)
    expect((await reportAsks(bench, D)).status).toBe(200)
    await reportCard(bench, D)
    const id = await plainCard(shed, 'The shed door')
    await updateTaskRaw(bench.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: new Date().toISOString() } } as never, { source: 'test' })
    const r = await cardAsks(shed, id, PAINT, { ask_owner: bench.id }), note = (JSON.parse(r.text) as { card_note?: string }).card_note ?? ''
    went(r)
    expect(note).toContain(`Linked to the question ${(await getTask(bench.id)).status_report!.ask_id} of ${bench.id}.`)
    for (const words of ['garden bench made of', ...D.picks]) expect(r.text).not.toContain(words)
  })
  it('it named the task while that one asked: the card stays pending and says where it is decided', async () => {
    const shed = await node('Shed'), bench = await node('Bench', shed.id)
    expect((await reportAsks(bench, D)).status).toBe(200)
    const asking = (await reportCard(bench, D)).id, id = await plainCard(shed, 'The garden bench')
    went(await cardAsks(shed, id, D, { ask_owner: bench.id }))
    await pick(bench, asking, D.picks[0])
    const card = await cardOf(shed, id)
    expect(asksHim(card)).toBe(false)
    expect(card).toMatchObject({ state: 'pending', askedIn: { task: bench.id, ask: D.ask } })
    // The subtask reports again and asks nothing: he is not asked on the card.
    await goesOn(bench)
    expect(asksHim(await cardOf(shed, id))).toBe(false)
  })
  const settle = async (...ws: Node[]): Promise<void> => { for (let i = 0; i < 4; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set(ws.map((w) => w.id))); await settleUserStatusSync() } }
  /** The card of the lead named the subtask while that one asked. */
  async function named(): Promise<{ shed: Node; bench: Node; id: string; asking: string }> {
    const shed = await node('Shed'), bench = await node('Bench', shed.id)
    expect((await reportAsks(bench, D)).status).toBe(200)
    const asking = (await reportCard(bench, D)).id, id = await plainCard(shed, 'The garden bench')
    went(await cardAsks(shed, id, D, { ask_owner: bench.id }))
    await pick(bench, asking, D.picks[0]); await settle(shed, bench)
    expect(asksHim(await cardOf(shed, id))).toBe(false)
    return { shed, bench, id, asking }
  }
  it('he takes his answer back: one card asks him, the subtask\'s own', async () => {
    const { shed, bench, id, asking } = await named()
    went(await call('DELETE', `/api/v1/sessions/${bench.sid}/queue/${(await stored(bench, asking)).messages.at(-1)!.key!}`)); await settle(shed, bench)
    expect([asksHim(await cardOf(bench, asking)), asksHim(await cardOf(shed, id))]).toEqual([true, false])
    await pick(bench, asking, D.picks[1]); await settle(shed, bench)
    expect([asksHim(await cardOf(bench, asking)), asksHim(await cardOf(shed, id))], 'answered again').toEqual([false, false])
  })
  it('the subtask asks another thing next: the card does not ask him again what he answered', async () => {
    const { shed, bench, id } = await named()
    await taken(bench)
    went(await reportAsks(bench, { ask: 'Which side of the path does the bench stand on?', picks: ['The left side', 'The right side'] })); await settle(shed, bench)
    expect(asksHim(await cardOf(shed, id))).toBe(false)
  })
  it('the write that links it says once which question it stands for, and the link comes off when that is another one', async () => {
    const shed = await node('Shed'), bench = await node('Bench', shed.id)
    expect((await reportAsks(bench, D)).status).toBe(200)
    await reportCard(bench, D)
    const id = await plainCard(shed, 'The shed door'), said = (r: Answer) => { went(r); return (JSON.parse(r.text) as { card_note?: string }).card_note ?? '' }
    expect(said(await cardAsks(shed, id, PAINT, { ask_owner: bench.id }))).toContain(`"${D.ask}"`)
    expect(said(await cardAsks(shed, id, PAINT, { ask_owner: bench.id }))).not.toContain(D.ask)
    expect(asksHim(await cardOf(shed, id))).toBe(false)
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${id}`, { ask_owner: '' }, shed.sid))
    expect(asksHim(await cardOf(shed, id))).toBe(true)
  })
  it('it names an ended question by its id and asks another thing in the same write: he is asked that one, no link is made, and the answer says so', async () => {
    for (const next of [false, true]) {
      const { shed, bench, decision } = await ended(false), id = await plainCard(shed, 'The shed door')
      if (next) { await taken(bench); went(await reportAsks(bench, { ask: 'Which side of the path does the bench stand on?', picks: ['The left side', 'The right side'] })) }
      const r = await cardAsks(shed, id, PAINT, { ask_owner: bench.id, decision }); went(r)
      expect((JSON.parse(r.text) as { card_note?: string }).card_note).toContain(`The link to ${decision} was not made`)
      await settle(shed, bench)
      const card = await cardOf(shed, id)
      expect([asksHim(card), !!card.askOwner], next ? 'the task asks another thing now' : 'the task asks nothing now').toEqual([true, false])
    }
  })
  it('linked after he answered, by the id the refusal names: the card is settled there', async () => {
    const { shed, bench } = await ended(false), id = await plainCard(shed, 'The garden bench')
    went(await cardAsks(shed, id, D))
    const link = (more: object) => call('PATCH', `/api/v1/tasks/${shed.id}/threads/${id}`, { ask_owner: bench.id, ...more }, shed.sid)
    const no = await link({}), decision = /decision=\\"(ask-[a-z0-9]+)/.exec(no.text)?.[1]
    expect([no.status, !!decision], no.text).toEqual([409, true])
    went(await link({ decision })); await settle(shed, bench)
    expect(await cardOf(shed, id)).toMatchObject({ state: 'pending', askedIn: { task: bench.id, answered: true } })
  })
  it.each([
    ['another question, and he answered the subtask', PAINT, false], ['another question, and he closed the subtask\'s card', PAINT, true], ['the same words, and no id says it is that question', D, false],
  ])('it asks %s: naming the task is refused with the question he ended there, and the card goes on asking him', async (_what, asks, closes) => {
    const { shed, bench } = await ended(closes), id = await plainCard(shed, 'The shed door')
    went(await cardAsks(shed, id, asks))
    const r = await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${id}`, { ask_owner: bench.id }, shed.sid)
    expect(r.status, r.text).toBe(409)
    expect(r.text).toContain(D.ask)
    for (let i = 0; i < 2; i++) { await syncUserStatuses(new Set([shed.id, bench.id])); await settleUserStatusSync() }
    const card = await cardOf(shed, id)
    expect(asksHim(card)).toBe(true)
    expect(card).not.toHaveProperty('askedIn')
  })
})

/** The task answers him on the card he wrote on: until it has, no card of its own asks him anything again (thread-return.ts). */
const acts = async (w: Node, id: string): Promise<void> => went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'answered', reply: `I do as you said (${n += 1}).` }, w.sid))

/** What is kept as said to his newest line on the card. */
const underHis = async (w: Node, id: string): Promise<string[]> => validReplies(((await stored(w, id)).messages.at(-1) as { replies?: unknown }).replies).filter((x) => !x.noAnswer).map((x) => x.text)

/** The task's session takes what waits in its queue, as its CLI does: no turn runs in this file. */
const taken = async (w: Node): Promise<void> => { const rows = await markProcessing(w.sid); await removeProcessed(w.sid, rows.map((r) => r.id)) }

/** A card of a new task that asked `d` and has his answer: a click on the first choice, or his own `words` on the card. `unread`: the task has not answered him there. */
async function answered(title: string, d: Decision, words?: string, unread = false): Promise<{ w: Node; id: string; askId: string }> {
  const w = await node(title), id = await plainCard(w, title)
  expect((await cardAsks(w, id, d)).status).toBe(200)
  const askId = (await stored(w, id)).askId!
  expect(askId).toMatch(/^ask-/)
  if (words === undefined) await pick(w, id, d.picks[0])
  else {
    await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(asAsked(await cardOf(w, id) as never))?.box) })
    await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), { timeout: 15_000, interval: 100 })
  }
  if (!unread) { await taken(w); await acts(w, id) }
  return { w, id, askId }
}

describe('words of his that pick nothing', () => {
  // Words written under a decision settle it on that card, even when they pick no option; the agent replies first, and
  // asks again when it still needs a pick. That second ask is a new one, so it never counts as already answered.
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

  // The message is still in the queue: an answer to it must count.
  it('his words still wait in the queue: its own card is refused with them whole, and the answer that follows lets the decision through', async () => {
    const WORDS = 'wait, let me look at both of them first, the one by the shed has a loose wheel and I would rather not push it uphill'
    const D: Decision = { ask: 'Which cart carries the sand?', picks: ['The steel cart', 'The wooden cart'] }
    const { w, id } = await answered('Sand', D, WORDS, true)
    const unseen = await getQueue(w.sid)
    expect(unseen).toHaveLength(1)
    const no = await cardAsks(w, id, D)
    expect(no.status, no.text).toBe(409)
    const said = JSON.parse(no.text).error.message as string
    expect(said).toContain(WORDS)
    expect(said).toMatch(/request=\\?"#\d+/)
    await acts(w, id)
    expect(await underHis(w, id)).toEqual([expect.stringContaining('I do as you said')])
    went(await cardAsks(w, id, D))
    expect(asksHim(await cardOf(w, id))).toBe(true)
    expect(await getQueue(w.sid)).toEqual(unseen)
  })

  it('his words still wait in the queue: another card of the task asks him, and they still wait for an answer', async () => {
    const D: Decision = { ask: 'Which cart carries the sand to the pond?', picks: ['The steel cart', 'The wooden cart'] }
    const { w, id } = await answered('Pond sand', D, 'wait, the one by the pond has a loose wheel', true)
    const on = await plainCard(w, 'The carts'), unseen = await getQueue(w.sid)
    expect(unseen).toHaveLength(1)
    went(await cardAsks(w, on, D))
    expect(asksHim(await cardOf(w, on))).toBe(true)
    expect(await underHis(w, id)).toEqual([])
    expect(await getQueue(w.sid)).toEqual(unseen)
  })

  it('an answer written before the task has his words does not count, and says nothing of them', async () => {
    const WORDS = 'wait, let me look at both of them first'
    const D: Decision = { ask: 'Which rake clears the moss?', picks: ['The spring rake', 'The iron rake'] }
    const { w, id } = await answered('Moss', D, WORDS, true)
    await acts(w, id)
    expect(await underHis(w, id)).toEqual([])
    expect((await cardAsks(w, id, D)).status).toBe(409)
  })

  it('another task that names the decision is told once what he wrote, and decides itself whether to ask', async () => {
    const WORDS = 'wait, let me look at both of them first'
    const D: Decision = { ask: 'Which barrow carries the sand?', picks: ['The steel barrow', 'The wooden barrow'] }
    const { askId } = await answered('Sand', D, WORDS)
    const other = await node('Barrows')
    const first = await reportAsks(other, D, { ask_id: askId })
    refused(first, WORDS)
    expect(JSON.parse(first.text).error.message).toContain(`he wrote "${WORDS}"`)
    went(await reportAsks(other, D, { ask_id: askId }))
  })
})

describe('a report that names the decision he answered', () => {
  /** What the turn-end door asks the session when its report asks `d`, naming `askId` (nothing: it is stored as said, but for a question whose answer `stands`, which is taken off). */
  async function askedAtTurnEnd(w: Node, d: Decision, askId: string, prev: StatusReport | null = null, stands = false): Promise<string[]> {
    const asked: string[] = []
    const report = { state: 'needs', ask: d.ask, ask_id: askId, ask_kind: 'single', ask_options: d.picks.map((label) => ({ label })), at: new Date().toISOString() } as StatusReport
    const out = await askAgainIfRepeat({ sessionId: w.sid, taskId: w.id, report, answer: '', prompt: 'Where does this task stand?', prev, ask: async (q) => { asked.push(q); return '' }, read: () => null })
    expect(out?.report.ask).toBe(stands ? undefined : d.ask)
    return asked
  }
  const names = (id: string) => ({ ask_id: id })

  it('is refused every time naming his choice, by another task and by the task he answered; same_ask_reason alone lets it through', async () => {
    const D: Decision = { ask: 'Which hose goes to the lower beds?', picks: ['The long green one', 'The short one'] }
    const { w, askId } = await answered('Hoses', D)
    went(await reportAsks(await node('Upper beds'), D, { ...names(askId), same_ask_reason: 'What he chose broke this morning, so the choice is open again.' }))
    // The task he answered last: its question let through asks him anew, and that answer is void for everyone.
    for (const who of [await node('Lower beds'), w]) {
      refused(await reportAsks(who, D, names(askId)), D.picks[0])
      refused(await reportAsks(who, D, names(askId)), D.picks[0])
      went(await reportAsks(who, D, { ...names(askId), same_ask_reason: 'What he chose broke this morning, so the choice is open again.' }))
    }
  })

  it('at its turn\'s end the session is asked once more', async () => {
    const D: Decision = { ask: 'Which twine ties up the climbing beans?', picks: ['The green twine', 'The jute'] }
    const { w, askId } = await answered('Beans', D)
    const asked = await askedAtTurnEnd(w, D, askId, null, true)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain(`he chose "${D.picks[0]}"`)
  })

  it('at a turn\'s end words of his that pick nothing leave the question of another task as it said it, with no second answer to read', async () => {
    const D: Decision = { ask: 'Which twine ties up the sweet peas?', picks: ['The green twine', 'The jute'] }
    const { askId } = await answered('Sweet peas', D, 'wait, let me look at both of them first')
    expect(await askedAtTurnEnd(await node('Peas'), D, askId)).toHaveLength(1)
  })

  it('a pick he took back is no answer', async () => {
    const D: Decision = { ask: 'What goes on the south wall trellis?', picks: ['The climbing rose', 'Runner beans'] }
    const { w, id, askId } = await answered('Trellis', D, undefined, true)
    const key = (await stored(w, id)).messages.at(-1)!.key!
    const gone = await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${key}`)
    expect(gone.status, gone.text).toBe(200)
    await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.delivery?.withdrawn).toBe(true), { timeout: 15_000, interval: 100 })
    went(await reportAsks(await node('Wall'), D, names(askId)))
  })

  it('asked again all the same on another card of that task, or in its report, his old answer is void: nobody is told it', async () => {
    const D: Decision = { ask: 'Which net covers the cherry tree this summer?', picks: ['The fine net', 'The old fruit net'] }
    const { w, askId } = await answered('Cherries', D)
    const again = await plainCard(w, 'The net tore')
    went(await cardAsks(w, again, D))
    expect(asksHim(await cardOf(w, again))).toBe(true)
    expect(await askedAtTurnEnd(w, D, askId)).toEqual([])
    went(await reportAsks(await node('Plum tree'), D, names(askId)))
    const lamp: Decision = { ask: 'Which lamp lights the potting bench this winter?', picks: ['The desk lamp', 'A new strip light'] }
    const bench = await answered('Potting bench', lamp)
    went(await reportAsks(bench.w, lamp, { ...names(bench.askId), same_ask_reason: 'The lamp he chose broke, so the choice is open again.' }))
    expect(await askedAtTurnEnd(bench.w, lamp, bench.askId, (await getTask(bench.w.id)).status_report)).toEqual([])
  })
})

/** A choice on `on`'s Board that asks `d`, about `about` when that is another task. */
const boardAsks = (on: Node, d: Decision, about?: Node): Promise<Answer> => call('PUT', `/api/v1/tasks/${on.id}/board`,
  { html: `<html><body><walnut-choice id="c1" title="${d.ask}" options="${d.picks.map((label, i) => `o${i}:${label}`).join(',')}"${about ? ` task="${about.id}"` : ''}></walnut-choice></body></html>` }, on.sid)

/** One task writes for another: who reads the refusal is not whose answer it is. */
describe('what he answered a private task, told to another task that writes about it', () => {
  const WORDS = 'Rosebud, and tell nobody'
  it('a report another task writes for it, naming that decision, is refused with the ids and the call that reads the card, and none of the words', async () => {
    const D: Decision = { ask: 'Which rose stands behind the hidden gate?', picks: ['The white rose', 'The red rose'] }
    const t = await answered('Rose gate', D, WORDS)
    await updateTaskRaw(t.w.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } } as never, { source: 'test' })
    await goesOn(t.w)
    const r = await reportAsks(t.w, D, { ask_id: t.askId }, await node('Rose list'))
    expect(r.status, r.text).toBe(409)
    const { message } = (JSON.parse(r.text) as { error: { message: string } }).error
    expect(message).toContain(`on the card ${t.id} of the task ${t.w.id}`)
    expect(message).toContain(`(thread_get {"id":"${t.id}","task":"${t.w.id}"} reads it)`)
    for (const word of [WORDS, 'Rose gate', D.ask]) expect(r.text).not.toContain(word)
  })

  it('without the mark the other task is told his words, as on a card of its own', async () => {
    const D: Decision = { ask: 'What name goes on the front gate plaque?', picks: ['The old name', 'No name'] }
    const t = await answered('Front plaque', D, WORDS)
    refused(await reportAsks(t.w, D, { ask_id: t.askId }, await node('Front plan')), WORDS)
  })
})
