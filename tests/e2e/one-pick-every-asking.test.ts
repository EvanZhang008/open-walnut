/**
 * One question asked several times is ended by one answer. He writes something, the task's report asks the same question again with its
 * reason, then the card asks it once more in the same words: it waits on him once, and the option he presses ends every asking of it, by
 * whichever door each one came and under whichever id. Through the doors of a real server, on both stores. Made-up data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import WebSocket from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-one-pick-every-asking'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { pressWire } from '../../src/core/org/box-ref.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { prepareThreadCapture } from '../../src/core/org/thread-capture.js'
import { threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'

type Any = any
interface Node { id: string; sid: string }
const ASK = 'When do we sow the carrots?', PICKS = ['In March', 'In April']
const KIND = { user_kind: 'user_own', user_kind_why: 'The garden is his' }, options = (picks: string[]) => picks.map((label) => ({ label }))
const SOON = { timeout: 15_000, interval: 100 }

let port = 0, n = 0
async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Any> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  expect(res.status, text.slice(0, 600)).toBeLessThan(300)
  return JSON.parse(text)
}
async function garden(): Promise<Node> {
  n += 1
  const { id } = (await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local' })).task, w = { id, sid: `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd` }
  await createSessionRecord(w.sid, id, '', WALNUT_HOME); await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: w.sid, threads_on: true } as never, { source: 'test' })
  return w
}
const stored = async (w: Node): Promise<Any[]> => (await readThreads(w.id)).threads as Any[]
/** Every status pass the last step started has run, those such a pass starts behind it too. */
const settled = async (w: Node): Promise<void> => { for (let i = 0; i < 4; i++) { await settleUserStatusSync(); await syncUserStatuses(new Set([w.id])) } await settleUserStatusSync() }
const waiting = async (w: Node) => { await settled(w); return onCards(w) }
const onCards = async (w: Node) => (await stored(w)).flatMap((t) => waitingOnCard(t).map((k) => ({ card: t.id as string, id: k.id!, says: `${k.ask} ${k.labels.join(' / ')}` })))
const waits = async (w: Node) => (await waiting(w)).map((k) => k.says)
const S = `${ASK} ${PICKS.join(' / ')}`

const report = (w: Node, more: object = {}) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: ASK, ask_more: 'The beds are free.', ask_kind: 'single', ask_options: PICKS, ...KIND, ...more }, w.sid)
const patch = (w: Node, id: string, body: object) => call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, body, w.sid)
async function card(w: Node): Promise<string> {
  const { id } = (await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title: 'The carrots', text: 'Carrots: pick a month.', reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)).thread
  await writes(w, 'Are there free beds?', { threadId: id })
  await patch(w, id, { state: 'answered', reply: 'Two beds are free.' })
  return id
}
/** His words, as the session has read them. */
const writes = async (w: Node, message: string, more: object = {}) => (await prepareThreadCapture({ task: await getTask(w.id) as never, message, inChat: true, key: `qm-words-${++n}`, sid: w.sid, ...more } as never))!.commit({ told: true })
/** The turn that began at `from` ends with this reply. */
async function ends(w: Node, from: string, reply: string): Promise<void> {
  const at = new Date().toISOString(), got = await applyReplyCards({ task: await getTask(w.id) as never, sessionId: w.sid, reply, replies: [reply], endedAt: at, prevEndedAt: from, turn: { after: from, upTo: at } as never })
  expect(got.refused).toEqual([])
}
async function presses(w: Node, threadId: string, ask: string, pick: string): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    const got = await new Promise<Any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message: pick, threadId, ...pressWire({ ask, pick }) } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()); if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) } })
    })
    expect(got.ok, got.error).toBe(true)
  } finally { ws.close() }
  await vi.waitFor(async () => expect((await stored(w)).find((t) => t.id === threadId).messages.at(-1)?.text).toBe(pick), SOON)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
}, 120_000)
afterAll(async () => { await stopServer(); vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** Where the question is asked first. */
const FIRST: Record<string, (w: Node) => Promise<unknown>> = {
  'the card': async (w) => patch(w, await card(w), { state: 'needs', ask: ASK, reply: 'The beds are free.', options: options(PICKS), ...KIND }),
  'the report, on a card of his': async (w) => { await card(w); await report(w) },
  'the report, on a card of its own': (w) => report(w),
}
/** What he writes then. */
const HIS: Record<string, (w: Node, text: string, on: { card: string; id: string }) => Promise<unknown>> = {
  'in the question\'s field': (w, text, on) => writes(w, text, { threadId: on.card, press: { ask: on.id } }),
  'on its card': (w, text, on) => writes(w, text, { threadId: on.card }),
  'in the chat': (w, text) => call('POST', `/api/v1/sessions/${w.sid}/messages`, { text }),
}
const LINE = `needs="you" ask="${ASK}" options="${PICKS.join('; ')}" kind="user_own" why="The garden is his"`
/** How the card asks it once more, his words answered. */
const AGAIN: Record<string, (w: Node, id: string, from: string) => Promise<unknown>> = {
  'a card line': (w, id, from) => ends(w, from, `Row 4 is weeded, and either month works.\n\n<walnut-card thread="${id}" ${LINE} latest="The month"/>`),
  'a thread_update after its answer': async (w, id, from) => {
    await ends(w, from, `Row 4 is weeded, and either month works.\n\n<walnut-card thread="${id}" state="done" latest="Either month"/>`); await settled(w)
    await patch(w, id, { state: 'needs', ask: ASK, reply: 'Which month, then?', options: options(PICKS), ...KIND })
  },
  'a thread_update after an answer by one': async (w, id) => {
    await patch(w, id, { state: 'answered', reply: 'Row 4 is on the list.' }); await settled(w)
    await patch(w, id, { state: 'needs', ask: ASK, reply: 'Which month, then?', options: options(PICKS), ...KIND })
  },
}

/** When he presses: the page he looks at may be ahead of the next status pass, or behind it. */
const WHEN = ['at once', 'later'] as const

describe.each([['the database', true], ['files', false]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } })
    await vi.waitFor(() => expect(threadsDbOnNow()).toBe(onDb), SOON)
  })

  it.each(Object.keys(FIRST).flatMap((first) => Object.keys(HIS).flatMap((his) => Object.keys(AGAIN).flatMap((again) => WHEN.map((when) => [first, his, again, when] as const)))))('first asked by %s, he writes %s, the report asks it again, then the card by %s: it waits once, and his pick %s ends it', async (first, his, again, when) => {
    const w = await garden()
    await FIRST[first]!(w)
    const [on] = await waiting(w)
    expect(on?.says).toBe(S)
    await HIS[his]!(w, 'Row 4 is not weeded.', on!)
    await settled(w); await new Promise((r) => setTimeout(r, 60))
    const from = new Date().toISOString()
    await new Promise((r) => setTimeout(r, 20))
    await report(w, { same_ask_reason: 'Row 4 is weeded now.' }); await settled(w)
    await AGAIN[again]!(w, on!.card, from)
    if (when === 'later') await settled(w)
    const now = await onCards(w)
    // Before the pass, the card Walnut opened for the report's asking may still show it too: one question all the same.
    expect([...new Set(now.map((k) => k.says))]).toEqual([S])
    if (when === 'later') expect(now).toHaveLength(1)
    const at = now.find((k) => k.card === on!.card) ?? now[0]!
    await presses(w, at.card, at.id, 'In April')
    expect(await waits(w)).toEqual([])
    expect((await getTask(w.id)).status_report?.ask).toBeUndefined()
  })
})
