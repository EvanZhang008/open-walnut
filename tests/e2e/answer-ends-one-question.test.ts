/**
 * A task has two questions for him: one on a card, one in its report (with ask_threads on, on a card of its own). His answer
 * to one of them names it, by its decision id, and ends that one alone: the other still waits on him, on its card with its
 * choices, and the task reads Needs you, also after a turn of the task that writes no new report (user-status.ts askStands).
 *
 * What's real: server, task store, threads store, routes, the socket, the switches, the message queue, the send's own stamp on
 * the session. Mocked: constants and the Claude CLI (no turn runs; its end is the event it sends). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answer-ends-one-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { boxWire, pressWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The rain comes on Friday. I take the first one unless you say otherwise.'
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true, threads_ask_is_needs: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true, asks_standing_tell: true,
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }

interface Node { id: string; sid: string }
interface Decision { ask: string; picks: string[] }

let port = 0
let n = 0

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const went = (r: { status: number; text: string }): void => expect(r.status, r.text.slice(0, 300)).toBeLessThan(300)

async function node(name: string, parent?: string): Promise<Node> {
  n += 1
  const made = await call('POST', '/api/tasks', { title: `${name} ${n}`, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })
  went(made)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}
const cardsOf = async (w: Node): Promise<OrgThread[]> => {
  const r = await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)
  went(r)
  return (JSON.parse(r.text) as { threads: OrgThread[] }).threads
}
const cardOf = async (w: Node, id: string): Promise<OrgThread> => (await cardsOf(w)).find((x) => x.id === id)!
const stored = async (w: Node, id: string): Promise<OrgThread> => (await readThreads(w.id)).threads.find((x) => x.id === id)!
const statusOf = async (w: Node) => (await getTask(w.id)).user_status
/** What he sees of the card: whether it waits on him, for what, with which choices. */
const seen = async (w: Node, id: string): Promise<{ state: string; ask?: string; picks?: string[]; closed: boolean }> => {
  const t = await cardOf(w, id)
  return { state: asAsked(t as never).state as string, ask: t.ask, picks: t.options?.map((o) => o.label), closed: !!t.closed }
}
const asks = (d: Decision) => ({ state: 'needs', ask: d.ask, picks: d.picks, closed: false })

async function openCard(w: Node, title: string): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  went(r)
  return (JSON.parse(r.text) as { thread: { id: string } }).thread.id
}
const cardAsks = (w: Node, id: string, d: Decision, more: object = {}) =>
  call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND, ...more }, w.sid)
/** A card of `w` that asks `d` and waits on him. */
async function asking(w: Node, title: string, d: Decision): Promise<string> {
  const id = await openCard(w, title)
  went(await cardAsks(w, id, d))
  expect(await seen(w, id)).toMatchObject(asks(d))
  return id
}
/** The report of `w` asks `d`, and says it is no question of a card beside it: the card Walnut puts it on. */
async function reportAsks(w: Node, d: Decision, more: object = {}): Promise<string> {
  went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, same_ask_reason: 'It is about something else than the card beside it.', ...KIND, ...more }, w.sid))
  return vi.waitFor(async () => {
    const t = (await cardsOf(w)).find((x) => x.reportAsk?.ask === d.ask)
    expect(t, 'the card of the report\'s question').toBeDefined()
    expect(await seen(w, t!.id)).toMatchObject(asks(d))
    return t!.id
  }, SOON)
}

async function send(w: Node, message: string, extra: object = {}): Promise<void> {
  const before = (await sessionRow(w))?.humanInputAt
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
  // The send's own bookkeeping runs behind it: the session says when he last wrote.
  await vi.waitFor(async () => expect((await sessionRow(w))?.humanInputAt).not.toBe(before), SOON)
}
async function sessionRow(w: Node): Promise<{ humanInputAt?: string } | undefined> {
  const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
  return await getSessionByClaudeId(w.sid) as { humanInputAt?: string } | undefined
}
/** His words on the decision of that card: a press on a choice, or what he typed there. The page says which question it drew (`press`); one from before it did says only the card. */
async function says(w: Node, id: string, words: string, press?: 'named'): Promise<void> {
  const drawn = await cardOf(w, id), shown = asAsked(drawn as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(w, words, { threadId: id, ...(press ? pressWire({ ask: drawn.askId!, ...(drawn.options?.some((o) => o.label === words) ? { pick: words } : {}) }) : boxWire(keptQuestionOf(shown)?.box)) })
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), SOON)
}
/** He takes his last words on that card back before the task read them. */
const takesBack = async (w: Node, id: string): Promise<void> => went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${(await stored(w, id)).messages.at(-1)!.key!}`))

/** The report of `w` was set three hours ago, and its phase moved with it: a turn of now is a later one, not the end of the turn that wrote it. */
async function setAWhileAgo(w: Node): Promise<void> {
  const at = new Date(Date.now() - 3 * 3_600_000).toISOString()
  await updateTaskRaw(w.id, (cur) => ({ status_report: { ...cur.status_report!, at, turn_ended_at: at, ...(cur.status_report!.own_write_at ? { own_write_at: at } : {}) }, phase_changed_at: at }) as never, { source: 'test' })
  await syncUserStatuses(new Set([w.id]))
}
/** A turn of `w` runs and ends the way a real one does, and its session says nothing new of its status. */
async function turnWithNoReport(w: Node): Promise<void> {
  const said = (await getTask(w.id)).status_report
  await updateTaskRaw(w.id, { phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await updateSessionRecord(w.sid, { process_status: 'running', provider: 'sdk' } as never)
  await syncUserStatuses(new Set([w.id]))
  expect((await statusOf(w))?.state).toBe('working')
  await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
  bus.emit(EventNames.SESSION_RESULT, { sessionId: w.sid, taskId: w.id, result: 'Read it.', isError: false }, ['*'], { source: 'session-runner' })
  await vi.waitFor(async () => expect((await getTask(w.id)).phase).toBe('NEED_ACTION'), SOON)
  await syncUserStatuses(new Set([w.id]))
  const { status_report: r, phase_changed_at: moved } = await getTask(w.id)
  expect([r?.at, r?.ask_id, r?.ask], 'no new report').toEqual([said?.at, said?.ask_id, said?.ask])
  expect(Date.parse(moved!)).toBeGreaterThan(Date.parse(r!.at))
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: SWITCHES }))
  await vi.waitFor(() => expect(askThreadsNow() && eachMessageRead()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The task has a question on a card and another in its report, asked a while ago. */
async function twoQuestions(name: string, a: Decision, b: Decision): Promise<{ w: Node; first: string; second: string }> {
  const w = await node(name)
  const first = await asking(w, name, a), second = await reportAsks(w, b)
  expect(await seen(w, first)).toMatchObject(asks(a))
  await setAWhileAgo(w)
  return { w, first, second }
}
/** The card has left Needs you for the state an answered or ended question goes to. */
const over = (w: Node, id: string, state = 'working'): Promise<void> => vi.waitFor(async () => expect((await seen(w, id)).state).toBe(state), SOON)
/** The question waits on him: on its card with its choices, and the task reads Needs you for it. */
async function waits(w: Node, id: string, d: Decision, by: 'session' | 'thread'): Promise<void> {
  await vi.waitFor(async () => expect(await seen(w, id)).toMatchObject(asks(d)), SOON)
  expect(await statusOf(w)).toMatchObject({ state: 'needs', source: by, ask: d.ask })
}

/** A turn of `w` ends, and its session says at that end where the work stands. */
async function turnSays(w: Node, said: object): Promise<void> {
  const at = new Date().toISOString()
  expect(await applyStatusAnswer(w.id, w.sid, { ...said, at, turn_ended_at: at } as never, Date.now())).toBe(true)
  await syncUserStatuses(new Set([w.id]))
}

describe('a task with a question on a card and another in its report', () => {
  it.each<[string, string, 'named' | undefined]>([
    ['presses a choice on the card', 'Linseed oil', 'named'],
    ['presses it on a page that says only the card', 'Green paint', undefined],
    ['types words of his own in the card\'s field', 'Neither, leave the wood as it is', 'named'],
    ['thanks on the card', 'ok, thanks', undefined],
  ])('he %s, and the turn after it writes no report: the report\'s question still waits on him, until he answers it too', async (how, words, press) => {
    const A: Decision = { ask: `Which paint for the fence, he ${how}?`, picks: ['Linseed oil', 'Green paint'] }
    const B: Decision = { ask: `Who sharpens the shears, he ${how}?`, picks: ['The smith', 'I do it myself'] }
    const { w, first, second } = await twoQuestions('Fence', A, B)
    await says(w, first, words, press)
    await turnWithNoReport(w)
    await over(w, first)
    await waits(w, second, B, 'session')
    // Nothing of it is put aside, and one more such turn changes nothing.
    expect((await stored(w, second)).snoozed).toBeUndefined()
    await turnWithNoReport(w)
    await waits(w, second, B, 'session')
    // He answers it after all, on the card as it stands now: both are over, also after the turn that reads it.
    await says(w, second, B.picks[1]!, press)
    await turnWithNoReport(w)
    await over(w, second)
    expect((await statusOf(w))?.state).not.toBe('needs')
  })

  it('he answers the report\'s question on its card: that one ends, and the card\'s own still waits on him', async () => {
    const A: Decision = { ask: 'Which hinge for the gate?', picks: ['The black hinge', 'The zinc hinge'] }
    const B: Decision = { ask: 'When is the lawn cut?', picks: ['On Friday', 'Next week'] }
    const { w, first, second } = await twoQuestions('Gate', A, B)
    await says(w, second, B.picks[0]!, 'named')
    await turnWithNoReport(w)
    await over(w, second)
    await waits(w, first, A, 'thread')
    await says(w, first, A.picks[1]!, 'named')
    await turnWithNoReport(w)
    await over(w, first)
    await over(w, second)
    expect((await statusOf(w))?.state).not.toBe('needs')
  })

  it('he takes his press on the card back: it asks him again, and the report\'s question is as it was', async () => {
    const A: Decision = { ask: 'Which stakes hold the peas?', picks: ['The hazel stakes', 'The wire'] }
    const B: Decision = { ask: 'Who empties the rain barrel?', picks: ['The neighbour', 'I do'] }
    const { w, first, second } = await twoQuestions('Peas', A, B)
    await says(w, first, A.picks[0]!, 'named')
    await takesBack(w, first)
    await waits(w, second, B, 'session')
    expect(await seen(w, first)).toMatchObject(asks(A))
    await turnWithNoReport(w)
    await waits(w, second, B, 'session')
    expect(await seen(w, first)).toMatchObject(asks(A))
  })

  it('he takes his answer to the report\'s question back: it waits on him again', async () => {
    const A: Decision = { ask: 'Which hose for the beans?', picks: ['The short hose', 'The long hose'] }
    const B: Decision = { ask: 'Who oils the wheelbarrow?', picks: ['The apprentice', 'I do'] }
    const { w, first, second } = await twoQuestions('Beans', A, B)
    await says(w, second, B.picks[0]!, 'named')
    await over(w, second)
    await takesBack(w, second)
    await turnWithNoReport(w)
    await waits(w, second, B, 'session')
    expect(await seen(w, first)).toMatchObject(asks(A))
  })

  // What a chat line does is not this rule's: it names no question, so the report's gives way until the task speaks, as before.
  it('he writes a line in the chat that names no question: the report\'s question gives way until the task speaks, the card\'s own waits', async () => {
    const A: Decision = { ask: 'Which net covers the berries?', picks: ['The green net', 'The black net'] }
    const B: Decision = { ask: 'Who repairs the cold frame?', picks: ['The joiner', 'I do'] }
    const { w, first, second } = await twoQuestions('Berries', A, B)
    await send(w, 'The hedgehog is back under the shed')
    await turnWithNoReport(w)
    await over(w, second, 'pending')
    await waits(w, first, A, 'thread')
  })

  it('he presses a choice on the card, and the task\'s next words ask nothing: the report\'s question stays on its card', async () => {
    const A: Decision = { ask: 'Which gravel for the path?', picks: ['Grey', 'White'] }
    const B: Decision = { ask: 'Who prunes the old pear?', picks: ['The gardener', 'I do'] }
    const { w, first, second } = await twoQuestions('Path', A, B)
    await says(w, first, A.picks[0]!, 'named')
    await turnSays(w, { state: 'working', next: 'Lay the grey gravel' })
    await over(w, first)
    await waits(w, second, B, 'session')
    expect((await getTask(w.id)).status_report?.last_ask?.over).toBeUndefined()
    // His answer to it ends it at the next such words.
    await says(w, second, B.picks[0]!, 'named')
    await turnSays(w, { state: 'working', next: 'Call the gardener' })
    await over(w, second)
    expect((await getTask(w.id)).status_report?.ask).toBeUndefined()
  })
})

describe('the same rule where another place reads whether he wrote since', () => {
  it('a card took the report\'s question and closes with no answer of his; he had answered another card meanwhile: the question is asked again', async () => {
    const B: Decision = { ask: 'Which mulch for the roses?', picks: ['Bark', 'Straw'] }
    const w = await node('Roses')
    await reportAsks(w, B)
    const took = await asking(w, 'The roses', B)
    await vi.waitFor(async () => expect((await getTask(w.id)).status_report?.ask).toBeUndefined(), SOON)
    const other = await asking(w, 'The arch', { ask: 'Which paint for the arch?', picks: ['Red', 'Blue'] })
    await says(w, other, 'Red', 'named')
    await over(w, other)
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${took}`, { close: 'dropped', close_why: 'The roses have a card of their own.' }, w.sid))
    await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); expect((await getTask(w.id)).status_report?.ask).toBe(B.ask) }, SOON)
  })

  it('a task left its question to another task; he answers another card there, and that task drops the question: it is asked on the first task again', async () => {
    const B: Decision = { ask: 'Which seed tray goes on the sill?', picks: ['The deep tray', 'The flat tray'] }
    const shed = await node('Shed'), tray = await node('Tray', shed.id), sill = await node('Sill', shed.id)
    await reportAsks(tray, B)
    const other = await asking(tray, 'The label', { ask: 'Which pen for the labels?', picks: ['The wax pen', 'The pencil'] })
    went(await call('PUT', `/api/v1/tasks/${sill.id}/report`, { state: 'needs', ask: B.ask, ask_more: REPLY, ask_kind: 'single', ask_options: B.picks, ...KIND, same_as: tray.id }, sill.sid))
    await vi.waitFor(async () => expect((await statusOf(sill))?.sameAsk?.id).toBe(tray.id), SOON)
    await says(tray, other, 'The pencil', 'named')
    went(await call('PUT', `/api/v1/tasks/${tray.id}/report`, { state: 'working', next: 'Sort the labels', close_why: 'The trays went to the neighbour.' }, tray.sid))
    await vi.waitFor(async () => { await syncUserStatuses(new Set([sill.id])); expect(await statusOf(sill)).toMatchObject({ state: 'needs', ask: B.ask }) }, SOON)
  })

  it('a card points at the question of a task below; he answers another card of that task, which then drops the question: the card above asks him', async () => {
    const B: Decision = { ask: 'Which ladder goes to the orchard?', picks: ['The long ladder', 'The short ladder'] }
    const shed = await node('Shed'), orchard = await node('Orchard', shed.id)
    await reportAsks(orchard, B)
    const above = await openCard(shed, 'The orchard')
    went(await cardAsks(shed, above, B, { ask_owner: orchard.id }))
    await vi.waitFor(async () => expect((await cardOf(shed, above)) as unknown as { state: string; askedIn?: { task: string } }).toMatchObject({ state: 'pending', askedIn: { task: orchard.id } }), SOON)
    const other = await asking(orchard, 'The baskets', { ask: 'Which basket for the pears?', picks: ['The willow basket', 'The crate'] })
    await says(orchard, other, 'The crate', 'named')
    went(await call('PUT', `/api/v1/tasks/${orchard.id}/report`, { state: 'working', next: 'Carry the crate', close_why: 'The shed has the ladders.' }, orchard.sid))
    await vi.waitFor(async () => expect((await cardOf(shed, above)).state).toBe('needs'), SOON)
  })
})
