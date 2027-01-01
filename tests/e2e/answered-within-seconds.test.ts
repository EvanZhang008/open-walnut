/**
 * He answers the question of a task's report within seconds of it. The turn his answer starts ends with no new report, so the
 * report that asked is still the latest one: his answer stands all the same, and the task no longer asks him that question.
 * (A report is taken as written with a phase move up to 5 s after it; his answer's own turn moves the phase inside that time.)
 *
 * What's real: server, task store, the report's route, the socket he sends over, the phase writes and the status sync.
 * Mocked: constants and the Claude CLI (no turn runs; its two phase moves are written here). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answered-within-seconds-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { fileDeliveredSend } from '../../src/core/org/delivered-send-filing.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsNow, threadsForEveryTask, threadsOnNow } from '../../src/core/org/keeps-threads.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

type Any = any
const BARK = { ask: 'Pine bark or oak bark?', ask_options: ['Pine', 'Oak'] }
/** Threads on, a question of a report on none of its cards. A null puts a switch back to what it was. */
const NO_CARDS = { ask_threads: false, threads_one_card: false }
const SOON = { timeout: 15_000, interval: 50 }
let port = 0, n = 0

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Any> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  expect(res.status, text.slice(0, 600)).toBeLessThan(300)
  return JSON.parse(text)
}
const settled = async (id: string) => { for (let i = 0; i < 3; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set([id])) } await settleUserStatusSync() }
/** The questions his page lists for the task, as the page is served them. */
const asks = async (id: string): Promise<Any[]> => ((await call('GET', `/api/tasks/${id}`)).task.user_status?.actions ?? []).filter((i: Any) => i.kind === 'ask')
/** A task handed back to him whose report asks about the bark, its question on his page, and on its card where questions are on cards. */
async function asking(threadsOn: boolean, onCard: boolean, kind = 'user_own'): Promise<{ id: string; sid: string; item: Any }> {
  const { id, sid } = await asksNow(threadsOn, kind)
  const item = await vi.waitFor(async () => { const [one] = await asks(id); expect([one?.summary, !!one?.threadId]).toEqual([BARK.ask, onCard]); return one }, SOON)
  return { id, sid, item }
}
/** The same the moment its report is in, before any look at the task put its question on his page. */
async function asksNow(threadsOn: boolean, kind = 'user_own'): Promise<{ id: string; sid: string }> {
  n += 1
  const { id } = (await call('POST', '/api/tasks', { title: `Long bed ${n}`, source: 'local' })).task, sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, '', WALNUT_HOME); await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { session_id: sid, threads_on: threadsOn } as never, { source: 'test' })
  await updateTask(id, { phase: 'NEED_ACTION' })
  await call('PUT', `/api/v1/tasks/${id}/report`, { state: 'needs', ask_kind: 'single', user_kind: kind, user_kind_why: 'Only he knows the garden', ...BARK }, sid)
  return { id, sid }
}
/** What the cards of `id` store: each question with the option he picked and whether that is no older than it, and his messages on that card. */
const stored = async (id: string) => (await readThreads(id)).threads.map((t) => ({
  asked: [t.opener, ...t.messages].flatMap((m: Any) => m?.replies ?? []).filter((r: Any) => r.kind === 'ask').map((r: Any) => [r.ask, r.acted?.pick?.label, r.acted ? (r.acted.at >= r.at ? 'in order' : 'older than its question') : undefined]), his: t.messages.map((m) => m.text),
}))
/** He sends `message` over the page's socket. */
async function sends(sid: string, message: string, more: object = {}): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const got = await new Promise<Any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: sid, message, ...more } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()); if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) } })
    })
    expect(got.ok, got.error).toBe(true)
  } finally { ws.close() }
}
/** The turn his words started, which ends with no report of its own. */
async function turnRuns(id: string): Promise<void> {
  await updateTask(id, { phase: 'IN_PROGRESS' }); await settled(id)
  await updateTask(id, { phase: 'NEED_ACTION' }); await settled(id)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
}, 120_000)
afterAll(async () => { await stopServer(); vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([
  ['the questions on no card', { threads: true, task_threads: true, ...NO_CARDS }, true, false],
  ['the questions on cards', { ...LIVE_THREADS_FLAGS, ask_threads: null, threads_one_card: null }, true, true],
  ['the whole of Threads off', { threads: false }, false, false],
] as const)('%s', (_name, flags, on, cards) => {
  beforeAll(async () => {
    await call('PUT', '/api/config', { experimental: flags })
    await vi.waitFor(() => expect([threadsOnNow(), threadsForEveryTask(), askThreadsNow()]).toEqual([on, on, cards]), SOON)
  })

  it.each([true, false].flatMap((t) => (['picks', 'writes in its box'] as const).map((how) => [t, how] as const)))('threads_on %s: he %s at once, its turn ends with no report, and the question is his no more', async (threadsOn, how) => {
    const { id, sid, item } = await asking(threadsOn, cards), named = { threadAsk: item.id, ...(how === 'picks' ? { threadPick: 'Oak' } : {}) }
    // On no card, words of his own carry no id: the sentence they go in says the question, as the page and the phone send them.
    await sends(sid, `Answer to "${BARK.ask}": ${how === 'picks' ? 'Oak' : 'Whatever is dry'}`, item.threadId ? { threadId: item.threadId, ...named } : how === 'picks' ? named : {})
    await turnRuns(id)
    const t = await getTask(id)
    expect(Date.parse(t.phase_changed_at!) - Date.parse(t.status_report!.at), 'the whole of it within the slack of two clocks').toBeLessThan(5_000)
    expect(await asks(id)).toEqual([])
    expect(t.user_status?.state).not.toBe('needs')
  })

  it.each(['user_own', 'outward'])('a line about something else, sent at once, leaves a question of kind %s on him', async (kind) => {
    const { id, sid } = await asking(true, cards, kind)
    await sends(sid, 'The ferns by the door look dry too.')
    await turnRuns(id)
    expect((await asks(id)).map((i) => i.summary)).toEqual([BARK.ask])
  })

  it('two questions in the very same words wait: an answer that names neither does not end the one the report asks', async () => {
    const { id, sid } = await asking(true, cards)
    await call('PUT', `/api/v1/tasks/${id}/report`, { state: 'needs', ask_kind: 'single', user_kind: 'user_own', user_kind_why: 'Only he knows the garden', ...BARK, ask_more: 'For the far bed this time.', ask_id: 'new' }, sid); await settled(id)
    const second = (await getTask(id)).status_report!.ask_id
    await sends(sid, `Answer to "${BARK.ask}": Oak`)
    await turnRuns(id)
    expect((await asks(id)).map((i) => i.id)).toEqual([second])
  })

  it('a turn he did not start ends within seconds of the report: the question stays his', async () => {
    const { id } = await asking(true, cards)
    await turnRuns(id)
    expect((await asks(id)).map((i) => i.summary)).toEqual([BARK.ask])
  })

  if (cards) describe.each([true, false])('threads_on %s: an answer that is here before the card of its question', (threadsOn) => {
    const WORDS = `Answer to "${BARK.ask}": Oak`, again = async (id: string, sid: string): Promise<void> => {
      await call('PUT', `/api/v1/tasks/${id}/report`, { state: 'needs', ask_kind: 'single', user_kind: 'user_own', user_kind_why: 'Only he knows the garden', ...BARK, ask_more: 'For the far bed this time.', ask_id: 'new', same_ask_reason: 'The far bed is another bed, dug since' }, sid)
    }
    it('stands on that question', async () => {
      const { id, sid } = await asksNow(threadsOn)
      await sends(sid, WORDS)
      await turnRuns(id)
      expect(await asks(id)).toEqual([])
      expect(await stored(id)).toEqual([{ asked: [[BARK.ask, 'Oak', 'in order']], his: [WORDS] }])
    })
    it('and a look at the task at the same time make one card', async () => {
      const { id, sid } = await asksNow(threadsOn)
      await Promise.all([sends(sid, WORDS), syncUserStatuses(new Set([id])), sends(sid, 'The ferns by the door look dry too.')])
      await turnRuns(id)
      expect((await stored(id)).filter((t) => t.asked.length)).toEqual([{ asked: [[BARK.ask, 'Oak', 'in order']], his: [WORDS] }])
    })
    it('heard of late, stands on it too', async () => {
      const { id, sid } = await asksNow(threadsOn)
      expect(await fileDeliveredSend({ sessionId: sid, messageId: `qm-late-${n}`, text: WORDS, at: Date.now() + 5 })).not.toBe('none')
      await turnRuns(id)
      expect(await asks(id)).toEqual([])
      expect((await stored(id)).filter((t) => t.asked.length)).toEqual([{ asked: [[BARK.ask, 'Oak', 'in order']], his: [WORDS] }])
    })
    it('heard of late and sent before the question, answers nothing', async () => {
      const { id, sid } = await asksNow(threadsOn)
      await fileDeliveredSend({ sessionId: sid, messageId: `qm-old-${n}`, text: WORDS, at: Date.now() - 60_000 })
      await settled(id)
      expect((await asks(id)).map((i) => i.summary)).toEqual([BARK.ask])
      expect((await stored(id)).flatMap((t) => t.asked.filter((a) => a[2])), 'no question is answered').toEqual([])
    })
    it('the same words asked before and answered: stands on the new question', async () => {
      const { id, sid, item } = await asking(threadsOn, true)
      await sends(sid, 'Pine', { threadId: item.threadId, threadAsk: item.id, threadPick: 'Pine' })
      await again(id, sid); await sends(sid, WORDS)
      await turnRuns(id)
      expect(await asks(id)).toEqual([])
      expect((await stored(id)).flatMap((t) => t.asked.map((a) => a[1])).sort()).toEqual(['Oak', 'Pine'])
    })
  })
})
