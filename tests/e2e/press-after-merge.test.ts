/**
 * After a merge a card may hold several questions of the user, two of them about one thing in other words. Each press of his is
 * kept on the question he pressed it under, in whatever order he answers them, and ends that one alone.
 *
 * What's real: server, task store, threads store on both backends, the routes, the socket he sends over, the status sync.
 * Mocked: constants and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-press-after-merge-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { pressWire, QUESTION_CHANGED, QUESTION_REWORDED } from '../../src/core/org/box-ref.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { fileMessage } from '../../src/core/org/threads-model.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

type Any = any
interface Node { id: string; sid: string }
interface Q { ask: string; picks: string[] }
const MONTH: Q = { ask: 'When do we sow the carrots?', picks: ['In March', 'In April'] }
/** The same question in other words, with another choice. */
const AGAIN: Q = { ask: 'In which month do the carrots go in?', picks: ['In March', 'In May'] }
const DOOR: Q = { ask: 'What colour is the barn door?', picks: ['Red door', 'Blue door'] }
const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const SOON = { timeout: 15_000, interval: 100 }

let port = 0, n = 0
async function ask(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; json: Any }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  return { status: res.status, json: JSON.parse(text) }
}
async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Any> {
  const r = await ask(method, p, body, sid)
  expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBeLessThan(300)
  return r.json
}
async function garden(parent?: string): Promise<Node> {
  n += 1
  const { id } = (await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })).task, w: Node = { id, sid: `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd` }
  await createSessionRecord(w.sid, id, '', WALNUT_HOME); await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: w.sid, threads_on: true } as never, { source: 'test' })
  return w
}
const stored = async (w: Node): Promise<Any[]> => (await readThreads(w.id)).threads as Any[]
/** The questions that wait on him on the open cards of these tasks, by their words and choices. */
const waits = async (...ws: Node[]): Promise<string[]> => (await Promise.all(ws.map(stored))).flat().flatMap((t) => waitingOnCard(t)).map((w) => `${w.ask} ${w.labels.join(' / ')}`).sort()
const said = (...qs: Q[]): string[] => qs.map((q) => `${q.ask} ${q.picks.join(' / ')}`).sort()

async function sends(w: Node, threadId: string, message: string, wire: object = {}, refused?: string): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const got = await new Promise<Any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message, threadId, ...wire } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()); if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) } })
    })
    if (refused) { expect([got.ok, got.error]).toEqual([false, refused]); return }
    expect(got.ok, got.error).toBe(true)
  } finally { ws.close() }
  await vi.waitFor(async () => expect((await stored(w)).find((t) => t.id === threadId).messages.at(-1)?.text).toBe(message), SOON)
}
const asks = (w: Node, id: string, q: Q, more: object = {}): Promise<Any> =>
  call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: q.ask, reply: `About it: ${q.ask}`, options: q.picks.map((label) => ({ label })), ...KIND, ...more }, w.sid)
/** A card of `w` that asks him these, one after the other; `his`: under a message of his, else under the card's first post. */
async function card(w: Node, title: string, his: boolean, ...qs: Q[]): Promise<string> {
  const { id } = (await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)).thread
  if (his) await sends(w, id, `What about ${title.toLowerCase()}?`)
  for (const q of qs) await asks(w, id, q)
  return id
}
const merge = (w: Node, goes: string, stays: string, more: object = { decision: 'same' }): Promise<{ status: number; json: Any }> =>
  ask('PATCH', `/api/v1/tasks/${w.id}/threads/${goes}`, { merge_into: stays, left_open: 'none', ...more }, w.sid)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
}, 120_000)
afterAll(async () => { await stopServer(); vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

type Press = [Q, string]
const PRESSES: Press[] = [[DOOR, 'Blue door'], [AGAIN, 'In May'], [MONTH, 'In April']]
const orders = <T>(xs: T[]): T[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])))
const THEN: Array<[string, ((x: string) => object) | undefined]> = [
  ['nothing', undefined], ['an answer', (x) => ({ state: 'answered', reply: `Noted: ${x}.` })], ['words alone', (x) => ({ reply: `Noted: ${x}.` })], ['at work', (x) => ({ state: 'working', latest: `Doing it: ${x}` })],
]
/** Each question on the card: his choice on it. */
const picked = async (w: Node, id: string): Promise<Record<string, string | undefined>> => {
  const t = (await stored(w)).find((x) => x.id === id), rows = [t.opener, ...t.messages].filter(Boolean).flatMap((m: Any) => m.replies ?? []).filter((r: Any) => r.kind === 'ask')
  return Object.fromEntries(rows.filter((r: Any) => r.acted?.pick).map((r: Any) => [r.ask, r.acted.pick.label]))
}

describe.each([['the database', true], ['files', false]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } })
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
  })

  it.each(([[[MONTH, DOOR], [AGAIN]], [[DOOR, MONTH], [AGAIN]], [[MONTH], [DOOR, AGAIN]], [[MONTH], [AGAIN, DOOR]]] as Array<[Q[], Q[]]>)
    .flatMap(([stay, go]) => (['its id', 'its reply'] as const).flatMap((by) => (by === 'its id' ? THEN : THEN.slice(0, 1)).flatMap(([how, then]) => orders(PRESSES).map((p) => [stay.map((q) => q.ask).join(' + '), go.map((q) => q.ask).join(' + '), how, p.map(([, x]) => x).join(', '), by, stay, go, p, then] as const)))))('%s, with %s merged in (%s after each): he presses %s by %s, and each is kept', async (_s, _g, _h, _p, by, stay, go, presses, then) => {
    const w = await garden(), older = await card(w, 'The carrots', false, ...stay), newer = await card(w, 'The beds', false, ...go)
    expect((await merge(w, newer, older)).status).toBe(200)
    const id = (await stored(w)).find((t) => !t.closed && !t.mergedInto)!.id, done: Record<string, string> = {}
    for (const [i, [q, x]] of presses.entries()) {
      const on = waitingOnCard((await stored(w)).find((t) => t.id === id)).find((k) => k.ask === q.ask)
      expect(on, `${q.ask} waits before he presses`).toBeDefined()
      // As the page sends it: the card's own question by its id, one left open beside it by the reply that asks it.
      const t = (await stored(w)).find((y) => y.id === id), head = [t.opener, ...t.messages].filter(Boolean).find((m: Any) => m.replies?.some((r: Any) => r.kind === 'ask' && r.askId === on!.id))
      await sends(w, id, x, by === 'its id' || on!.id === t.askId ? pressWire({ ask: on!.id!, pick: x }) : { threadRe: head === t.opener ? 'opener' : head.id, threadReplies: on!.r!.name })
      done[q.ask] = x
      expect(await picked(w, id)).toEqual(done)
      expect(await waits(w)).toEqual(said(...presses.slice(i + 1).map(([r]) => r)))
      if (then) await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, then(x), w.sid)
      expect(await picked(w, id), 'after what the task writes').toEqual(done)
      expect(await waits(w), 'after what the task writes').toEqual(said(...presses.slice(i + 1).map(([r]) => r)))
    }
  })
  it.each([['before he answered it', false], ['once he answered it', true]] as const)('an option the question never offered is refused %s, through every door, and nothing is written', async (_how, answered) => {
    const w = await garden(), id = await card(w, 'The carrots', false, MONTH, DOOR)
    const [month, door] = [MONTH, DOOR].map((q) => q.ask)
    const idOf = async (q: string) => waitingOnCard((await stored(w)).find((t) => t.id === id)).find((k) => k.ask === q)!.id!
    const monthId = await idOf(month!), doorId = await idOf(door!)
    if (answered) await sends(w, id, 'Blue door', pressWire({ ask: doorId, pick: 'Blue door' }))
    const before = (await stored(w)).find((t) => t.id === id)
    // A page that took the door for the month: its id, and an option of the other.
    await sends(w, id, 'In April', pressWire({ ask: doorId, pick: 'In April' }), QUESTION_REWORDED)
    const v1 = await ask('POST', `/api/v1/sessions/${w.sid}/messages`, { text: 'In April', threadId: id, ...pressWire({ ask: doorId, pick: 'In April' }) })
    expect([v1.status, v1.json.error?.code]).toEqual([409, 'question_changed'])
    const list = await ask('POST', `/api/v1/tasks/${w.id}/threads`, { text: 'In April', thread: id, ask_id: doorId, threadPick: 'In April' })
    expect([list.status, list.json.error?.message]).toEqual([409, QUESTION_REWORDED])
    expect((await stored(w)).find((t) => t.id === id)).toEqual(before)
    // The same press on its own question goes, and leaves the other as it was.
    await sends(w, id, 'In April', pressWire({ ask: monthId, pick: 'In April' }))
    expect(await picked(w, id)).toEqual({ [month!]: 'In April', ...(answered ? { [door!]: 'Blue door' } : {}) })
    expect(await waits(w)).toEqual(answered ? [] : said(DOOR))
  })

  it.each([['a pick', 'In April', 'In April'], ['words of his own', 'Once the frost is over', undefined]] as const)('%s on a question left open, kept by the page while Walnut was away, goes to it though another was asked since', async (_what, text, pick) => {
    const w = await garden(), id = await card(w, 'The carrots', false, MONTH), pressed = Date.now()
    await new Promise((r) => setTimeout(r, 20))
    await asks(w, id, DOOR)
    const askId = waitingOnCard((await stored(w)).find((t) => t.id === id)).find((k) => k.ask === MONTH.ask)!.id!
    await sends(w, id, text, { ...pressWire({ ask: askId, ...(pick ? { pick } : {}) }), userUuid: randomUUID(), pressed_ago: Date.now() - pressed })
    expect(await waits(w)).toEqual(said(DOOR))
  })

  it('a question left open and asked again since he pressed: the press he made before is refused', async () => {
    const w = await garden(), id = await card(w, 'The carrots', false, MONTH), pressed = Date.now()
    const askId = waitingOnCard((await stored(w)).find((t) => t.id === id))[0]!.id!
    await new Promise((r) => setTimeout(r, 20))
    await asks(w, id, { ...MONTH, picks: ['In March', 'In June'] }, { decision: askId })
    await asks(w, id, DOOR)
    await sends(w, id, 'In March', { ...pressWire({ ask: askId, pick: 'In March' }), userUuid: randomUUID(), pressed_ago: Date.now() - pressed }, QUESTION_CHANGED)
    expect(await waits(w)).toEqual(said({ ...MONTH, picks: ['In March', 'In June'] }, DOOR))
  })

  it('options ticked together on the card\'s second question: one that is another question\'s refuses the send, and its own are one pick of each', async () => {
    const w = await garden(), id = await card(w, 'The carrots', false, MONTH, DOOR), at = async () => (await stored(w)).find((t) => t.id === id)
    const doorId = waitingOnCard(await at()).find((k) => k.ask === DOOR.ask)!.id!, before = await at()
    await sends(w, id, 'Red door, In April', pressWire({ ask: doorId, pick: 'Red door, In April' }), QUESTION_REWORDED)
    expect(await at()).toEqual(before)
    await sends(w, id, 'Red door, Blue door', pressWire({ ask: doorId, pick: 'Red door, Blue door' }))
    expect(await picked(w, id)).toEqual({ [DOOR.ask]: 'Red door, Blue door' })
    expect(await waits(w)).toEqual(said(MONTH))
  })

  it('a door that cannot refuse it files his words beside what waits: no pick is replaced, no question ends', async () => {
    const w = await garden(), id = await card(w, 'The carrots', false, MONTH, DOOR)
    const t = (await stored(w)).find((x) => x.id === id), doorId = waitingOnCard(t).find((k) => k.ask === DOOR.ask)!.id!
    const made = fileMessage({ version: 1, taskId: w.id, threads: [t] } as never, { text: 'In April', at: new Date().toISOString(), via: 'follow-up', threadId: id, press: { ask: doorId, pick: 'In April' } } as never)
    expect(made.message).toMatchObject({ text: 'In April', beside: true })
    expect(made.thread).toMatchObject({ state: 'needs', ask: DOOR.ask, askId: doorId, options: t.options })
  })
})
