/**
 * A hold (result_report.owed, src/core/sessions/hold-items.ts) keeps what a task still owed him at a refused close. Every
 * item ends by itself: on the task's card, at the place its report named for the question, or by the word of a lead. The
 * rest stays before him, and an answered one does not return.
 *
 *   Shed (parent, Threads on)  ->  Squash (its subtask, whose close is refused)  and  Trellis beside it
 *
 * What's real: server, task store, threads store, routes, the socket, the switches, the message queue. Mocked: constants
 * and the Claude CLI (no turn runs; its end is the event it sends). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-hold-items-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { recordTold } from '../helpers/session-told.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { openOwed } from '../../src/core/peers/structured-reply.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The rain comes on Friday. I take the first one unless you say otherwise.'
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true,
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }

interface Node { id: string; sid: string; title: string }
interface Answer { status: number; text: string }
interface Decision { ask: string; picks: string[] }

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
const stored = async (w: Node, id: string): Promise<OrgThread> => (await readThreads(w.id)).threads.find((x) => x.id === id)!
const asksHim = (t: OrgThread): boolean => asAsked(t as never).state === 'needs'
const waits = async (w: Node, id: string): Promise<boolean> => asksHim(await cardOf(w, id))
async function plainCard(w: Node, title: string): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  expect(r.status, r.text).toBe(201)
  return (JSON.parse(r.text) as { thread: { id: string } }).thread.id
}
const cardAsks = (w: Node, id: string, d: Decision): Promise<Answer> =>
  call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND }, w.sid)
/** A card of `w` that asks `d` and waits on him. */
async function asking(w: Node, title: string, d: Decision): Promise<string> {
  const id = await plainCard(w, title)
  went(await cardAsks(w, id, d))
  expect(await waits(w, id), `${title} asks him`).toBe(true)
  return id
}
const reportAsks = (w: Node, d: Decision, more: object = {}): Promise<Answer> =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND, ...more }, w.sid)
const reportCard = (w: Node, d: Decision): Promise<OrgThread> => vi.waitFor(async () => {
  const t = (await cardsOf(w)).find((x) => x.state === 'needs')
  expect(t, 'the card of the report\'s question').toBeDefined()
  expect(t!.options?.map((o) => o.label)).toEqual(d.picks)
  return t!
}, SOON)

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
/** His words on the decision of that card: a click on an option, or what he typed there. */
async function says(w: Node, id: string, words: string): Promise<void> {
  const shown = asAsked(await cardOf(w, id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), SOON)
}
/** He takes his last words on that card back before the task read them. */
async function takesBack(w: Node, id: string): Promise<void> {
  const key = (await stored(w, id)).messages.at(-1)!.key!
  const gone = await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${key}`)
  went(gone)
}
let told: ReturnType<typeof recordTold>
const statusOf = async (w: Node) => (await getTask(w.id)).user_status
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  told = recordTold()
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: SWITCHES }))
  await vi.waitFor(async () => expect(askThreadsNow() && eachMessageRead() && await asksOnceOn()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  told?.stop()
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The task's word on its work, which asks nothing. */
const WORKS = { state: 'working', next: 'Sweep the path meanwhile' }
const NETTING = 'order the netting by Friday'
const works = async (w: Node): Promise<void> => went(await call('PUT', `/api/v1/tasks/${w.id}/report`, WORKS, w.sid))
/** What the task still owes him: the items of its open hold. */
const owes = async (w: Node): Promise<string[]> => openOwed((await getTask(w.id)).result_report)?.items ?? []
/** Every question and step he reads under the task's Needs you now, once each. */
async function onHim(w: Node): Promise<string[]> {
  await syncUserStatuses(new Set([w.id]))
  const s = await statusOf(w)
  const items = (s?.actions ?? []).filter((a) => a.kind === 'ask' && !a.snoozedUntil).map((a) => a.summary)
  return s?.state === 'needs' ? items : []
}
const allPasses = async (...ws: Node[]): Promise<void> => {
  for (let i = 0; i < 2; i++) {
    await syncUserStatuses(new Set(ws.map((w) => w.id)))
    await runCardAnswers()
  }
  await syncUserStatuses(new Set(ws.map((w) => w.id)))
}
/** `w` asks `d` in its report, and its close is refused over it; `netting`: over a step of his in its note too. */
async function refused(w: Node, d: Decision, netting = false): Promise<void> {
  went(await reportAsks(w, d))
  await vi.waitFor(async () => expect(await statusOf(w)).toMatchObject({ state: 'needs', ask: d.ask }), SOON)
  if (netting) await updateTaskRaw(w.id, { note: `## Progress\n- [WAIT] You: ${NETTING}\n` } as never, { source: 'test' })
  const closed = await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
  expect(closed.status, closed.text).toBe(409)
  expect(closed.text).toContain('owed_to_user')
  expect(new Set(await owes(w))).toEqual(new Set([d.ask, ...(netting ? [`[WAIT] You: ${NETTING}`] : [])]))
}
/** He answered `d`: nowhere under the task any more, and only the netting is left where it was owed too. */
async function past(w: Node, d: Decision, netting = false): Promise<void> {
  const left = netting ? [expect.stringContaining(NETTING)] : []
  expect(await onHim(w), 'what he reads under the task').toEqual(left)
  expect(await owes(w), 'what the task still owes him').toEqual(left)
  expect(JSON.stringify((await statusOf(w))?.ask ?? '')).not.toContain(d.ask)
  expect((await cardsOf(w)).filter((t) => !t.closed && asksHim(t)).map((t) => t.ask), 'an open card of it asks him').toEqual([])
}
const notes = (w: Node, words: string): Promise<string[]> => told.told(w.sid, (m) => m.includes('<walnut-message') && m.includes(words))

describe('the question a task left at its refused close is answered where its report left it', () => {
  it.each([['alone', false], ['beside a step of his', true]])('on the card above, %s: it does not come back when the task goes on working', async (how, netting) => {
    const D: Decision = { ask: `Which bed takes the squash, ${how}?`, picks: ['The north bed', 'The south bed'] }
    const shed = await node('Shed'), squash = await node('Squash', shed.id)
    await refused(squash, D, netting)
    const above = await asking(shed, 'The squash', D)
    went(await reportAsks(squash, D, { same_as: above }))
    await allPasses(squash, shed)
    expect(await waits(shed, above)).toBe(true)
    await says(shed, above, D.picks[0]!)
    await vi.waitFor(async () => { await runCardAnswers(); expect(await notes(squash, D.picks[0]!)).toHaveLength(1) }, SOON)
    await allPasses(squash, shed)
    await past(squash, D, netting)
    await works(squash)
    await allPasses(squash, shed)
    await past(squash, D, netting)
    expect(await notes(squash, D.picks[0]!), 'told his answer once').toHaveLength(1)
  })
  it('on the card above, and the task goes on working before Walnut told it: it does not come back either', async () => {
    const D: Decision = { ask: 'Which bed takes the pumpkins?', picks: ['The north bed', 'The south bed'] }
    const shed = await node('Shed'), squash = await node('Squash', shed.id)
    await refused(squash, D)
    const above = await asking(shed, 'The pumpkins', D)
    went(await reportAsks(squash, D, { same_as: above }))
    await allPasses(squash, shed)
    // His team is stopped, so no note goes out.
    await updateTaskRaw(shed.id, { team_stop: { at: new Date().toISOString(), members: [{ id: squash.id }] } } as never, { source: 'test' })
    await says(shed, above, D.picks[1]!)
    await works(squash)
    await updateTaskRaw(shed.id, { team_stop: null } as never, { source: 'test' })
    await allPasses(squash, shed)
    await past(squash, D)
  })
  it('on the card above, which nobody answered: the task goes on working, and the question stays with him', async () => {
    const D: Decision = { ask: 'Which bed takes the leeks?', picks: ['The north bed', 'The south bed'] }
    const shed = await node('Shed'), leeks = await node('Leeks', shed.id)
    await refused(leeks, D)
    const above = await asking(shed, 'The leeks', D)
    went(await reportAsks(leeks, D, { same_as: above }))
    await works(leeks)
    await allPasses(leeks, shed)
    expect(await owes(leeks)).toEqual([D.ask])
    expect(await waits(shed, above)).toBe(true)
  })
  it('in another task: it does not come back when the task goes on working', async () => {
    const D: Decision = { ask: 'Which post holds the trellis?', picks: ['The oak post', 'The ash post'] }
    const shed = await node('Shed'), post = await node('Post', shed.id), trellis = await node('Trellis', shed.id)
    await refused(trellis, D)
    went(await reportAsks(post, D))
    const card = (await reportCard(post, D)).id
    went(await reportAsks(trellis, D, { same_as: post.id }))
    await vi.waitFor(async () => expect((await statusOf(trellis))?.sameAsk?.id).toBe(post.id), SOON)
    await says(post, card, D.picks[0]!)
    await works(post)
    await vi.waitFor(async () => { await runCardAnswers(); expect((await getTask(trellis.id)).status_report?.decision_owner?.told_at).toBeDefined() }, SOON)
    await works(trellis)
    await allPasses(trellis, post)
    await past(trellis, D)
  })
})

describe('a task left him two things at its refused close', () => {
  it('both are before him, each once; he answers one on its card, and the other alone stays', async () => {
    const D: Decision = { ask: 'Which bed for the squash?', picks: ['The north bed', 'The south bed'] }
    const squash = await node('Squash')
    await refused(squash, D, true)
    expect(await onHim(squash)).toEqual([D.ask, expect.stringContaining(NETTING)])
    await says(squash, (await reportCard(squash, D)).id, D.picks[0]!)
    await works(squash)
    await allPasses(squash)
    await past(squash, D, true)
  })
  it('he takes that answer back: the question is before him again, and the other stays', async () => {
    const D: Decision = { ask: 'Which bed for the kale?', picks: ['The north bed', 'The south bed'] }
    const kale = await node('Kale')
    await refused(kale, D, true)
    const card = (await reportCard(kale, D)).id
    await says(kale, card, D.picks[0]!)
    await takesBack(kale, card)
    await allPasses(kale)
    expect(await onHim(kale)).toEqual([D.ask, expect.stringContaining(NETTING)])
    expect(new Set(await owes(kale))).toEqual(new Set([D.ask, `[WAIT] You: ${NETTING}`]))
  })
  it('one is the question of a card above that names the task: his answer there ends it here, by its id alone', async () => {
    const shed = await node('Shed'), peas = await node('Peas', shed.id)
    const D: Decision = { ask: 'May I order the pea sticks?', picks: ['Yes, order them', 'Not yet'] }
    await updateTaskRaw(peas.id, { note: `## Progress\n- [WAIT] You: ${NETTING}\n` } as never, { source: 'test' })
    const card = await asking(shed, 'The pea sticks', D)
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${card}`, { add_tasks: [peas.id] }, shed.sid))
    expect((await call('POST', `/api/v1/tasks/${peas.id}/complete`, {}, peas.sid)).status).toBe(409)
    expect(await owes(peas)).toHaveLength(2)
    // The same words in the hold of another task are another question.
    const other = await node('Beets')
    await updateTaskRaw(other.id, { result_report: { via: 'complete', at: new Date().toISOString(), not_done: [D.ask], owed: { items: [D.ask], ask: D.ask, at: new Date().toISOString(), by: `task:${other.id}`, told: [other.id] } } } as never, { source: 'test' })
    await says(shed, card, D.picks[0]!)
    await vi.waitFor(async () => expect(await owes(peas)).toEqual([`[WAIT] You: ${NETTING}`]), SOON)
    expect(await onHim(peas)).toEqual([expect.stringContaining(NETTING)])
    expect(await owes(other)).toEqual([D.ask])
  })
  it('a hold an older Walnut wrote, with no id: the question ends in the same words, and the other stays', async () => {
    const D: Decision = { ask: 'Which bed for the garlic?', picks: ['The north bed', 'The south bed'] }
    const garlic = await node('Garlic')
    await refused(garlic, D, true)
    await updateTaskRaw(garlic.id, (cur) => { const { ids: _ids, ...owed } = cur.result_report!.owed!; return { result_report: { ...cur.result_report!, owed } } }, { source: 'test' })
    await says(garlic, (await reportCard(garlic, D)).id, D.picks[1]!)
    await works(garlic)
    await allPasses(garlic)
    await past(garlic, D, true)
  })
  it.each(['which it says is over, and why', 'whose place another question takes'])('one is the question of its report, %s: it is off the hold, and the other stays', async (how) => {
    const D: Decision = { ask: `Which bed for the chard, ${how}?`, picks: ['The north bed', 'The south bed'] }
    const chard = await node('Chard')
    await refused(chard, D, true)
    if (how.startsWith('which')) went(await call('PUT', `/api/v1/tasks/${chard.id}/report`, { ...WORKS, close_why: 'The north bed is flooded, so the south one it is.' }, chard.sid))
    else went(await reportAsks(chard, { ask: 'Which day suits you for the hoeing?', picks: ['Saturday', 'Sunday'] }, { ask_id: 'new' }))
    await allPasses(chard)
    expect(await owes(chard)).toEqual([`[WAIT] You: ${NETTING}`])
  })
  it('he puts one aside: the other alone is before him', async () => {
    const D: Decision = { ask: 'Which bed for the fennel?', picks: ['The north bed', 'The south bed'] }
    const fennel = await node('Fennel')
    await refused(fennel, D, true)
    await syncUserStatuses(new Set([fennel.id]))
    const item = (await statusOf(fennel))!.actions!.find((a) => a.summary === D.ask)!
    went(await call('PUT', `/api/v1/tasks/${fennel.id}/actions/${item.id}/snooze`, { until: new Date(Date.now() + 3_600_000).toISOString() }))
    expect(await onHim(fennel)).toEqual([expect.stringContaining(NETTING)])
    expect((await statusOf(fennel))?.ask).toContain(NETTING)
  })
  it('the task above answers one in his place: that one ends, and the next is before him', async () => {
    const shed = await node('Shed'), beans = await node('Beans', shed.id)
    await updateTaskRaw(beans.id, { note: '## Progress\n- [WAIT] You: pick the row for the beans\n- [WAIT] You: name the bean arch\n' } as never, { source: 'test' })
    await asking(shed, 'The beans', { ask: 'Which string ties the beans?', picks: ['The jute', 'The wire'] })
    const string = (await cardsOf(shed)).find((t) => t.ask === 'Which string ties the beans?')!.id
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${string}`, { add_tasks: [beans.id] }, shed.sid))
    expect((await call('POST', `/api/v1/tasks/${beans.id}/complete`, {}, beans.sid)).status).toBe(409)
    expect(await owes(beans)).toHaveLength(3)
    const answer = (text: string) => call('POST', '/api/v1/messages', { to: beans.id, text, answers_ask: true, expect_reply: false, force: true, reason: 'The beans wait on this.' }, shed.sid)
    await syncUserStatuses(new Set([beans.id]))
    const first = await answer('The row by the wall.')
    expect(first.status, first.text).toBeLessThan(300)
    expect(await owes(beans)).toEqual(['[WAIT] You: name the bean arch', 'Which string ties the beans?'])
    expect(await onHim(beans)).toEqual([expect.stringContaining('name the bean arch'), 'Which string ties the beans?'])
  })
})

describe('a task that left its question to one whose close was refused', () => {
  it.each([['that question alone', false], ['that question and a step of his', true]])('over %s: it is told his answer once, and asks him nothing', async (how, netting) => {
    const D: Decision = { ask: `Which gate gets the hinge, left with ${how}?`, picks: ['The north gate', 'The south gate'] }
    const shed = await node('Shed'), gate = await node('Gate', shed.id), hinge = await node('Hinge', shed.id)
    await refused(gate, D, netting)
    went(await reportAsks(hinge, D, { same_as: gate.id }))
    await vi.waitFor(async () => expect((await statusOf(hinge))?.sameAsk?.id).toBe(gate.id), SOON)
    await says(gate, (await reportCard(gate, D)).id, D.picks[0]!)
    await works(gate)
    await allPasses(gate, hinge, shed)
    await past(gate, D, netting)
    expect((await statusOf(hinge))?.sameAsk).toMatchObject({ id: gate.id, answered: true })
    await vi.waitFor(async () => expect(await notes(hinge, 'was answered there')).toHaveLength(1), SOON)
    await works(hinge)
    await allPasses(gate, hinge, shed)
    expect(await onHim(hinge)).toEqual([])
    expect(await notes(hinge, 'was answered there'), 'told once').toHaveLength(1)
  })
})
