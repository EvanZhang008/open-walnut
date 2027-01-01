/**
 * A task asks him something in its report and then asks it in other words on the card that question stands on, naming the older one
 * in `supersedes`. The older question is over: nothing of the card or of the task shows it again, also after the next sync and once he
 * answered the newer one. What `supersedes` is said to have done is what the card holds.
 *
 * What's real: server, task store, threads store on both backends, the routes, the status sync. Mocked: constants and the Claude CLI. Invented garden data.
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

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
}, 120_000)
afterAll(async () => { await stopServer(); vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

const settle = async (w: Node): Promise<void> => { await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])); await settleUserStatusSync() }
describe.each([['the database', true], ['files', false]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } })
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
  })
  const OLD = 'Which path gets the gravel?', NEW = 'Where does the gravel go?', PICKS = ['The short path', 'The long path'], DEPTH = 'How deep does the gravel lie?', DEEP = ['Two fingers', 'A hand']
  const line = (q: string, picks: string[]) => `${q} ${picks.join(' / ')}`
  /** A task whose report asks OLD, which a card of it shows, and what can be read of it: what waits on its cards, what its status asks, and the question the report keeps. */
  async function asked(own: boolean) {
    const w = await garden()
    // A card of his own, with his words on it: the report's question stands there by its place alone, as no message.
    if (own) {
      const his = (await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title: 'The beans', text: 'The beans are in.', reply: 'Looking at them.', from: 'task', state: 'answered' }, w.sid)).thread.id as string
      await sends(w, his, 'Did the beans come up?')
      await call('PATCH', `/api/v1/tasks/${w.id}/threads/${his}`, { state: 'answered', reply: 'The beans came up.' }, w.sid)
    }
    await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: OLD, ask_more: 'Both paths are dug.', ask_kind: 'single', ask_options: PICKS, ...KIND }, w.sid)
    await settle(w)
    const standing = async () => (await stored(w)).filter((t) => !t.closed).flatMap((t) => waitingOnCard(t).map((x) => ({ card: t.id as string, id: x.id!, ask: x.ask }))).find((x) => x.ask === OLD)
    await vi.waitFor(async () => expect(await standing(), 'a card asks it').toBeDefined(), SOON)
    const { card, id } = (await standing())!
    expect((await stored(w)).find((t) => t.id === card).messages.length > 0, 'on his own card').toBe(own)
    const puts = (q: string, picks: string[], more: object = {}) => call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, { state: 'needs', ask: q, reply: 'The gravel is here.', options: picks.map((label) => ({ label })), ...KIND, ...more }, w.sid)
    const now = async (): Promise<{ waits: string[]; state: string; ask?: string; report?: string }> => {
      await settle(w)
      const task = (await call('GET', `/api/tasks/${w.id}`)).task
      return { waits: await waits(w), state: task.user_status?.state, ask: task.user_status?.ask, report: task.status_report?.ask_id }
    }
    return { w, card, id, puts, now }
  }

  describe.each([['a card Walnut made for it', false], ['a card of his own', true]] as const)('the report\'s question stands on %s', (_card, own) => {
    it('asked anew with the older one named by its id: that one is over for good', async () => {
      const { w, card, id, puts, now } = await asked(own)
      expect((await puts(NEW, PICKS, { supersedes: [id] })).to_fix, 'nothing it named was left').toBeUndefined()
      expect(await now()).toMatchObject({ waits: [line(NEW, PICKS)], state: 'needs', ask: NEW })
      await sends(w, card, 'The long path')
      const last = await now()
      expect([last.waits, last.ask, last.report], 'once he answered the new one').toEqual([[], undefined, undefined])
    })

    it('another question on that card, then the report ends the older one by its id: the task is told the one write that ends it there, and with it the new one waits alone', async () => {
      const { w, card, id, puts, now } = await asked(own)
      await puts(DEPTH, DEEP)
      expect((await now()).waits).toEqual([line(DEPTH, DEEP), line(OLD, PICKS)].sort())
      const told = JSON.stringify(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', now: 'Raking.', ask_id: id, close_why: 'The gravel went to the yard.' }, w.sid))
      const write = JSON.parse(JSON.parse(`"${/thread_update (\{.*?\]\})/.exec(told)?.[1]}"`)) as Any
      expect(write).toEqual({ id: card, decision: expect.stringMatching(/^ask-/), supersedes: [id] })
      const { id: _card, ...ends } = write
      await call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, ends, w.sid)
      expect((await now()).waits).toEqual([line(DEPTH, DEEP)])
      await sends(w, card, 'A hand', pressWire({ ask: ends.decision, pick: 'A hand' }))
      expect((await now()).waits).toEqual([])
    })

    it('another question on that card, with the older one not named: both wait, and each ends by his own answer to it', async () => {
      const { w, card, id, puts, now } = await asked(own)
      await puts(DEPTH, DEEP)
      expect(await now()).toMatchObject({ waits: [line(DEPTH, DEEP), line(OLD, PICKS)].sort(), state: 'needs' })
      await sends(w, card, 'A hand', pressWire({ ask: (await stored(w)).find((t) => t.id === card).askId, pick: 'A hand' }))
      expect(await now(), 'once he answered the new one').toMatchObject({ waits: [line(OLD, PICKS)], state: 'needs', ask: OLD })
      await sends(w, card, 'The long path', pressWire({ ask: id, pick: 'The long path' }))
      expect((await now()).waits).toEqual([])
    })
  })
})
