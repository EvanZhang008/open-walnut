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
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { getQueue, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { boxWire, pressWire, questionSaid, QUESTION_ANSWERED, QUESTION_REWORDED } from '../../src/core/org/box-ref.js'
import { DECISION_ACK_TEXT } from '../../src/core/org/decision-ack.js'
import { acksUnreadThere } from '../../src/core/org/held-send.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'
import { storedOfHeld } from '../../web/src/components/org/thread-card-boxes-model.js'
import { formOptions, inlineShape } from '../../web/src/components/org/org-ask-form.js'
import type { UserStatus } from '../../src/core/user-status.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The rain comes on Friday. I take the first one unless you say otherwise.'
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true, threads_ask_is_needs: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true,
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
/**
 * The choices the page draws for him to press on that card. A card that holds its task's own question (`heldAsk`) is drawn from the
 * task's item for it, never from the card's `options` (OrgThreads.tsx heldItem, ActionNeeded.tsx alertOfItem): with no form there, a field alone.
 */
async function pressable(w: Node, id: string): Promise<string[]> {
  const t = asAsked(await cardOf(w, id) as never) as unknown as OrgThread & { heldAsk?: { id: string } }
  const r = await call('GET', `/api/tasks/${w.id}`)
  went(r)
  const { user_status: s } = (JSON.parse(r.text) as { task: { user_status?: UserStatus } }).task
  const item = t.heldAsk && s?.actions?.find((i) => i.id === t.heldAsk!.id && !i.snoozedUntil)
  if (!item) return t.state === 'needs' ? t.options?.map((o) => o.label) ?? [] : []
  const shape = inlineShape({ taskId: w.id, title: '', kind: 'needs', source: 'session', ...(item.form ? { form: item.form } : {}) } as never)
  return shape === 'text' ? [] : formOptions(item.form).map((o) => o.label)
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
const sessionRow = (w: Node) => getSessionByClaudeId(w.sid)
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
  // What he did before it has reached the report: a question he ended is off it, one he took his answer back on is asked again.
  for (let i = 0; i < 4; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])) }
  await settleUserStatusSync()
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
  expect(await pressable(w, id), 'the choices the page draws').toEqual(d.picks)
  // Its first post is that question's explanation, which the box with the choices says: no box of its own beside it.
  const t = await cardOf(w, id)
  if (t.reportAsk) expect(t.askId, 'the card asks the decision its message put').toBe(t.reportAsk.id)
  if (t.reportAsk) expect(storedOfHeld(t as never as Parameters<typeof storedOfHeld>[0]).opener, 'its first post is drawn once').toBeUndefined()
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
    // The card asks it itself from here on: his answer took it off the report, and it is not put on both.
    for (const turn of [async () => {}, turnWithNoReport]) {
      await turn(w)
      await vi.waitFor(async () => expect(await seen(w, second)).toMatchObject(asks(B)), SOON)
      expect(await pressable(w, second), 'the choices the page draws').toEqual(B.picks)
      expect((await statusOf(w))?.state).toBe('needs')
      expect(await seen(w, first)).toMatchObject(asks(A))
    }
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

  // A choice with a comma and words of his after it is a sentence, no press: nothing says he pressed it, so the session must be told that his words ended the question.
  it.each<[string, boolean]>([['on its card', true], ['in the task\'s own box, which names no card', false]])('he answers the report\'s question %s with a choice and a condition: it ends by his words, and the session is told', async (how, onCard) => {
    const w = await node('Rail'), B: Decision = { ask: `Which wood for the rail, ${how}?`, picks: ['Oak', 'Pine'] }
    const card = await reportAsks(w, B)
    await setAWhileAgo(w)
    const words = `Answer to "${B.ask}": Oak, but only the front`
    const { reportAsk } = await cardOf(w, card)
    await send(w, words, { ...(onCard ? { threadId: card } : {}), ...pressWire({ ask: reportAsk!.id }) })
    const read = (await getQueue(w.sid)).at(-1)!.message
    expect(read).toContain('Oak, but only the front')
    expect(read).not.toMatch(/pressed|opens with the button/)
    expect(read).toMatch(/ended the (?:question you had waiting on him|decision that waited there)/)
    expect(read).toContain(reportAsk!.id)
    await turnWithNoReport(w)
    await over(w, card)
    expect((await statusOf(w))?.state).not.toBe('needs')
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

  // What he did that says nothing of the report's question: it stays, whether the turn after it writes no report or one that asks nothing.
  const elsewhere: Array<[string, (w: Node, first: string, second: string) => Promise<void>]> = [
    ['writes on a third card that asks nothing', async (w) => {
      const third = await openCard(w, 'The compost')
      await send(w, 'How warm is the compost now?', { threadId: third })
      await vi.waitFor(async () => expect((await stored(w, third)).messages.at(-1)?.text).toBe('How warm is the compost now?'), SOON)
    }],
    ['answers a letter', async (w) => {
      await sendMessageToSession(w.sid, 'Order the gravel', { source: 'human-inbox', taskId: w.id, messageId: `qm-letter-${w.id}` })
      await vi.waitFor(async () => expect((await sessionRow(w))?.humanInputAt).toBeDefined(), SOON)
    }],
    ['writes a line in the chat and takes it back', async (w) => {
      await send(w, 'The hedgehog is back under the shed')
      went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${(await getQueue(w.sid)).at(-1)!.id}`))
      await vi.waitFor(async () => expect((await readThreads(w.id)).threads.some((t) => t.messages.some((m) => m.delivery?.withdrawn))).toBe(true), SOON)
    }],
    ['answers the card, which then goes to another task', async (w, first) => {
      await says(w, first, 'Yes', 'named')
      went(await call('POST', `/api/v1/tasks/${w.id}/threads/${first}/move`, { to: (await node('Neighbour')).id }))
      await vi.waitFor(async () => expect((await stored(w, first)).messages).toEqual([]), SOON)
    }],
  ]
  it.each(elsewhere.flatMap(([how, act]) => [[how, 'no report', act], [how, 'a report that asks nothing', act]] as const))('he %s, and the next turn writes %s: the report\'s question still waits on him', async (how, turn, act) => {
    const A: Decision = { ask: `Is the frame oiled, he ${how}, ${turn}?`, picks: ['Yes', 'No'] }
    const B: Decision = { ask: `Who washes the pots, he ${how}, ${turn}?`, picks: ['The helper', 'I do it'] }
    const { w, first, second } = await twoQuestions('Frame', A, B)
    await act(w, first, second)
    if (turn === 'no report') await turnWithNoReport(w); else await turnSays(w, { state: 'working', next: 'Sweep the path' })
    await waits(w, second, B, 'session')
  })

  it.each(['ui', 'queue-redeliver'])('he presses a choice on the card while the link to its host is down, and it goes again from %s: the report\'s question still waits on him', async (source) => {
    const A: Decision = { ask: `Which lid fits the bin, ${source}?`, picks: ['The round lid', 'The flat lid'] }
    const B: Decision = { ask: `Who rakes the leaves, ${source}?`, picks: ['The neighbour', 'I do'] }
    const { w, first, second } = await twoQuestions('Bin', A, B)
    await says(w, first, A.picks[0]!, 'named')
    // What the host's runner gets of it (session-channel/host-routes.ts, tests/providers/host-judged-send.test.ts): no words, the row of his line.
    const row = (await stored(w, first)).messages.at(-1)!.key!
    await updateSessionRecord(w.sid, { humanInputAt: undefined, chatInputAt: undefined, personInputs: undefined } as never)
    bus.emit(EventNames.SESSION_SEND, { sessionId: w.sid, message: '', rows: [{ id: row, typed: true }] }, ['session-runner'], { source })
    await vi.waitFor(async () => expect((await sessionRow(w))?.personInputs).toMatchObject([{ row, chat: true }]), SOON)
    await turnWithNoReport(w)
    await waits(w, second, B, 'session')
  })

  it('he writes in the box of the report\'s own card: its question gives way, as for a line in the chat', async () => {
    const A: Decision = { ask: 'Which string ties the vines?', picks: ['Jute', 'Wire'] }
    const B: Decision = { ask: 'Who paints the bench?', picks: ['The painter', 'I do'] }
    const { w, first, second } = await twoQuestions('Vines', A, B)
    await send(w, 'Is the old bench still worth it?', { threadId: second })
    await turnWithNoReport(w)
    await over(w, second)
    await waits(w, first, A, 'thread')
  })

  it('he answered the report\'s question long ago, and more than a session keeps of his answers to the card came since: it stays answered', async () => {
    const A: Decision = { ask: 'Which seeds go in first?', picks: ['Peas', 'Beans'] }
    const B: Decision = { ask: 'Who digs the pond?', picks: ['The digger', 'I do'] }
    const { w, first, second } = await twoQuestions('Pond', A, B)
    await says(w, second, B.picks[0]!, 'named')
    await says(w, first, A.picks[0]!, 'named')
    const at = new Date().toISOString(), last = (await sessionRow(w))!.personInputs!.at(-1)!
    await updateSessionRecord(w.sid, { humanInputAt: at, chatInputAt: at, personInputs: Array.from({ length: 20 }, () => ({ ...last, at })) } as never)
    await turnWithNoReport(w)
    await over(w, second)
    expect((await statusOf(w))?.state).not.toBe('needs')
  })

  // Only an id or the task's own word makes two questions one: words alone never end one he was not seen to answer.
  it.each([['no reason', {}, true], ['why it is over', { close_why: 'He picked the oil on the fence card.' }, false]] as const)('the report asks the card\'s question in other words; he answers the card, and the next report asks nothing and gives %s', async (_how, more, still) => {
    const A: Decision = { ask: `Which paint for the pergola, ${still}?`, picks: ['Linseed oil', 'Green paint'] }
    const B: Decision = { ask: `Should I use oil or green paint on the pergola, ${still}?`, picks: ['Linseed oil', 'Green paint'] }
    const { w, first, second } = await twoQuestions('Pergola', A, B)
    await says(w, first, A.picks[0]!, 'named')
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'Oil the pergola', ...more }, w.sid))
    if (still) return waits(w, second, B, 'session')
    await over(w, second, 'pending')
    expect((await getTask(w.id)).status_report?.ask).toBeUndefined()
  })
})

describe('the same rule where another place reads whether he wrote since', () => {
  // His answer to another card answers nothing here. A close with a reason is the task's own word that the question is over; with none, he would only see it gone.
  it('a card took the report\'s question and he answered another card meanwhile: the card is not closed with no reason, and with one its question is over', async () => {
    const B: Decision = { ask: 'Which mulch for the roses?', picks: ['Bark', 'Straw'] }
    const w = await node('Roses')
    await reportAsks(w, B)
    const took = await asking(w, 'The roses', B)
    await vi.waitFor(async () => expect((await getTask(w.id)).status_report?.ask).toBeUndefined(), SOON)
    const other = await asking(w, 'The arch', { ask: 'Which paint for the arch?', picks: ['Red', 'Blue'] })
    await says(w, other, 'Red', 'named')
    await over(w, other)
    const close = (why: object) => call('PATCH', `/api/v1/tasks/${w.id}/threads/${took}`, { close: 'dropped', ...why }, w.sid)
    const no = await close({})
    expect(no.status, no.text).toBe(409)
    await waits(w, took, B, 'thread')
    went(await close({ close_why: 'The roses got their mulch in the spring.' }))
    await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); expect((await getTask(w.id)).status_report?.ask_taken).toBeUndefined() }, SOON)
    expect((await getTask(w.id)).status_report?.ask).toBeUndefined()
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

  it('his Acknowledge closes the question he read: asked in other words by then it is refused, by the page\'s way and the phone\'s', async () => {
    const w = await node('The hedge'), old = { ask: 'Which hedge do we plant?', picks: ['Beech', 'Yew'] }, now = { ask: 'Which hedge do we plant, now that the beech is sold out?', picks: ['Yew', 'Hornbeam'] }
    const id = await asking(w, 'The hedge', old), askId = (await cardOf(w, id)).askId!
    went(await cardAsks(w, id, now, { decision: 'same' }))
    expect((await cardOf(w, id)).askId, 'the same question by its id').toBe(askId)
    const saw = (d: Decision) => ({ threadId: id, ...pressWire({ ask: askId, saw: questionSaid(d.ask, d.picks) }) })
    const told = (await stored(w, id)).messages.length
    await expect(send(w, DECISION_ACK_TEXT, saw(old))).rejects.toThrow(QUESTION_REWORDED)
    const phone = (d: Decision) => call('POST', `/api/v1/sessions/${w.sid}/messages`, { text: DECISION_ACK_TEXT, messageId: `qm-hedge-${d.picks.length}-${d === now ? 'now' : 'old'}`, ...saw(d) })
    const refused = await phone(old)
    expect(refused.status).toBe(409)
    expect(refused.text).toContain('question_changed')
    const below = await call('POST', `/api/v1/tasks/${w.id}/threads`, { text: DECISION_ACK_TEXT, thread: id, ask_id: askId, threadSaw: questionSaid(old.ask, old.picks) })
    expect(below.status).toBe(409)
    expect(await seen(w, id)).toMatchObject(asks(now))
    expect((await stored(w, id)).messages, 'nothing was filed').toHaveLength(told)
    went(await phone(now))
    await vi.waitFor(async () => expect((await seen(w, id)).state).toBe('answered'), SOON)
  })
  it('his Acknowledge of a question he picked an option of is refused by every door: his pick stands, nothing is filed and the task is told nothing', async () => {
    const w = await node('The trellis'), d = { ask: 'Which climber goes up the trellis?', picks: ['Hops', 'Clematis'] }
    const id = await asking(w, 'The trellis', d), askId = (await cardOf(w, id)).askId!, saw = questionSaid(d.ask, d.picks)
    await send(w, 'Hops', { threadId: id, ...pressWire({ ask: askId, pick: 'Hops' }) })
    const asked = async () => (await stored(w, id)).messages.flatMap((m) => m.replies ?? []).concat((await stored(w, id)).opener?.replies ?? []).filter((r) => r.kind === 'ask')
    await vi.waitFor(async () => expect((await asked())[0]?.acted).toMatchObject({ how: 'choice', pick: { label: 'Hops' } }), SOON)
    const before = JSON.stringify(await stored(w, id)), press = { threadId: id, ...pressWire({ ask: askId, saw }) }
    await expect(send(w, DECISION_ACK_TEXT, press)).rejects.toThrow(QUESTION_ANSWERED)
    const phone = await call('POST', `/api/v1/sessions/${w.sid}/messages`, { text: DECISION_ACK_TEXT, messageId: 'qm-trellis-1', ...press })
    expect([phone.status, phone.text.includes('question_changed')]).toEqual([409, true])
    const below = await call('POST', `/api/v1/tasks/${w.id}/threads`, { text: DECISION_ACK_TEXT, thread: id, ask_id: askId, threadSaw: saw })
    expect(below.status).toBe(409)
    expect(JSON.stringify(await stored(w, id)), 'the card is as his pick left it').toBe(before)
    expect((await getQueue(w.sid)).filter((r) => r.message.includes(DECISION_ACK_TEXT)), 'nothing goes to the task').toEqual([])
  })
  /** The question a client of this read shows, by its id: the card's own, else the reply that asks it (ios-native OrgDecisionAck.question). */
  const served = async (w: Node, id: string, reworded = false): Promise<{ ask: string; saw: string }> => {
    const t = await cardOf(w, id), ask = (t.askId ?? t.reportAsk?.id)!
    expect(ask, 'the read names the question').toBeTruthy()
    const own = t.askId === ask && t.ask ? { ask: t.ask, options: (t.options ?? []).map((o) => o.label) } : undefined
    const row = [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask' && r.askId === ask).at(-1)
    const all = [own, row?.ask ? { ask: row.ask, options: (row.options ?? []) as string[] } : undefined].filter((q) => !!q).map((q) => questionSaid(q.ask, q.options))
    // Asked in other words since, its message keeps the ones it was sent with; a client goes by the card's own.
    if (!reworded) expect(new Set(all).size, 'every place that says it says the same').toBe(1)
    return { ask, saw: all[0]! }
  }
  it('his Acknowledge of the question of a status, asked in other words by then under the same id, is refused too, and closes it with those before him', async () => {
    const w = await node('The gate'), old = { ask: 'Which gate do we hang on the lane?', picks: ['The oak gate', 'The iron gate'] }, now = { ask: 'Which gate do we hang on the lane, now that the oak one is sold?', picks: ['The iron gate', 'The ash gate'] }
    const id = await reportAsks(w, old), was = await served(w, id), item = async () => (await statusOf(w))!.actions!.find((i) => i.kind === 'ask')!
    // The page says the task's own item, the phone the card: both in the same words.
    const drawn = async () => { const i = await item(); return questionSaid(i.summary, (i.form?.options ?? []).map((o) => o.label)) }
    expect(await drawn()).toBe(was.saw)
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: now.ask, ask_more: REPLY, ask_kind: 'single', ask_options: now.picks, ask_id: was.ask, ...KIND }, w.sid))
    await vi.waitFor(async () => expect(await seen(w, id)).toMatchObject(asks(now)), SOON)
    const wire = (saw: string, ask = was.ask) => ({ threadId: id, ...pressWire({ ask, saw }) })
    await expect(send(w, DECISION_ACK_TEXT, wire(was.saw))).rejects.toThrow(QUESTION_REWORDED)
    await expect(send(w, DECISION_ACK_TEXT, wire(was.saw, (await item()).id)), 'named by the item the page draws').rejects.toThrow(QUESTION_REWORDED)
    expect(await seen(w, id)).toMatchObject(asks(now))
    const is = await served(w, id, true)
    expect(is.ask, 'the same question by its id').toBe(was.ask)
    expect(await drawn()).toBe(is.saw)
    await send(w, DECISION_ACK_TEXT, wire(is.saw))
    // The task's own question: its card waits for what the task says next.
    await over(w, id, 'pending')
  })

  it.each([
    ['yes or no', 'yes_no', []], ['words of his own', 'text', []], ['several', 'multi', ['The hoe', 'The rake', 'The spade']], ['one, asked in other words before he read it', 'single', ['The hoe', 'The rake']],
  ] as const)('his Acknowledge of a status\'s question that takes %s goes through while a turn runs, and one of words asked since does not', async (_name, kind, picks) => {
    const w = await node('The shed'), asked = async (ask: string, more: object = {}) => {
      went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask, ask_more: REPLY, ask_kind: kind, ...(picks.length ? { ask_options: picks } : {}), ...KIND, ...more }, w.sid))
      return vi.waitFor(async () => { const i = (await statusOf(w))?.actions?.find((x) => x.kind === 'ask' && x.summary === ask); expect(i).toBeDefined(); return i! }, SOON)
    }
    const drawn = (i: NonNullable<Awaited<ReturnType<typeof asked>>>) => questionSaid(i.summary, (i.form?.options ?? []).map((o) => o.label))
    let item = await asked('Do we tidy the shed before the frost?')
    const card = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk); expect(t).toBeDefined(); return t! }, SOON), id = card.reportAsk!.id
    const old = drawn(item)
    if (kind === 'single') item = await asked('Do we tidy the shed before the frost, now that the roof leaks?', { ask_id: id })
    const unread = (saw: string) => acksUnreadThere({ taskId: w.id, threadId: card.id, text: DECISION_ACK_TEXT, press: { ask: id, saw } })
    expect(await unread(drawn(item))).toBe(false)
    // A turn runs: the status asks nothing then, and the card reads as it is stored.
    await updateSessionRecord(w.sid, { process_status: 'running', provider: 'sdk' } as never)
    await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); expect((await statusOf(w))?.state).toBe('working') }, SOON)
    expect(await unread(drawn(item)), 'the very question he read').toBe(false)
    expect(await unread(kind === 'single' ? old : 'Another question than this one'), 'one he did not read').toBe(true)
    await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
  })

  it('his Acknowledge of a long question of a status, one of whose boxes he asked in before, goes through as a turn starts or ends', async () => {
    const w = await node('The wall'), ask = `Which stone do we build the garden wall from, ${'given that the frost gets into the soft ones every winter, '.repeat(4)}and by when?`.slice(0, 280)
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask, ask_more: REPLY, ask_kind: 'single', ask_options: ['Slate', 'Flint'], ...KIND }, w.sid))
    const card = await vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk && x.state === 'needs'); expect(t).toBeDefined(); return t! }, SOON), id = card.reportAsk!.id
    const drawn = async () => { const t = await cardOf(w, card.id); return { state: t.state, saw: questionSaid(t.ask, (t.options ?? []).map((o) => o.label)) } }
    const unread = (saw: string) => acksUnreadThere({ taskId: w.id, threadId: card.id, text: DECISION_ACK_TEXT, press: { ask: id, saw } })
    await send(w, 'How heavy is the slate?', { threadId: card.id, ...boxWire({ re: (await cardOf(w, card.id)).messages.at(-1)?.at ?? 'opener' }) })
    const idle = await drawn()
    await updateSessionRecord(w.sid, { process_status: 'running', provider: 'sdk' } as never)
    await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); expect((await statusOf(w))?.state).toBe('working') }, SOON)
    const busy = await drawn()
    expect([idle.state, busy.state], 'the card asks him through both').toEqual(['needs', 'needs'])
    expect(busy.saw, 'whole while a turn runs, cut in the status').not.toBe(idle.saw)
    expect([await unread(idle.saw), await unread(busy.saw), await unread('Another question')]).toEqual([false, false, true])
    await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
    await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); expect((await statusOf(w))?.state).toBe('needs') }, SOON)
    expect([await unread(idle.saw), await unread(busy.saw), await unread('Another question')]).toEqual([false, false, true])
  })

  const LONG = `Which path do we lay to the gate?  It runs past the pond,\n\nthen **along** the <b>old</b> wall. ${'The stones have to carry the cart in the wet months. '.repeat(12)}`
  const PICKS = ['Round  stones', '**Flat** slabs', 'Gravel <i>and</i> edging', 'Bark, for now', `Brick, ${'laid by hand, '.repeat(6)}later`.slice(0, 80)]
  it.each([
    ['its card\'s own question', 'answered', async (w: Node, d: Decision) => { const id = await openCard(w, 'The path'); went(await cardAsks(w, id, d)); return id }],
    ['its status\'s question', 'pending', async (w: Node, d: Decision) => {
      went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND }, w.sid))
      return vi.waitFor(async () => { const t = (await cardsOf(w)).find((x) => x.reportAsk); expect(t).toBeDefined(); return t!.id }, SOON)
    }],
  ])('his Acknowledge of %s in the words the read serves is never refused, however long or marked up they are', async (_name, ends, put) => {
    const w = await node('The path'), id = await (put as (w: Node, d: Decision) => Promise<string>)(w, { ask: LONG.slice(0, 300).trim(), picks: PICKS })
    const { ask, saw } = await served(w, id)
    went(await call('POST', `/api/v1/sessions/${w.sid}/messages`, { text: DECISION_ACK_TEXT, messageId: `qm-path-${w.id}`, threadId: id, ...pressWire({ ask, saw }) }))
    await over(w, id, ends)
  })
})
