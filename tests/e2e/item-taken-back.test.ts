/**
 * His answer to a decision letter or a Board choice, taken back before the task read it: it asks him again, on its card with its options,
 * and holds a close as before (src/core/sessions/item-taken-back.ts). Both ways he takes one back: his Delete of the queued
 * row, and a Stop that hands it back to the composer. Kept as given, the letter would ask nobody again.
 *
 * What's real: server, task store, threads store, letters, routes, the socket, the switches, the message queue. Mocked: constants
 * and the Claude CLI (no turn runs; a Stop is the event the engine sends for it). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-item-taken-back-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file takes the queued rows itself, so the server's runner takes none (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (original) => ({
  ...await original<typeof import('../../src/core/session-message-queue.js')>(),
  markProcessing: async () => [],
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { answerLetterAndDeliver } from '../../src/core/human-inbox/letter-ops.js'
import { awaitsUserDecision } from '../../src/core/human-inbox/open-decision.js'
import { answerLetter, getLetter, sendLetter, setArchived } from '../../src/core/human-inbox/store.js'
import { getBoard, setBoardHtml } from '../../src/core/boards/board-store.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { deleteMessage, getQueue, markNextProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import type { AnswerTo } from '../../src/core/sessions/given-back.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true, letters_as_threads: true, brief_off: true,
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }

interface Node { id: string; sid: string; title: string }
interface Answer { status: number; text: string }

let port = 0
let n = 0

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Answer> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const went = (r: Answer): void => expect(r.status, r.text.slice(0, 300)).toBe(200)

async function node(name: string, parent?: string): Promise<Node> {
  n += 1
  const title = `${name} ${n}`
  const made = await call('POST', '/api/tasks', { title, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })
  expect(made.status, made.text).toBeLessThan(300)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-ffffffffffff`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid, title }
}
const cardsOf = async (w: Node): Promise<OrgThread[]> => {
  const r = await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)
  went(r)
  return (JSON.parse(r.text) as { threads: OrgThread[] }).threads
}
const cardOf = async (w: Node, id: string): Promise<OrgThread> => (await cardsOf(w)).find((x) => x.id === id)!
async function send(w: Node, message: string, extra: object = {}): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': BROWSER } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string; payload?: { messageId: string } }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message, ...extra } })))
      ws.on('message', (raw) => {
        const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string; payload?: { messageId: string } }
        if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) }
      })
    })
    expect(answer.ok, answer.error).toBe(true)
    return answer.payload!.messageId
  } finally { ws.close() }
}
const statusOf = async (w: Node) => (await getTask(w.id)).user_status
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: SWITCHES }))
  await vi.waitFor(async () => expect(askThreadsNow() && eachMessageRead() && await asksOnceOn()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const allPasses = async (w: Node): Promise<void> => {
  for (let i = 0; i < 2; i++) { await syncUserStatuses(new Set([w.id])); await runCardAnswers() }
  await syncUserStatuses(new Set([w.id]))
}
/** What his task list says of the task: its state, and each thing it lists under Needs you. */
async function onHim(w: Node): Promise<object> {
  await allPasses(w)
  const s = await statusOf(w)
  return { state: s?.state, asks: (s?.actions ?? []).map((a) => [a.kind, a.id, a.summary]), threads: (s as { threads?: unknown } | undefined)?.threads }
}

const letterOf = (w: Node, subject: string) => sendLetter({ subject, type: 'action_required', markdown: 'A or B?', actions: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], sender: { sessionId: w.sid, taskId: w.id } } as never)
/** The letter's card as his page reads it, once it asks him with its options; `again`: because he took his answer back. */
const asking = (w: Node, letter: string, again = false): Promise<OrgThread> => vi.waitFor(async () => {
  const its = (await cardsOf(w)).filter((t) => t.letter?.id === letter)
  expect(its).toHaveLength(1)
  expect([its[0]!.state, !!its[0]!.closed, its[0]!.letter]).toEqual(['needs', false, { id: letter, task: w.id, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], ...(again ? { again: expect.any(String) } : {}) }])
  return its[0]!
}, SOON)
/** The queue row his answer waits in. */
const queued = (w: Node): Promise<string> => vi.waitFor(async () => { const rows = await getQueue(w.sid); expect(rows).toHaveLength(1); return rows[0]!.id }, SOON)
/** The queued row's own words: his, never the text Walnut wrote around them (sessions/as-sent.ts). */
const handedBack = async (w: Node): Promise<string | undefined> => (await getQueue(w.sid))[0]?.asSent
/** He answers the letter on its card: a press of A, that press with words of his, or words alone. */
async function answers(w: Node, letter: string, card: OrgThread, how: How): Promise<void> {
  if (how === 'words') {
    await send(w, WORDS, { threadId: card.id, ...boxWire(keptQuestionOf(asAsked(card as never))?.box) })
    await vi.waitFor(async () => expect((await cardOf(w, card.id)).messages.filter((m) => m.text === WORDS)).toHaveLength(1), SOON)
  }
  else went(await call('POST', `/api/v1/human-inbox/${letter}/answer`, { actionId: 'a', ...(how === 'both' ? { freeText: WORDS } : {}) }))
}
/** He takes it back: his own Delete of the queued row, or a Stop, which the engine tells with this event once the row is off the queue. */
async function takesBack(w: Node, row: string, way: Way): Promise<void> {
  if (way === 'Delete') return went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
  await deleteMessage(w.sid, row)
  bus.emit(EventNames.SESSION_QUEUED_CANCELLED, { sessionId: w.sid, messageIds: [row], messages: [''] }, ['web-ui'], { source: 'test' })
}
type How = 'press' | 'both' | 'words'
type Way = 'Delete' | 'Stop'
const WORDS = 'Two boxes, please.'
const close = (w: Node): Promise<Answer> => call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
const waits = async (letter: string): Promise<boolean> => awaitsUserDecision((await getLetter(letter))!)

describe('an answer to a letter that he takes back before the task read it', () => {
  it.each((['press', 'both', 'words'] as const).flatMap((how) => (['Delete', 'Stop'] as const).map((way) => [how, way] as const)))('%s, by %s: the letter asks him again, once, on its card with its options; the task cannot close; his next answer counts', async (how, way) => {
    const w = await node('Quince'), subject = `Approve the quince order ${how} ${way}`
    const l = await letterOf(w, subject)
    const card = await asking(w, l.id), before = await onHim(w)
    expect(before).toMatchObject({ state: 'needs' })
    await answers(w, l.id, card, how)
    const row = await queued(w)
    expect(await handedBack(w), 'what a Stop gives back to his box, and the waiting row shows').toBe({ press: 'A', both: `A\n${WORDS}`, words: WORDS }[how])
    await vi.waitFor(async () => expect([await waits(l.id), (await cardOf(w, card.id)).letter as unknown]).toMatchObject([false, { done: true }]), SOON)
    await takesBack(w, row, way)
    await vi.waitFor(async () => expect(await waits(l.id)).toBe(true), SOON)
    const again = await asking(w, l.id, true)
    expect([again.id, again.ask, again.askId], 'the same decision, not a new one').toEqual([card.id, card.ask, card.askId])
    expect([asAsked(again as never).state, again.latest, again.reply]).toEqual(['needs', card.latest, card.reply])
    expect(JSON.stringify(again), 'nothing on it says he answered').not.toMatch(/You answered|You wrote back/)
    // What he typed is on the card, and says he took it back.
    if (how === 'words') await vi.waitFor(async () => expect((await cardOf(w, card.id)).messages.filter((m) => m.text === WORDS).map((m) => m.delivery?.withdrawn)).toEqual([true]), SOON)
    await allPasses(w)
    expect(await onHim(w), 'before him as it was').toEqual(before)
    expect((await close(w)).status).toBe(409)
    expect(await getQueue(w.sid), 'and the task hears nothing of it').toHaveLength(0)
    // He picks again: that one stands.
    went(await call('POST', `/api/v1/human-inbox/${l.id}/answer`, { actionId: 'b' }))
    await queued(w)
    await vi.waitFor(async () => expect([await waits(l.id), (await getLetter(l.id))!.answered?.actionId, (await cardOf(w, card.id)).state]).toEqual([false, 'b', 'answered']), SOON)
  })
  it('taken back while its row was only being written down: the same', async () => {
    const w = await node('Medlar'), l = await letterOf(w, 'Approve the medlar order')
    await asking(w, l.id)
    const name = 'test-early-stop'
    bus.subscribe(name, (e) => { const id = (e.data as { messageId?: string }).messageId; if ((e.data as { sessionId?: string }).sessionId === w.sid && id) void takesBack(w, id, 'Stop') }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
    try { await answerLetterAndDeliver(l.id, { actionId: 'a' }) } finally { bus.unsubscribe(name) }
    await vi.waitFor(async () => expect(await waits(l.id)).toBe(true), SOON)
    await asking(w, l.id, true)
  })
  it('put in the archive after he answered: it is back in the inbox and asks', async () => {
    const w = await node('Plum'), l = await letterOf(w, 'Approve the plum order')
    await answers(w, l.id, await asking(w, l.id), 'press')
    const row = await queued(w)
    await setArchived(l.id, true)
    await takesBack(w, row, 'Delete')
    await vi.waitFor(async () => expect([await waits(l.id), (await getLetter(l.id))!.archived]).toEqual([true, false]), SOON)
  })
  it('over the answer a task gave in his place: that one stands again, for its sender has it', async () => {
    const w = await node('Pear'), l = await letterOf(w, 'Approve the pear order')
    await asking(w, l.id)
    await answerLetter(l.id, { actionId: 'b', by: { sessionId: 'lead-pear', taskId: 'task-lead', name: 'Lead' } })
    went(await call('POST', `/api/v1/human-inbox/${l.id}/answer`, { actionId: 'a' }))
    await takesBack(w, await queued(w), 'Delete')
    await vi.waitFor(async () => expect((await getLetter(l.id))!.answered).toMatchObject({ actionId: 'b', by: { taskId: 'task-lead' } }), SOON)
  })
  it('its task closed on that answer is open again, and one that read it keeps it', async () => {
    const w = await node('Damson'), l = await letterOf(w, 'Approve the damson order')
    await answers(w, l.id, await asking(w, l.id), 'press')
    const row = await queued(w)
    went(await close(w))
    await takesBack(w, row, 'Delete')
    await vi.waitFor(async () => expect([await waits(l.id), (await getTask(w.id)).phase]).toEqual([true, 'NEED_ACTION']), SOON)
    const read = await letterOf(w, 'Approve the damson crates')
    await answers(w, read.id, await asking(w, read.id), 'press')
    await queued(w)
    await markNextProcessing(w.sid)
    await removeProcessed(w.sid)
    await allPasses(w)
    expect(await waits(read.id)).toBe(false)
  })
})

describe('an answer to a Board choice that he takes back before the task read it', () => {
  const HTML = '<html><body><walnut-choice id="edge" title="What edges the beds?" options="stone:Stone,wood:Wood"></walnut-choice></body></html>'
  const choice = async (w: Node) => (await getBoard(w.id))?.choices?.edge
  const pick = (w: Node, body: object): Promise<Answer> => call('PUT', `/api/v1/tasks/${w.id}/board/choices/edge`, body)
  const board = async (name: string): Promise<Node> => { const w = await node(name); await setBoardHtml(w.id, HTML, { by: `task:${w.id}` }); return w }
  const card = async (w: Node, state: string): Promise<OrgThread> => vi.waitFor(async () => { const t = (await cardsOf(w)).filter((x) => x.choice?.id === 'edge'); expect(t.map((x) => [x.state, !!x.closed, !!x.choice?.done])).toEqual([[state, false, false]]); return t[0]! }, SOON)
  it.each([['press', { option: 'stone' }, 'Delete'], ['words', { text: 'Stone, but low.' }, 'Stop']] as const)('%s: the choice waits on him again, on the Board and on its card', async (_how, body, way) => {
    const w = await board('Shed'), first = await card(w, 'needs')
    went(await pick(w, body))
    const row = await queued(w)
    expect(await handedBack(w)).toBe('text' in body ? body.text : 'Stone')
    await takesBack(w, row, way)
    await vi.waitFor(async () => expect(await choice(w)).toBeUndefined(), SOON)
    const again = await card(w, 'needs')
    expect([again.id, again.askId, again.reply]).toEqual([first.id, first.askId, first.reply])
    expect(JSON.stringify(again), 'nothing on it says he answered').not.toMatch(/You answered/)
    went(await pick(w, { option: 'wood' }))
    await queued(w)
    expect((await choice(w))?.label).toBe('Wood')
  })
  it('a second pick taken back leaves the one before it, which the task read', async () => {
    const w = await board('Barn')
    await card(w, 'needs')
    went(await pick(w, { option: 'stone' }))
    await queued(w)
    await markNextProcessing(w.sid)
    await removeProcessed(w.sid)
    went(await pick(w, { option: 'wood' }))
    await takesBack(w, await queued(w), 'Delete')
    await vi.waitFor(async () => expect((await choice(w))?.label).toBe('Stone'), SOON)
  })
  it.each([['one Delete after the other', false], ['one Stop for both', true]] as const)('two picks, neither read, both taken back by %s: it waits on him, with no answer left', async (_how, once) => {
    const w = await board('Stable')
    await card(w, 'needs')
    went(await pick(w, { option: 'stone' }))
    const first = await queued(w)
    went(await pick(w, { option: 'wood' }))
    const rows = await vi.waitFor(async () => { const all = (await getQueue(w.sid)).map((r) => r.id); expect(all).toHaveLength(2); return all }, SOON)
    if (once) {
      for (const r of rows) await deleteMessage(w.sid, r)
      bus.emit(EventNames.SESSION_QUEUED_CANCELLED, { sessionId: w.sid, messageIds: rows, messages: ['', ''] }, ['web-ui'], { source: 'test' })
    } else {
      await takesBack(w, first, 'Delete')
      expect((await choice(w))?.label, 'his newer pick stands').toBe('Wood')
      await takesBack(w, rows.find((r) => r !== first)!, 'Delete')
    }
    await vi.waitFor(async () => expect(await choice(w)).toBeUndefined(), SOON)
    await card(w, 'needs')
    expect((await close(w)).status).toBe(409)
  })
})

describe('the words he took back, once he answers the same thing elsewhere', () => {
  const HTML = '<html><body><walnut-choice id="edge" title="What edges the beds?" options="stone:Stone,wood:Wood"></walnut-choice></body></html>'
  /** What his chat box is told those words had answered. */
  const told = async (run: () => Promise<unknown>, row: string): Promise<{ to: AnswerTo[]; at: string }> => {
    const said: Array<{ row: string; to: AnswerTo[]; at: string }> = [], name = `test-given-back-${row}`
    bus.subscribe(name, (e) => { if (e.name === EventNames.SESSION_ANSWER_GIVEN_BACK && (e.data as { row: string }).row === row) said.push(e.data as never) }, { global: true })
    try { await run(); await vi.waitFor(() => expect(said).not.toHaveLength(0), SOON) } finally { bus.unsubscribe(name) }
    return { to: said.flatMap((x) => x.to), at: said[0]!.at }
  }
  /** Asked as his chat box asks it. */
  const answered = async (w: Node, to: AnswerTo, since: string): Promise<boolean> => {
    const r = await call('GET', `/api/sessions/${w.sid}/answered-since?${new URLSearchParams({ to: JSON.stringify(to), since }).toString()}`)
    went(r)
    return (JSON.parse(r.text) as { answered: boolean }).answered
  }
  interface Kind { ask(w: Node): Promise<{ to: AnswerTo; first(): Promise<unknown>; again(): Promise<unknown>; other(): Promise<unknown> }> }
  const KINDS: Record<string, Kind> = {
    letter: { ask: async (w) => {
      const l = await letterOf(w, 'Approve the sloe order'), press = (actionId: string) => call('POST', `/api/v1/human-inbox/${l.id}/answer`, { actionId }).then(went)
      await asking(w, l.id)
      const beside = await letterOf(w, 'Approve the sloe crates')
      return { to: { kind: 'letter', id: l.id }, first: () => press('a'), again: () => press('b'), other: () => call('POST', `/api/v1/human-inbox/${beside.id}/answer`, { actionId: 'a' }).then(went) }
    } },
    'Board choice': { ask: async (w) => {
      await setBoardHtml(w.id, HTML, { by: `task:${w.id}` })
      const pick = (option: string) => call('PUT', `/api/v1/tasks/${w.id}/board/choices/edge`, { option }).then(went)
      return { to: { kind: 'choice', task: w.id, id: 'edge' }, first: () => pick('stone'), again: () => pick('wood'), other: () => send(w, 'The gate squeaks again.') }
    } },
    'question on a card': { ask: async (w) => {
      went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: 'Which bed for the sloes?', ask_kind: 'single', ask_options: ['The north bed', 'The south bed'], user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes' }, w.sid))
      const card = () => vi.waitFor(async () => { await allPasses(w); const t = (await cardsOf(w)).find((x) => x.ask === 'Which bed for the sloes?' && x.state === 'needs'); expect(t).toBeTruthy(); return t! }, SOON)
      const says = async (text: string) => { const c = await card(); return send(w, text, { threadId: c.id, ...boxWire(keptQuestionOf(asAsked(c as never))?.box) }) }
      return { to: { kind: 'ask', task: w.id, id: (await card()).askId! }, first: () => says('The north bed'), again: () => says('The south bed'), other: () => send(w, 'The gate squeaks again.') }
    } },
  }
  it.each(Object.keys(KINDS).flatMap((kind) => (['Delete', 'Stop'] as const).map((way) => [kind, way] as const)))('a %s, by %s: his box is told what they had answered, and learns only of an answer he gives to that one after it', async (kind, way) => {
    const w = await node('Sloe'), q = await KINDS[kind]!.ask(w)
    await q.first()
    const row = await queued(w), said = await told(() => takesBack(w, row, way), row)
    expect(said.to).toContainEqual(q.to)
    expect(await answered(w, q.to, said.at), 'the answer he took back is none').toBe(false)
    await q.other()
    expect(await answered(w, q.to, said.at), 'nor is what he says of another thing').toBe(false)
    await q.again()
    await vi.waitFor(async () => expect(await answered(w, q.to, said.at)).toBe(true), SOON)
    expect(await answered(w, q.to, new Date(Date.now() + 60_000).toISOString()), 'and not of one given before').toBe(false)
  })
  it('a note of his on a letter that only a pick settles is no answer to it', async () => {
    const w = await node('Elder'), since = new Date(Date.now() - 60_000).toISOString()
    const l = await sendLetter({ subject: 'Approve the elder order', type: 'action_required', markdown: 'A or B?', actions: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], sender: { sessionId: w.sid, taskId: w.id, pluginId: 'acme' }, userKind: 'user_own', userKindWhy: 'The spec plays a decision only the user makes' } as never)
    const r = await call('POST', `/api/v1/human-inbox/${l.id}/human-reply`, { text: 'Which grower is it?' })
    expect(r.status, r.text.slice(0, 300)).toBeLessThan(300)
    expect(await answered(w, { kind: 'letter', id: l.id }, since)).toBe(false)
    await answerLetter(l.id, { actionId: 'a' })
    expect(await answered(w, { kind: 'letter', id: l.id }, since)).toBe(true)
  })
  it('a line he typed in the chat had answered nothing by name: his box is told of nothing, and the words stay his', async () => {
    const w = await node('Rowan'), said: unknown[] = [], name = 'test-given-back-none'
    bus.subscribe(name, (e) => { if (e.name === EventNames.SESSION_ANSWER_GIVEN_BACK) said.push(e.data) }, { global: true })
    try { await send(w, 'The gate squeaks again.'); await takesBack(w, await queued(w), 'Stop'); await allPasses(w) } finally { bus.unsubscribe(name) }
    expect(said).toEqual([])
  })
  it('what cannot be read is no answer, and a question that names nothing is refused', async () => {
    const w = await node('Hazel'), since = new Date(Date.now() - 60_000).toISOString()
    for (const to of [{ kind: 'letter', id: 'no-such-letter' }, { kind: 'ask', task: 'no-such-task', id: 'q-1' }, { kind: 'choice', task: 'no-such-task', id: 'edge' }] as const) expect(await answered(w, to, since)).toBe(false)
    for (const q of [`to=&since=${since}`, 'to=%7B%22kind%22%3A%22letter%22%7D&since=x', `to=${encodeURIComponent('{"kind":"choice","id":"edge"}')}&since=${since}`]) expect((await call('GET', `/api/sessions/${w.sid}/answered-since?${q}`)).status).toBe(400)
  })
})
