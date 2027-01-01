/**
 * A merge ends no question the user has not answered. A card may hold several of them, and decision="same" speaks of one: every
 * other question of both cards waits on, on the card that stays, with its own words, choices and id, whatever `left_open` says.
 *
 * Every order of the questions, on the card that stays and on the one that goes: cards that hold only what the task wrote, and
 * cards with a message of the user; the task's own question (its report) on either side; three cards in a row; a card of another task.
 *
 * What's real: server, task store, threads store on both backends, the routes, the socket he sends over, the status sync.
 * Mocked: constants and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-merge-keeps-each-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { pressWire } from '../../src/core/org/box-ref.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

type Any = any
interface Node { id: string; sid: string }
interface Q { ask: string; picks: string[] }
const MONTH: Q = { ask: 'When do we sow the carrots?', picks: ['In March', 'In April'] }
/** The same question in other words, with another choice. */
const AGAIN: Q = { ask: 'In which month do the carrots go in?', picks: ['In March', 'In May'] }
const DOOR: Q = { ask: 'What colour is the barn door?', picks: ['Red door', 'Blue door'] }
const PATH: Q = { ask: 'Is the path laid in gravel?', picks: ['Gravel', 'Bark'] }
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

async function sends(w: Node, threadId: string, message: string, wire: object = {}): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const got = await new Promise<Any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message, threadId, ...wire } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()); if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) } })
    })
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

const ORDERS: Array<[string, Q[], Q[]]> = [
  ['the one that stays asks the door last', [MONTH, DOOR], [AGAIN]],
  ['the one that stays asks the door first', [DOOR, MONTH], [AGAIN]],
  ['the one that goes asks the door last', [MONTH], [AGAIN, DOOR]],
  ['the one that goes asks the door first', [MONTH], [DOOR, AGAIN]],
  ['the one that goes asks two others first', [MONTH], [DOOR, PATH, AGAIN]],
  ['the one that goes asks it between two others', [MONTH], [DOOR, AGAIN, PATH]],
  ['each asks another one first', [PATH, MONTH], [DOOR, AGAIN]],
]
const HIS: Array<[string, boolean, boolean]> = [['both only posts of the task', false, false], ['his words on the one that goes', false, true], ['his words on the one that stays', true, false], ['his words on both', true, true]]

describe.each([['the database', true], ['files', false]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } })
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
  })

  it.each(ORDERS.flatMap(([order, stay, go]) => HIS.map(([his, hisStay, hisGo]) => [order, his, stay, go, hisStay, hisGo] as const)))('%s, %s: every question waits on', async (_o, _h, stay, go, hisStay, hisGo) => {
    const w = await garden(), older = await card(w, 'The carrots', hisStay, ...stay), newer = await card(w, 'The beds', hisGo, ...go)
    expect(await waits(w)).toEqual(said(...stay, ...go))
    const r = await merge(w, newer, older)
    expect(r.status, JSON.stringify(r.json).slice(0, 500)).toBe(200)
    expect(await waits(w)).toEqual(said(...stay, ...go))
    // One card is left, and it asks them all.
    expect((await stored(w)).filter((t) => !t.closed && !t.mergedInto)).toHaveLength(1)
  })

  it.each([false, true])('with no word on the decision, every question waits on, merged or not (his words on both: %s)', async (his) => {
    const w = await garden(), older = await card(w, 'The carrots', his, MONTH), newer = await card(w, 'The beds', his, DOOR, AGAIN)
    await merge(w, newer, older, {})
    expect(await waits(w)).toEqual(said(MONTH, DOOR, AGAIN))
  })

  it.each([false, true])('a card with one question goes under one that asks nothing, and the other way: it waits on (his words on both: %s)', async (his) => {
    for (const [stay, go] of [[[], [MONTH]], [[MONTH], []], [[], [DOOR, MONTH]], [[DOOR, MONTH], []]] as Array<[Q[], Q[]]>) {
      const w = await garden(), older = await card(w, 'The carrots', his, ...stay), newer = await card(w, 'The beds', his, ...go)
      // His words on a card join a question only where the call says they are about it.
      const r = await merge(w, newer, older, his ? { decision: 'same' } : {})
      expect(r.status, JSON.stringify(r.json).slice(0, 500)).toBe(200)
      expect(await waits(w)).toEqual(said(...stay, ...go))
    }
  })

  it.each([false, true])('three cards, one after the other: every question waits on (his words on them: %s)', async (his) => {
    const w = await garden(), a = await card(w, 'The carrots', his, MONTH), b = await card(w, 'The beds', his, DOOR, AGAIN), c = await card(w, 'The path', his, PATH, MONTH)
    const all = await waits(w)
    expect((await merge(w, b, a)).status).toBe(200)
    const kept = (await stored(w)).find((t) => !t.closed && !t.mergedInto && t.id !== c)!.id
    expect((await merge(w, c, kept)).status).toBe(200)
    // The month in the very same words is one question; every other one is there still.
    expect([...new Set(await waits(w))]).toEqual([...new Set(all)])
  })

  it.each((['stays', 'goes'] as const).flatMap((report) => [[DOOR, AGAIN], [AGAIN, DOOR]].flatMap((qs) => [false, true].map((his) => [report, qs, his] as const))))('the card of the task\'s own question %s, the other asks %j: the door waits on', async (report, qs, his) => {
    const w = await garden()
    await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: MONTH.ask, ask_more: 'The soil is warm.', ask_kind: 'single', ask_options: MONTH.picks, ...KIND }, w.sid)
    const rep = await vi.waitFor(async () => {
      await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])); await settleUserStatusSync()
      const t = (await stored(w)).find((x) => x.askThread && !x.closed)
      expect(t).toBeDefined()
      return t!.id as string
    }, SOON)
    const other = await card(w, 'The beds', his, ...qs)
    const r = report === 'stays' ? await merge(w, other, rep) : await merge(w, rep, other)
    expect(r.status, JSON.stringify(r.json).slice(0, 500)).toBe(200)
    const now = await waits(w)
    expect(now).toEqual(expect.arrayContaining(said(DOOR)))
    expect(now.some((x) => said(MONTH, AGAIN).includes(x)), 'the month is asked too').toBe(true)
    await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])); await settleUserStatusSync()
    expect(await waits(w)).toEqual(now)
  })

  it.each([false, true])('into a card of the task above: every question waits on (his words on both: %s)', async (his) => {
    const up = await garden(), w = await garden(up.id), above = await card(up, 'The carrots', his, MONTH), here = await card(w, 'The beds', his, DOOR, AGAIN)
    await merge(w, here, above)
    expect(await waits(up, w)).toEqual(said(MONTH, DOOR, AGAIN))
  })

  it.each([false, true])('a question he answered before the merge still says what he chose (his words on both: %s)', async (his) => {
    const w = await garden(), older = await card(w, 'The carrots', his, MONTH), newer = await card(w, 'The beds', his, DOOR, AGAIN)
    const door = waitingOnCard((await stored(w)).find((t) => t.id === newer)).find((k) => k.ask === DOOR.ask)!.id!
    await sends(w, newer, 'Blue door', pressWire({ ask: door, pick: 'Blue door' }))
    expect((await merge(w, newer, older)).status).toBe(200)
    expect(await waits(w)).toEqual(said(MONTH, AGAIN))
    const kept = (await stored(w)).find((t) => !t.closed && !t.mergedInto)!
    expect([kept.opener, ...kept.messages].flatMap((m: Any) => m?.replies ?? []).filter((r: Any) => r.askId === door).map((r: Any) => [r.kind, r.ask, r.acted?.pick?.label])).toEqual([['ask', DOOR.ask, 'Blue door']])
  })

  it('a message split off into another card takes no question with it into silence', async () => {
    const w = await garden(), a = await card(w, 'The carrots', true, MONTH), b = await card(w, 'The beds', true, DOOR, AGAIN)
    const msg = (await stored(w)).find((t) => t.id === b)!.messages.at(-1).id
    await ask('POST', `/api/v1/tasks/${w.id}/threads/${b}/split`, { message: msg, merge_into: a }, w.sid)
    expect(await waits(w)).toEqual(said(MONTH, DOOR, AGAIN))
  })
})
