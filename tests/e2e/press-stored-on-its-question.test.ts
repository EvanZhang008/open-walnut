/**
 * A task asks one question in its report, then another in its next report, with choices of its own and no id named. The two are two
 * questions, whatever words they share: his press, or his words, on the second is stored on the second, and the first keeps what it had.
 * (Both begin with "which": with the id of the first, a choice on the second would be stored as the answer to the first.)
 *
 * What's real: server, task store, threads store on both backends, the report's route, the socket he sends over, the status sync.
 * Mocked: constants and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-press-stored-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { pressWire } from '../../src/core/org/box-ref.js'
import { threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

type Any = any
interface Node { id: string; sid: string }
interface Question { ask: string; picks: string[]; more: string }
const TREE: Question = { ask: 'Which tree is best beside a gate?', picks: ['Apple', 'Pear'], more: 'The apple fruits sooner.' }
const TIN: Question = { ask: 'Which paint is best for a fence?', picks: ['The green tin', 'The white tin'], more: 'The green one is nearly dry.' }
const TYPED = 'Neither for now, I look in the shed first.'
const SOON = { timeout: 15_000, interval: 100 }

let port = 0, n = 0
async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Any> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  expect(res.status, text.slice(0, 600)).toBeLessThan(300)
  return JSON.parse(text)
}
/** A task whose session reports, with a thread of his on it, or none. */
async function gardenOf(his: boolean): Promise<Node> {
  n += 1
  const { id } = (await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local' })).task, w: Node = { id, sid: `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd` }
  await createSessionRecord(w.sid, id, '', WALNUT_HOME); await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: w.sid, threads_on: true } as never, { source: 'test' })
  if (his) await call('POST', `/api/v1/tasks/${id}/threads/open`, { title: 'The garden', text: 'The garden came up this morning.', reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  return w
}
const settled = async (w: Node) => { for (let i = 0; i < 4; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])); await settleUserStatusSync() } }
const report = async (w: Node, q: Question, askId?: string) => {
  await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: q.ask, ask_more: q.more, ask_kind: 'single', ask_options: q.picks, user_kind: 'user_own', user_kind_why: 'He works in the garden himself', ...(askId ? { ask_id: askId } : {}) }, w.sid)
  await settled(w)
}
const stored = async (w: Node): Promise<Any[]> => (await readThreads(w.id)).threads as Any[]
/** Every stored message that asks: its question, his choice on it, whether he acted on it, the choices it offers. */
const asked = async (w: Node) => (await stored(w)).flatMap((t) => [t.opener, ...t.messages]).flatMap((m: Any) => m?.replies ?? []).filter((r: Any) => r.kind === 'ask')
  .map((r: Any) => ({ ask: r.ask, id: r.askId, pick: r.acted?.pick?.label, acted: !!r.acted, options: r.options }))
/** The card that asks him `q` now, as his page is served it. */
const cardOf = (w: Node, q: Question): Promise<Any> => vi.waitFor(async () => {
  const t = (await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)).threads.find((x: Any) => x.ask === q.ask && x.state === 'needs' && !x.closed)
  expect(t, `a card asks: ${q.ask}`).toBeDefined()
  return t
}, SOON)
/** His answer on that card, over the page's socket: its question by its id, and the option he pressed. */
async function answers(w: Node, card: Any, words: string): Promise<void> {
  const pick = card.options.some((o: Any) => o.label === words)
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const got = await new Promise<Any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message: words, threadId: card.id, ...pressWire({ ask: card.askId, ...(pick ? { pick: words } : {}) }) } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()); if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) } })
    })
    expect(got.ok, got.error).toBe(true)
  } finally { ws.close() }
  await vi.waitFor(async () => expect((await stored(w)).find((t) => t.id === card.id).messages.at(-1)?.text).toBe(words), SOON)
  await settled(w)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
}, 120_000)
afterAll(async () => { await stopServer(); vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the database', true], ['files', false]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } })
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
  })

  it.each((['on his thread', 'on a card Walnut opened'] as const).flatMap((where) => (['open', 'answered'] as const).flatMap((was) => (['presses', 'types'] as const).map((how) => [where, was, how] as const))))('%s, the first %s: he %s on the second, and that is stored on the second', async (where, was, how) => {
    const w = await gardenOf(where === 'on his thread'), { id } = w
    await report(w, TREE); const one = (await getTask(id)).status_report!.ask_id
    if (was === 'answered') {
      const card = await cardOf(w, TREE)
      await answers(w, card, 'Apple')
      await call('PATCH', `/api/v1/tasks/${id}/threads/${card.id}`, { state: 'answered', reply: 'An apple tree it is.' }, w.sid); await settled(w)
    }
    await report(w, TIN); const two = (await getTask(id)).status_report!.ask_id
    expect(two, 'two questions, two ids').not.toBe(one)
    await answers(w, await cardOf(w, TIN), how === 'presses' ? 'The green tin' : TYPED)

    const got = await asked(w), tin = got.filter((r) => r.ask === TIN.ask)
    expect(tin).toEqual([{ ask: TIN.ask, id: two, pick: how === 'presses' ? 'The green tin' : undefined, acted: true, options: TIN.picks }])
    // The first keeps his answer to it, or has none.
    expect(got.filter((r) => r.ask === TREE.ask && r.pick).map((r) => [r.id, r.pick, r.options])).toEqual(was === 'answered' ? [[one, 'Apple', TREE.picks]] : [])
  })

  it.each(['on his thread', 'on a card Walnut opened'] as const)('%s: the very same words said to be a new question are one, with an id of its own, and his press is stored on that', async (where) => {
    const w = await gardenOf(where === 'on his thread'), SHED: Question = { ask: 'Go ahead?', picks: ['Yes', 'No'], more: 'I paint the shed.' }, HEDGE: Question = { ...SHED, more: 'I cut the hedge.' }
    await report(w, SHED); const shed = (await getTask(w.id)).status_report!.ask_id
    await report(w, SHED); expect((await getTask(w.id)).status_report!.ask_id, 'said again with no id: that question').toBe(shed)
    await report(w, HEDGE, 'new'); const hedge = (await getTask(w.id)).status_report!.ask_id
    expect(hedge).toMatch(/^ask-/); expect(hedge).not.toBe(shed)
    const card = await cardOf(w, HEDGE); expect(card.askId).toBe(hedge)
    await answers(w, card, 'No')
    expect((await asked(w)).filter((r) => r.pick).map((r) => [r.id, r.pick])).toEqual([[hedge, 'No']])
  })
})
