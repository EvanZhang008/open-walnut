/**
 * Whether a question is the one he was asked before is said by the task, never guessed from its words: its old id, or the very same
 * words, is the same question; anything else is another one, and both wait on him. The old one ends by his answer or by the task's
 * own word, never because a newer one came.
 *
 * What's real: server, task store, threads store, routes, the socket, the status answer's reading. Mocked: constants and the Claude
 * CLI (a turn's end is the status answer of a fake session). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-question-by-id-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { askThreadsOn } from '../../src/core/org/ask-threads.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { askedOnThreads } from '../../src/core/org/card-decision.js'
import { reportAsksLineEnds } from '../../src/core/sessions/report-asks-now.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { pressWire } from '../../src/core/org/box-ref.js'
import { besideAsks } from '../../src/core/ask-decision.js'
import { asAsked } from '../../web/src/components/org/kept-question.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { ActionItem } from '../../src/core/action-needed.js'

const SOON = { timeout: 15_000, interval: 100 }
const WHY = 'The gardener of the shared garden picks'
interface Node { id: string; sid: string }
interface Question { ask: string; picks: [string, string] }
const PAINT: Question = { ask: 'Which paint for the fence?', picks: ['Linseed oil', 'Green paint'] }
const PAINT_AGAIN: Question = { ask: 'What shall the fence be painted with?', picks: PAINT.picks }
const PAINT_THIRD: Question = { ask: 'And the fence, oil or paint?', picks: ['Oil it', 'Paint it green'] }
const POT: Question = { ask: 'Which pot for the basil?', picks: ['The clay pot', 'The blue pot'] }
const SHED: Question = { ask: 'Where shall the shed stand?', picks: ['By the hedge', 'By the gate'] }

let port = 0
let n = 0
const held = (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const went = (r: { status: number; text: string }): void => expect(r.status, r.text.slice(0, 600)).toBeLessThan(300)

async function node(): Promise<Node> {
  n += 1
  const made = await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local' })
  went(made)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

/** The two ways a task puts a question to him: it sets its report, or its turn ends with it. */
type Said = { id?: string; over?: string }
const DOORS: Record<string, (w: Node, q: Question, said?: Said) => Promise<void>> = {
  'its report': async (w, q, said = {}) => went(await call('PUT', `/api/v1/tasks/${w.id}/report`, {
    state: 'needs', ask: q.ask, ask_kind: 'single', ask_options: q.picks, user_kind: 'user_own', user_kind_why: WHY,
    ...(said.id ? { ask_id: said.id } : {}), ...(said.over ? { close_why: said.over } : {}),
  }, w.sid)),
  'its turn\'s end': async (w, q, said = {}) => {
    const lines = ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${q.ask}`, `FOR_USER_ASK_OWN: user_own: ${WHY}`, 'FOR_USER_ASK_KIND: single', `FOR_USER_ASK_OPTIONS: ${q.picks.join(' | ')}`,
      ...(said.id ? [`FOR_USER_ASK_ID: ${said.id}`] : []), ...(said.over ? [`FOR_USER_ASK_CLOSE_WHY: ${said.over}`] : [])]
    await turnEnds(w, lines)
  },
}

/** A turn of `w` ends with these status lines. */
async function turnEnds(w: Node, lines: string[], askedAgain = lines): Promise<void> {
  let asked = 0
  held.set(w.sid, { sessionId: w.sid, askSideQuestion: async () => (asked++ ? askedAgain : lines).join('\n'), detach: () => {}, kill: () => {}, get active() { return false } })
  try { expect(await askStatus(w.id, w.sid, Date.now())).toBe(true) } finally { await settleStatusQuestion(w.sid, 10_000); held.delete(w.sid) }
}
/** The same for a board where a task's questions stay in its status, on no card. */
async function withoutCards(walk: (made: () => Promise<Node>) => Promise<void>): Promise<void> {
  const cards = async (on: boolean): Promise<void> => {
    went(await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, ask_threads: on } }))
    await vi.waitFor(async () => expect(await askThreadsOn()).toBe(on), { timeout: 10_000 })
  }
  await cards(false)
  try {
    await walk(async () => { const w = await node(); await updateTaskRaw(w.id, { threads_on: false } as never, { source: 'test' }); return w })
  } finally { await cards(true) }
}

const reportOf = async (w: Node) => (await getTask(w.id)).status_report
/** The question of `w`'s report, under the id it has. */
const idNow = async (w: Node): Promise<string> => (await reportOf(w))!.ask_id!
const cardsOf = async (w: Node): Promise<OrgThread[]> => {
  const r = await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)
  if (r.status === 409 && r.text.includes('threads_off')) return []
  went(r)
  return (JSON.parse(r.text) as { threads: OrgThread[] }).threads
}
const looseOf = async (w: Node): Promise<ActionItem[]> => {
  const r = await call('GET', `/api/tasks/${w.id}`)
  went(r)
  const s = (JSON.parse(r.text) as { task: { user_status?: { state: string; actions?: ActionItem[] } } }).task.user_status
  return s?.state === 'needs' ? (s.actions ?? []).filter((i) => i.kind === 'ask') : []
}
/** The question a card asks him now, as the page draws it: one he answered asks no more. */
const asksOn = (t: OrgThread & { heldAsk?: { ask: string } }): string | undefined => (t.closed || asAsked(t as never).state !== 'needs' ? undefined : t.ask ?? t.heldAsk?.ask)
/** Every question he is asked for the task now: on its cards, and in its status on no card. Twice shown is twice here. */
async function askedNow(w: Node): Promise<string[]> {
  const cards = (await cardsOf(w)).filter((t) => asksOn(t)), on = new Set(cards.map((t) => t.id))
  return [...cards.map((t) => asksOn(t)!), ...(await looseOf(w)).filter((i) => !(i.threadId && on.has(i.threadId))).map((i) => i.summary)].sort()
}
async function asks(w: Node, step: string, want: Question[]): Promise<void> {
  const check = async (): Promise<void> => { await syncUserStatuses(new Set([w.id])); await settleUserStatusSync(); expect(await askedNow(w), step).toEqual(want.map((q) => q.ask).sort()) }
  await vi.waitFor(check, SOON)
  // Nothing derived from it moves it later.
  for (let i = 0; i < 3; i++) await check()
}

/** The report was set hours before he reads it: within a few seconds of it, the status takes any move of the task for the report's own. */
async function setAWhileAgo(w: Node): Promise<void> {
  // Once a report: his first words move the task on, after it.
  if (Date.parse((await reportOf(w))!.at) < Date.now() - 3_600_000) return
  const at = new Date(Date.now() - 3 * 3_600_000).toISOString()
  await updateTaskRaw(w.id, (cur) => ({ status_report: { ...cur.status_report!, at, turn_ended_at: at, ...(cur.status_report!.own_write_at ? { own_write_at: at } : {}) }, phase_changed_at: at }) as never, { source: 'test' })
  await syncUserStatuses(new Set([w.id]))
}
async function send(w: Node, payload: { message: string }): Promise<void> {
  await setAWhileAgo(w)
  const before = (await getSessionByClaudeId(w.sid))?.humanInputAt
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, ...payload } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }; if (f.type === 'res' && f.id === 'r-1') resolve(f) })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
  await vi.waitFor(async () => expect((await getSessionByClaudeId(w.sid))?.humanInputAt).not.toBe(before), SOON)
}
/** He presses `pick` on the card that asks `q`. */
async function picks(w: Node, q: Question, pick: string): Promise<void> {
  const card = (await cardsOf(w)).find((t) => asksOn(t) === q.ask)! as OrgThread & { heldAsk?: { id: string } }
  await send(w, { message: pick, threadId: card.id, ...pressWire({ ask: card.heldAsk?.id ?? card.askId!, pick }) } as never)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS } }))
  await vi.waitFor(async () => expect(await askThreadsOn()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each(Object.entries(DOORS))('a question he has not answered, and what %s says next', (_door, put) => {
  it('another question: both wait on him side by side, and he answers each apart', async () => {
    const w = await node()
    await put(w, PAINT)
    await asks(w, 'the first question', [PAINT])
    const paint = await idNow(w)
    await put(w, SHED)
    await asks(w, 'another one beside it', [PAINT, SHED])
    expect(await idNow(w)).not.toBe(paint)
    await picks(w, PAINT, 'Linseed oil')
    await asks(w, 'he answered the older one', [SHED])
    await picks(w, SHED, 'By the hedge')
    await asks(w, 'he answered both', [])
  }, 60_000)

  it('the same question in other words, by its id: one question on one card', async () => {
    const w = await node()
    await put(w, PAINT)
    await asks(w, 'the first wording', [PAINT])
    const id = await idNow(w), before = (await cardsOf(w)).length
    await put(w, PAINT_AGAIN, { id })
    await asks(w, 'the new wording in its place', [PAINT_AGAIN])
    expect(await idNow(w)).toBe(id)
    expect(await cardsOf(w)).toHaveLength(before)
  }, 60_000)

  it('other words and no id: Walnut does not guess, and both show', async () => {
    const w = await node()
    await put(w, PAINT)
    await asks(w, 'the first wording', [PAINT])
    await put(w, PAINT_AGAIN)
    await asks(w, 'the second one beside it', [PAINT, PAINT_AGAIN])
    // Its card asks no more by the task's word alone: nothing brings it back.
    const old = (await cardsOf(w)).find((t) => asksOn(t) === PAINT.ask)!
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${old.id}`, { close: 'dropped', close_why: 'The newer card asks it better.' }, w.sid))
    await asks(w, 'the older one closed by the task', [PAINT_AGAIN])
    // Its reason ended it: it is not asked again once the newer one is over either.
    await picks(w, PAINT_AGAIN, 'Green paint')
    await asks(w, 'the newer one answered', [])
    await put(w, SHED)
    await asks(w, 'another one later', [SHED])
    expect(besideAsks(await reportOf(w))).toEqual([])
  }, 60_000)

  it('other words with no id, then the same words with the id of the first: one question again, and his answer ends it', async () => {
    const w = await node()
    await put(w, PAINT)
    await asks(w, 'the first wording', [PAINT])
    const id = await idNow(w)
    await put(w, PAINT_AGAIN)
    await asks(w, 'both, as nobody said they are one', [PAINT, PAINT_AGAIN])
    await put(w, PAINT_AGAIN, { id })
    await asks(w, 'said to be the first', [PAINT_AGAIN])
    expect(await idNow(w)).toBe(id)
    expect(besideAsks(await reportOf(w))).toEqual([])
    await picks(w, PAINT_AGAIN, 'Green paint')
    await asks(w, 'he answered it', [])
  }, 60_000)

  it('three asked, and the last is said to be the second: two wait, and a press on either card answers the one question', async () => {
    const w = await node()
    await put(w, POT)
    const pot = await idNow(w)
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, PAINT_AGAIN)
    await asks(w, 'nobody said two of them are one', [POT, PAINT, PAINT_AGAIN])
    // What a page he has open still draws.
    const again = await idNow(w), old = (await cardsOf(w)).find((t) => asksOn(t) === PAINT_AGAIN.ask)!
    await put(w, PAINT_AGAIN, { id: paint })
    await asks(w, 'the last is the second', [POT, PAINT_AGAIN])
    expect(await idNow(w)).toBe(paint)
    expect(besideAsks(await reportOf(w)).map((q) => [q.ask_id, q.ask])).toEqual([[pot, POT.ask]])
    const card = (await cardsOf(w)).find((t) => asksOn(t) === PAINT_AGAIN.ask)!
    expect(card.id, 'on the card it always had').not.toBe(old.id)
    await send(w, { message: 'Green paint', threadId: old.id, ...pressWire({ ask: again, pick: 'Green paint' }) } as never)
    await asks(w, 'pressed on the card that joined it', [POT])
    const said = (await readThreads(w.id)).threads.find((t) => t.id === card.id)!.messages.filter((m) => m.text === 'Green paint')
    expect(said.map((m) => m.answers?.ask_id)).toEqual([paint])
    await picks(w, POT, 'The clay pot')
    await asks(w, 'nothing left', [])
  }, 60_000)

  it('the second of three put again in words nobody used, by its id: it is worded anew, and the last waits on', async () => {
    const w = await node()
    await put(w, POT)
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, SHED)
    await asks(w, 'three', [POT, PAINT, SHED])
    const shed = await idNow(w), before = (await cardsOf(w)).length
    await put(w, PAINT_THIRD, { id: paint })
    await asks(w, 'the second in its newest words', [POT, PAINT_THIRD, SHED])
    expect([await idNow(w), await cardsOf(w)]).toEqual([paint, expect.objectContaining({ length: before })])
    expect(besideAsks(await reportOf(w)).map((q) => q.ask_id)).toContain(shed)
    await picks(w, SHED, 'By the gate')
    await asks(w, 'the last answered', [POT, PAINT_THIRD])
    await picks(w, PAINT_THIRD, 'Oil it')
    await asks(w, 'the second answered', [POT])
  }, 60_000)

  it('what he put aside on either card stays aside once the two are said to be one', async () => {
    for (const aside of [PAINT, PAINT_AGAIN]) {
      const w = await node()
      await put(w, PAINT)
      const paint = await idNow(w)
      await put(w, PAINT_AGAIN)
      await asks(w, 'both', [PAINT, PAINT_AGAIN])
      const card = (await cardsOf(w)).find((t) => asksOn(t) === aside.ask)!
      went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card.id}`, { snooze: new Date(Date.now() + 7_200_000).toISOString() }))
      await put(w, PAINT_AGAIN, { id: paint })
      const awake = async () => (await looseOf(w)).filter((i) => !i.snoozedUntil).map((i) => i.summary)
      await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); await settleUserStatusSync(); expect([await idNow(w), await awake()], aside.ask).toEqual([paint, []]) }, SOON)
    }
  }, 60_000)

  it('the old one is over, with a reason: it goes, and its card says why', async () => {
    const w = await node()
    await put(w, PAINT)
    await asks(w, 'the first question', [PAINT])
    await put(w, SHED, { over: 'The fence is torn down.' })
    await asks(w, 'only the new one', [SHED])
    expect((await cardsOf(w)).filter((t) => t.closed).map((t) => t.closed!.why)).toEqual(['The fence is torn down.'])
    expect(besideAsks(await reportOf(w))).toEqual([])
  }, 60_000)
})

it('what he put aside stays aside when the task asks another question', async () => {
  const w = await node(), put = DOORS['its report']!
  await put(w, PAINT)
  await asks(w, 'the first question', [PAINT])
  const until = new Date(Date.now() + 3 * 86_400_000).toISOString()
  await updateTaskRaw(w.id, { action_snoozes: [{ id: await idNow(w), until, at: new Date().toISOString() }] } as never, { source: 'test' })
  await put(w, SHED)
  await vi.waitFor(async () => {
    const card = (await cardsOf(w)).find((t) => t.ask === PAINT.ask)
    expect(card?.snoozed).toMatchObject({ until, by: 'human' })
  }, SOON)
  await syncUserStatuses(new Set([w.id])); await settleUserStatusSync()
  expect((await cardsOf(w)).find((t) => t.ask === PAINT.ask)?.snoozed).toMatchObject({ until })
}, 60_000)

it('he answered it, and the task puts it again in its very words: he is not asked again', async () => {
  const w = await node(), put = DOORS['its report']!
  await put(w, PAINT)
  await asks(w, 'the question', [PAINT])
  await picks(w, PAINT, 'Linseed oil')
  await asks(w, 'he answered it', [])
  const again = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: PAINT.ask.toUpperCase(), ask_kind: 'single', ask_options: PAINT.picks, user_kind: 'user_own', user_kind_why: WHY }, w.sid)
  expect(again.status, again.text).toBe(409)
  expect(again.text).toContain('Linseed oil')
  await asks(w, 'told his answer, not asked again', [])
}, 60_000)

/** `w` as on the usual board (ask_threads on), its own Threads off: he has no page that shows a card of it. */
const threadsOff = async (): Promise<Node> => { const w = await node(); await updateTaskRaw(w.id, { threads_on: false } as never, { source: 'test' }); return w }
/** What still asks him in the store itself, drawn anywhere or not: the task's cards, and its report's questions on none. */
const storedAsks = async (w: Node): Promise<string[]> => [...askedOnThreads(await getTask(w.id), (await readThreads(w.id)).threads).map((d) => d.ask), ...besideAsks(await reportOf(w)).filter((q) => !q.thread).map((q) => q.ask!)].sort()

it('a task whose Threads he turned off asks two questions: both have a box with choices, and each ends alone', async () => {
  for (const [door, put] of Object.entries(DOORS)) {
    const w = await threadsOff()
    await put(w, PAINT)
    await asks(w, `${door}: the first`, [PAINT])
    await put(w, SHED)
    await asks(w, `${door}: both`, [PAINT, SHED])
    const both = await looseOf(w)
    expect(both.map((i) => [i.summary, i.options?.map((o) => o.label)]).sort(), door).toEqual([[SHED.ask, SHED.picks], [PAINT.ask, PAINT.picks]])
    expect((await readThreads(w.id)).threads.filter((t) => !t.closed && t.state === 'needs'), `${door}: none on a card he cannot open`).toEqual([])
    // The newest pressed: the older one stays, also once the task reports without a question.
    const newest = both.find((i) => i.summary === SHED.ask)!
    await send(w, { message: 'By the hedge', ...pressWire({ ask: newest.hold ?? newest.id, pick: 'By the hedge' }) } as never)
    await asks(w, `${door}: the newest pressed`, [PAINT])
    went(await works(w))
    await asks(w, `${door}: the task works on`, [PAINT])
    await setAWhileAgo(w)
    await put(w, POT)
    await asks(w, `${door}: another one`, [PAINT, POT])
    await inBox(w, PAINT)
    await asks(w, `${door}: the older one picked in its box`, [POT])
  }
}, 120_000)

it('a line in the chat of a task whose Threads are off ends every question it has out, and the task is told of each', async () => {
  for (const [door, put] of Object.entries(DOORS)) {
    const w = await threadsOff()
    await put(w, PAINT)
    await put(w, SHED)
    await asks(w, `${door}: both`, [PAINT, SHED])
    const ends = await reportAsksLineEnds(await getTask(w.id))
    expect(ends.map((q) => q.ask).sort(), `${door}: what the task is told`).toEqual([SHED.ask, PAINT.ask])
    await send(w, { message: 'The gate squeaks again.' })
    await asks(w, `${door}: none waits`, [])
    expect(await storedAsks(w), `${door}: nothing asks on unseen`).toEqual([])
  }
}, 120_000)

it('Threads turned off while two questions wait: the one on a card comes back over the chat, put aside as he left it', async () => {
  for (const aside of [false, true]) {
    const w = await node(), put = DOORS['its report']!
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, SHED)
    await asks(w, 'both on cards', [PAINT, SHED])
    const card = (await cardsOf(w)).find((t) => asksOn(t) === PAINT.ask)!
    if (aside) went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card.id}`, { snooze: new Date(Date.now() + 7_200_000).toISOString() }))
    went(await call('PATCH', `/api/tasks/${w.id}`, { threads_on: false }))
    await vi.waitFor(async () => {
      await syncUserStatuses(new Set([w.id]))
      await settleUserStatusSync()
      expect((await looseOf(w)).map((i) => [i.summary, i.options?.length, !!i.snoozedUntil]).sort()).toEqual([[SHED.ask, 2, false], [PAINT.ask, 2, aside]])
    }, SOON)
    expect((await readThreads(w.id)).threads.find((t) => t.id === card.id)!.closed?.why).toBe('It is asked over the chat now.')
    expect(besideAsks(await reportOf(w)).map((q) => [q.ask_id, q.thread])).toEqual([[paint, '']])
  }
}, 90_000)

it('a task does not close over a question that waits on him, whichever report asked it: each is named with its id', async () => {
  const close = (w: Node) => call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
  for (const [threads, made] of [['on', node], ['off', threadsOff]] as const) {
    for (const [door, put] of Object.entries(DOORS)) {
      const w = await made(), step = `Threads ${threads}, ${door}`
      await put(w, PAINT)
      const paint = await idNow(w)
      await put(w, SHED)
      await asks(w, `${step}: both`, [PAINT, SHED])
      if (threads === 'on') await picks(w, SHED, 'By the hedge')
      else { const i = (await looseOf(w)).find((x) => x.summary === SHED.ask)!; await send(w, { message: 'By the hedge', ...pressWire({ ask: i.hold ?? i.id, pick: 'By the hedge' }) } as never) }
      await asks(w, `${step}: he answered the newest`, [PAINT])
      went(await works(w))
      const held = await close(w)
      expect([held.status, held.text.includes('owed_to_user'), held.text.includes(PAINT.ask), held.text.includes(paint)], held.text).toEqual([409, true, true, true])
      await asks(w, `${step}: the refusal asks it nowhere else`, [PAINT])
      if (threads === 'on') await picks(w, PAINT, 'Linseed oil')
      else await inBox(w, PAINT)
      await asks(w, `${step}: he answered it`, [])
      const done = await close(w)
      expect([done.status, (await getTask(w.id)).phase], done.text).toEqual([200, 'COMPLETE'])
    }
    // Three wait: all three are named. One the task ends with a reason is owed no more.
    const w = await made(), put = DOORS['its report']!, ids: string[] = []
    for (const q of [PAINT, SHED, POT]) { await put(w, q); ids.push(await idNow(w)) }
    await asks(w, `Threads ${threads}: three`, [PAINT, SHED, POT])
    const held = await close(w)
    expect(held.status, held.text).toBe(409)
    for (const id of ids) expect(held.text).toContain(id)
    await asks(w, `Threads ${threads}: three still, each once`, [PAINT, SHED, POT])
    const v = await made()
    await put(v, PAINT)
    const over = await idNow(v)
    await asks(v, 'one', [PAINT])
    await put(v, SHED)
    await asks(v, 'two', [PAINT, SHED])
    const card = (await cardsOf(v)).find((t) => asksOn(t) === PAINT.ask)
    if (threads === 'on') went(await call('PATCH', `/api/v1/tasks/${v.id}/threads/${card!.id}`, { close: 'dropped', close_why: 'The fence is torn down.' }, v.sid))
    else went(await call('PUT', `/api/v1/tasks/${v.id}/report`, { state: 'working', next: 'It digs on.', ask_id: over, close_why: 'The fence is torn down.' }, v.sid))
    await asks(v, `Threads ${threads}: the task ended the older one`, [SHED])
    went(await call('PUT', `/api/v1/tasks/${v.id}/report`, { state: 'working', next: 'It digs on.', ask_id: await idNow(v), close_why: 'The shed is not built.' }, v.sid))
    await asks(v, `Threads ${threads}: and the other`, [])
    went(await close(v))
  }
}, 180_000)

it('he answered the last of three, and then its task says it is the second: his answer is of both', async () => {
  const said = (w: Node, q: Question, id: string) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: q.ask, ask_kind: 'single', ask_options: q.picks, user_kind: 'user_own', user_kind_why: WHY, ask_id: id }, w.sid)
  for (const [door, put] of Object.entries(DOORS)) {
    const w = await node()
    await put(w, POT)
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, PAINT_AGAIN)
    await asks(w, `${door}: three`, [POT, PAINT, PAINT_AGAIN])
    await picks(w, PAINT_AGAIN, 'Green paint')
    await asks(w, `${door}: the last answered`, [POT, PAINT])
    if (door === 'its report') {
      const r = await said(w, PAINT_AGAIN, paint)
      expect([r.status, r.text.includes('Green paint')], r.text).toEqual([409, true])
    } else {
      // Told his answer, it leaves the question out.
      const lines = ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${PAINT_AGAIN.ask}`, `FOR_USER_ASK_OWN: user_own: ${WHY}`, 'FOR_USER_ASK_KIND: single', `FOR_USER_ASK_OPTIONS: ${PAINT_AGAIN.picks.join(' | ')}`, `FOR_USER_ASK_ID: ${paint}`]
      await turnEnds(w, lines, ['FOR_USER_STATE: working', 'FOR_USER_NEXT: It paints the fence green.'])
    }
    await asks(w, `${door}: he is not asked it again`, [POT])
  }
}, 120_000)

it('he answered one of three, another is asked since, and then its task says the answered one is an older one: his answer is of both', async () => {
  for (const [door, put] of Object.entries(DOORS)) {
    const w = await node()
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, PAINT_AGAIN)
    await asks(w, `${door}: two`, [PAINT, PAINT_AGAIN])
    await picks(w, PAINT_AGAIN, 'Green paint')
    await asks(w, `${door}: the last answered`, [PAINT])
    // The report asks a newer one: the answered one is on its card alone.
    await put(w, POT)
    await asks(w, `${door}: a newer one`, [PAINT, POT])
    if (door === 'its report') {
      const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: PAINT_AGAIN.ask, ask_kind: 'single', ask_options: PAINT_AGAIN.picks, user_kind: 'user_own', user_kind_why: WHY, ask_id: paint }, w.sid)
      expect([r.status, r.text.includes('Green paint')], r.text).toEqual([409, true])
    } else {
      const lines = ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${PAINT_AGAIN.ask}`, `FOR_USER_ASK_OWN: user_own: ${WHY}`, 'FOR_USER_ASK_KIND: single', `FOR_USER_ASK_OPTIONS: ${PAINT_AGAIN.picks.join(' | ')}`, `FOR_USER_ASK_ID: ${paint}`]
      await turnEnds(w, lines, ['FOR_USER_STATE: working', 'FOR_USER_NEXT: It paints the fence green.'])
    }
    await asks(w, `${door}: the newer one waits on`, [POT])
  }
}, 120_000)

it('he closed the card of the last of two, and then its task says it is the first: closed for both', async () => {
  const w = await node(), put = DOORS['its report']!
  await put(w, PAINT)
  const paint = await idNow(w)
  await put(w, PAINT_AGAIN)
  await asks(w, 'two', [PAINT, PAINT_AGAIN])
  const last = (await cardsOf(w)).find((t) => asksOn(t) === PAINT_AGAIN.ask)!
  went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${last.id}`, { close: 'dropped' }))
  await asks(w, 'the last one closed', [PAINT])
  const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: PAINT_AGAIN.ask, ask_kind: 'single', ask_options: PAINT_AGAIN.picks, user_kind: 'user_own', user_kind_why: WHY, ask_id: paint }, w.sid)
  expect([r.status, r.text.includes('closed')], r.text).toEqual([409, true])
  await asks(w, 'he is asked neither', [])
}, 60_000)

it('a report names the id of a question he answered: it is told so in one line, and the other question waits on', async () => {
  const w = await node(), put = DOORS['its report']!
  await put(w, PAINT)
  const paint = await idNow(w)
  await put(w, SHED)
  const shed = await idNow(w)
  await picks(w, PAINT, 'Linseed oil')
  await asks(w, 'the older one answered', [SHED])
  const again = (more: object = {}) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: SHED.ask, ask_kind: 'single', ask_options: SHED.picks, user_kind: 'user_own', user_kind_why: WHY, ask_id: paint, ...more }, w.sid)
  for (const time of ['first', 'second']) expect((await again()).status, `told his answer, the ${time} time`).toBe(409)
  const r = await again({ same_ask_reason: 'It asks about the shed, not the paint.' })
  expect([r.status, r.text], r.text).toEqual([200, expect.stringContaining(`ask_id ${paint} was not used: that question is over. The user is asked ${shed}.`)])
  await asks(w, 'the other one waits', [SHED])
  const unknown = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: POT.ask, ask_kind: 'single', ask_options: POT.picks, user_kind: 'user_own', user_kind_why: WHY, ask_id: 'ask-nobody' }, w.sid)
  expect([unknown.status, unknown.text], unknown.text).toEqual([200, expect.stringContaining('ask_id ask-nobody was not used: no question of this task has that id.')])
  await asks(w, 'both wait', [SHED, POT])
}, 60_000)

it('a task that keeps no cards says its last question is the second: one box fewer, and one drawn before counts for it', async () => {
  await withoutCards(async (made) => {
    for (const [door, put] of Object.entries(DOORS)) {
      const w = await made()
      await put(w, POT)
      await put(w, PAINT)
      const paint = await idNow(w)
      await put(w, PAINT_AGAIN)
      const again = await idNow(w)
      await asks(w, `${door}: three`, [POT, PAINT, PAINT_AGAIN])
      await put(w, PAINT_AGAIN, { id: paint })
      await asks(w, `${door}: two`, [POT, PAINT_AGAIN])
      expect(await idNow(w)).toBe(paint)
      await send(w, { message: 'Green paint', ...pressWire({ ask: again, pick: 'Green paint' }) } as never)
      await asks(w, `${door}: pressed under its other id`, [POT])
      await put(w, SHED)
      const shed = await idNow(w)
      await put(w, PAINT)
      const oil = await idNow(w)
      await put(w, PAINT_THIRD, { id: shed })
      await asks(w, `${door}: an older one worded anew`, [POT, PAINT, PAINT_THIRD])
      expect([await idNow(w), besideAsks(await reportOf(w)).some((q) => q.ask_id === oil)]).toEqual([shed, true])
    }
    // He answered the last one first: its task is told, and he is not asked again.
    const w = await made(), put = DOORS['its report']!
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, PAINT_AGAIN)
    await asks(w, 'both', [PAINT, PAINT_AGAIN])
    await send(w, { message: 'Green paint', ...pressWire({ ask: await idNow(w), pick: 'Green paint' }) } as never)
    await asks(w, 'the last answered', [PAINT])
    const r = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: PAINT_AGAIN.ask, ask_kind: 'single', ask_options: PAINT_AGAIN.picks, user_kind: 'user_own', user_kind_why: WHY, ask_id: paint }, w.sid)
    expect([r.status, r.text.includes('already answered')], r.text).toEqual([409, true])
    await asks(w, 'his answer is of both', [])
  })
}, 120_000)

it('a task that keeps no cards asks two questions: both are in its status, and words in the box of one end that one alone', async () => {
  await withoutCards(async (made) => {
    const w = await made(), put = DOORS['its report']!
    await put(w, PAINT)
    await asks(w, 'the first question', [PAINT])
    const paint = await idNow(w)
    await put(w, SHED)
    await asks(w, 'both', [PAINT, SHED])
    const old = (await looseOf(w)).find((i) => i.id === paint)!
    expect(old.options?.map((o) => o.label)).toEqual(PAINT.picks)
    await send(w, { message: 'Linseed oil', ...pressWire({ ask: old.hold!, pick: 'Linseed oil' }) } as never)
    await asks(w, 'the older one answered', [SHED])
    await vi.waitFor(async () => expect(besideAsks(await reportOf(w))).toEqual([]), SOON)
  })
}, 60_000)

it('a task that keeps no cards says one of two is over: the one it names, and never the newer by mistake', async () => {
  await withoutCards(async (made) => {
    for (const [door, end] of [
      ['its report', async (w: Node, why: string, id?: string) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'It digs on.', close_why: why, ...(id ? { ask_id: id } : {}) }, w.sid)],
      ['its turn\'s end', async (w: Node, why: string, id?: string) => { await turnEnds(w, ['FOR_USER_STATE: working', 'FOR_USER_NEXT: It digs on.', `FOR_USER_ASK_CLOSE_WHY: ${id ? `${id}: ` : ''}${why}`]); return undefined }],
    ] as const) {
      const w = await made(), put = DOORS[door]!
      await put(w, PAINT)
      const paint = await idNow(w)
      await put(w, SHED)
      const shed = await idNow(w)
      await asks(w, `${door}: both`, [PAINT, SHED])
      const unnamed = await end(w, 'The fence is torn down.')
      if (unnamed) { expect(unnamed.status, unnamed.text).toBe(409); for (const id of [paint, shed]) expect(unnamed.text).toContain(id) }
      await asks(w, `${door}: none named, none ends`, [PAINT, SHED])
      await end(w, 'The fence is torn down.', paint)
      await asks(w, `${door}: the named one is over`, [SHED])
      expect(await idNow(w)).toBe(shed)
      await end(w, 'The shed is not built.')
      await asks(w, `${door}: the only one left needs no name`, [])
    }
    // It wrote its report itself, and its turn then ends with the reason for the older one.
    const w = await made(), put = DOORS['its report']!
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, SHED)
    await turnEnds(w, ['FOR_USER_STATE: working', `FOR_USER_ASK_CLOSE_WHY: ${paint}: The fence is torn down.`])
    await asks(w, 'its own report of the turn stands, without the older one', [SHED])
  })
}, 120_000)

it('a task that keeps no cards puts the first of two again in its very words: it is there once, under its id', async () => {
  await withoutCards(async (made) => {
    const w = await made(), put = DOORS['its report']!
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, SHED)
    await put(w, PAINT)
    await asks(w, 'both, each once', [PAINT, SHED])
    expect(await idNow(w)).toBe(paint)
  })
}, 60_000)

it('a task that keeps no cards says that its second question is the first in other words: it is there once, under the first id', async () => {
  await withoutCards(async (made) => {
    for (const [door, put] of Object.entries(DOORS)) {
      const w = await made()
      await put(w, PAINT)
      const paint = await idNow(w)
      await put(w, PAINT_AGAIN)
      await asks(w, `${door}: both`, [PAINT, PAINT_AGAIN])
      await put(w, PAINT_AGAIN, { id: paint })
      await asks(w, `${door}: one`, [PAINT_AGAIN])
      expect(await idNow(w)).toBe(paint)
      expect(besideAsks(await reportOf(w))).toEqual([])
    }
  })
}, 120_000)

it('its lead answers one of two in his place: the one it names, and with none named it is told which there are', async () => {
  await withoutCards(async (made) => {
    const lead = await made(), w = await made(), put = DOORS['its report']!
    await updateTaskRaw(w.id, { parent_task_id: lead.id } as never, { source: 'test' })
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, SHED)
    const shed = await idNow(w)
    await asks(w, 'both', [PAINT, SHED])
    const answer = (more: object = {}) => call('POST', '/api/v1/messages', { to: w.id, text: 'Linseed oil, it is in the shed.', title: 'Decided', expect_reply: false, answers_ask: true, ...more }, lead.sid)
    const unnamed = await answer()
    expect(unnamed.status, unnamed.text).toBe(409)
    for (const id of [paint, shed]) expect(unnamed.text).toContain(id)
    await asks(w, 'refused, both wait', [PAINT, SHED])
    // Whether he alone may answer goes by the kind of the question that is named, never by the newer one's.
    const kindOfPaint = (kind: string) => updateTaskRaw(w.id, (cur) => { const r = structuredClone(cur.status_report) as never as { ask_taken: { ask: { ask_own: { kind: string } } } }; r.ask_taken.ask.ask_own.kind = kind; return { status_report: r } as never }, { source: 'test' })
    await kindOfPaint('spending')
    const his = await answer({ ask_id: paint })
    expect([his.status, his.text.includes('user_words')], his.text).toEqual([409, true])
    await kindOfPaint('user_own')
    went(await answer({ ask_id: paint }))
    await asks(w, 'the named one is answered', [SHED])
    expect((await getTask(w.id)).asks_answered).toMatchObject([{ askId: paint }])
    expect(besideAsks(await reportOf(w))).toEqual([])
    // Eight days on it is answered still.
    const age = () => updateTaskRaw(w.id, (cur) => { const old = { ...cur.asks_answered![0]!, at: new Date(Date.now() - 8 * 86_400_000).toISOString() }; return { ask_answered: old, asks_answered: [old] } as never }, { source: 'test' })
    await age()
    await asks(w, 'eight days later', [SHED])
    // Taken back, it is his again.
    went(await call('POST', `/api/v1/tasks/${w.id}/ask-answer/withdraw`, { reason: 'It was the wrong tin.' }, lead.sid))
    await asks(w, 'taken back', [PAINT, SHED])
    // Answered again: the task that puts it once more is told, at its report, and at its turn's end nobody is asked.
    went(await answer({ ask_id: paint }))
    const again = await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: PAINT.ask, ask_kind: 'single', ask_options: PAINT.picks, user_kind: 'user_own', user_kind_why: WHY }, w.sid)
    expect([again.status, again.text.includes('Linseed oil')], again.text).toEqual([409, true])
    await DOORS['its turn\'s end']!(w, PAINT)
    await asks(w, 'put again at its turn\'s end', [SHED])
    // A reason that names the answered one is told so and keeps nothing out; one that names none is for the one that waits.
    const over = (more: object) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'It digs on.', close_why: 'The fence is torn down.', ...more }, w.sid)
    const nowhere = await over({ ask_id: 'ask-nothere' })
    expect([nowhere.status, nowhere.text.includes('Send it again without close_why')], nowhere.text).toEqual([409, true])
    const past = await over({ ask_id: paint, next: 'It paints on.' })
    went(past)
    expect(past.text).toContain(`${paint} was over already`)
    expect((await reportOf(w))!.next).toContain('It paints on.')
    await asks(w, 'the other one still waits', [SHED])
    went(await over({}))
    await asks(w, 'the only one that waited is over', [])
  })
}, 90_000)

it('its lead answers the one that waits beside a question left to another task: his words since it was put, and its kind, are looked at', async () => {
  await withoutCards(async (made) => {
    const lead = await made(), mate = await made(), w = await made(), put = DOORS['its report']!
    for (const t of [mate, w]) await updateTaskRaw(t.id, { parent_task_id: lead.id } as never, { source: 'test' })
    await put(mate, SHED)
    await put(w, PAINT)
    await asks(w, 'its own', [PAINT])
    went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: SHED.ask, same_as: mate.id, user_kind: 'user_own', user_kind_why: WHY }, w.sid))
    await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); expect((await getTask(w.id)).user_status?.sameAsk?.id).toBe(mate.id) }, SOON)
    expect(besideAsks(await reportOf(w))).toMatchObject([{ ask: PAINT.ask, thread: '' }])
    const answer = (more: object = {}) => call('POST', '/api/v1/messages', { to: w.id, text: 'Linseed oil.', title: 'Decided', expect_reply: false, answers_ask: true, ...more }, lead.sid)
    const kindOfPaint = (kind: string) => updateTaskRaw(w.id, (cur) => { const r = structuredClone(cur.status_report) as never as { ask_taken: { ask: { ask_own: { kind: string } } } }; r.ask_taken.ask.ask_own.kind = kind; return { status_report: r } as never }, { source: 'test' })
    await kindOfPaint('spending')
    const his = await answer()
    expect([his.status, his.text.includes('user_words')], his.text).toEqual([409, true])
    await kindOfPaint('user_own')
    const words = 'Show me both paints on a board first.'
    await send(w, { message: words })
    const spoke = await answer()
    expect([spoke.status, spoke.text.includes('user_spoke_since'), spoke.text.includes(words)], spoke.text).toEqual([409, true, true])
    went(await answer({ user_words: `"${words}"` }))
    expect((await getTask(w.id)).asks_answered).toMatchObject([{ ask: PAINT.ask }])
    expect(besideAsks(await reportOf(w))).toEqual([])
  })
}, 60_000)

it('its lead answers the question on show while an older one waits on a card: no id is needed', async () => {
  const lead = await node(), w = await node(), put = DOORS['its report']!
  await updateTaskRaw(w.id, { parent_task_id: lead.id } as never, { source: 'test' })
  await put(w, PAINT)
  await put(w, SHED)
  const shed = await idNow(w)
  await asks(w, 'both', [PAINT, SHED])
  went(await call('POST', '/api/v1/messages', { to: w.id, text: 'By the hedge.', title: 'Decided', expect_reply: false, answers_ask: true }, lead.sid))
  expect((await getTask(w.id)).asks_answered).toMatchObject([{ askId: shed }])
  await asks(w, 'the older one still waits', [PAINT])
}, 60_000)

it.each(Object.entries(DOORS))('%s asks a third question and says which older one is over', async (_door, put) => {
  await withoutCards(async (made) => {
    const w = await made()
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, SHED)
    await put(w, POT, { over: `${paint}: The fence is torn down.` })
    await asks(w, 'the named one is over, the other two wait', [SHED, POT])
  })
}, 60_000)

/** `w`'s close is refused over what he has not answered. */
const refusedClose = async (w: Node): Promise<void> => {
  const r = await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
  expect([r.status, r.text.includes('owed_to_user')], r.text).toEqual([409, true])
}
/** He answers `q` in the box his status draws for it. */
const inBox = async (w: Node, q: Question): Promise<void> => {
  const item = (await looseOf(w)).find((i) => i.summary === q.ask)!
  expect(item.options?.map((o) => o.label), q.ask).toEqual(q.picks)
  await send(w, { message: q.picks[0], ...pressWire({ ask: item.hold!, pick: q.picks[0] }) } as never)
}
const works = (w: Node, more: object = {}) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', next: 'It digs on.', ...more }, w.sid)

it('a refused close keeps the first question, and the task asks two more: he sees each once, and each ends alone', async () => {
  await withoutCards(async (made) => {
    const w = await made(), put = DOORS['its report']!
    await put(w, PAINT)
    const paint = await idNow(w)
    await asks(w, 'the first question', [PAINT])
    await refusedClose(w)
    await asks(w, 'the close left it to him', [PAINT])
    await put(w, SHED)
    const shed = await idNow(w)
    await put(w, POT)
    const pot = await idNow(w)
    await asks(w, 'all three', [PAINT, SHED, POT])
    // The hold asks the first, the report keeps the second beside its own: neither is in both.
    expect(besideAsks(await reportOf(w)).map((q) => q.ask_id)).toEqual([shed])
    const unnamed = await works(w, { close_why: 'It is settled.' })
    expect(unnamed.status, unnamed.text).toBe(409)
    for (const id of [paint, shed, pot]) expect(unnamed.text).toContain(id)
    await inBox(w, PAINT)
    await asks(w, 'he answered the first', [SHED, POT])
    went(await works(w, { close_why: 'The shed is not built.', ask_id: shed }))
    await asks(w, 'the task ended the second', [POT])
    expect(await idNow(w)).toBe(pot)
  })
}, 90_000)

it('a refused close keeps a question, and the task says its last one is that one: it is asked once, under the id it had', async () => {
  await withoutCards(async (made) => {
    for (const [door, put] of Object.entries(DOORS)) {
      for (const both of [false, true]) {
        const w = await made()
        await put(w, PAINT)
        const paint = await idNow(w)
        await asks(w, `${door}: the first`, [PAINT])
        if (!both) await refusedClose(w)
        await put(w, PAINT_AGAIN)
        await asks(w, `${door}: two`, [PAINT, PAINT_AGAIN])
        if (both) await refusedClose(w)
        await put(w, PAINT_AGAIN, { id: paint })
        await asks(w, `${door}: one`, [PAINT_AGAIN])
        expect(await idNow(w)).toBe(paint)
        await inBox(w, PAINT_AGAIN)
        await asks(w, `${door}: he answered it`, [])
      }
    }
  })
}, 120_000)

it('a close is refused over two questions the report asks: each is asked once, with its choices, and the lead or the task ends the one it names', async () => {
  await withoutCards(async (made) => {
    const lead = await made(), w = await made(), put = DOORS['its report']!
    await updateTaskRaw(w.id, { parent_task_id: lead.id } as never, { source: 'test' })
    await put(w, PAINT)
    const paint = await idNow(w)
    await put(w, SHED)
    await asks(w, 'both', [PAINT, SHED])
    await refusedClose(w)
    expect(besideAsks(await reportOf(w)), 'the hold asks it from now on').toEqual([])
    await asks(w, 'both still, each once', [PAINT, SHED])
    expect((await looseOf(w)).find((i) => i.summary === PAINT.ask)).toMatchObject({ id: paint, options: PAINT.picks.map((label) => ({ label })) })
    // A line in the chat ends the report's own neither: a close left both to him.
    await send(w, { message: 'The gate squeaks again.' })
    await asks(w, 'words about something else', [PAINT, SHED])
    const answer = (more: object = {}) => call('POST', '/api/v1/messages', { to: w.id, text: 'Linseed oil.', title: 'Decided', expect_reply: false, answers_ask: true, user_words: 'The gate squeaks again.', ...more }, lead.sid)
    const unnamed = await answer()
    expect([unnamed.status, unnamed.text.includes('which_ask')], unnamed.text).toEqual([409, true])
    went(await answer({ ask_id: paint }))
    await asks(w, 'its lead answered the first', [SHED])
    went(await works(w, { close_why: 'The shed is not built.' }))
    await asks(w, 'the last one ended by the task', [])
    went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid))
  })
}, 90_000)
